/**
 * What a screen shows the moment its tab is tapped, while the server answers: a few quiet rows. Each mode's loading.tsx
 * uses it, so Next.js keeps it ready ahead of time and a tap changes the screen at once (before, nothing moved until
 * the server's answer came, 0.5-1.6 s on a phone; 2026-10-20).
 */
export function ScreenLoading() {
  return (
    <div role="status" aria-label="Loading" className="mx-auto w-full max-w-2xl px-5 pt-6">
      <div className="h-7 w-40 animate-pulse rounded-lg bg-muted" />
      <div className="mt-6 flex flex-col gap-3">
        {[92, 74, 86, 60].map((w, i) => (
          <div key={w} className="h-12 animate-pulse rounded-xl bg-muted" style={{ width: `${w}%`, animationDelay: `${i * 90}ms` }} />
        ))}
      </div>
    </div>
  );
}
