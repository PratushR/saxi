"use client";

import { useState } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { localDay, longDay } from "@/lib/time";

/**
 * "Have an invite code?" (DEPLOY_PLAN §3.6): a friend's code or link, in onboarding and Settings → Invite, for the
 * first 7 days. Their 7 days land at once; the login token is renewed, since it carries their access. Not a <form>:
 * onboarding puts it inside its own.
 */
export function InviteCode() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const add = async () => {
    setBusy(true); setError("");
    const res = await fetch("/api/invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) }).catch(() => null);
    const json = await res?.json().catch(() => ({}));
    setBusy(false);
    if (!res?.ok) return setError(json?.error ?? "That didn't go through. Try again.");
    await createClient().auth.refreshSession().catch(() => {});
    setDone(json.until ? `Added. Saxi now runs until ${longDay(localDay(new Date(json.until)))}.` : "Added: 7 more days.");
  };

  if (done) return <p className="text-sm">{done}</p>;
  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} className="w-fit text-sm text-muted-foreground underline underline-offset-4">Have an invite code?</button>;
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <input autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code or link" aria-label="Invite code"
          autoCapitalize="none" autoCorrect="off" spellCheck={false}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (code.trim() && !busy) void add(); } }}
          className="h-11 min-w-0 flex-1 rounded-xl bg-muted px-3 text-base outline-none placeholder:text-muted-foreground" />
        <button type="button" onClick={() => void add()} disabled={busy || !code.trim()} className="inline-flex h-11 shrink-0 items-center gap-2 rounded-xl bg-primary px-4 font-medium text-primary-foreground disabled:opacity-60">
          {busy && <LoaderCircleIcon className="size-4 animate-spin" />}Add
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
