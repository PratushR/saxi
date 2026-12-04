"use client";

import { BreakBell, type Breaks, type Running } from "@/components/break-bell";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FlagIcon } from "lucide-react";
import { NavPending } from "@/components/corner-mark";
import { Mark } from "@/components/mark/mark";
import { goNotesHome } from "@/app/notes/use-nav";
import { timeTap } from "@/components/tap-timing";
import { formatDuration } from "@/lib/time";
import { sessionSeconds } from "@/lib/timer/session";
import { cn, isUnder } from "@/lib/utils";

/**
 * A hive cell with a lightning-shaped pen in it (Pratush: "a pen of lightning shape in the middle of the hexagon"):
 * lucide's hexagon, and a bolt with a flat back end and a sharp nib, filled so it reads at 24 px.
 */
function HiveIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" className={className} aria-hidden>
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <path d="M13.46 5.96L9.45 12.93L12.17 12.93L9.88 18.03L15 11.65L12.92 11.65L15.34 7.44Z" fill="currentColor" strokeWidth={1} />
    </svg>
  );
}

// Quest · Hive · Saxi (Pratush's picks, 2026-10-13): the quest you're on (timer, tasks, reports), the hive where ideas
// gather (notes), Saxi the witness. The modes keep their old URLs, so the installed app, the offline cache and old
// links still work.
const MODES = [
  { href: "/time", label: "Quest", Icon: FlagIcon, paths: ["/time"] },
  { href: "/notes", label: "Hive", Icon: HiveIcon, paths: ["/notes"] },
  { href: "/capture", label: "Saxi", Icon: null, paths: ["/capture", "/upcoming", "/timeline", "/more", "/projects", "/entries", "/review", "/settings"] },
];

let pressedAt = 0;

/** Hive, tapped while a note or topic is open, goes to Notes Home (the double tap that switched the view went, 7 Nov). */
function tapHive(e: React.MouseEvent, active: boolean) {
  if (!active || !location.search) return;                        // a plain tap: the link does its usual thing
  e.preventDefault();
  goNotesHome();
}

/**
 * When the running timer started, or null. Asked on every page change, when the app comes back to the front, and
 * when the Timer screen starts or stops it ("sakshi:timer"); offline it keeps what it knew.
 */
function useRunningSince(path: string) {
  const [state, setState] = useState<{ running: Running; breaks: Breaks }>({ running: null, breaks: null });
  const since = state.running?.started_at ?? null;
  const [version, setVersion] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (path.startsWith("/login")) return;
    let current = true;
    fetch("/api/time/running", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => current && d && setState({ running: d.running ?? null, breaks: d.breaks ?? null }))
      .catch(() => {});
    return () => { current = false; };
  }, [path, version]);
  useEffect(() => {
    const again = () => setVersion((v) => v + 1);
    const onVisible = () => document.visibilityState === "visible" && again();
    window.addEventListener("sakshi:timer", again);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("sakshi:timer", again);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  useEffect(() => {
    if (!since) return;
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [since]);
  return state;
}

/**
 * How many recordings Sakshi is reading. Asked on every page change and when the app comes back to the front; while
 * it's above 0 it asks again every 3 s, so the Sakshi tab's mark settles soon after the cards are ready.
 */
function useWorking(path: string) {
  const [count, setCount] = useState(0);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (path.startsWith("/login")) return;
    let current = true;
    fetch("/api/entries/working", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => current && d && setCount(d.count))
      .catch(() => {});
    return () => { current = false; };
  }, [path, version]);
  useEffect(() => {
    if (!count) return;
    const id = setInterval(() => setVersion((v) => v + 1), 3000);
    return () => clearInterval(id);
  }, [count]);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && setVersion((v) => v + 1);
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  return count;
}

/**
 * Bottom bar with one icon per mode; each mode has its own tabs at the top. A running timer shows on Time, on every screen;
 * Saxi's icon is the small mark, turning while a recording is being read. Hive, tapped inside Notes, goes to Notes Home.
 */
export function BottomNav() {
  const path = usePathname();
  const { running: session, breaks } = useRunningSince(path);
  const since = session?.started_at ?? null;
  const working = useWorking(path);
  if (path.startsWith("/login")) return null;
  const running = since ? formatDuration(sessionSeconds({ started_at: since, ended_at: null })) : null;

  return (
    <>
    <BreakBell running={session} breaks={breaks} />
    <nav aria-label="Modes" className="fixed inset-x-0 bottom-0 z-10 flex border-t bg-background pb-[env(safe-area-inset-bottom)]">
      {MODES.map(({ href, label, Icon, paths }) => {
        const active = paths.some((p) => isUnder(path, p));
        const live = href === "/time" && running;
        const reading = !Icon && working > 0;
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            aria-label={live ? `Quest, timer running for ${running}` : reading ? "Saxi, reading your recording" : undefined}
            onPointerDown={(e) => { pressedAt = e.timeStamp; }}
            onClick={(e) => {
              timeTap(href, pressedAt || e.timeStamp);           // from the finger down, where a delay starts
              pressedAt = 0;
              if (href === "/notes") tapHive(e, active);
            }}
            className={cn(
              "flex flex-1 touch-manipulation flex-col items-center gap-1 py-2 text-xs",   // a double tap never zooms
              active ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <NavPending />
            <span className="relative">
              {Icon ? <Icon className="size-6" /> : <Mark kind="line" size={24} busy={reading} />}
              {live && <span aria-hidden className="absolute -top-0.5 -right-1 size-2.5 animate-pulse rounded-full bg-live ring-2 ring-background" />}
            </span>
            {live ? <span className="font-medium text-brand tabular-nums">{running}</span> : label}
          </Link>
        );
      })}
    </nav>
    </>
  );
}
