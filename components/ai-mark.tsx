"use client";

import { useState } from "react";
import { FlagIcon } from "lucide-react";

/**
 * The "AI" label beside what Saxi's AI wrote or said (EU AI Act Art. 50), and a flag that reports those words to the
 * team without leaving the app (Google Play's rule for apps with AI answers; app/api/report keeps them as shown).
 * Two taps, so a slip of the thumb reports nothing.
 */
export function AiMark({ place, shown, entryId }: { place: "answer" | "question"; shown: string; entryId?: string }) {
  const [state, setState] = useState<"idle" | "asking" | "sending" | "sent" | "problem">("idle");
  const send = async () => {
    setState("sending");
    const res = await fetch("/api/report", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ place, shown: shown.slice(0, 8000), entry_id: entryId }),
    }).catch(() => null);
    setState(res?.ok ? "sent" : "problem");
  };
  return (
    <>
      <span title="Written and spoken by AI" className="ml-1.5 rounded border px-1 text-[10px] font-semibold tracking-wide">AI</span>
      {state === "idle" ? (
        <button type="button" onClick={() => setState("asking")} aria-label="Report this" className="-my-2 inline-grid size-7 place-items-center align-middle text-muted-foreground/60">
          <FlagIcon className="size-3" />
        </button>
      ) : (
        <span role="status" className="ml-2 font-normal">
          {state === "sent" ? "Reported. Thank you." : state === "problem" ? "That didn't go through." : (
            <>Wrong or offensive? <button type="button" disabled={state === "sending"} onClick={() => void send()} className="underline underline-offset-2">Report it</button></>
          )}
        </span>
      )}
    </>
  );
}
