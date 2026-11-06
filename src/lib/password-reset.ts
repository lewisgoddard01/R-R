import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email";

const SITE_URL = "https://reviveandreform.co.uk";

// The default Supabase reset link only works in the same browser that asked
// for it, and email link scanners can use it up before the customer clicks.
// This link carries a one-time token that is only spent when the customer
// submits a new password on /reset-password, so it works on any device.
export async function sendPasswordResetEmail(rawEmail: string): Promise<{ error?: string }> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return { error: "Please enter your email address." };

  const admin = createAdminClient();
  const { data, error } = await admin.auth.admin.generateLink({ type: "recovery", email });
  // No account for that email: say nothing, so this can't be used to check
  // who is a customer.
  if (error || !data.properties?.hashed_token) return {};

  const link = `${SITE_URL}/reset-password?token_hash=${encodeURIComponent(data.properties.hashed_token)}`;
  await sendEmail({
    to: email,
    subject: "Set a new password — Revive & Reform",
    html: `<p>Hi${data.user.user_metadata?.full_name ? ` ${String(data.user.user_metadata.full_name).split(" ")[0]}` : ""},</p><p>Tap the button below to choose a new password for your Revive &amp; Reform account. It works on any phone or computer.</p><p style="margin:24px 0;"><a href="${link}" style="background:#EA7B2B;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:600;font-family:Arial,Helvetica,sans-serif;">Set a new password</a></p><p>The link lasts for one hour. If you didn't ask for this, you can ignore this email — your password won't change.</p><p>— Revive &amp; Reform</p>`,
  });
  return {};
}
