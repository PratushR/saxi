import Link from "next/link";
import { after } from "next/server";
import type { ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { debriefLine, picksDay, type ReviewContent } from "@/lib/review/build";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getUserId } from "@/lib/supabase/server";
import { addDays, daysBetween, formatDuration, localDay, longMonth, shortDay, weekday } from "@/lib/time";
import { TalkThrough } from "./talk-through";
import { MakePicks } from "./week/make-picks";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pt-6">
      <h2 className="pb-1.5 text-[15px] font-semibold">{title}</h2>
      {children}
    </section>
  );
}
const Line = ({ children, muted }: { children: ReactNode; muted?: ReactNode }) => (
  <li className="py-0.5 leading-snug">{children}{muted && <span className="text-muted-foreground"> · {muted}</span>}</li>
);

/**
 * The weekly review (BUILD_PLAN: "Your week in 60 seconds"), built by the tick on Sunday evening: what got done by
 * project, wins, what moved, what went quiet, decisions, ideas, time, the next two weeks, and three suggested picks
 * that one tap puts on their day (picksDay). A written take from /review in Claude Code sits under the headline when
 * there is one. The monthly review (Upgrades A9, built on the 1st) is the same without the picks. Both end with
 * "Talk it through".
 */
export async function ReviewView({ period, start }: { period: "week" | "month"; start: unknown }) {
  const supabase = await createClient();
  const userId = await getUserId(supabase);                  // dates below are in the user's zone
  let query = supabase.from("reviews").select("id, period_start, period_end, content, opened_at").eq("period", period);
  query = typeof start === "string" && /^\d{4}-\d{2}-\d{2}$/.test(start) ? query.eq("period_start", start) : query.order("period_start", { ascending: false }).limit(1);
  const [{ data: review }, settings] = await Promise.all([query.maybeSingle(), supabase.from("settings").select("weekly_review_dow, weekly_review_at, disconnect_days").maybeSingle()]);

  if (!review) {
    const dow = settings.data?.weekly_review_dow ?? 0;
    const at = (settings.data?.weekly_review_at ?? "18:00").slice(0, 5);
    const [h, m] = at.split(":").map(Number);
    const when = period === "month" ? "on the 1st"
      : `${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][dow]} at ${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
    return (
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-3 pb-8">
        <h1 className="text-2xl font-semibold tracking-tight">Your {period}</h1>
        <p className="py-8 text-center text-muted-foreground">Your first {period === "week" ? "weekly" : "monthly"} review arrives {when}.</p>
      </main>
    );
  }

  // Opened: "Your week" by email goes out only for a review nobody opened (lib/lifecycle.ts). After the page is sent, so it waits on nothing.
  if (!review.opened_at && userId) after(async () => { await createAdminClient().from("reviews").update({ opened_at: new Date().toISOString() }).eq("id", review.id).eq("user_id", userId).is("opened_at", null); });
  const c = review.content as ReviewContent;
  const [prev, next] = await Promise.all([
    supabase.from("reviews").select("period_start").eq("period", period).lt("period_start", review.period_start).order("period_start", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("reviews").select("period_start").eq("period", period).gt("period_start", review.period_start).order("period_start").limit(1).maybeSingle(),
  ]);
  const today = localDay();
  const off = settings.data?.disconnect_days ?? [];
  const picksFor = picksDay(review.period_end, off, today);  // the day the button fills
  const nav = "grid size-10 place-items-center rounded-full text-muted-foreground hover:bg-muted";

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pt-3 pb-8">
      <header className="flex items-center gap-1">
        <h1 className="flex-1 text-sm font-medium text-muted-foreground">
          {period === "week" ? `${shortDay(review.period_start)} – ${shortDay(review.period_end)}` : `${longMonth(review.period_start)} ${review.period_start.slice(0, 4)}`}
        </h1>
        {prev.data ? <Link href={`/review/${period}?start=${prev.data.period_start}`} aria-label={`The ${period} before`} className={nav}><ChevronLeftIcon className="size-5" /></Link> : <span className="size-10" />}
        {next.data ? <Link href={`/review/${period}?start=${next.data.period_start}`} aria-label={`The ${period} after`} className={nav}><ChevronRightIcon className="size-5" /></Link> : <span className="size-10" />}
      </header>
      <p className="text-2xl leading-tight font-semibold tracking-tight">{c.headline}</p>
      {debriefLine(c.counts.debrief_days) && (
        <p className="mt-1.5 text-sm text-muted-foreground">{debriefLine(c.counts.debrief_days, daysBetween(review.period_start, review.period_end) + 1)}</p>
      )}

      {c.narrative && (
        <div className="mt-4 flex flex-col gap-2 rounded-2xl bg-muted px-4 py-3 text-[15px] leading-relaxed">
          {c.narrative.text.split(/\n\s*\n/).map((p, i) => <p key={i}>{p.trim()}</p>)}
        </div>
      )}

      {c.done.length > 0 && (
        <Part title="Done">
          {c.done.map((g) => (
            <div key={g.project || "-"} className="pb-2">
              <p className="text-sm font-medium text-muted-foreground">{g.project || "No project"} · {g.items.length}</p>
              <ul>{g.items.map((t, i) => <Line key={i}>{t}</Line>)}</ul>
            </div>
          ))}
        </Part>
      )}
      {c.wins.length > 0 && <Part title="Wins"><ul>{c.wins.map((t, i) => <Line key={i}>{t}</Line>)}</ul></Part>}
      {c.moved.length > 0 && (
        <Part title="Moved">
          <ul>{c.moved.map((m, i) => <Line key={i} muted={`moved ${m.times} ${m.times === 1 ? "time" : "times"}`}>{m.title}</Line>)}</ul>
        </Part>
      )}
      {c.quiet.length > 0 && (
        <Part title="Gone quiet">
          <ul>{c.quiet.map((q) => <Line key={q.project} muted={`${q.days} days`}>{q.project}</Line>)}</ul>
        </Part>
      )}
      {c.decisions.length > 0 && (
        <Part title="Decided">
          <ul>{c.decisions.map((d, i) => (
            <Line key={i} muted={[d.why && `because ${d.why}`, d.reopen_if && `reopen if ${d.reopen_if}`].filter(Boolean).join(" · ") || undefined}>{d.text}</Line>
          ))}</ul>
        </Part>
      )}
      {c.ideas.length > 0 && <Part title="Ideas"><ul>{c.ideas.map((t, i) => <Line key={i}>{t}</Line>)}</ul></Part>}
      {c.time.length > 0 && (
        <Part title="Time">
          <ul>{c.time.map((t) => (
            <li key={t.project} className="flex items-baseline gap-3 py-0.5">
              <span className="min-w-0 flex-1 truncate">{t.project}</span>
              <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{formatDuration(t.seconds)}</span>
            </li>
          ))}</ul>
        </Part>
      )}
      {c.next.length > 0 && (
        <Part title="The next two weeks">
          {c.next.map((d) => (
            <div key={d.day} className="pb-2">
              <p className="text-sm font-medium text-muted-foreground">{shortDay(d.day)}</p>
              <ul>{d.items.map((x, i) => (
                <Line key={i} muted={x.kind === "promise" ? (x.who ? `promise to ${x.who}` : "promise") : undefined}>
                  {x.time && <span className="text-muted-foreground tabular-nums">{x.time} </span>}{x.title}
                </Line>
              ))}</ul>
            </div>
          ))}
        </Part>
      )}
      {/* The picks matter until midweek; an older review keeps its list without the button's moment. */}
      {c.picks.length > 0 && picksDay(review.period_end, off) >= addDays(today, -3) && (
        <Part title={`${weekday(picksFor)}'s ${c.picks.length === 3 ? "3" : "picks"}`}>
          <ol className="flex flex-col gap-1.5">
            {c.picks.map((p, i) => (
              <li key={p.id} className="flex gap-3 leading-snug">
                <span className="w-4 shrink-0 text-muted-foreground tabular-nums">{i + 1}</span>
                <span><span className="block">{p.title}</span><span className="block text-sm text-muted-foreground">{p.why}</span></span>
              </li>
            ))}
          </ol>
          <MakePicks reviewId={review.id} count={c.picks.length} day={picksFor} today={today} />
        </Part>
      )}
      <div className="pt-8"><TalkThrough reviewId={review.id} period={period} /></div>
    </main>
  );
}
