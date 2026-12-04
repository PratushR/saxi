import { aging, type Age } from "@/lib/dashboard";
import { cn } from "@/lib/utils";

// BUILD_PLAN: aging runs green to amber to grey; red is kept for errors.
const BAR: Record<Age, string> = { fresh: "bg-[var(--series-3)]", aging: "bg-[var(--series-4)]", stale: "bg-[var(--series-other)]" };

export function touchedLabel(days: number | null) {
  if (days === null) return "not yet";
  return days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

/** The aging bar: full on the day it was touched, shorter as the days go by, and its colour says fresh, aging or stale. */
export function AgingBar({ days, staleAfter }: { days: number | null; staleAfter: number }) {
  const width = days === null ? 6 : Math.max(6, 100 - (days / (staleAfter * 2)) * 100);
  return (
    <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-muted">
      <span className={cn("block h-full rounded-full", BAR[aging(days, staleAfter)])} style={{ width: `${width}%` }} />
    </span>
  );
}
