import { createClient, getUserId } from "@/lib/supabase/server";
import { dayLabel, daysBetween, localDay, weekday } from "@/lib/time";
import { FirstVisitGuide } from "@/components/guides";
import { lostReminder } from "../settings/push";
import { CaptureScreen } from "./capture-screen";

const STATUS_LABEL: Record<string, string> = {
  uploaded: "Saxi is reading it",
  transcribing: "Saxi is reading it",
  extracting: "Saxi is reading it",
  needs_review: "Ready to review",
  failed: "Didn't go through, tap to retry",
};

export default async function CapturePage() {
  const supabase = await createClient();
  await getUserId(supabase);                                 // dates below are in the user's zone
  const today = localDay();
  const soon = AbortSignal.timeout(2000);

  const [{ data: last }, { data: open }, { count: devices }, { data: nudge }, { data: times }] = await Promise.all([
    supabase.from("entries").select("entry_day").eq("status", "applied")
      .order("entry_day", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("entries").select("id, kind, status, created_at")
      .in("status", Object.keys(STATUS_LABEL)).order("created_at", { ascending: false }).limit(5),
    // Whether their reminders still reach a device. The mic waits for this page, so each is asked once and has 2 s at most
    // (left alone, the library asks again for 7): no answer is null here, and says nothing.
    supabase.from("push_subscriptions").select("endpoint", { count: "exact", head: true }).retry(false).abortSignal(soon),
    supabase.from("nudges_log").select("kind, day, sent").order("sent_at", { ascending: false }).limit(1).retry(false).abortSignal(soon).maybeSingle(),
    supabase.from("settings").select("morning_brief_at, debrief_nudge_at, weekly_review_at").retry(false).abortSignal(soon).maybeSingle(),
  ]);

  // One mic; Saxi works out from the words whether it's a debrief, a plan or a quick thought. After 2 or more silent
  // days it's a catch-up: never the backlog, just the biggest things.
  const lastDay = last?.entry_day as string | undefined;
  const silent = lastDay ? daysBetween(lastDay, today) >= 2 : false;
  const catchUpHint = silent ? `No backlog. Just the 3 biggest things since ${weekday(lastDay!)}.` : null;

  const waiting = (open ?? []).map((e) => ({
    id: e.id as string,
    label: `${STATUS_LABEL[e.status as string]} · ${dayLabel(localDay(new Date(e.created_at as string)), today)}`,
    archivable: ["uploaded", "needs_review", "failed"].includes(e.status as string),
  }));

  return (
    <>
      <CaptureScreen kind={silent ? "catch_up" : "debrief"} catchUpHint={catchUpHint} waiting={waiting} lost={lostReminder(devices, nudge, times)} />
      <FirstVisitGuide id="debrief" />
    </>
  );
}
