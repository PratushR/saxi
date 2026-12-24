"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { nextCookie, signedInPath } from "@/lib/after-sign-in";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { GuideVideo } from "@/components/guides";
import { InviteCode } from "@/components/invite-code";
import { isInstalled, storeHere, StoreButtons } from "@/components/store-buttons";
import { guide, installGuideFor, type GuideId } from "@/lib/guides";
import { LEGAL, TERMS_VERSION } from "@/lib/legal";
import { createClient } from "@/lib/supabase/client";

type InstallPrompt = Event & { prompt: () => Promise<void> };

const field = "h-12 w-full min-w-0 rounded-md border bg-transparent px-3 text-base outline-none";

function Box({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex items-start gap-3 py-1">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-primary" />
      <span>{children}</span>
    </label>
  );
}

const link = (href: string, text: string) => <a href={href} target="_blank" rel="noreferrer" className="underline">{text}</a>;

/**
 * The notice (DEPLOY_PLAN §3.3): what Saxi keeps, why, and the person's rights, readable on its own (India's DPDP
 * rules want that). No vendor names: AI and other providers can change; saxi.me/subprocessors lists them.
 */
function Notice() {
  const items: [string, ReactNode][] = [
    ["Saxi uses AI.", <>When you talk or write, an AI service reads your words to turn them into tasks, notes and answers. It isn&apos;t allowed to train on them. When Saxi talks back, that&apos;s an AI voice, not a person. What the AI writes can be wrong, so check what matters.</>],
    ["What Saxi keeps:", "your recordings and transcripts, notes, tasks, timer sessions, and anything you connect (a calendar, Trello, the PC watcher). From your sign-in: your email, and your name and photo if you use Google."],
    ["Why:", "only to run Saxi for you: to organise what you say, remind you, and keep your account and subscription working. Never sold, never used for ads."],
    ["It may include health details.", "People tell Saxi about focus, sleep, mood or ADHD. That is sensitive, so Saxi asks for your clear yes, in its own box, before its AI reads anything."],
    ["Where it lives:", "in Frankfurt, Germany, with a few trusted service providers."],
    ["Your rights:", "export everything from Settings any time; correct it; withdraw your consent in Settings → Privacy; delete your account; complain to your data protection authority (in India, the Data Protection Board)."],
    ["Recording others?", "Let them know first. In many places everyone in a conversation must agree before it's recorded."],
    ["Not medical advice,", "and not for emergencies. If you're in crisis, contact your local emergency number."],
  ];
  return (
    <ul className="flex flex-col gap-3 text-[15px] leading-relaxed">
      {items.map(([lead, rest]) => <li key={lead}><b>{lead}</b> {rest}</li>)}
      <li>The full {link(LEGAL.terms, "Terms")} and {link(LEGAL.privacy, "Privacy Policy")} have the details.</li>
    </ul>
  );
}

