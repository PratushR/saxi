"use client";

// What Saxi's Today tab held besides tasks, now in Quest → Tasks (his ask, 31 Oct: "Today is clutter next to Tasks"):
// a feed that stopped syncing, a catch-up after 2 silent days, today's meetings, and the weekly review.
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRightIcon, CloudOffIcon, MicIcon, NotebookTextIcon, TargetIcon } from "lucide-react";
import { daysBetween, localDay, timeOfDay, weekday } from "@/lib/time";
import { cn } from "@/lib/utils";

type Meeting = { id: string; title: string; starts_at: string; ends_at: string; all_day: boolean; location: string | null };
export type TodayData = {
  meetings: Meeting[];
  review: { id: string; period_end: string; headline: string } | null;
  lastCapture: string | null;
  goalsOffer?: boolean;
  feedback?: { review: boolean; words: boolean } | null;                      // ask how Saxi is going (feedback-line.tsx)
  down: { provider: "calendar" | "trello"; error: string | null; last_synced_at: string | null }[];
};

const FEED = { calendar: "Your calendar", trello: "Trello" } as const;

// The last answer in this tab, so Tasks opens with its meetings and notices in place (they popped in late). Browser only.
let lastToday: TodayData | null = null;
const fetchToday = (): Promise<TodayData | null> =>
  fetch("/api/today", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((x) => (x ? (lastToday = x) : null));
/** They answered (or closed) the question: it must not come back from the copy kept here. */
export const feedbackAnswered = () => { if (lastToday) lastToday = { ...lastToday, feedback: null }; };
/** Called when the app opens (components/app-boot.tsx). */
export const preloadToday = () => (lastToday ? Promise.resolve() : fetchToday().then(() => {}));

/** /api/today, loaded again whenever the app comes back to the front. */
export function useToday() {
  const [d, setD] = useState<TodayData | null>(() => lastToday);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    fetchToday().then((x) => current && x && setD(x)).catch(() => {});
    return () => { current = false; };
  }, [version]);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && setVersion((v) => v + 1);
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  return d;
}

function Line({ icon, href, children, className }: { icon: ReactNode; href: string; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={cn("flex w-full items-center gap-2.5 py-2.5 text-sm text-muted-foreground hover:text-foreground [&>svg]:size-[18px] [&>svg]:shrink-0", className)}>
      {icon}<span className="min-w-0 flex-1 truncate">{children}</span><ChevronRightIcon />
    </Link>
  );
}

/** A feed that hasn't synced, and the catch-up nudge after 2 or more days without a capture. */
export function TodayNotices({ d }: { d: TodayData | null }) {
  const today = localDay();
  const silent = d?.lastCapture ? daysBetween(d.lastCapture, today) : 0;
  return (
    <>
      {d?.down.map((f) => (
        <Line key={f.provider} icon={<CloudOffIcon />} href="/settings" className="border-b text-foreground">
          {FEED[f.provider]} hasn&apos;t synced{f.last_synced_at ? ` since ${timeOfDay(f.last_synced_at)}` : ""}. Capture works as always.
        </Line>
      ))}
      {silent >= 2 && (
        <Line icon={<MicIcon />} href="/capture" className="border-b">
          No backlog. Just the 3 biggest things since {silent <= 6 ? weekday(d!.lastCapture!) : "last time"}.
        </Line>
      )}
    </>
  );
}

/** Whether a meeting is over or happening now (read when the screen draws; it reloads on every return to the app). */
function phase(m: Meeting): "over" | "now" | "later" {
  const t = Date.now();
  if (m.all_day) return "later";
  return Date.parse(m.ends_at) <= t ? "over" : Date.parse(m.starts_at) <= t ? "now" : "later";
}

/** Today's meetings from the calendar: over ones dimmed, a live dot on the one happening now. */
export function TodayMeetings({ d }: { d: TodayData | null }) {
  if (!d?.meetings.length) return null;
  return (
    <section className="pt-5">
      <h2 className="pb-0.5 text-[15px] font-semibold">Meetings</h2>
      {d.meetings.map((m) => {
        const p = phase(m);
        const [over, now] = [p === "over", p === "now"];
        return (
          <div key={m.id} className={cn("flex items-baseline gap-3 py-1.5", over && "text-muted-foreground")}>
            <span className="w-[4.5rem] shrink-0 text-sm text-muted-foreground tabular-nums">{m.all_day ? "All day" : timeOfDay(m.starts_at)}</span>
            <span className="min-w-0 flex-1 break-words">
              {now && <span aria-label="Now" className="mr-1.5 inline-block size-2 rounded-full bg-live align-middle" />}
              {m.title || "(No title)"}
              {m.location && <span className="text-sm text-muted-foreground"> · {m.location}</span>}
            </span>
          </div>
        );
      })}
    </section>
  );
}

/** The latest weekly review, one line. */
export function WeekLine({ d }: { d: TodayData | null }) {
  return d?.review ? <Line icon={<NotebookTextIcon />} href="/review/week">Your week · {d.review.headline}</Line> : null;
}

/** After a week of use, while no goal is open: the goals interview (Upgrades A10). */
export function GoalsLine({ d }: { d: TodayData | null }) {
  return d?.goalsOffer ? <Line icon={<TargetIcon />} href="/goals" className="text-brand">Set your goals with Saxi</Line> : null;
}
