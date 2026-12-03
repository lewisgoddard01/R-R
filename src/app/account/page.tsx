import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { LogoutButton } from "@/components/logout-button";
import { ConfirmButton } from "@/components/confirm-button";
import {
  deleteAccountAction,
  cancelMyMembershipAction,
  undoCancelMyMembershipAction,
  updateMyCardAction,
} from "@/app/account/actions";
import {
  LIVE_STATUSES,
  MEMBERSHIP_COLUMNS,
  expectedEnd,
  monthsPaid,
  ukDate,
  type Membership,
} from "@/lib/memberships";

export default async function Account({
  searchParams,
}: {
  searchParams: Promise<{ packPurchased?: string; joined?: string; membership?: string; error?: string }>;
}) {
  const { packPurchased, joined, membership: membershipMsg, error: errorMsg } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("full_name, phone, waiver_signed_at, health_completed_at")
    .eq("id", user.id)
    .maybeSingle();

  const { data: packs } = await supabase
    .from("class_packs")
    .select("classes_remaining, expires_at, classes(name)")
    .eq("user_id", user.id)
    .gt("classes_remaining", 0)
    .gt("expires_at", new Date().toISOString())
    .order("expires_at", { ascending: true });

  const totalCredits = (packs ?? []).reduce((sum, p) => sum + p.classes_remaining, 0);
  const nextExpiry = packs?.[0]?.expires_at;
  const onlyFor = (p: { classes: unknown }) => {
    const name = (p.classes as { name: string } | null)?.name;
    return name ? ` · ${name} only` : "";
  };

  const firstName = (profile?.full_name || user.email || "").split(" ")[0];
  const waiverDone = Boolean(profile?.waiver_signed_at && profile?.health_completed_at && profile?.phone);

  const { data: membershipRow } = await supabase
    .from("memberships")
    .select(MEMBERSHIP_COLUMNS)
    .eq("user_id", user.id)
    .in("status", LIVE_STATUSES)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const membership = membershipRow as Membership | null;
  const paid = membership ? await monthsPaid(membership.id) : 0;
  const endsOn = membership ? expectedEnd(membership, paid) : null;
  const monthsToGo = membership ? Math.max(0, membership.min_months - paid) : 0;

  async function deleteAccount() {
    "use server";
    const result = await deleteAccountAction();
    if (result?.error) redirect(`/account?error=${encodeURIComponent(result.error)}`);
  }

  return (
    <section className="sec page-head">
      <div className="wrap" style={{ maxWidth: "680px" }}>
        <h1 className="display">
          Hi{firstName ? `, ${firstName}` : ""}.
        </h1>
        <p className="lede intro">Your Revive &amp; Reform account.</p>

        {packPurchased === "1" && (
          <div className="note-card" style={{ marginTop: "1.5rem" }}>
            <p>Payment received — your class credits are ready to use.</p>
          </div>
        )}
        {joined === "1" && (
          <div className="note-card" style={{ marginTop: "1.5rem" }}>
            <p>Welcome to the membership! Your first month&apos;s credits will appear here within a minute or so.</p>
          </div>
        )}
        {membershipMsg === "cancelled" && (
          <div className="note-card" style={{ marginTop: "1.5rem" }}>
            <p>Your membership is set to end — details below. You can change your mind any time before then.</p>
          </div>
        )}
        {membershipMsg === "kept" && (
          <div className="note-card" style={{ marginTop: "1.5rem" }}>
            <p>Great — your membership will carry on as normal.</p>
          </div>
        )}
        {errorMsg && (
          <div className="note-card" style={{ marginTop: "1.5rem" }}>
            <p>{errorMsg}</p>
          </div>
        )}

        {membership && (
          <div className="note-card" style={{ marginTop: "1.5rem" }}>
            <h3>Your {membership.plan_name} membership</h3>
            <p>
              £{(membership.price_pence / 100).toFixed(2)} a month for {membership.credits_per_month} class credit
              {membership.credits_per_month === 1 ? "" : "s"}. Credits are used automatically when you book and
              expire at the end of each month — they don&apos;t roll over.
            </p>
            {membership.status === "past_due" && (
              <p style={{ color: "var(--orange)", marginTop: ".8rem" }}>
                Your last payment didn&apos;t go through, so this month&apos;s credits haven&apos;t been added yet.
                Please update your card below — we&apos;ll retry automatically.
              </p>
            )}
            {membership.status === "pending" && (
              <p style={{ marginTop: ".8rem" }}>We&apos;re just confirming your first payment.</p>
            )}
            {membership.status === "cancelling" ? (
              <p style={{ marginTop: ".8rem" }}>
                Ending{endsOn ? ` on ${ukDate(endsOn)}` : " soon"}
                {monthsToGo > 0 && !membership.cancel_at
                  ? `, after your ${membership.min_months}-month minimum term (${monthsToGo} more payment${monthsToGo === 1 ? "" : "s"})`
                  : ""}
                . No payments after that.
              </p>
            ) : (
              membership.current_period_end &&
              membership.status !== "pending" && (
                <p style={{ marginTop: ".8rem" }}>Next payment and fresh credits on {ukDate(membership.current_period_end)}.</p>
              )
            )}
            <div style={{ display: "flex", gap: ".8rem", flexWrap: "wrap", marginTop: "1rem" }}>
              <form action={updateMyCardAction}>
                <button type="submit" className="btn btn--ghost">
                  Update card / receipts
                </button>
              </form>
              {membership.status === "cancelling" ? (
                <form action={undoCancelMyMembershipAction}>
                  <button type="submit" className="btn btn--ghost">
                    Keep my membership
                  </button>
                </form>
              ) : (
                <form action={cancelMyMembershipAction}>
                  <ConfirmButton
                    className="admin-link-btn"
                    confirmText={
                      monthsToGo > 0
                        ? `Cancel your membership? It has a ${membership.min_months}-month minimum term, so it will end after ${monthsToGo} more monthly payment${monthsToGo === 1 ? "" : "s"}.`
                        : "Cancel your membership? It will end when your current month finishes, and you can still use this month's credits until then."
                    }
                  >
                    Cancel membership
                  </ConfirmButton>
                </form>
              )}
            </div>
          </div>
        )}

        {error ? (
          <div className="note-card" style={{ marginTop: "clamp(2rem,4vw,3rem)" }}>
            <h3>Finishing setup</h3>
            <p>
              Your login works! The profile database table isn&apos;t created yet — run
              <code style={{ color: "var(--orange)" }}> supabase/schema.sql</code> in the Supabase
              SQL editor and this will light up.
            </p>
          </div>
        ) : (
          <div style={{ marginTop: "clamp(2rem,4vw,3rem)" }}>
            <div className="account__row">
              <span>Signed in as</span>
              <span style={{ color: "var(--muted)" }}>{user.email}</span>
            </div>
            <div className="account__row">
              <span>Health &amp; waiver</span>
              <span style={{ color: waiverDone ? "var(--muted)" : "var(--orange)" }}>
                {waiverDone ? "Completed ✓" : "Not completed yet"}
              </span>
            </div>
            {totalCredits > 0 && (packs?.length ?? 0) <= 1 && (
              <div className="account__row">
                <span>Class credits</span>
                <span style={{ color: "var(--orange)" }}>
                  {totalCredits} class{totalCredits === 1 ? "" : "es"} left
                  {nextExpiry &&
                    ` · expires ${new Date(nextExpiry).toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "long" })}`}
                  {packs?.[0] && onlyFor(packs[0])}
                </span>
              </div>
            )}
            {/* More than one active pack can have different expiry dates — a
                single merged "expires" line would misleadingly attach the
                soonest date to every credit, including ones from a pack
                bought much more recently. */}
            {totalCredits > 0 && (packs?.length ?? 0) > 1 && (
              <div className="account__row" style={{ alignItems: "start" }}>
                <span>Class credits</span>
                <span style={{ color: "var(--orange)" }}>
                  {packs!.map((p, i) => (
                    <span key={i} style={{ display: "block" }}>
                      {p.classes_remaining} class{p.classes_remaining === 1 ? "" : "es"} — expires{" "}
                      {new Date(p.expires_at).toLocaleDateString("en-GB", {
                        timeZone: "Europe/London",
                        day: "numeric",
                        month: "long",
                      })}
                      {onlyFor(p)}
                    </span>
                  ))}
                </span>
              </div>
            )}

            {!waiverDone && (
              <div className="note-card" style={{ marginTop: "1.6rem" }}>
                <h3>One quick step before you book</h3>
                <p>
                  Please complete a short health questionnaire and sign our waiver — just once.
                  After that you&apos;re free to book any class without filling it in again.
                </p>
                <p style={{ marginTop: "1.2rem" }}>
                  <Link href="/account/waiver" className="btn btn--primary">
                    Complete health &amp; waiver <span className="btn__x">→</span>
                  </Link>
                </p>
              </div>
            )}
          </div>
        )}

        <div style={{ display: "flex", gap: ".8rem", flexWrap: "wrap", marginTop: "2rem" }}>
          <Link href="/book" className="btn btn--primary">
            Book a class <span className="btn__x">→</span>
          </Link>
          <Link href="/account/bookings" className="btn btn--ghost">
            My bookings
          </Link>
          <LogoutButton />
        </div>

        <form action={deleteAccount} style={{ marginTop: "2.5rem" }}>
          <ConfirmButton
            className="admin-link-btn"
            confirmText={
              membership
                ? "Delete your account and all your data? This also cancels your membership straight away — no more payments, and any remaining credits are lost. This can't be undone."
                : "Delete your account and all your data (bookings, health form, class credits)? This can't be undone."
            }
          >
            Delete my account
          </ConfirmButton>
        </form>
      </div>
    </section>
  );
}
