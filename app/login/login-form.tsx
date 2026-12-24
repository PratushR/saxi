"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { nextCookie, signedInPath } from "@/lib/after-sign-in";
import { LEGAL } from "@/lib/legal";
import { cancelled, inApp } from "@/lib/native";
import { createClient } from "@/lib/supabase/client";
import { appSignIn } from "./in-app";
import { plain } from "./plain";
import { Turnstile } from "./turnstile";

// The app stores' reviewers' account (tools/review-account.ts). A reviewer can't receive a code and doesn't get past
// the bot check, so this one address gets no email, and the server checks its fixed code (app/api/review-signin).
// Empty: no such account.
const REVIEWER = process.env.NEXT_PUBLIC_REVIEW_EMAIL?.toLowerCase();

const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } };

/** Sent here from /settings#plan: the word waits in a cookie while they sign in (lib/after-sign-in.ts). */
const keepPart = () => { const c = nextCookie(location.hash); if (c) document.cookie = c; };

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-5" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

// Apple's logo (Simple Icons, CC0). Apple's rules: logo left of "Continue with Apple", black or white, as big as the others.
function AppleMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
      <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
    </svg>
  );
}

/** Sign up and sign in are one screen: Google, Apple, or a 6-digit code by email. */
export function LoginForm({ refused, invited, deleted }: { refused: string; invited: boolean; deleted: boolean }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"start" | "code">("start");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(refused);
  const [resetCaptcha, setResetCaptcha] = useState(0);
  const captchaRef = useRef("");
  const onToken = (t: string) => { captchaRef.current = t; };

  useEffect(keepPart, []);                                      // and again as they start: this page may have been open for hours
  useEffect(() => { if (refused) history.replaceState(null, "", "/login"); }, [refused]);   // a refusal from /auth/callback

  const oauth = async (provider: "google" | "apple") => {
    setBusy(true); setError(""); keepPart();
    if (inApp()) {                                              // the iPhone app: Apple's own sheets, not this page's redirect
      try { location.replace(await appSignIn(provider)); }
      catch (e) { setBusy(false); if (!cancelled(e)) setError(plain(e instanceof Error ? e.message : "")); }
      return;
    }
    const { error } = await createClient().auth.signInWithOAuth({
      provider,
      options: { redirectTo: `${location.origin}/auth/callback` },
    });
    if (error) { setBusy(false); setError(plain(error.message)); }
  };

  const sendCode = async () => {
    const address = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return setError("That email doesn't look right.");
    if (address === REVIEWER) { setError(""); setCode(""); setStep("code"); return; }
    setBusy(true); setError(""); keepPart();
    // A tap right after the page opens can beat Cloudflare's token: wait for it up to 5 s.
    for (let i = 0; i < 25 && !captchaRef.current && process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY; i++) await new Promise((r) => setTimeout(r, 200));
    const { error } = await createClient().auth.signInWithOtp({
      email: address,
      // emailRedirectTo: where the link in Supabase's own email lands (a copy with no mailer of its own gets a link, not a code).
      options: { shouldCreateUser: true, captchaToken: captchaRef.current || undefined, data: { timezone: zone() }, emailRedirectTo: `${location.origin}/auth/callback` },
    });
    setBusy(false);
    setResetCaptcha((n) => n + 1);                              // a token works once
    if (error) return setError(plain(error.message));
    setCode(""); setStep("code");
  };

  const verify = async (token: string) => {
    setBusy(true); setError("");
    const address = email.trim().toLowerCase();
    if (address === REVIEWER) {
      const res = await fetch("/api/review-signin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: token }) }).catch(() => null);
      if (!res?.ok) { setBusy(false); setError(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? plain("")); return; }
    } else {
      const { error } = await createClient().auth.verifyOtp({ email: address, token, type: "email" });
      if (error) { setBusy(false); setError(plain(error.message)); return; }
    }
    location.replace(signedInPath(document.cookie));            // the proxy shows Before we start to new people
  };

  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-4 py-10">
      <div>
        <h1 className="text-2xl font-semibold">Saxi</h1>
        <p className="text-muted-foreground">{deleted ? "Your account is deleted." : invited ? "A friend invited you: 21 days free." : "Witness the self."}</p>
      </div>

      {step === "start" && (
        <div className="flex flex-col gap-3">
          <Button type="button" variant="outline" onClick={() => void oauth("google")} disabled={busy} className="h-12 gap-3 text-base">
            <GoogleMark /> Continue with Google
          </Button>
          <Button type="button" variant="outline" onClick={() => void oauth("apple")} disabled={busy} className="h-12 gap-3 text-base">
            <AppleMark /> Continue with Apple
          </Button>
          <div className="flex items-center gap-3 text-sm text-muted-foreground">
            <span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" />
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void sendCode(); }} className="flex flex-col gap-3">
            <Input type="email" autoComplete="email" inputMode="email" placeholder="you@email.com" required
              value={email} onChange={(e) => setEmail(e.target.value)} className="h-12 text-base" />
            <Button type="submit" disabled={busy} className="h-12 text-base">{busy ? "One moment…" : "Continue with email"}</Button>
          </form>
        </div>
      )}

      {step === "code" && (
        <form onSubmit={(e) => { e.preventDefault(); if (code.length === 6) void verify(code); }} className="flex flex-col gap-3">
          <p>Enter the 6-digit code we sent to <b className="break-all">{email.trim().toLowerCase()}</b>.</p>
          <Input autoFocus autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} placeholder="123456"
            value={code} aria-label="6-digit code"
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, "").slice(0, 6);
              setCode(v);
              if (v.length === 6 && !busy) void verify(v);
            }}
            className="h-12 text-center font-mono text-xl tracking-[0.4em]" />
          <Button type="submit" disabled={busy || code.length !== 6} className="h-12 text-base">{busy ? "One moment…" : "Continue"}</Button>
          <div className="flex justify-between text-sm">
            <button type="button" className="text-muted-foreground underline-offset-4 hover:underline" onClick={() => { setStep("start"); setError(""); }}>Use another email</button>
            <button type="button" disabled={busy} className="text-muted-foreground underline-offset-4 hover:underline" onClick={() => void sendCode()}>Send a new code</button>
          </div>
        </form>
      )}

      <Turnstile onToken={onToken} reset={resetCaptcha} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      <p className="flex justify-center gap-4 text-xs text-muted-foreground">
        <a href={LEGAL.terms} className="hover:underline">Terms</a>
        <a href={LEGAL.privacy} className="hover:underline">Privacy</a>
      </p>
    </main>
  );
}
