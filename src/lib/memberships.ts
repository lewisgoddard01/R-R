import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail, ADMIN_EMAIL } from "@/lib/email";

const SITE_URL = "https://reviveandreform.co.uk";

export type MembershipStatus = "pending" | "active" | "cancelling" | "past_due" | "cancelled";

export type Membership = {
  id: string;
  user_id: string;
  plan_id: string | null;
  plan_name: string;
  price_pence: number;
  credits_per_month: number;
  min_months: number;
  allow_extras: boolean;
  stripe_subscription_id: string;
  stripe_customer_id: string | null;
  status: MembershipStatus;
  started_at: string;
  current_period_end: string | null;
  cancel_at: string | null;
  cancel_requested_at: string | null;
  ended_at: string | null;
};

export const MEMBERSHIP_COLUMNS =
  "id, user_id, plan_id, plan_name, price_pence, credits_per_month, min_months, allow_extras, stripe_subscription_id, stripe_customer_id, status, started_at, current_period_end, cancel_at, cancel_requested_at, ended_at";

// Statuses that still count as "a member" — they can't join a second plan.
export const LIVE_STATUSES: MembershipStatus[] = ["pending", "active", "cancelling", "past_due"];

export const STATUS_LABEL: Record<MembershipStatus, string> = {
  pending: "Setting up",
  active: "Active",
  cancelling: "Cancelling",
  past_due: "Payment failed",
  cancelled: "Ended",
};

export function ukDate(iso: string | null) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "long" });
}

const iso = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000).toISOString() : null);

function periodEnd(sub: Stripe.Subscription) {
  return sub.items.data[0]?.current_period_end ?? null;
}

function statusOf(sub: Stripe.Subscription, cancelRequested: boolean): MembershipStatus {
  if (sub.status === "canceled" || sub.status === "incomplete_expired") return "cancelled";
  if (sub.status === "past_due" || sub.status === "unpaid") return "past_due";
  if (sub.status === "incomplete") return "pending";
  if (sub.cancel_at_period_end || sub.cancel_at || cancelRequested) return "cancelling";
  return "active";
}

async function customerEmail(userId: string) {
  const { data } = await createAdminClient().auth.admin.getUserById(userId);
  return data?.user?.email ?? null;
}

// Mirrors a Stripe subscription into our memberships table, creating the row
// the first time. The plan details were stored on the subscription when the
// customer joined, so later plan edits don't change existing members.
export async function syncMembership(subOrId: Stripe.Subscription | string) {
  const sub = typeof subOrId === "string" ? await stripe.subscriptions.retrieve(subOrId) : subOrId;
  const admin = createAdminClient();
  const meta = sub.metadata ?? {};

  const { data: existing } = await admin
    .from("memberships")
    .select(MEMBERSHIP_COLUMNS)
    .eq("stripe_subscription_id", sub.id)
    .maybeSingle();

  const status = statusOf(sub, Boolean(existing?.cancel_requested_at));
  const fields = {
    status,
    current_period_end: iso(periodEnd(sub)),
    cancel_at: sub.cancel_at_period_end ? iso(periodEnd(sub)) : iso(sub.cancel_at),
    ended_at: status === "cancelled" ? iso(sub.ended_at) ?? new Date().toISOString() : null,
    stripe_customer_id: typeof sub.customer === "string" ? sub.customer : sub.customer.id,
  };

  if (existing) {
    await admin.from("memberships").update(fields).eq("id", existing.id);
    return { ...(existing as Membership), ...fields } as Membership;
  }
  if (!meta.user_id) return null;

  const { data: created, error } = await admin
    .from("memberships")
    .insert({
      ...fields,
      user_id: meta.user_id,
      plan_id: meta.plan_id || null,
      plan_name: meta.plan_name || "Membership",
      price_pence: Number(meta.price_pence) || 0,
      credits_per_month: Number(meta.credits_per_month) || 0,
      min_months: Number(meta.min_months) || 0,
      allow_extras: meta.allow_extras !== "false",
      stripe_subscription_id: sub.id,
      started_at: iso(sub.start_date) ?? new Date().toISOString(),
    })
    .select(MEMBERSHIP_COLUMNS)
    .maybeSingle();
  // Another webhook may have created it a moment ago.
  if (error) {
    const { data } = await admin
      .from("memberships")
      .select(MEMBERSHIP_COLUMNS)
      .eq("stripe_subscription_id", sub.id)
      .maybeSingle();
    return data as Membership | null;
  }
  return created as Membership;
}

