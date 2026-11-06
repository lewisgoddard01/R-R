"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { requestPasswordResetAction } from "@/app/login/actions";

type Stage = "checking" | "ready" | "broken" | "done";

export default function ResetPasswordPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // New-style links carry a one-time token that's only used when the form is
  // submitted, so email scanners opening the link can't use it up.
  const tokenHash = searchParams.get("token_hash");
  const supabase = createClient();
  const [stage, setStage] = useState<Stage>(tokenHash ? "ready" : "checking");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Older emails: the session is set from the link by the time we load (or
  // fails to be, e.g. when opened on a different device).
  useEffect(() => {
    if (tokenHash) return;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" || session) setStage("ready");
    });
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) setStage("ready");
    });
    const giveUp = setTimeout(() => setStage((s) => (s === "checking" ? "broken" : s)), 4000);
    return () => {
      subscription.unsubscribe();
      clearTimeout(giveUp);
    };
  }, [supabase, tokenHash]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);

    if (tokenHash) {
      const { error } = await supabase.auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
      if (error) {
        setStage("broken");
        setBusy(false);
        return;
      }
    }

    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      setMsg(
        error.code === "same_password"
          ? "That's the same as your old password — so it already works. Go ahead and log in with it."
          : error.message
      );
      setBusy(false);
      return;
    }
    setStage("done");
    setBusy(false);
    setTimeout(() => {
      router.push("/account");
      router.refresh();
    }, 1500);
  }

  async function sendNewLink(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await requestPasswordResetAction(email);
    setMsg(
      error ??
        `If there's an account for ${email}, a new link is on its way. Open it on any phone or computer — and check junk or spam if it isn't in your inbox.`
    );
    setBusy(false);
  }

  return (
    <section className="sec page-head">
      <div className="wrap" style={{ maxWidth: "460px" }}>
        <h1 className="display">Set a new password.</h1>

        {stage === "done" && <p className="lede intro">Password updated — taking you to your account…</p>}

        {stage === "checking" && <p className="lede intro">Just checking your link…</p>}

        {stage === "ready" && (
          <>
            <p className="lede intro">Choose a new password for your account.</p>
            <form className="auth" onSubmit={submit}>
              <div className="field">
                <label htmlFor="password">New password</label>
                <input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  style={{ background: "none", border: 0, color: "var(--orange)", padding: ".3rem 0", cursor: "pointer", fontSize: ".85rem" }}
                >
                  {showPassword ? "Hide password" : "Show password"}
                </button>
              </div>

              {msg && <p className="auth__msg">{msg}</p>}

              <button type="submit" className="btn btn--primary btn--full" disabled={busy}>
                {busy ? "Please wait…" : "Set new password"}
              </button>
            </form>
          </>
        )}

        {stage === "broken" && (
          <>
            <p className="lede intro">
              Sorry — that link has expired or has already been used. Enter your email and we&apos;ll send
              you a fresh one straight away.
            </p>
            <form className="auth" onSubmit={sendNewLink}>
              <div className="field">
                <label htmlFor="email">Email</label>
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              {msg && <p className="auth__msg">{msg}</p>}
              <button type="submit" className="btn btn--primary btn--full" disabled={busy}>
                {busy ? "Please wait…" : "Send me a new link"}
              </button>
            </form>
            <p className="auth__toggle">
              Remembered it? <Link href="/login">Log in</Link>
            </p>
          </>
        )}
      </div>
    </section>
  );
}
