// Times a tap on the bottom bar on the real phone: tap → address changed → the new screen's content drawn, and how
// busy the phone was for 4 s after. Sent to /api/perf (one small request per tap). Remove once Hive is settled.
let longTasks: { start: number; dur: number }[] = [];
let watching = false;
function watch() {
  if (watching || typeof PerformanceObserver === "undefined") return;
  watching = true;
  try {
    new PerformanceObserver((l) => l.getEntries().forEach((e) => longTasks.push({ start: e.startTime, dur: e.duration }))).observe({ type: "longtask" });
  } catch { /* no long-task timing here */ }
}

const ready = (to: string) =>
  location.pathname.startsWith(to) && !document.querySelector('[role=status][aria-label=Loading]') &&
  (document.querySelector("main")?.textContent?.length ?? 0) > 80 && !/Notes you add appear here/.test(document.body.textContent ?? "");

export function timeTap(to: string, at: number) {
  watch();
  const from = location.pathname;
  if (from === to) return;
  let route = -1;
  let drawn = -1;
  const look = () => {
    const now = performance.now();
    if (route < 0 && location.pathname.startsWith(to)) route = now - at;
    if (drawn < 0 && ready(to)) drawn = now - at;
    if (drawn < 0 && now - at < 4500) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  setTimeout(() => {
    const mine = longTasks.filter((t) => t.start + t.dur > at && t.start < at + 4000);
    longTasks = longTasks.filter((t) => t.start > performance.now() - 15_000);
    const nav = navigator as Navigator & { deviceMemory?: number };
    const body = {
      to, from, route: Math.round(Math.max(route, 0)), drawn: Math.round(drawn), busy: Math.round(mine.reduce((a, t) => a + t.dur, 0)),
      longest: Math.round(Math.max(0, ...mine.map((t) => t.dur))), cores: nav.hardwareConcurrency ?? null, memory: nav.deviceMemory ?? null,
      ua: navigator.userAgent.slice(0, 200),
    };
    void fetch("/api/perf", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
  }, 4500);
}