export async function monthsPaid(membershipId: string) {
  const { count } = await createAdminClient()
    .from("class_packs")
    .select("id", { count: "exact", head: true })
    .eq("membership_id", membershipId)
    .not("stripe_invoice_id", "is", null);
  return count ?? 0;
}

function subscriptionIdOf(invoice: Stripe.Invoice) {
  const s = invoice.parent?.subscription_details?.subscription;
  if (!s) return null;
  return typeof s === "string" ? s : s.id;
}

// A paid monthly invoice: add that month's credits (once), and if the member
// asked to cancel during their minimum term, end it once the term is met.
export async function handleInvoicePaid(invoice: Stripe.Invoice) {
  const subId = subscriptionIdOf(invoice);
  if (!subId || !invoice.id) return;
  const sub = await stripe.subscriptions.retrieve(subId);
  const m = await syncMembership(sub);
  if (!m) return;

  const admin = createAdminClient();
  const { data: already } = await admin.from("class_packs").select("id").eq("stripe_invoice_id", invoice.id).maybeSingle();
  if (already) return;

  const expiresAt = iso(periodEnd(sub)) ?? new Date(Date.now() + 31 * 864e5).toISOString();
  const { error } = await admin.from("class_packs").insert({
    user_id: m.user_id,
    kind: "membership",
    classes_total: m.credits_per_month,
    classes_remaining: m.credits_per_month,
    price_paid_pence: invoice.amount_paid ?? m.price_pence,
    stripe_invoice_id: invoice.id,
    membership_id: m.id,
    expires_at: expiresAt,
  });
  // Unique index on stripe_invoice_id: a duplicate means a retry already did this.
  if (error) {
    if (error.code === "23505") return;
    throw error;
  }

  if (m.cancel_requested_at && !sub.cancel_at_period_end && (await monthsPaid(m.id)) >= m.min_months) {
    await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true });
    await syncMembership(sub.id);
  }

  const email = await customerEmail(m.user_id);
  if (!email) return;
  const credits = `${m.credits_per_month} class credit${m.credits_per_month === 1 ? "" : "s"}`;
  if (invoice.billing_reason === "subscription_create") {
    await sendEmail({
      to: email,
      subject: `Welcome to your ${m.plan_name} membership`,
      html: `<p>You're a member — thank you!</p><p>You have <strong>${credits}</strong> to use by ${ukDate(expiresAt)}. Book as normal and a credit is used automatically. Your membership renews on that date each month, with fresh credits each time — unused credits don't roll over.</p><p>Cancellations made 24 hours or more before a class return the credit to your account.</p><p><a href="${SITE_URL}/book" style="color:#EA7B2B;font-weight:600;">Book a class →</a></p><p>— Revive &amp; Reform</p>`,
    }).catch(() => {});
    await sendEmail({
      to: ADMIN_EMAIL,
      subject: `New member — ${m.plan_name}`,
      html: `<p>${email} just joined the <strong>${m.plan_name}</strong> membership (£${(m.price_pence / 100).toFixed(2)} a month, ${credits}).</p>`,
    }).catch(() => {});
  } else {
    await sendEmail({
      to: email,
      subject: `Your ${credits} for this month are ready`,
      html: `<p>Your ${m.plan_name} membership has renewed. You have <strong>${credits}</strong> to use by ${ukDate(expiresAt)}.</p><p><a href="${SITE_URL}/book" style="color:#EA7B2B;font-weight:600;">Book your classes →</a></p><p>— Revive &amp; Reform</p>`,
    }).catch(() => {});
  }
}

