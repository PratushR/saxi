"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronLeftIcon, DownloadIcon, ExternalLinkIcon, LoaderCircleIcon } from "lucide-react";
import { useLoading } from "@/components/corner-mark";
import { InviteCode } from "@/components/invite-code";
import { storeHere } from "@/components/store-buttons";
import { buy, manage, restore, storePrices, type Outcome } from "@/lib/billing/app-store";
import { priceLabel, trialDaysLeft, type Access, type Plan as PlanName } from "@/lib/billing/plans";
import { signOut, unsent } from "@/lib/device";
import { LEGAL, SOURCE, SUPPORT_EMAIL } from "@/lib/legal";
import { cancelled, hasAppStore, inApp, inPlayApp, native } from "@/lib/native";
import { APP_STORE_URL } from "@/lib/stores";
import { createClient } from "@/lib/supabase/client";
import { ago, localDay, longDay, timeOfDay } from "@/lib/time";
import { cn } from "@/lib/utils";
import { appleCode } from "@/app/login/in-app";
import { Markdown } from "@/app/notes/markdown-view";
import { blocked, isOn, pushSupport, putAway, testSays, turnOff, turnOn, UNSUPPORTED, type Support } from "./push";

type Run = { job: string; ok: boolean; stats: Record<string, unknown> | null; error: string | null; started_at: string };
type Board = { id: string; name: string; done_lists: string[]; project_id: string | null };
type Data = {
  settings: {
    timezone: string;
    morning_brief_at: string | null; debrief_nudge_at: string | null; weekly_review_dow: number | null; weekly_review_at: string | null;
    auto_apply_high_confidence: boolean; audio_retention_days: number | null; stale_after_days: number;
    tracking_seen_at: string | null; tracking_device: string | null; disconnect_days: number[]; sort_day: number; brief: string | null; brief_at: string | null;
    breaks_on: boolean; break_after_min: number; break_min: number; about: string; order_on: boolean;
  };
  owner: boolean;
  devices: { id: string; device: string | null; created_at: string; last_sent_at: string | null }[];
  feeds: { provider: "calendar" | "trello"; fails: number; error: string | null; last_synced_at: string | null; meta: Record<string, unknown> }[];
  jobs: { job: string; last: Run | null; lastError: Run | null }[];
  tick_at: string | null;
  nudges: { kind: string; day: string; title: string; sent: number; sent_at: string }[];
  projects: { id: string; name: string }[];
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const JOB = { entries: "Recordings", activity: "PC activity", calendar: "Calendar", trello: "Trello", review: "Weekly review", nudges: "Reminders", billing: "Plan check", referrals: "Invite", emails: "Tips by email", cleanup: "Clean-up" } as Record<string, string>;
const field = "h-11 min-w-0 rounded-xl bg-muted px-3 text-base outline-none placeholder:text-muted-foreground";
const button = "inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl px-4 font-medium disabled:opacity-60";

async function call(url: string, method = "GET", body?: unknown) {
  const res = await fetch(url, { method, cache: "no-store", ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `The server answered ${res.status}`);
  return json;
}
const why = (e: unknown) => (e instanceof TypeError ? "No connection right now." : e instanceof Error ? e.message : "That didn't go through.");

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-4 border-b py-5 last:border-b-0">
      <h2 className="pb-2 text-[15px] font-semibold">{title}</h2>
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

function Toggle({ on, label, hint, disabled, onChange }: { on: boolean; label: ReactNode; hint?: ReactNode; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}
      className="flex min-h-12 items-center gap-3 text-left disabled:opacity-60">
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        {hint && <span className="block text-sm text-muted-foreground">{hint}</span>}
      </span>
      <span aria-hidden className={cn("relative h-6 w-10 shrink-0 rounded-full transition-colors", on ? "bg-primary" : "bg-input")}>
        <span className={cn("absolute top-0.5 size-5 rounded-full bg-background shadow transition-[left]", on ? "left-[18px]" : "left-0.5")} />
      </span>
    </button>
  );
}

/** A nudge's row: on or off, and its time (and day, for the review). */
function NudgeRow({ label, hint, at, fallback, onChange, children }: {
  label: string; hint: string; at: string | null; fallback: string; onChange: (at: string | null) => void; children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Toggle on={at !== null} label={label} hint={hint} onChange={(on) => onChange(on ? fallback : null)} />
      {at !== null && (
        <div className="flex gap-2">
          {children}
          <input type="time" aria-label={`${label} time`} value={at.slice(0, 5)} onChange={(e) => e.target.value && onChange(e.target.value)} className={cn(field, "w-40")} />
        </div>
      )}
    </div>
  );
}

function jobLine(r: Run): string {
  const s = r.stats ?? {};
  const n = (k: string) => (typeof s[k] === "number" ? (s[k] as number) : 0);
  const note = {
    entries: n("retried") ? `retried ${n("retried")}` : "",
    activity: n("filed") ? `filed ${n("filed")} sessions` : "",
    calendar: `${n("events")} events${n("meetings") ? `, ${n("meetings")} meetings logged` : ""}`,
    trello: n("receipts") ? `${n("receipts")} receipts` : "",
    review: "built",
    nudges: Array.isArray(s.nudges) && s.nudges.length ? `sent ${(s.nudges as { kind: string }[]).map((x) => x.kind).join(", ")}` : "",
    cleanup: n("recordings_deleted") ? `${n("recordings_deleted")} old recordings deleted` : "",
  }[r.job] ?? "";
  return [timeOfDay(r.started_at), note].filter(Boolean).join(" · ");
}

/** Time zone (days end at 04:00 in it) and signing out, which wipes this device's copies (lib/device.ts). */
function Account({ timezone, about, save }: { timezone: string; about: string; save: (p: Partial<Data["settings"]>) => Promise<void> }) {
  const zones = useMemo(() => {
    try { return Intl.supportedValuesOf("timeZone"); } catch { return [timezone]; }
  }, [timezone]);
  const [leaving, setLeaving] = useState<"idle" | "checking" | number>("idle");
  const [mine, setMine] = useState(about);

  const changeZone = async (tz: string) => {
    await save({ timezone: tz });
    await createClient().auth.refreshSession().catch(() => {});          // the login token carries the zone
    document.cookie = `tz=${encodeURIComponent(tz)}; Max-Age=${400 * 86_400}; path=/; SameSite=Lax; Secure`;
    location.reload();
  };
  const out = async (anyway = false) => {
    if (!anyway) {
      setLeaving("checking");
      const n = await unsent();
      if (n > 0) return setLeaving(n);
    }
    await signOut();
  };

  return (
    <Section id="account" title="Account">
      <label className="flex items-center gap-3">
        <span className="min-w-0 flex-1">Time zone</span>
        <select value={timezone} onChange={(e) => void changeZone(e.target.value)} className={cn(field, "w-56")}>
          {!zones.includes(timezone) && <option value={timezone}>{timezone}</option>}
          {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1.5">
        <span>About you</span>
        <textarea value={mine} maxLength={1000} rows={3} onChange={(e) => setMine(e.target.value)}
          onBlur={() => mine.trim() !== about && void save({ about: mine.trim() })}
          placeholder="Your work, your projects, how you like to plan. Every debrief reads it."
          className="min-w-0 rounded-xl bg-muted p-3 text-base outline-none placeholder:text-muted-foreground" />
      </label>
      {typeof leaving === "number" ? (
        <div className="flex flex-col gap-2 rounded-xl bg-muted p-3">
          <p className="text-sm">
            {leaving === 1 ? "1 recording or note hasn't" : `${leaving} recordings and notes haven't`} gone through yet.
            Signing out deletes {leaving === 1 ? "it" : "them"} from this device.
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void out(true)} className={cn(button, "bg-destructive text-white")}>Sign out anyway</button>
            <button type="button" onClick={() => setLeaving("idle")} className={cn(button, "bg-background")}>Wait</button>
          </div>
        </div>
      ) : (
        <button type="button" disabled={leaving === "checking"} onClick={() => void out()} className={cn(button, "w-fit bg-muted")}>
          {leaving === "checking" && <LoaderCircleIcon className="size-4 animate-spin" />}Sign out
        </button>
      )}
    </Section>
  );
}

/**
 * Privacy (DEPLOY_PLAN §3.3): the AI consent is withdrawn here as easily as it was given (GDPR Art. 7(3), DPDP).
 * Withdrawn, every AI call for this person stops (lib/usage.ts spend), and capture keeps saving.
 * Delete account: a button, not a footer link (a tester on a real iPhone missed the link, 2026-12-12; App Store
 * guideline 5.1.1(v) wants it easy to find). The word "delete", then everything goes at once (lib/account.ts) and this device is wiped.
 * A plan Apple bills can't be cancelled from here: the box says so and, in the iPhone app, opens Apple's sheet.
 * In the iPhone app an account that signs in with Apple is asked for one more Apple sign-in first; its one-time code
 * lets the server end Apple's link to the account (App Store guideline 5.1.1(v)).
 */
function Privacy() {
  const [c, setC] = useState<{ ai: boolean; marketing: boolean } | null>(null);
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState("");
  const [word, setWord] = useState<string | null>(null);      // null: not asked; else what they've typed to confirm
  const [deleting, setDeleting] = useState(false);
  const [applePlan, setApplePlan] = useState(false);          // a plan Apple bills is still renewing
  const [appleSignIn, setAppleSignIn] = useState(false);      // the iPhone app, an account that signs in with Apple
  const ask = () => {
    setWord("");
    void fetch("/api/billing", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
      .then((x: PlanState | null) => setApplePlan(x?.plan?.source === "apple" && x.plan.status === "active" && !x.plan.cancel_at_period_end)).catch(() => {});
    if (inApp()) void createClient().auth.getUser().then(({ data }) => setAppleSignIn(Boolean(data.user?.identities?.some((i) => i.provider === "apple")))).catch(() => {});
  };
  const remove = async () => {
    setDeleting(true); setMessage("");
    try {
      const apple_code = appleSignIn ? await appleCode() : null;
      await call("/api/account", "DELETE", { confirm: "delete", ...(apple_code && { apple_code }) });
      await signOut("/login?deleted");
    } catch (e) { if (!cancelled(e)) setMessage(why(e)); setDeleting(false); }
  };
  useEffect(() => {
    let current = true;
    call("/api/consent").then((x) => current && setC(x)).catch((e) => current && setMessage(why(e)));
    return () => { current = false; };
  }, []);
  const change = async (patch: { ai?: boolean; marketing?: boolean }) => {
    if (!c) return;
    const before = c;
    setC({ ...c, ...patch }); setAsking(false); setMessage("");
    try { await call("/api/consent", "PATCH", patch); } catch (e) { setC(before); setMessage(why(e)); }
  };
  const link = (href: string, text: string) => <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">{text}<ExternalLinkIcon className="size-3.5" /></a>;

  return (
    <Section id="privacy" title="Privacy">
      {c && (
        <>
          <Toggle on={c.ai} label="Health details and AI"
            hint={c.ai ? "Saxi's AI reads your recordings and notes, including health details, to organise them." : "Paused. You can still record, see and export everything."}
            onChange={(on) => (on ? void change({ ai: true }) : setAsking(true))} />
          {asking && (
            <div className="flex flex-col gap-2 rounded-xl bg-muted p-3">
              <p className="text-sm">Withdraw consent? Saxi&apos;s AI stops reading new recordings and notes. You can still record, see and export everything, and turn this back on any time.</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => void change({ ai: false })} className={cn(button, "bg-destructive text-white")}>Withdraw</button>
                <button type="button" onClick={() => setAsking(false)} className={cn(button, "bg-background")}>Keep it on</button>
              </div>
            </div>
          )}
          <Toggle on={c.marketing} label="Tips and offers by email" onChange={(on) => void change({ marketing: on })} />
        </>
      )}
      {word === null && <button type="button" onClick={ask} className={cn(button, "w-fit bg-muted")}>Delete account</button>}
      {word !== null && (
        <div className="flex flex-col gap-2 rounded-xl bg-muted p-3">
          <p className="text-sm">Delete your account? Everything goes, for good: recordings, notes, tasks and time. {!applePlan && "A plan is cancelled with it. "}To keep a copy, export first.</p>
          {applePlan && (
            <p className="text-sm">
              Your plan is billed by Apple and keeps renewing after the account is gone. Cancel it first
              {inApp() && hasAppStore()
                ? <>: <button type="button" onClick={() => void native("SaxiStore", "manage").catch(() => {})} className="underline underline-offset-4">Manage</button></>
                : ", on your iPhone: Settings → your name → Subscriptions."}
            </p>
          )}
          {appleSignIn && <p className="text-sm text-muted-foreground">Apple will ask you to sign in once more, so Saxi can end its link to your Apple account.</p>}
          <input value={word} onChange={(e) => setWord(e.target.value)} placeholder="Type delete" aria-label="Type the word delete to confirm"
            autoCapitalize="none" autoCorrect="off" autoComplete="off" className={cn(field, "bg-background")} />
          <div className="flex gap-2">
            <button type="button" disabled={deleting || word.trim().toLowerCase() !== "delete"} onClick={() => void remove()} className={cn(button, "bg-destructive text-white")}>
              {deleting && <LoaderCircleIcon className="size-4 animate-spin" />}Delete everything
            </button>
            <button type="button" disabled={deleting} onClick={() => setWord(null)} className={cn(button, "bg-background")}>Keep my account</button>
          </div>
        </div>
      )}
      {message && <p className="text-sm text-destructive">{message}</p>}
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {link(LEGAL.terms, "Terms")}{link(LEGAL.privacy, "Privacy Policy")}{link(LEGAL.notice, "Legal notice")}
        {SOURCE.url && link(SOURCE.url, SOURCE.version ? `Source code · ${SOURCE.version}` : "Source code")}
      </p>
    </Section>
  );
}

type PlanState = {
  trial_ends_at: string | null;
  inr: boolean;
  access: Access;
  account: string;
  plan: { source: "dodo" | "apple"; plan: PlanName; status: string; renews_at: string | null; ends_at: string; cancel_at_period_end: boolean } | null;
  withdraw_until: string | null;
};

/**
 * Plan (DEPLOY_PLAN §3.4a). Before paying: the trial's days, Monthly or Yearly, then the key facts in two lines (his
 * call, 2026-11-17: the longer box put people off) and an unticked "renews every month until I cancel" box right
 * above the button that opens Dodo's checkout. After paying: the plan and its next
 * date and Manage billing (Dodo's portal: card, invoices, cancel). There is no Cancel button here (his call,
 * 2026-11-16: cancelling lives in the portal); a cancel made there shows as "ends <day>" with Keep my plan. Under a
 * plan: "Contact support", an email to hello@saxi.me (his call, 2026-11-17); a withdrawal asked for that way is
 * carried out with tools/withdraw.ts. Plans billed in the EU, the EEA or the UK also get "Withdraw from contract
 * here" for their 14 days (`withdraw_until`): the law there asks for the button.
 * The section shows only when /api/billing answers: while billing is in test mode that is admins and the test account.
 * Inside the Android app from Google Play (lib/native.ts → inPlayApp) it sells nothing (his call, 2026-12-04): what
 * they have and one line naming saxi.me, no button and no link. Google lets an app without Play billing show a plan
 * bought elsewhere; it may not lead to another way of paying.
 * Inside the iPhone app (APPLE_PLAN A3, step 9) Apple sells the plan: the two plans at the prices Apple reports for
 * this person's App Store (never the web's), what they get, how long, that it renews, Terms and Privacy, then
 * Subscribe (Apple's own sheet) and Restore purchases. No tick box and no refund line there: Apple's sheet is the
 * agreement, and Apple decides its refunds. A plan Apple bills is changed in Apple's sheet (Manage); a web plan
 * shows there as it does in the Play app, with nothing that leads to paying on the web. Everywhere else a plan Apple
 * bills says where it is managed.
 */
function PlanSection() {
  const [s, setS] = useState<PlanState | null>(null);
  const [pick, setPick] = useState<PlanName | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);                // "Withdraw from contract here" → confirm
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState("");
  const [note, setNote] = useState("");                       // good news or a plain fact (the red line is `message`)
  const [prices, setPrices] = useState<Partial<Record<PlanName, string>> | null>(null);   // the iPhone app: Apple's prices; null until asked
  const [other, setOther] = useState(false);                  // the iPhone's subscription is another Saxi account's

  const load = useCallback(async () => {
    const res = await fetch("/api/billing", { cache: "no-store" });
    if (!res.ok) return null;
    const x = (await res.json()) as PlanState;
    setS(x);
    return x;
  }, []);

  // What a purchase or a restore came to. The login token carries access, so a new plan renews it.
  const landed = useCallback(async (how: Outcome) => {
    setOther(how === "other");
    if (how !== "plan") return;
    setPick(null);
    await load().catch(() => null);
    await createClient().auth.refreshSession().catch(() => {});
  }, [load]);

  useEffect(() => {
    if (!hasAppStore()) return;
    let current = true;
    storePrices().then((x) => current && setPrices(x)).catch(() => current && setPrices({}));
    return () => { current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    const back = new URLSearchParams(location.search).get("plan") === "back";
    void (async () => {
      let x = await load().catch(() => null);
      // The iPhone app, no plan on the account: a subscription the phone already holds (bought before a reinstall, or
      // its report never reached the server) becomes this account's plan without a tap. Quiet when there is none.
      if (current && x && !x.plan && hasAppStore()) void restore(false).then((how) => { if (current) void landed(how); }).catch(() => {});
      if (!back || !current || !x) return;
      // Back from Dodo's checkout or portal: the webhook decides, so wait for it (it lands within seconds), then
      // renew the login token, which carries access.
      history.replaceState(null, "", "/settings#plan");
      setConfirming(true);
      for (let i = 0; i < 15 && current && x && !x.plan; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        x = await load().catch(() => x);
      }
      if (!current) return;
      setConfirming(false);
      await createClient().auth.refreshSession().catch(() => {});
    })();
    // Paid in another window (an installed app opens Dodo's checkout outside itself): read again when this one is back in front.
    const seen = () => { if (document.visibilityState === "visible") void load().then((y) => y?.plan && createClient().auth.refreshSession()).catch(() => {}); };
    document.addEventListener("visibilitychange", seen);
    return () => { current = false; document.removeEventListener("visibilitychange", seen); };
  }, [load, landed]);

  if (!s) return null;
  const now = new Date();
  const day = (iso: string) => {
    const d = new Date(iso);
    return `${longDay(localDay(d))}${d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : ""}`;
  };
  const post = async (url: string, body: unknown = {}) => {
    setBusy(true); setMessage("");
    try {
      const r = await call(url, "POST", body);
      if (typeof r.url === "string") { location.href = r.url; return; }      // Dodo's checkout or portal
      await load();
      setAsking(false);
      if (url.endsWith("/withdraw")) setMessage(r.refunded === false && r.owed ? "Withdrawal received. Your refund will be sent within 14 days; we've emailed you the details." : "Withdrawal received. We've emailed you the date and time.");
    } catch (e) { setMessage(why(e)); }
    setBusy(false);
  };
  const spinner = busy && <LoaderCircleIcon className="size-4 animate-spin" />;
  const p = s.plan;
  const held = p && (p.status === "on_hold" || p.status === "past_due");
  const ending = p && (p.cancel_at_period_end || p.status === "cancelled");
  const choosing = !p || p.status === "cancelled";
  const days = trialDaysLeft(s.trial_ends_at, now);
  const period = pick === "yearly" ? "year" : "month";
  const play = inPlayApp();
  const app = inApp();                                        // the iPhone app
  const shut = play || app;                                   // inside a store's app nothing leads to paying on the web
  const apple = p?.source === "apple";
  const store = async (work: () => Promise<Outcome>) => {
    setBusy(true); setMessage(""); setNote("");
    try {
      const how = await work();
      await landed(how);
      if (how === "pending") setNote("Waiting for approval. Your plan starts by itself once the purchase is approved.");
      if (how === "none") setNote("No Saxi plan on this Apple account.");
    } catch (e) { if (!cancelled(e)) setMessage(why(e)); }
    setBusy(false);
  };
  // Apple's sheet, then what the server has heard: a cancel made there reaches it a few seconds later.
  const manageApple = async () => {
    await manage().catch(() => {});
    for (const wait of [0, 4000]) { await new Promise((r) => setTimeout(r, wait)); await load().catch(() => null); }
  };

  return (
    <Section id="plan" title="Plan">
      {confirming && <p className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircleIcon className="size-4 animate-spin" />Confirming your payment…</p>}
      {p && (
        <>
          <p>
            {p.plan === "yearly" ? "Yearly" : "Monthly"}
            <span className="text-muted-foreground"> · {ending ? `ends ${day(p.ends_at)}` : held ? "your payment didn't go through" : `renews ${day(p.renews_at ?? p.ends_at)}`}</span>
          </p>
          {held && apple && <p className="text-sm text-muted-foreground">Update how you pay in your Apple account and Saxi carries on.</p>}
          {held && !apple && !shut && <p className="text-sm text-muted-foreground">Update your card in Manage billing and Saxi carries on.</p>}
          {apple ? (
            app && hasAppStore()
              ? <button type="button" onClick={() => void manageApple()} className={cn(button, "w-fit bg-muted")}>Manage</button>
              : <p className="text-sm text-muted-foreground">Billed by Apple. To change or cancel it, on your iPhone: Settings → your name → Subscriptions.</p>
          ) : shut ? null : asking ? (
            <div className="flex flex-col gap-2 rounded-xl bg-muted p-3">
              <p className="text-sm">Withdraw from your plan? It ends now, and everything you paid for it is refunded to the way you paid. What you made stays yours.</p>
              <div className="flex gap-2">
                <button type="button" disabled={busy} onClick={() => void post("/api/billing/withdraw")} className={cn(button, "bg-destructive text-white")}>{spinner}Confirm withdrawal</button>
                <button type="button" onClick={() => setAsking(false)} className={cn(button, "bg-background")}>Keep it</button>
              </div>
            </div>
          ) : p.status !== "cancelled" && (
            <div className="flex flex-wrap gap-2">
              {p.cancel_at_period_end && <button type="button" disabled={busy} onClick={() => void post("/api/billing/cancel", { keep: true })} className={cn(button, "bg-primary text-primary-foreground")}>{spinner}Keep my plan</button>}
              <button type="button" disabled={busy} onClick={() => void post("/api/billing/portal")} className={cn(button, "bg-muted")}>{!p.cancel_at_period_end && spinner}Manage billing</button>
            </div>
          )}
          {!shut && !asking && s.withdraw_until && (
            <button type="button" disabled={busy} onClick={() => setAsking(true)} className="w-fit text-sm text-muted-foreground underline underline-offset-4">
              Withdraw from contract here
            </button>
          )}
          {shut && !apple && <p className="text-sm text-muted-foreground">{play ? "Plans are managed on saxi.me." : "This plan is managed on saxi.me."}</p>}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="w-fit text-sm text-muted-foreground underline underline-offset-4">Contact support</a>
        </>
      )}
      {choosing && !confirming && (
        <>
          {!p && s.trial_ends_at && (
            <p className="text-sm text-muted-foreground">
              {days > 0 ? `Trial · ${days} ${days === 1 ? "day" : "days"} left` : `Your trial ended on ${day(s.trial_ends_at)}. Everything you made is here; Saxi's AI waits for a plan.`}
            </p>
          )}
          {play && !p && <p className="text-sm text-muted-foreground">Plans are managed on saxi.me.</p>}
          {app && other && (
            <>
              <p className="text-sm text-muted-foreground">This iPhone&apos;s Apple account already pays for Saxi, on another Saxi account. Sign in to that one, or write to us.</p>
              <a href={`mailto:${SUPPORT_EMAIL}`} className="w-fit text-sm text-muted-foreground underline underline-offset-4">Contact support</a>
            </>
          )}
          {app && !other && prices && !prices.monthly && !prices.yearly && <p className="text-sm text-muted-foreground">Plans can&apos;t be shown right now. Try again in a minute.</p>}
          {!play && (!app || (!other && prices)) && <div className="grid grid-cols-2 gap-2">
            {(["monthly", "yearly"] as const).filter((x) => !app || prices?.[x]).map((x) => (
              <button key={x} type="button" aria-pressed={pick === x} onClick={() => { setPick(x); setAgreed(false); }}
                className={cn("rounded-xl border p-3 text-left", pick === x ? "border-primary bg-primary/5" : "border-transparent bg-muted")}>
                <span className="block font-medium">{x === "yearly" ? "Yearly" : "Monthly"}</span>
                <span className="block text-sm text-muted-foreground">{app ? prices?.[x] : priceLabel(x, s.inr)} a {x === "yearly" ? "year" : "month"}</span>
              </button>
            ))}
          </div>}
          {app && pick && prices?.[pick] && !other && (
            <div className="flex flex-col gap-2 rounded-xl bg-muted p-3 text-sm">
              <p className="font-medium">Saxi {pick === "yearly" ? "Yearly" : "Monthly"} · {prices[pick]} a {period}, from today</p>
              <p className="text-muted-foreground">
                Everything in Saxi. Renews every {period} until you cancel it in your Apple account.{" "}
                <a href={LEGAL.terms} target="_blank" rel="noreferrer" className="underline underline-offset-4">Terms</a>{" · "}
                <a href={LEGAL.privacy} target="_blank" rel="noreferrer" className="underline underline-offset-4">Privacy Policy</a>
              </p>
              <button type="button" disabled={busy} onClick={() => void store(() => buy(pick, s.account))} className={cn(button, "bg-primary text-primary-foreground")}>
                {spinner}Subscribe
              </button>
            </div>
          )}
          {app && hasAppStore() && !other && (
            <button type="button" disabled={busy} onClick={() => void store(() => restore(true))} className="w-fit text-sm text-muted-foreground underline underline-offset-4">
              Restore purchases
            </button>
          )}
          {!app && pick && (
            <div className="flex flex-col gap-2 rounded-xl bg-muted p-3 text-sm">
              <p className="font-medium">
                {days > 0 && `Free until ${day(new Date(now.getTime() + days * 86_400_000).toISOString())}, then `}
                {priceLabel(pick, s.inr)} a {period}, tax included{days > 0 ? "" : ", from today"}
              </p>
              <p className="text-muted-foreground">
                Cancel anytime.{" "}
                <a href={LEGAL.refund} target="_blank" rel="noreferrer" className="underline underline-offset-4">Full refund</a>{" "}
                within 14 days of your first payment.
              </p>
              {/* The box's words are the renewal terms a person agrees to (California's renewal law): keep them here. */}
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-primary" />
                <span>I agree it renews every {period} until I cancel.</span>
              </label>
              <button type="button" disabled={!agreed || busy} onClick={() => void post("/api/billing/checkout", { plan: pick })} className={cn(button, "bg-primary text-primary-foreground")}>
                {spinner}Continue to payment
              </button>
            </div>
          )}
        </>
      )}
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {message && <p className="text-sm text-destructive">{message}</p>}
    </Section>
  );
}

/**
 * Invite (DEPLOY_PLAN §3.6): their link (Share on a phone, Copy on a computer), what friends get and what they earn,
 * and once someone has joined, how many and the days earned. A friend's code can be added in the first 7 days.
 * Inside the Android app from Google Play it stays (his call, 2026-12-05), without the words about a friend's payment:
 * that app may not point to paying anywhere but Play. The reward itself is the same.
 * Inside the iPhone app the whole section is left out (APPLE_PLAN, after the outside review): Apple reads free days
 * for inviting people as a way to unlock paid features outside its purchase. Days earned on the web still count.
 */
function Invite() {
  const [s, setS] = useState<{ link: string; friends: number; days: number; can_add: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let current = true;
    call("/api/invite").then((x) => current && setS(x)).catch(() => {});
    return () => { current = false; };
  }, []);
  if (!s || inApp()) return null;
  const phone = typeof navigator !== "undefined" && "share" in navigator && matchMedia("(pointer: coarse)").matches;
  const share = async () => {
    if (phone) {
      await navigator.share({ title: "Saxi", text: "I use Saxi to keep track of my days. Here are 21 days free:", url: s.link }).catch(() => {});
      return;
    }
    await navigator.clipboard.writeText(s.link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {});
  };
  return (
    <Section id="invite" title="Invite">
      <p className="text-sm text-muted-foreground">Friends get 21 days free. You get 7 days when one starts{inPlayApp() ? "." : ", and 30 two weeks after their first payment."}</p>
      <div className="flex gap-2">
        <input readOnly value={s.link.replace(/^https:\/\//, "")} aria-label="Your invite link" onFocus={(e) => e.target.select()} className={cn(field, "flex-1")} />
        <button type="button" onClick={() => void share()} className={cn(button, "bg-primary text-primary-foreground")}>{phone ? "Share" : copied ? "Copied" : "Copy"}</button>
      </div>
      {s.friends > 0 && <p className="text-sm">{s.friends === 1 ? "1 friend" : `${s.friends} friends`} joined{s.days > 0 && ` · ${s.days} ${s.days === 1 ? "day" : "days"} earned`}</p>}
      {s.can_add && <InviteCode />}
    </Section>
  );
}

type Review = { words: string; name: string; status: "pending" | "approved" | "declined" };

/**
 * Reviews (DEPLOY_PLAN §3.9; lib/feedback.ts). For someone who shared a line for saxi.me: their words, where they
 * stand, and Remove. For the owner: the lines waiting for a Yes or No. Nobody else sees this section.
 */
function Reviews() {
  const [d, setD] = useState<{ mine: Review | null; pending: { user_id: string; words: string; name: string }[] } | null>(null);
  const [message, setMessage] = useState("");
  const load = useCallback(() => call("/api/testimonial").then(setD).catch(() => {}), []);
  useEffect(() => { void load(); }, [load]);
  if (!d || (!d.mine && !d.pending.length)) return null;
  const act = async (method: string, body?: unknown) => {
    setMessage("");
    try { await call("/api/testimonial", method, body); await load(); } catch (e) { setMessage(why(e)); }
  };
  const quote = (r: { words: string; name: string }) => <p>“{r.words}” <span className="text-muted-foreground">{r.name}</span></p>;
  return (
    <Section id="reviews" title={d.pending.length ? "Reviews to approve" : "Your review"}>
      {d.pending.map((r) => (
        <div key={r.user_id} className="flex flex-col gap-2 rounded-xl bg-muted p-3">
          {quote(r)}
          <div className="flex gap-2">
            <button type="button" onClick={() => void act("PATCH", { user_id: r.user_id, approve: true })} className={cn(button, "bg-primary text-primary-foreground")}>Yes</button>
            <button type="button" onClick={() => void act("PATCH", { user_id: r.user_id, approve: false })} className={cn(button, "bg-background")}>No</button>
          </div>
        </div>
      ))}
      {d.mine && (
        <>
          {quote(d.mine)}
          <p className="text-sm text-muted-foreground">{d.mine.status === "approved" ? "Approved for saxi.me." : d.mine.status === "pending" ? "Waiting to be read." : "Not shown on saxi.me."}</p>
          <button type="button" onClick={() => void act("DELETE")} className={cn(button, "w-fit bg-muted")}>Remove</button>
        </>
      )}
      {message && <p className="text-sm text-destructive">{message}</p>}
    </Section>
  );
}

/** Settings (BUILD_PLAN "How is it set up?"): reminders, the calendar, Trello, debriefs, export, and the System panel. */
export function SettingsScreen() {
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useLoading(d === null);

  useEffect(() => {
    let current = true;
    call("/api/settings").then((x) => current && setD(x)).catch((e) => current && setError(why(e)));
    return () => { current = false; };
  }, [version]);

  const save = async (patch: Partial<Data["settings"]>) => {
    if (!d) return;
    const before = d.settings;
    setD({ ...d, settings: { ...d.settings, ...patch } });
    try {
      await call("/api/settings", "PATCH", patch);
    } catch (e) {
      setD((x) => (x ? { ...x, settings: before } : x));
      setError(why(e));
    }
  };

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-3 pb-10">
      <Link href="/more" className="-ml-1.5 flex w-fit items-center gap-0.5 rounded-lg py-1 pr-2 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeftIcon className="size-4" />More
      </Link>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">Settings</h1>
      {error && <button type="button" role="alert" onClick={() => setError(null)} className="mt-3 rounded-lg bg-muted px-3 py-2 text-left text-sm">{error}</button>}
      {!d ? <p className="py-6 text-muted-foreground">Loading…</p> : (
        <>
          <PlanSection />
          <Invite />
          <Reviews />
          <Reminders d={d} save={save} onError={setError} onDevices={(devices) => setD((x) => x && { ...x, devices })} />
          {(d.owner || d.settings.order_on) && (
            <Section id="order" title="Weekly goal">
              <Toggle on={d.settings.order_on} label="One order comes first"
                hint="Your weekly goal leads Tasks, the evening question and the line at your computer."
                onChange={(on) => void save({ order_on: on })} />
            </Section>
          )}
          <Section id="breaks" title="Breaks">
            <Toggle on={d.settings.breaks_on} label="Mindful breaks"
              hint={d.settings.breaks_on ? "A soft bell during a long session: take a break with box breathing, snooze, or skip it." : "Off: no bell during sessions."}
              onChange={(on) => void save({ breaks_on: on })} />
            {d.settings.breaks_on && (
              <div className="flex gap-2">
                <select aria-label="Ring after" value={d.settings.break_after_min} onChange={(e) => void save({ break_after_min: Number(e.target.value) })} className={cn(field, "flex-1")}>
                  {[30, 45, 50, 60, 75, 90].map((n) => <option key={n} value={n}>After {n} min</option>)}
                </select>
                <select aria-label="Break length" value={d.settings.break_min} onChange={(e) => void save({ break_min: Number(e.target.value) })} className={cn(field, "flex-1")}>
                  {[5, 10, 15, 20].map((n) => <option key={n} value={n}>{n} min break</option>)}
                </select>
              </div>
            )}
          </Section>
          <Section id="disconnect" title="Disconnect days">
            <p className="text-sm text-muted-foreground">Days off the grid, like a Sunday detox: no morning or evening reminder, and they don&apos;t count against sync.</p>
            <div className="flex gap-1.5" role="group" aria-label="Disconnect days">
              {[1, 2, 3, 4, 5, 6, 0].map((i) => {
                const on = d.settings.disconnect_days.includes(i);
                return (
                  <button key={i} type="button" aria-pressed={on} aria-label={DAYS[i]}
                    onClick={() => void save({ disconnect_days: on ? d.settings.disconnect_days.filter((x) => x !== i) : [...d.settings.disconnect_days, i] })}
                    className={cn("h-10 flex-1 rounded-xl text-sm font-medium", on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                    {DAYS[i].slice(0, 2)}
                  </button>
                );
              })}
            </div>
          </Section>
          <Section id="sort-day" title="Sort day">
            <p className="text-sm text-muted-foreground">The day the librarian&apos;s questions glow in Notes: merges, archives and renames it won&apos;t do without your yes.</p>
            <div className="flex gap-1.5" role="radiogroup" aria-label="Sort day">
              {[1, 2, 3, 4, 5, 6, 0].map((i) => {
                const on = d.settings.sort_day === i;
                return (
                  <button key={i} type="button" role="radio" aria-checked={on} aria-label={DAYS[i]} onClick={() => void save({ sort_day: i })}
                    className={cn("h-10 flex-1 rounded-xl text-sm font-medium", on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                    {DAYS[i].slice(0, 2)}
                  </button>
                );
              })}
            </div>
          </Section>
          <Calendar feed={d.feeds.find((f) => f.provider === "calendar")} onChange={reload} />
          <Trello feed={d.feeds.find((f) => f.provider === "trello")} projects={d.projects} onChange={reload} />

          <Section id="debriefs" title="Debriefs">
            <Toggle on={d.settings.auto_apply_high_confidence} label="Apply when every card is sure"
              hint={d.settings.auto_apply_high_confidence ? "A debrief whose cards are all sure applies by itself; the rest wait for you." : "Off: you look over every debrief before it lands."}
              onChange={(on) => void save({ auto_apply_high_confidence: on })} />
            <label className="flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block">Keep recordings</span>
                <span className="block text-sm text-muted-foreground">Transcripts always stay.</span>
              </span>
              <select value={d.settings.audio_retention_days ?? ""} onChange={(e) => void save({ audio_retention_days: e.target.value ? Number(e.target.value) : null })}
                className={cn(field, "w-36")}>
                <option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option><option value="365">A year</option><option value="">Always</option>
              </select>
            </label>
            <label className="flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block">A project goes quiet after</span>
                <span className="block text-sm text-muted-foreground">Its bar on Projects turns grey.</span>
              </span>
              <select value={d.settings.stale_after_days} onChange={(e) => void save({ stale_after_days: Number(e.target.value) })} className={cn(field, "w-36")}>
                {[5, 7, 10, 14, 30].map((n) => <option key={n} value={n}>{n} days</option>)}
              </select>
            </label>
          </Section>

          <Section id="brief" title="Saxi's brief">
            <p className="text-sm text-muted-foreground">What Saxi knows about you, rewritten each night from your debriefs, time and notes. Every debrief reads it first.</p>
            {d.settings.brief ? (
              <details className="rounded-xl bg-muted px-3 py-2">
                <summary className="cursor-pointer text-sm">Read it{d.settings.brief_at && <span className="text-muted-foreground"> · written {ago(d.settings.brief_at, new Date())}</span>}</summary>
                <Markdown text={d.settings.brief} className="md-compact mt-2 text-sm" />
              </details>
            ) : <p className="text-sm text-muted-foreground">Not written yet: the first one comes with tonight&apos;s run.</p>}
          </Section>

          <Section id="export" title="Export">
            <a href="/api/export?format=md" download className="flex items-center gap-3 py-1.5 hover:text-brand"><DownloadIcon className="size-5 text-muted-foreground" />The ledger as a document (.md)</a>
            <a href="/api/export?format=json" download className="flex items-center gap-3 py-1.5 hover:text-brand"><DownloadIcon className="size-5 text-muted-foreground" />Everything as data (.json)</a>
          </Section>

          <System d={d} />
          <Account timezone={d.settings.timezone} about={d.settings.about} save={save} />
          <Privacy />
        </>
      )}
    </main>
  );
}

function Reminders({ d, save, onError, onDevices }: {
  d: Data; save: (p: Partial<Data["settings"]>) => Promise<void>; onError: (e: string | null) => void; onDevices: (devices: Data["devices"]) => void;
}) {
  const [support, setSupport] = useState<Support | null>(null);
  const [here, setHere] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState<string | null>(null);
  useEffect(() => {
    void Promise.resolve().then(async () => {
      const s = pushSupport();
      setSupport(s);
      setHere(s === "ok" ? await isOn(d.devices) : false);
    });
  }, [d.devices]);

  /** Who has reminders on, asked again: this switch, the count and System go by the server's list. */
  const check = async () => {
    const { devices }: Data = await call("/api/settings").catch(() => d);
    onDevices(devices);
    return isOn(devices);
  };

  const flip = async (on: boolean) => {
    setBusy(true);
    onError(null);
    setTested(null);
    try {
      if (on) {
        const problem = await turnOn(() => {
          onError(null);
          putAway(d.nudges[0]);                               // Witness's stored copy may be a minute old and still ask
          setHere(true);
          void check();
        });
        if (problem) onError(problem);
      } else {
        await turnOff();
        putAway(d.nudges[0]);                                 // their choice: Witness doesn't ask about it
        setHere(false);
        void check();
      }
    } catch (e) {
      onError(why(e));
    } finally {
      setSupport(pushSupport());
      setBusy(false);
    }
  };

  const s = d.settings;
  return (
    <Section id="reminders" title="Reminders">
      {support === "unsupported" && storeHere() === "ios" ? (   // no switch: an iPhone's browser has no reminders, the app has
        <p className="text-sm text-muted-foreground">This browser can&apos;t show reminders. <a href={APP_STORE_URL} className="font-medium text-brand underline">The iPhone app</a> can.</p>
      ) : (
      <Toggle on={Boolean(here)} disabled={busy || support !== "ok" || here === null} onChange={(on) => void flip(on)}
        label={<span className="flex items-center gap-2">On this device{busy && <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" />}</span>}
        hint={support === "unsupported" ? UNSUPPORTED
          : support === "blocked" ? blocked()
            : here ? `Two a day at most, plus the Sunday review.${d.devices.length > 1 ? ` Also on ${d.devices.length - 1} other device${d.devices.length > 2 ? "s" : ""}.` : ""}`
              : "Two a day at most, plus the Sunday review."} />
      )}
      <NudgeRow label="Morning brief" hint={s.order_on ? "" : "Only on days with picks, meetings or promises."} at={s.morning_brief_at} fallback="08:30" onChange={(at) => void save({ morning_brief_at: at })} />
      <NudgeRow label="Evening debrief" hint="Only on days you haven't talked yet." at={s.debrief_nudge_at} fallback="21:30" onChange={(at) => void save({ debrief_nudge_at: at })} />
      <NudgeRow label="Weekly review" hint="The review is ready then, every week." at={s.weekly_review_at} fallback="18:00" onChange={(at) => void save({ weekly_review_at: at })}>
        <select aria-label="Review day" value={s.weekly_review_dow ?? 0} onChange={(e) => void save({ weekly_review_dow: Number(e.target.value) })} className={cn(field, "flex-1")}>
          {DAYS.map((day, i) => <option key={day} value={i}>{day}</option>)}
        </select>
      </NudgeRow>
      {(here || tested) && (
        <div className="flex items-center gap-3">
          <button type="button" className={cn(button, "bg-muted")} onClick={async () => {
            setTested(null);
            const problem = await call("/api/push/test", "POST").then(() => null, why);
            setTested(testSays(await check(), problem));
          }}>Send a test</button>
          {tested && <span role="status" className="text-sm text-muted-foreground">{tested}</span>}
        </div>
      )}
    </Section>
  );
}

function Calendar({ feed, onChange }: { feed: Data["feeds"][number] | undefined; onChange: () => void }) {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const connect = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await call("/api/settings/calendar", "POST", { address });
      setAddress("");
      setMessage(`Connected: ${r.events} events in the next 30 days.`);
      onChange();
    } catch (e) {
      setMessage(why(e));
    } finally {
      setBusy(false);
    }
  };
  if (feed) {
    const m = feed.meta as { name?: string; events?: number };
    return (
      <Section id="calendar" title="Calendar">
        <p>
          {m.name ?? "Your calendar"}
          <span className="block text-sm text-muted-foreground">
            {feed.fails ? `Hasn't synced since ${feed.last_synced_at ? timeOfDay(feed.last_synced_at) : "it was connected"}: ${feed.error}` : `${m.events ?? 0} events ahead · synced ${feed.last_synced_at ? timeOfDay(feed.last_synced_at) : "—"} · every 15 minutes`}
          </span>
        </p>
        {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
        <button type="button" disabled={busy} className={cn(button, "w-fit bg-muted")} onClick={async () => {
          if (!confirm("Disconnect your calendar? Meetings already on your timeline stay there.")) return;
          setBusy(true);
          try { await call("/api/settings/calendar", "DELETE"); onChange(); } catch (e) { setMessage(why(e)); } finally { setBusy(false); }
        }}>Disconnect</button>
      </Section>
    );
  }
  return (
    <Section id="calendar" title="Calendar">
      <p className="text-sm text-muted-foreground">
        Meetings show on Today and Upcoming, and land on your timeline once they&apos;re over. In Google Calendar on a computer:
        Settings → your calendar → Integrate calendar → copy the <b className="font-medium text-foreground">Secret address in iCal format</b>.
      </p>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://calendar.google.com/…/basic.ics" aria-label="Secret address in iCal format"
          className={cn(field, "flex-1")} inputMode="url" autoComplete="off" />
        <button type="submit" disabled={busy || address.trim().length < 10} className={cn(button, "bg-primary text-primary-foreground")}>
          {busy && <LoaderCircleIcon className="size-4 animate-spin" />}Connect
        </button>
      </form>
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
      <p className="text-sm text-muted-foreground">Saxi only reads it, and keeps the address encrypted.</p>
    </Section>
  );
}

function Trello({ feed, projects, onChange }: { feed: Data["feeds"][number] | undefined; projects: Data["projects"]; onChange: () => void }) {
  const [key, setKey] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [all, setAll] = useState<{ id: string; name: string; lists: { id: string; name: string }[] }[] | null>(null);
  const meta = feed?.meta as { member?: { username: string; name: string } | null; boards?: Board[] } | undefined;
  const [picked, setPicked] = useState<Board[]>(meta?.boards ?? []);
  const [seen, setSeen] = useState(meta?.boards);
  if (meta?.boards !== seen) { setSeen(meta?.boards); setPicked(meta?.boards ?? []); }

  useEffect(() => {
    if (!feed) return;
    let current = true;
    call("/api/settings/trello").then((r) => current && setAll(r.boards)).catch((e) => current && setMessage(why(e)));
    return () => { current = false; };
  }, [feed]);

  const store = async (next: Board[]) => {
    setPicked(next);
    try { await call("/api/settings/trello", "PATCH", { boards: next }); } catch (e) { setMessage(why(e)); }
  };

  if (!feed) {
    const keyOk = /^[0-9a-f]{32}$/i.test(key.trim());
    const authorize = `https://trello.com/1/authorize?expiration=never&scope=read&response_type=token&name=Saxi&key=${key.trim()}`;
    return (
      <Section id="trello" title="Trello">
        <p className="text-sm text-muted-foreground">Cards you move into a done list become receipts on your timeline. Saxi only reads.</p>
        <ol className="flex flex-col gap-3 text-sm">
          <li className="flex flex-col gap-2">
            <span>1. Make an API key at <a href="https://trello.com/power-ups/admin" target="_blank" rel="noreferrer" className="font-medium text-brand underline">trello.com/power-ups/admin</a> (New → API key), and paste it here.</span>
            <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="API key" aria-label="Trello API key" autoComplete="off" className={field} />
          </li>
          <li className={cn("flex flex-col gap-2", !keyOk && "opacity-50")}>
            <span>2. {keyOk
              ? <a href={authorize} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand underline">Allow Saxi to read your boards<ExternalLinkIcon className="size-3.5" /></a>
              : "Allow Saxi to read your boards"}, then paste the token Trello shows.</span>
            <input value={token} onChange={(e) => setToken(e.target.value)} disabled={!keyOk} placeholder="Token" aria-label="Trello token" autoComplete="off" className={field} />
          </li>
        </ol>
        <button type="button" disabled={busy || !keyOk || token.trim().length < 32} className={cn(button, "w-fit bg-primary text-primary-foreground")} onClick={async () => {
          setBusy(true);
          setMessage(null);
          try { await call("/api/settings/trello", "POST", { key: key.trim(), token: token.trim() }); setKey(""); setToken(""); onChange(); } catch (e) { setMessage(why(e)); } finally { setBusy(false); }
        }}>{busy && <LoaderCircleIcon className="size-4 animate-spin" />}Connect</button>
        {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
      </Section>
    );
  }

  const status = feed.fails ? `Hasn't synced since ${feed.last_synced_at ? timeOfDay(feed.last_synced_at) : "it was connected"}: ${feed.error}` : feed.last_synced_at ? `Checked ${timeOfDay(feed.last_synced_at)}` : "";
  return (
    <Section id="trello" title="Trello">
      <p>
        @{meta?.member?.username}
        {status && <span className="block text-sm text-muted-foreground">{status}</span>}
      </p>
      {!all ? <p className="text-sm text-muted-foreground">Loading your boards…</p> : all.map((b) => {
        const on = picked.find((p) => p.id === b.id);
        return (
          <div key={b.id} className="flex flex-col gap-2">
            <Toggle on={Boolean(on)} label={b.name} hint={on ? (on.done_lists.length ? `${on.done_lists.length === 1 ? "1 list counts" : `${on.done_lists.length} lists count`} as done` : "Pick the lists that count as done") : undefined}
              onChange={(v) => void store(v ? [...picked, { id: b.id, name: b.name, done_lists: [], project_id: null }] : picked.filter((p) => p.id !== b.id))} />
            {on && (
              <div className="flex flex-col gap-2 pl-1">
                <div className="flex flex-wrap gap-1.5">
                  {b.lists.map((l) => {
                    const done = on.done_lists.includes(l.id);
                    return (
                      <button key={l.id} type="button" aria-pressed={done}
                        onClick={() => void store(picked.map((p) => (p.id === b.id ? { ...p, done_lists: done ? p.done_lists.filter((x) => x !== l.id) : [...p.done_lists, l.id] } : p)))}
                        className={cn("rounded-full px-3 py-1.5 text-sm", done ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                        {l.name}
                      </button>
                    );
                  })}
                </div>
                <select aria-label={`Project for ${b.name}`} value={on.project_id ?? ""} className={field}
                  onChange={(e) => void store(picked.map((p) => (p.id === b.id ? { ...p, project_id: e.target.value || null } : p)))}>
                  <option value="">Receipts go to no project</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>Receipts go to {p.name}</option>)}
                </select>
              </div>
            )}
          </div>
        );
      })}
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
      <button type="button" disabled={busy} className={cn(button, "w-fit bg-muted")} onClick={async () => {
        if (!confirm("Disconnect Trello? Receipts already on your timeline stay there.")) return;
        setBusy(true);
        try { await call("/api/settings/trello", "DELETE"); onChange(); } catch (e) { setMessage(why(e)); } finally { setBusy(false); }
      }}>Disconnect</button>
    </Section>
  );
}

/** The System panel (BUILD_PLAN): what the 15-minute tick did last, per job, and anything that didn't go through. */
function System({ d }: { d: Data }) {
  const [now] = useState(() => new Date());
  const latest = d.tick_at;
  return (
    <Section id="system" title="System">
      <p className="text-sm text-muted-foreground">
        {latest ? `The tick last ran ${ago(latest, now)}, every 15 minutes.` : "The tick hasn't run yet; it runs every 15 minutes."}
      </p>
      <ul className="flex flex-col gap-2 text-sm">
        {d.jobs.filter((j) => j.last).map((j) => (
          <li key={j.job} className="flex flex-col">
            <span className="flex gap-2">
              <span className="w-28 shrink-0">{JOB[j.job] ?? j.job}</span>
              <span className={cn("min-w-0 flex-1", j.last!.ok ? "text-muted-foreground" : "text-foreground")}>
                {j.last!.ok ? jobLine(j.last!) : `didn't go through at ${timeOfDay(j.last!.started_at)}`}
              </span>
            </span>
            {j.lastError && <span className="pl-30 text-xs break-words text-muted-foreground">Last problem, {ago(j.lastError.started_at, now)}: {j.lastError.error}</span>}
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">
        PC watcher: {d.settings.tracking_seen_at ? `checked in ${ago(d.settings.tracking_seen_at, now)}${d.settings.tracking_device ? ` from ${d.settings.tracking_device}` : ""}` : "not on a computer yet"}.
      </p>
      {d.devices.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Reminders go to {d.devices.map((x) => x.device ?? "a device").join(", ")}.
          {d.nudges[0] && ` Last: “${d.nudges[0].title}”, ${ago(d.nudges[0].sent_at, now)}.`}
        </p>
      )}
    </Section>
  );
}
