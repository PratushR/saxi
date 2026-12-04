"use client";

import { useEffect, useState } from "react";
import { ChevronRightIcon, DownloadIcon, EyeIcon, EyeOffIcon, LaptopIcon, PauseIcon, PlayIcon, ScanTextIcon } from "lucide-react";
import { MenuRow, Sheet, SheetTitle } from "@/components/sheet";
import { breakdown, type Activity, type TrackAction, type Tracking } from "@/lib/autotrack/activity";
import { ago, formatDuration, timeOfDay } from "@/lib/time";

type State = "on" | "paused" | "off" | "unset";
type Computer = { id: string; device: string; os: string };

const WATCHER = "https://www.saxi.me/watcher";      // the installers for Windows, Mac and Linux

/** Off (paused until "infinity"), paused for now, on, or never seen on a computer. */
export function trackingState(t: Tracking, now: Date): State {
  if (t.paused_until === "infinity") return "off";
  if (t.paused_until && Date.parse(t.paused_until) > now.getTime()) return "paused";
  return t.last_seen ? "on" : "unset";
}

const sentence = (t: Tracking, now: Date) => ({
  on: `On ${t.device ?? "your computer"} · seen ${ago(t.last_seen ?? now, now)}`,
  paused: `Paused until ${timeOfDay(t.paused_until ?? now)}`,
  off: "Off",
  unset: "Not on a computer yet",
})[trackingState(t, now)];

/** What the computer is in right now, before it becomes a session: its top programs since the stretch began. */
export function WitnessingRow({ w }: { w: NonNullable<Tracking["witnessing"]> }) {
  return (
    <div className="flex items-start gap-3 py-2.5">
      <EyeIcon aria-hidden className="mt-0.5 size-4 shrink-0 animate-pulse text-brand" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{w.apps.map((a) => a.app).join(" · ") || "On your computer"}</span>
        <span className="text-sm text-muted-foreground">Witnessing since {timeOfDay(w.since)} · a session once you take a break</span>
      </span>
      <span className="shrink-0 text-sm tabular-nums">{formatDuration((Date.parse(w.until) - Date.parse(w.since)) / 1000)}</span>
    </div>
  );
}

/** The quiet line under Today; opens the sheet. */
export function TrackingLine({ tracking, now, onOpen }: { tracking: Tracking; now: Date; onOpen: () => void }) {
  const state = trackingState(tracking, now);
  const Icon = state === "on" ? EyeIcon : EyeOffIcon;
  return (
    <button type="button" onClick={onOpen} className="-mx-2 mt-1 flex items-center gap-2 rounded-xl px-2 py-2 text-left text-sm text-muted-foreground hover:bg-muted">
      <Icon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {{ on: `Automatic tracking on · seen ${ago(tracking.last_seen ?? now, now)}`, paused: `Automatic tracking ${sentence(tracking, now).toLowerCase()}`,
          off: "Automatic tracking off", unset: "Automatic tracking: not on a computer yet" }[state]}
      </span>
      <ChevronRightIcon className="size-4 shrink-0" />
    </button>
  );
}

/** What automatic tracking does, its state, Pause / Turn off / Turn on, whether the computer reads the screen, and the
 *  computers linked to this account (a second tap removes one; its watcher then stops on its own). */
