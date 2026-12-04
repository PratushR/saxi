"use client";

import { useEffect, useState } from "react";
import { LINE_MS, mindfulOrder, SHORT, SHORT_MS } from "@/lib/mindful";
import { cn } from "@/lib/utils";

/** Steps through `count` items from `start`: each shows for `ms`, then fades out for 600 ms before the next fades in. */
function useCycle(count: number, ms: number, start = 0) {
  const [i, setI] = useState(start);
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const out = setTimeout(() => setShown(false), ms - 600);
    const next = setTimeout(() => { setI((n) => (n + 1) % count); setShown(true); }, ms);
    return () => { clearTimeout(out); clearTimeout(next); };
  }, [i, ms, count]);
  return { i, shown };
}

/** The full-screen wait: practices, the breath and reflections on the self, in an order `seed` (the recording's id) shuffles. */
export function MindfulWait({ seed }: { seed: string }) {
  const [lines] = useState(() => mindfulOrder(seed));
  const { i, shown } = useCycle(lines.length, LINE_MS);
  return (
    <p role="status" aria-live="polite" className={cn("min-h-28 max-w-xs text-xl leading-snug font-light text-balance transition-opacity duration-500", shown ? "opacity-100" : "opacity-0")}>
      {lines[i]}
    </p>
  );
}

/** The same wait in one short line, for a mic button or a note's status; it starts somewhere new each time. */
export function MindfulLine({ className }: { className?: string }) {
  const [start] = useState(() => Math.floor(Math.random() * SHORT.length));
  const { i, shown } = useCycle(SHORT.length, SHORT_MS, start);
  return <span className={cn("transition-opacity duration-500", shown ? "opacity-100" : "opacity-0", className)}>{SHORT[i]}</span>;
}
