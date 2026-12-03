"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { stripe } from "@/lib/stripe";
import {
  LIVE_STATUSES,
  MEMBERSHIP_COLUMNS,
  cardUpdateUrl,
  requestCancel,
  undoCancel,
  type Membership,
} from "@/lib/memberships";

async function myLiveMembership() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/account");
  const { data } = await createAdminClient()
    .from("memberships")
    .select(MEMBERSHIP_COLUMNS)
    .eq("user_id", user.id)
    .in("status", LIVE_STATUSES)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data) redirect(`/account?error=${encodeURIComponent("We couldn't find an active membership on your account.")}`);
  return data as Membership;
}

export async function cancelMyMembershipAction() {
  const m = await myLiveMembership();
  try {
    await requestCancel(m);
  } catch {
    redirect(`/account?error=${encodeURIComponent("Something went wrong cancelling — please try again or contact the studio.")}`);
  }
  redirect("/account?membership=cancelled");
}

export async function undoCancelMyMembershipAction() {
  const m = await myLiveMembership();
  try {
    await undoCancel(m);
  } catch {
    redirect(`/account?error=${encodeURIComponent("Something went wrong — please try again or contact the studio.")}`);
  }
  redirect("/account?membership=kept");
}

export async function updateMyCardAction() {
  const m = await myLiveMembership();
  let url: string;
  try {
    if (!m.stripe_customer_id) throw new Error();
    url = await cardUpdateUrl(m.stripe_customer_id, "https://reviveandreform.co.uk/account");
  } catch {
    redirect(`/account?error=${encodeURIComponent("Card updates aren't available just now — please contact the studio.")}`);
  }
  redirect(url);
}

// Self-service "right to erasure" — the privacy policy promises customers
// can ask to have their account and data deleted; previously the only way
// to honour that was manual DB surgery by the studio owner. Deleting the
// auth.users row cascades to profiles/bookings/class_packs via their
// `on delete cascade` foreign keys, so nothing else needs cleaning up here.
export async function deleteAccountAction() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = createAdminClient();

  // Stop any membership payments before the account (and its record of the
  // subscription) is deleted, or the card would keep being charged.
  const { data: live } = await admin
    .from("memberships")
    .select("stripe_subscription_id")
    .eq("user_id", user.id)
    .in("status", LIVE_STATUSES);
  for (const m of live ?? []) {
    try {
      await stripe.subscriptions.cancel(m.stripe_subscription_id);
    } catch {
      return { error: "We couldn't stop your membership payments — please contact the studio before deleting your account." };
    }
  }

  const { error } = await admin.auth.admin.deleteUser(user.id);
  if (error) return { error: error.message };

  await supabase.auth.signOut();
  redirect("/?accountDeleted=1");
}
