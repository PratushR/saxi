// Mindful breaks (Upgrades B7): when the bell rings for a running session. Pure, so the timing is tested apart from
// the bell. A snooze is per session: { until } pushes the bell back, "off" is "not this session".

export type Snooze = { until: number } | "off" | null;

/** When the bell is due (ms since epoch), or null when it won't ring for this session. */
export function bellAt(startedAt: string, afterMin: number, snooze: Snooze): number | null {
  if (snooze === "off") return null;
  const first = Date.parse(startedAt) + afterMin * 60_000;
  return snooze ? Math.max(first, snooze.until) : first;
}

/** Box breathing, 4-4-4-4: which part of the 16-second box a moment falls in. */
export function boxPhase(elapsedMs: number): "Breathe in" | "Hold" | "Breathe out" | "Rest" {
  const s = Math.floor((elapsedMs % 16_000) / 4_000);
  return (["Breathe in", "Hold", "Breathe out", "Rest"] as const)[s];
}
