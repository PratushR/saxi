"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { LEGAL } from "@/lib/legal";

const OS_NAME: Record<string, string> = { windows: "Windows", mac: "Mac", linux: "Linux" };

/** The watcher's own yes (DEPLOY_PLAN §3.3): which computer, what it sends, then "Link this computer". */
export function LinkForm({ code, device, os }: { code: string; device: string; os: string }) {
  const [state, setState] = useState<"ask" | "busy" | "done">("ask");
  const [error, setError] = useState("");

  const link = async () => {
    setState("busy"); setError("");
    const res = await fetch("/api/pc/link", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) }).catch(() => null);
    if (res?.ok) return setState("done");
    const json = await res?.json().catch(() => null);
    setError(json?.error ?? "That didn't go through. Try again.");
    setState("ask");
  };

  if (state === "done") {
    return (
      <>
        <h1 className="text-2xl font-semibold">Linked</h1>
        <p>Saxi Watcher on <b>{device}</b> is on, and starts with the computer. You can close this tab.</p>
        <p className="text-muted-foreground">Each stretch of work shows up in the Timer as a session once you take a break.</p>
        <Button onClick={() => location.assign("/time")} className="h-12 text-base">Open the Timer</Button>
      </>
    );
  }

  return (
    <>
      <h1 className="text-2xl font-semibold">Link this computer?</h1>
      <p><b>{device}</b> ({OS_NAME[os] ?? os}) wants to send Saxi what you work on, so your time tracks itself.</p>
      <ul className="flex list-disc flex-col gap-2 pl-5 text-[15px] leading-relaxed">
        <li>Every few seconds: which program is in front, and its window title.</li>
        {/* What the rules can and can't promise (desktop/saxi-watcher.py screen_words; two outside audits, 2026-11-28). */}
        {os !== "linux" && <li>About once a minute: a few words read off that window, on the computer itself. No picture, no numbers or email addresses, no line about a password or a card, and never from the chats, mail and banks on its list. These are plain rules: a secret with no label beside it reads as a word like any other.</li>}
        {/* What the watcher can tell apart on each system (desktop/saxi-watcher.py, measured 2026-11-28). */}
        <li>Never your keystrokes. {os === "windows"
          ? "Nothing from private browser windows."
          : `On ${OS_NAME[os] ?? "this system"}, only Firefox's private windows are skipped: pause Saxi before you open one in another browser.`}</li>
        <li>Saxi&apos;s AI reads this to name your sessions. It&apos;s kept for 90 days.</li>
        <li>Pause it or turn it off any time: Timer → Automatic tracking.</li>
      </ul>
      <p className="text-sm text-muted-foreground">
        Say yes only if you just installed Saxi Watcher on this computer yourself, and you may track your time on it
        (a work computer may not allow it). More in the <a href={LEGAL.privacy} target="_blank" rel="noreferrer" className="underline">Privacy Policy</a>.
      </p>
      <Button onClick={() => void link()} disabled={state === "busy"} className="h-12 text-base">
        {state === "busy" ? "One moment…" : "Link this computer"}
      </Button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </>
  );
}
