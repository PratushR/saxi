"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ArchiveIcon, KeyboardIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { listPending, putPending, type Pending } from "@/lib/capture/store";
import { flushPending } from "@/lib/capture/upload";
import { cn } from "@/lib/utils";
import { hud } from "../hud";
import { Recorder } from "./recorder";
import "../animus.css";
import "./witness.css";

type Waiting = { id: string; label: string; archivable: boolean };

export function CaptureScreen({ kind, catchUpHint, waiting }: {
  kind: Pending["kind"];
  catchUpHint: string | null;
  waiting: Waiting[];
}) {
  const router = useRouter();
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [onPhone, setOnPhone] = useState(0);

  const refreshCount = useCallback(() => listPending().then((p) => setOnPhone(p.length)), []);
  useEffect(() => {
    refreshCount();
    window.addEventListener("online", refreshCount);
    return () => window.removeEventListener("online", refreshCount);
  }, [refreshCount]);

  // After a capture is saved locally: upload now if we can, then open its review screen.
  const afterSave = async (id: string) => {
    const sent = await flushPending();
    await refreshCount();
    if (sent.includes(id)) router.push(`/entries/${id}`);
  };

  const saveText = async () => {
    if (!text.trim()) return;
    const id = crypto.randomUUID();
    await putPending({ id, kind, source: "text", state: "ready", createdAt: Date.now(), text: text.trim() });
    setText("");
    setTyping(false);
    await afterSave(id);
  };

  return (
    <main className={cn(hud.variable, "wt mx-auto flex w-full max-w-md flex-1 flex-col gap-6 px-4 pt-6 pb-8")}>
      <h1 className="sr-only">Witness</h1>

      {onPhone > 0 && (
        <p className="rounded-lg border px-3 py-2 text-sm">
          Saved on your phone: {onPhone}. It uploads by itself when you&apos;re back online.
        </p>
      )}

      {typing ? (
        <div className="flex flex-col gap-3">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} autoFocus
            placeholder="What got done, what got stuck, what's next…" className="text-base" />
          <div className="flex gap-2">
            <Button className="h-12 flex-1 text-base" onClick={saveText}>Save</Button>
            <Button variant="outline" className="h-12 text-base" onClick={() => setTyping(false)}>Back to the mic</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center pb-6">
          <Recorder kind={kind} onSaved={afterSave}>
            {catchUpHint && <p className="max-w-72 text-sm text-muted-foreground">{catchUpHint}</p>}
            <button type="button" onClick={() => setTyping(true)}
              className="mt-4 flex items-center gap-2 rounded-full border px-4 py-2 text-sm text-muted-foreground hover:text-foreground">
              <KeyboardIcon className="size-4" />Type instead
            </button>
          </Recorder>
        </div>
      )}

      {waiting.length > 0 && (
        <section className="wt-idle flex flex-col gap-2">
          <h2 className="an-hud an-xs an-mute">Waiting for you</h2>
          {waiting.map((w) => (
            <div key={w.id} className="flex items-stretch rounded-lg border bg-background/85 text-sm">
              <Link href={`/entries/${w.id}`} className="flex-1 px-3 py-3">{w.label}</Link>
              {w.archivable && (
                <button
                  type="button"
                  aria-label="Archive"
                  className="border-l px-4 text-muted-foreground"
                  onClick={async () => {
                    if (!confirm("Archive this entry? It leaves this list and won't go on the timeline.")) return;
                    const res = await fetch(`/api/entries/${w.id}/archive`, { method: "POST" });
                    if (res.ok) router.refresh();
                  }}
                >
                  <ArchiveIcon className="size-5" />
                </button>
              )}
            </div>
          ))}
        </section>
      )}
    </main>
  );
}
