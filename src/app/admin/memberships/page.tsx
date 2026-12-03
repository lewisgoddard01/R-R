import Link from "next/link";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  createPlanAction,
  updatePlanAction,
  setPlanActiveAction,
  deletePlanAction,
} from "@/app/admin/actions";
import { ConfirmButton } from "@/components/confirm-button";
import { MEMBERSHIP_COLUMNS, STATUS_LABEL, ukDate, type Membership } from "@/lib/memberships";

type Plan = {
  id: string;
  name: string;
  subtitle: string | null;
  price_pence: number;
  credits_per_month: number;
  min_months: number;
  allow_extras: boolean;
  sort_order: number;
  active: boolean;
};

// Module scope on purpose: inline server actions serialise any variable they
// close over, and a function can't be serialised.
function done(error: string | undefined, message: string): never {
  if (error) redirect(`/admin/memberships?error=${encodeURIComponent(error)}`);
  redirect(`/admin/memberships?saved=${encodeURIComponent(message)}`);
}

async function addPlan(formData: FormData) {
  "use server";
  const { error } = await createPlanAction(formData);
  done(error, "Plan added — it's now on the pricing page.");
}

async function savePlan(id: string, formData: FormData) {
  "use server";
  const { error } = await updatePlanAction(id, formData);
  done(error, "Saved. Existing members keep the terms they joined on.");
}

async function togglePlan(id: string, active: boolean) {
  "use server";
  const { error } = await setPlanActiveAction(id, active);
  done(error, active ? "Plan switched on." : "Plan hidden — no new sign-ups. Existing members carry on.");
}

async function removePlan(id: string) {
  "use server";
  const { error } = await deletePlanAction(id);
  done(error, "Plan deleted. Existing members carry on.");
}

const row: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: ".8rem", alignItems: "center" };
const inline: React.CSSProperties = { display: "flex", alignItems: "center", gap: ".4rem" };

function PlanFields({ plan }: { plan?: Plan }) {
  return (
    <div style={{ display: "grid", gap: ".9rem" }}>
      <div className="admin-form__grid">
        <label>
          Name
          <input name="name" required defaultValue={plan?.name} placeholder="e.g. 8 classes a month" />
        </label>
        <label>
          Position
          <input name="sort_order" type="number" step={1} defaultValue={plan?.sort_order ?? 0} />
        </label>
      </div>
      <label>
        Small print
        <input name="subtitle" defaultValue={plan?.subtitle ?? ""} placeholder="e.g. Best value for twice-a-week regulars" />
      </label>
      <div style={row}>
        <label style={inline}>
          £
          <input
            name="price"
            type="number"
            min={1}
            step={0.01}
            required
            defaultValue={plan ? plan.price_pence / 100 : ""}
            style={{ width: "6rem" }}
          />
          a month
        </label>
        <label style={inline}>
          for
          <input
            name="credits_per_month"
            type="number"
            min={1}
            max={60}
            required
            defaultValue={plan?.credits_per_month ?? ""}
            style={{ width: "4.5rem" }}
          />
          class credits
        </label>
        <label style={inline}>
          Minimum term
          <input name="min_months" type="number" min={0} max={24} defaultValue={plan?.min_months ?? 0} style={{ width: "4.5rem" }} />
          months (0 = none)
        </label>
        <label className="admin-check">
          <input name="allow_extras" type="checkbox" defaultChecked={plan?.allow_extras ?? true} /> Members can also buy
          bundles &amp; offers
        </label>
      </div>
    </div>
  );
}