/** Once after the first sign-in (and again when the Terms change): agree, then a short setup. */
export default function WelcomePage() {
  const [step, setStep] = useState<"agree" | "you" | "ready">("agree");
  const [terms, setTerms] = useState(false);
  const [ai, setAi] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [tz, setTz] = useState("");                           // empty = the browser's zone (step 2 is never server-rendered)
  const [about, setAbout] = useState("");
  const [install, setInstall] = useState<InstallPrompt | null>(null);
  const [invited, setInvited] = useState(false);              // joined through a friend's link: no code to ask for
  // Read once in the browser; the last step that uses them is never server-rendered.
  const [device] = useState<GuideId | null>(() => (typeof navigator === "undefined" ? null : installGuideFor(navigator.userAgent, navigator.maxTouchPoints)));
  const [installed] = useState(isInstalled);
  const [store] = useState(storeHere);

  const zone = tz || (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return "UTC"; } })();
  const zones = useMemo(() => { try { return Intl.supportedValuesOf("timeZone"); } catch { return []; } }, []);

  useEffect(() => {
    void createClient().from("profiles").select("display_name").maybeSingle().then(({ data }) => setName(data?.display_name ?? ""));
    const keep = (e: Event) => { e.preventDefault(); setInstall(e as InstallPrompt); };
    addEventListener("beforeinstallprompt", keep);
    return () => removeEventListener("beforeinstallprompt", keep);
  }, []);

  const agree = async () => {
    setBusy(true); setError("");
    const res = await fetch("/api/consent", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: TERMS_VERSION, terms, ai, marketing }),
    }).catch(() => null);
    const json = await res?.json().catch(() => ({}));
    if (!res?.ok) { setBusy(false); setError(json?.error ?? "That didn't go through. Try again."); return; }
    await createClient().auth.refreshSession().catch(() => {});   // the token now says they agreed
    setBusy(false);
    setInvited(Boolean(json.invited));
    if (json.first) return setStep("you");
    // New Terms on the way to Plan: on to Plan. Someone still signed in came straight here, with its # in this address.
    const part = nextCookie(location.hash);
    if (part) document.cookie = part;
    location.replace(signedInPath(document.cookie));
  };

  const saveYou = async () => {
    setBusy(true); setError("");
    const supabase = createClient();
    const { data } = await supabase.auth.getUser();
    const [settings, profile] = await Promise.all([
      fetch("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ timezone: zone, about: about.trim() }) }),
      data.user ? supabase.from("profiles").update({ display_name: name.trim().slice(0, 80) }).eq("user_id", data.user.id) : null,
    ]).catch(() => [null, null] as const);
    if (!settings?.ok || profile?.error) { setBusy(false); setError("That didn't go through. Try again."); return; }
    await supabase.auth.refreshSession().catch(() => {});         // the token carries the zone
    document.cookie = `tz=${encodeURIComponent(zone)}; Max-Age=${400 * 86_400}; path=/; SameSite=Lax; Secure`;
    setBusy(false);
    setStep("ready");
  };

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 px-4 py-8">
      {step === "agree" && (
        <>
          <h1 className="text-2xl font-semibold">Before we start</h1>
          <Notice />
          <div className="flex flex-col gap-2 border-t pt-4">
            <Box checked={terms} onChange={setTerms}>
              I&apos;m 18 or older and I agree to the {link(LEGAL.terms, "Terms")}. I&apos;ve read the {link(LEGAL.privacy, "Privacy Policy")}.
            </Box>
            <Box checked={ai} onChange={setAi}>
              <b>Health details and AI.</b> I explicitly consent to Saxi&apos;s AI, run for Saxi by Google and Anthropic, processing what I record and write, including any health details I share (such as focus, sleep, mood, medication or ADHD), so it can transcribe and organise it for me. I can withdraw this any time in Settings → Privacy: capture keeps working, the AI work stops.
            </Box>
            <Box checked={marketing} onChange={setMarketing}>Send me occasional tips and offers by email. Unsubscribe any time. <span className="text-muted-foreground">(optional)</span></Box>
          </div>
          <Button onClick={() => void agree()} disabled={!terms || !ai || busy} className="h-12 text-base">
            {busy ? "One moment…" : "I agree"}
          </Button>
        </>
      )}

      {step === "you" && (
        <form onSubmit={(e) => { e.preventDefault(); void saveYou(); }} className="flex flex-col gap-4">
          <h1 className="text-2xl font-semibold">A little about you</h1>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm text-muted-foreground">What should Saxi call you?</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="given-name" className="h-12 text-base" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm text-muted-foreground">Time zone (your days end at 4 am in it)</span>
            <select value={zone} onChange={(e) => setTz(e.target.value)} className={field}>
              {!zones.includes(zone) && <option value={zone}>{zone}</option>}
              {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm text-muted-foreground">Anything Saxi should know? Your work, your projects, how you like to plan (optional)</span>
            <Textarea value={about} onChange={(e) => setAbout(e.target.value)} maxLength={1000} rows={4} className="text-base" />
          </label>
          {!invited && <InviteCode />}
          <Button type="submit" disabled={busy} className="h-12 text-base">{busy ? "One moment…" : "Continue"}</Button>
        </form>
      )}

      {step === "ready" && (
        <>
          <h1 className="text-2xl font-semibold">You&apos;re in</h1>
          {store ? (
            <StoreButtons store={store}>
              {install && <Button variant="outline" onClick={() => void install.prompt().then(() => setInstall(null))} className="mt-1">Install Saxi</Button>}
            </StoreButtons>
          ) : !installed && (
            <>
              <p>Saxi works best on your phone, opened from the home screen like an app.</p>
              {device && <GuideVideo id={device} />}
              {install
                ? <Button variant="outline" onClick={() => void install.prompt().then(() => setInstall(null))} className="h-12 text-base">Install Saxi</Button>
                : device && <p className="text-muted-foreground">{guide(device).line}{device === "install-laptop" && ` On your phone, open ${location.host} and add it to the home screen.`}</p>}
            </>
          )}
          <p>{installed ? "Try" : "Then try"} your first debrief: tap the mic and talk for a minute about your day. What you did, what slipped, what&apos;s next.</p>
          <Button variant={store ? "outline" : "default"} onClick={() => location.replace("/capture")} className="h-12 text-base">Record my first debrief</Button>
        </>
      )}

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </main>
  );
}
