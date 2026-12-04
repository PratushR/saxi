// How the small marks move (the Sakshi tab, Apply, the corner mark): pure maths, stepped every frame by
// useMarkMotion (mark.tsx). Angles in degrees: a = the upward triangle, b = the downward one. The eye never moves.

export type Motion = { a: number; b: number; t: number; base: number };

export const rest = (): Motion => ({ a: 0, b: 0, t: 0, base: 0 });

/** Ease out with an overshoot: the soft "click" when the triangles settle. */
export function backOut(p: number, s = 1.4): number {
  const x = Math.min(1, Math.max(0, p)) - 1;
  return 1 + x * x * ((s + 1) * x + s);
}

/**
 * Swing: the star turns slowly while its two triangles swing against each other. They never swing far enough to
 * line up as one triangle (a relative turn of 60°), which at small sizes reads as a ▶ play button.
 */
export function swing(m: Motion, dt: number, amp: number): void {
  m.t += dt;
  m.base += 16 * dt;
  const w = amp * Math.sin((2 * Math.PI * m.t) / 2.6);
  m.a = m.base + w;
  m.b = m.base - w;
}

/**
 * Where a turning angle comes to rest: the next multiple of `sym` in the direction it was going, at least 8° on.
 * The triangles are equilateral, so every 120° looks the same.
 */
export const restAt = (x: number, dir: number, sym = 120) =>
  dir >= 0 ? Math.ceil((x + 8) / sym) * sym : Math.floor((x - 8) / sym) * sym;

export type Settle = { from: [number, number]; to: [number, number]; ms: number };

/** The settle from where the mark is now: each triangle to its next rest, the way it was turning. */
export function settleFrom(m: Motion, da: number, db: number): Settle {
  const to: [number, number] = [restAt(m.a, da), restAt(m.b, db)];
  const travel = Math.max(Math.abs(to[0] - m.a), Math.abs(to[1] - m.b));
  return { from: [m.a, m.b], to, ms: 450 + travel / 0.24 };
}

/** Moves m along a settle; true once it has landed (angles then wrap to 0-360). */
export function settleStep(m: Motion, s: Settle, elapsedMs: number): boolean {
  const e = backOut(elapsedMs / s.ms);
  m.a = s.from[0] + (s.to[0] - s.from[0]) * e;
  m.b = s.from[1] + (s.to[1] - s.from[1]) * e;
  if (elapsedMs < s.ms) return false;
  m.a = s.to[0] % 360;
  m.b = s.to[1] % 360;
  m.base = m.a;
  m.t = 0;
  return true;
}