export default async function AdminMemberships({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; saved?: string; show?: string }>;
}) {
  const { error: errorMsg, saved, show } = await searchParams;
  const admin = createAdminClient();
  const now = new Date().toISOString();

  const [{ data: planData }, { data: memberData }, { data: packData }] = await Promise.all([
    admin.from("membership_plans").select("*").order("sort_order").order("price_pence"),
    admin.from("memberships").select(MEMBERSHIP_COLUMNS).order("created_at", { ascending: false }),
    admin
      .from("class_packs")
      .select("membership_id, classes_remaining")
      .not("membership_id", "is", null)
      .gt("expires_at", now),
  ]);
  const plans = (planData ?? []) as Plan[];
  const allMembers = (memberData ?? []) as Membership[];
  const creditsLeft = new Map<string, number>();
  (packData ?? []).forEach((p) =>
    creditsLeft.set(p.membership_id as string, (creditsLeft.get(p.membership_id as string) ?? 0) + p.classes_remaining)
  );

  const ids = Array.from(new Set(allMembers.map((m) => m.user_id)));
  const { data: profiles } = ids.length
    ? await admin.from("profiles").select("id, full_name").in("id", ids)
    : { data: [] as { id: string; full_name: string | null }[] };
  const nameById = new Map((profiles ?? []).map((p) => [p.id, p.full_name]));

  const live = allMembers.filter((m) => m.status !== "cancelled");
  const paying = live.filter((m) => m.status === "active" || m.status === "cancelling" || m.status === "past_due");
  const failed = live.filter((m) => m.status === "past_due");
  const cancelling = live.filter((m) => m.status === "cancelling");
  const monthly = paying.reduce((sum, m) => sum + m.price_pence, 0);
  const members = show === "all" ? allMembers : live;
  const membersOnPlan = (id: string) => live.filter((m) => m.plan_id === id).length;

  return (
    <>
      {errorMsg && <p style={{ color: "var(--orange)", marginTop: "1.5rem" }}>Couldn&apos;t save: {errorMsg}</p>}
      {saved && !errorMsg && <p style={{ color: "var(--muted)", marginTop: "1.5rem" }}>✓ {saved}</p>}

      <div className="admin-stats">
        <div className="admin-stat">
          <span>{paying.length}</span>
          <p>Members</p>
        </div>
        <div className="admin-stat">
          <span>£{(monthly / 100).toFixed(0)}</span>
          <p>Monthly income</p>
        </div>
        <div className="admin-stat">
          <span>{failed.length}</span>
          <p>Payments failed</p>
        </div>
        <div className="admin-stat">
          <span>{cancelling.length}</span>
          <p>Cancelling</p>
        </div>
      </div>

      {failed.length > 0 && (
        <div className="admin-card" style={{ marginTop: "1.5rem", borderColor: "var(--orange)" }}>
          <h3>Needs attention</h3>
          <p style={{ color: "var(--muted)", fontSize: ".9rem", marginBottom: ".8rem" }}>
            These members&apos; payments failed. They&apos;ve been emailed a link to update their card, and Stripe retries
            automatically — a friendly reminder in class can help.
          </p>
          <div className="admin-table">
            {failed.map((m) => (
              <div className="admin-row" key={m.id}>
                <Link href={`/admin/customers/${m.user_id}`}>{nameById.get(m.user_id) || "Customer"}</Link>
                <span>{m.plan_name}</span>
                <span>£{(m.price_pence / 100).toFixed(2)}</span>
                <span style={{ color: "var(--orange)" }}>Payment failed</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="admin-card" style={{ marginTop: "1.5rem" }}>
        <h3>Members</h3>
        <p style={{ color: "var(--muted)", fontSize: ".9rem", marginBottom: ".8rem" }}>
          Click a name to see their bookings or cancel their membership.{" "}
          {show === "all" ? (
            <Link href="/admin/memberships" style={{ color: "var(--orange)" }}>
              Hide past members
            </Link>
          ) : (
            <Link href="/admin/memberships?show=all" style={{ color: "var(--orange)" }}>
              Show past members too
            </Link>
          )}
        </p>
        {members.length === 0 ? (
          <p className="admin-empty">No members yet.</p>
        ) : (
          <div className="admin-table">
            {members.map((m) => (
              <div className="admin-row" key={m.id} style={{ gridTemplateColumns: "1.3fr 1.2fr 1fr 1.4fr 1fr" }}>
                <Link href={`/admin/customers/${m.user_id}`}>{nameById.get(m.user_id) || "Customer"}</Link>
                <span>{m.plan_name}</span>
                <span className={m.status === "active" ? "admin-badge admin-badge--on" : "admin-badge"}>
                  {STATUS_LABEL[m.status]}
                </span>
                <span style={{ color: "var(--muted)", fontSize: ".9rem" }}>
                  {m.status === "cancelled"
                    ? `Ended ${ukDate(m.ended_at)}`
                    : m.status === "cancelling"
                      ? m.cancel_at
                        ? `Ends ${ukDate(m.cancel_at)}`
                        : "Ends after minimum term"
                      : m.current_period_end
                        ? `Renews ${ukDate(m.current_period_end)}`
                        : ""}
                </span>
                <span style={{ color: "var(--muted)", fontSize: ".9rem" }}>
                  {m.status === "cancelled" ? `Joined ${ukDate(m.started_at)}` : `${creditsLeft.get(m.id) ?? 0} credits left`}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="admin-card" style={{ marginTop: "1.5rem" }}>
        <h3>Membership plans</h3>
        <p style={{ color: "var(--muted)", fontSize: ".9rem", marginBottom: "1rem" }}>
          Members pay monthly from the day they join and get fresh credits each payment, which expire when that month
          ends. Changes here apply to new members only — existing members keep the price and terms they joined on.
        </p>
        {plans.length === 0 && <p className="admin-empty">No plans yet — add your first one below.</p>}
        <div style={{ display: "grid", gap: ".8rem" }}>
          {plans.map((p) => (
            <details
              key={p.id}
              style={{
                border: "1px solid var(--line, rgba(255,255,255,.15))",
                borderRadius: "10px",
                padding: ".8rem 1rem",
                opacity: p.active ? 1 : 0.7,
              }}
            >
              <summary style={{ cursor: "pointer", ...row }}>
                <strong>{p.name}</strong>
                <span>
                  £{(p.price_pence / 100).toFixed(2)}/mo · {p.credits_per_month} credits
                </span>
                <span style={{ color: "var(--muted)", fontSize: ".85rem" }}>
                  {p.min_months > 0 ? `${p.min_months}-month minimum` : "no minimum"}
                  {p.allow_extras ? "" : " · no extras"}
                </span>
                <span className={p.active ? "admin-badge admin-badge--on" : "admin-badge"}>
                  {p.active ? "Showing" : "Hidden"}
                </span>
                <span style={{ color: "var(--muted)", fontSize: ".85rem" }}>{membersOnPlan(p.id)} members</span>
              </summary>
              <form action={savePlan.bind(null, p.id)} className="admin-form" style={{ marginTop: "1rem" }}>
                <PlanFields plan={p} />
                <div style={row}>
                  <button type="submit" className="btn btn--primary">
                    Save changes
                  </button>
                  <button type="submit" className="btn btn--ghost" formAction={togglePlan.bind(null, p.id, !p.active)}>
                    {p.active ? "Hide" : "Switch on"}
                  </button>
                  <ConfirmButton
                    className="admin-link-btn"
                    confirmText={`Delete the "${p.name}" plan? Current members keep their membership; nobody new can join it.`}
                    formAction={removePlan.bind(null, p.id)}
                  >
                    Delete
                  </ConfirmButton>
                </div>
              </form>
            </details>
          ))}
        </div>

        <details style={{ marginTop: "1.2rem" }}>
          <summary style={{ cursor: "pointer" }}>
            <strong>+ Add a membership plan</strong>
          </summary>
          <form action={addPlan} className="admin-form" style={{ marginTop: "1rem" }}>
            <PlanFields />
            <button type="submit" className="btn btn--primary">
              Add plan
            </button>
          </form>
        </details>
      </div>
    </>
  );
}