export async function handleInvoiceFailed(invoice: Stripe.Invoice) {
  const subId = subscriptionIdOf(invoice);
  if (!subId) return;
  const m = await syncMembership(subId);
  if (!m) return;
  const email = await customerEmail(m.user_id);
  if (email) {
    await sendEmail({
      to: email,
      subject: "We couldn't take your membership payment",
      html: `<p>Your ${m.plan_name} membership payment didn't go through, so this month's credits haven't been added yet. We'll try again automatically over the next few days.</p><p>If your card has changed, you can update it here:</p><p><a href="${SITE_URL}/account" style="color:#EA7B2B;font-weight:600;">Update my card →</a></p><p>— Revive &amp; Reform</p>`,
    }).catch(() => {});
  }
  await sendEmail({
    to: ADMIN_EMAIL,
    subject: `Membership payment failed — ${email ?? "a member"}`,
    html: `<p>The monthly payment for ${email ?? "a member"} (${m.plan_name}) failed. They've been emailed a link to update their card, and Stripe will retry automatically. See Admin → Memberships.</p>`,
  }).catch(() => {});
}

export async function handleSubscriptionChanged(sub: Stripe.Subscription, deleted: boolean) {
  const m = await syncMembership(sub);
  if (!m || !deleted) return;
  const email = await customerEmail(m.user_id);
  if (email) {
    await sendEmail({
      to: email,
      subject: "Your membership has ended",
      html: `<p>Your ${m.plan_name} membership has now ended and no further payments will be taken. Any credits from your last month can still be used until they expire.</p><p>You're welcome back any time — <a href="${SITE_URL}/pricing" style="color:#EA7B2B;">see our prices</a>.</p><p>— Revive &amp; Reform</p>`,
    }).catch(() => {});
  }
  await sendEmail({
    to: ADMIN_EMAIL,
    subject: `Membership ended — ${email ?? "a member"}`,
    html: `<p>${email ?? "A member"}'s ${m.plan_name} membership has ended.</p>`,
  }).catch(() => {});
}

// Customer- or admin-requested cancellation. Ends at the close of the current
// month, or — if the minimum term isn't met yet and it isn't overridden —
// once it is.
export async function requestCancel(m: Membership, { ignoreMinimum = false } = {}) {
  const admin = createAdminClient();
  const paid = await monthsPaid(m.id);
  const now = new Date().toISOString();
  if (ignoreMinimum || paid >= m.min_months) {
    await stripe.subscriptions.update(m.stripe_subscription_id, { cancel_at_period_end: true });
  }
  await admin.from("memberships").update({ cancel_requested_at: now }).eq("id", m.id);
  await syncMembership(m.stripe_subscription_id);
  return { monthsLeft: ignoreMinimum ? 0 : Math.max(0, m.min_months - paid) };
}

export async function undoCancel(m: Membership) {
  await createAdminClient().from("memberships").update({ cancel_requested_at: null }).eq("id", m.id);
  await stripe.subscriptions.update(m.stripe_subscription_id, { cancel_at_period_end: false });
  await syncMembership(m.stripe_subscription_id);
}

// "Ends on" date to show: the scheduled end, or if waiting on the minimum
// term, the renewal date that completes it.
export function expectedEnd(m: Membership, paid: number) {
  if (m.cancel_at) return m.cancel_at;
  if (!m.cancel_requested_at || !m.current_period_end) return null;
  const d = new Date(m.current_period_end);
  d.setMonth(d.getMonth() + Math.max(0, m.min_months - paid));
  return d.toISOString();
}

const PORTAL_TAG = "rr-card-update";

// Stripe-hosted page where a member updates their card or sees receipts.
// Cancelling happens on our site instead, so the minimum term applies.
export async function cardUpdateUrl(customerId: string, returnUrl: string) {
  const configs = await stripe.billingPortal.configurations.list({ limit: 20, active: true });
  const config = configs.data.find((c) => c.metadata?.app === PORTAL_TAG);
  if (!config) throw new Error("Card updates aren't switched on yet.");
  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    configuration: config.id,
    return_url: returnUrl,
  });
  return session.url;
}