export function TrackingSheet({ tracking, now, onAction, onClose }: {
  tracking: Tracking; now: Date; onAction: (action: TrackAction) => void; onClose: () => void;
}) {
  const state = trackingState(tracking, now);
  const act = (a: TrackAction) => { onAction(a); onClose(); };
  const [computers, setComputers] = useState<Computer[]>([]);
  const [removing, setRemoving] = useState("");
  useEffect(() => {
    let current = true;
    fetch("/api/pc/link", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
      .then((d) => current && setComputers(d?.computers ?? [])).catch(() => {});
    return () => { current = false; };
  }, []);
  const remove = (c: Computer) => {
    if (removing !== c.id) return setRemoving(c.id);
    setComputers((list) => list.filter((x) => x.id !== c.id));
    void fetch(`/api/pc/link?id=${c.id}`, { method: "DELETE" }).catch(() => {});
  };
  return (
    <Sheet label="Automatic tracking" onClose={onClose}>
      <SheetTitle hint={sentence(tracking, now)}>Automatic tracking</SheetTitle>
      <p className="px-3 pb-3 text-[15px] leading-relaxed">
        Saxi witnesses your computer: every few seconds it notes which program is in front and its window title.
        {tracking.screen
          ? " About once a minute your computer also reads the words on that window, on the computer itself, and sends only a few of them: no image, no numbers or email addresses, no line about a password or a card, and never from the chats, mail and banks on its list."
          : " It doesn't read the screen."}
        {" "}Never your keystrokes. Nothing from private browser windows on Windows; on Mac and Linux only Firefox&apos;s are
        skipped. Each stretch of work becomes a session, with a title and a project, once you take a break. Your own
        sessions always win.
      </p>
      {state === "unset" && (
        <p className="mx-3 mb-3 rounded-xl bg-muted p-3 text-sm">
          To start: on your computer (Windows, Mac or Linux), open <a href={WATCHER} target="_blank" rel="noreferrer" className="underline">saxi.me/watcher</a> and
          install Saxi Watcher. It starts with the computer from then on.
        </p>
      )}
      {(state === "on" || state === "unset") && <MenuRow icon={PauseIcon} label="Pause for an hour" onClick={() => act("pause")} />}
      {state !== "off" && <MenuRow icon={EyeOffIcon} label="Turn off" onClick={() => act("off")} />}
      {(state === "paused" || state === "off") && <MenuRow icon={PlayIcon} label={state === "off" ? "Turn on" : "Resume now"} onClick={() => act("on")} />}
      <MenuRow icon={ScanTextIcon} label={tracking.screen ? "Stop reading the screen" : "Read the screen"} onClick={() => act(tracking.screen ? "screen-off" : "screen-on")} />
      {computers.map((c) => (
        <MenuRow key={c.id} icon={LaptopIcon} label={c.device} hint={removing === c.id ? "Tap again to remove" : "Remove"} onClick={() => remove(c)} />
      ))}
      {state !== "unset" && <MenuRow icon={DownloadIcon} label="Add a computer" onClick={() => window.open(WATCHER, "_blank", "noreferrer")} />}
    </Sheet>
  );
}

/** "Seen on your computer" in a session's sheet: time per program and the windows it went to. Nothing when it saw nothing. */
export function SeenOnPc({ from, to, open }: { from: string; to: string; open: boolean }) {
  const [events, setEvents] = useState<Activity[] | null>(null);
  useEffect(() => {
    let current = true;
    fetch(`/api/activity?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => current && setEvents(d?.events ?? []))
      .catch(() => current && setEvents([]));
    return () => { current = false; };
  }, [from, to]);
  if (!events?.length) return null;
  const b = breakdown(events);
  return (
    <details open={open} className="group rounded-2xl bg-muted px-4 py-3">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium">
        <EyeIcon className="size-4 text-brand" />Seen on your computer
        <ChevronRightIcon className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-90" />
      </summary>
      <ul className="mt-2 flex flex-col gap-1 text-sm">
        {b.apps.map((a) => (
          <li key={a.app} className="flex justify-between gap-3"><span className="truncate">{a.app}</span><span className="shrink-0 tabular-nums text-muted-foreground">{formatDuration(a.seconds)}</span></li>
        ))}
      </ul>
      {b.windows.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1 border-t pt-2 text-sm text-muted-foreground">
          {b.windows.map((w) => (
            <li key={`${w.app}${w.title}`} className="flex justify-between gap-3"><span className="truncate">{w.title}</span><span className="shrink-0 tabular-nums">{formatDuration(w.seconds)}</span></li>
          ))}
        </ul>
      )}
    </details>
  );
}
