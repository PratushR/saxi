// Sakshi's mark: two triangles woven on one centre (Anahata), a still vertical eye, and (on the app icon) the thin
// construction circles the eye is drawn from. Everything sits in a 200-unit box centred on 100,100 (SVG y points down).
// The app (components/mark/mark.tsx) and the icon tool (tools/make-icons.ts) both draw from here.

const q = (v: number) => Math.round(v * 100) / 100;

/** Equilateral triangle with circumradius r; up = apex at the top. */
export function triangle(r: number, up: boolean): string {
  return (up ? [-90, 30, 150] : [90, 210, 330])
    .map((d) => {
      const t = (d * Math.PI) / 180;
      return `${q(100 + r * Math.cos(t))},${q(100 + r * Math.sin(t))}`;
    })
    .join(" ");
}

/** Where the two triangles of a hexagram cross: the inner hexagon's corners. deg 0 = 3 o'clock, clockwise. */
export function crossing(r: number, deg: number): [number, number] {
  const t = (deg * Math.PI) / 180, d = r / Math.sqrt(3);
  return [q(100 + d * Math.cos(t)), q(100 + d * Math.sin(t))];
}

/**
 * The eye: a vertical vesica piscis, the lens where two circles of radius r pass through each other's centres
 * (Euclid's construction of the equilateral triangle). Height r·√3, width r.
 */
export function eyePath(r: number): string {
  const h = (r * Math.sqrt(3)) / 2;
  return `M100 ${q(100 - h)}A${r} ${r} 0 0 1 100 ${q(100 + h)}A${r} ${r} 0 0 1 100 ${q(100 - h)}Z`;
}

/** n lotus petals between radii r1 and r2: wide at the base, pointed at the tip, each filling `fill` of its slot. */
export function petals(n: number, r1: number, r2: number, fill = 0.9): string {
  const f = (Math.PI / n) * fill, bx = r1 * Math.sin(f), by = r1 * Math.cos(f), h = r2 - by;
  const d = `M${q(100 - bx)} ${q(100 - by)}C${q(100 - bx * 1.3)} ${q(100 - by - h * 0.55)} ${q(100 - bx * 0.3)} ${q(100 - r2 + h * 0.22)} 100 ${q(100 - r2)}`
    + `C${q(100 + bx * 0.3)} ${q(100 - r2 + h * 0.22)} ${q(100 + bx * 1.3)} ${q(100 - by - h * 0.55)} ${q(100 + bx)} ${q(100 - by)}Z`;
  return Array.from({ length: n }, (_, i) => `<path transform="rotate(${q((i * 360) / n)} 100 100)" d="${d}"/>`).join("");
}

/**
 * Sri Yantra: nine triangles t1..t9 ordered by base height from the top (t1..t5 point down), as
 * [base y, apex y, half-width] in a unit circle with y up. Solved so every crossing named by A. Chiodo's
 * conditions (i)-(iii) meets at exactly one point ("On the construction of the Śrī Yantra", C. R. Math. 359 (2021),
 * 377-397), with the free base points tuned so the outer tips stay inside the circle. Checked in geometry.test.ts.
 */
export const SRI_YANTRA: readonly (readonly [number, number, number])[] = [
  [0.758537991, -0.119309726, 0.603669702],
  [0.462926079, -0.800498237, 0.656622286],
  [0.260401834, -1.0, 0.965500329],
  [0.153917888, -0.508160206, 0.316933781],
  [0.038719842, -0.285542373, 0.25793593],
  [-0.119309726, 0.462926079, 0.354024813],
  [-0.285542373, 1.0, 0.958366085],
  [-0.508160206, 0.758537991, 0.663986272],
  [-0.800498237, 0.260401834, 0.520070969],
];

function sriPolygon([b, a, w]: readonly [number, number, number], r: number): string {
  const y = (v: number) => q(100 - r * v);
  return `<polygon points="${q(100 - r * w)},${y(b)} ${q(100 + r * w)},${y(b)} 100,${y(a)}"/>`;
}

function eye(r: number): string {
  const k = r / 30;
  return `<g class="eye"><path class="ew" d="${eyePath(r)}"/><circle class="ei" cx="100" cy="100" r="${q(11 * k)}"/>`
    + `<circle class="ep" cx="100" cy="100" r="${q(4.6 * k)}"/><circle class="eg" cx="${q(100 + 3.6 * k)}" cy="${q(100 - 4.4 * k)}" r="${q(2.2 * k)}"/></g>`;
}

const scaled = (k: number, inner: string) => (k === 1 ? inner : `<g transform="translate(100 100) scale(${k}) translate(-100 -100)">${inner}</g>`);

/**
 * The main mark. With `circles` (the app icon) it keeps Blueprint's thin construction circles; without them ("star")
 * it's the still mark in the app, while you talk and while Sakshi reads. The upward triangle passes over the downward
 * one, except at every other crossing, where its mask cuts a gap so it passes under: a true weave. The mask only fits
 * at rest, so the app drops it if the triangles turn (mark.tsx). `id` must be unique on the page.
 */
function sakshi(id: string, circles: boolean): string {
  const R = 74, e = 30;
  const down = triangle(R, false), up = triangle(R, true);
  const dots = [0, 120, 240].map((d) => crossing(R, d)).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="14"/>`).join("");
  // The gap: the downward band's halo (as wide as .halo in mark.css), only around those three crossings.
  const weave = `<clipPath id="${id}c">${dots}</clipPath>`
    + `<mask id="${id}" maskUnits="userSpaceOnUse" x="-20" y="-20" width="240" height="240"><rect x="-20" y="-20" width="240" height="240" fill="#fff"/>`
    + `<g clip-path="url(#${id}c)"><polygon points="${down}" fill="none" stroke="#000" stroke-width="15" stroke-linejoin="round"/></g></mask>`;
  return weave
    + (circles
      ? `<circle class="cons" cx="100" cy="100" r="${R}"/>`
        + `<circle class="cons" cx="${100 - e / 2}" cy="100" r="${e}"/><circle class="cons" cx="${100 + e / 2}" cy="100" r="${e}"/>`
      : "")
    + `<g class="dn"><polygon class="band" points="${down}"/></g>`
    + `<g class="up" mask="url(#${id})"><polygon class="halo" points="${up}"/><polygon class="band" points="${up}"/></g>`
    + eye(e);
}

/**
 * The small mark (the Sakshi tab, the Apply button, the corner while a screen loads): Blueprint's thin lines in one
 * colour, the text's. Lines stay about 1.7 px at any size, like the app's other icons; below 40 px the construction
 * circles go, they'd only blur.
 */
function line(px: number): string {
  const sw = Math.min(16, Math.max(2.6, 1.7 / (px / 200)));
  const R = q(80 - sw / 2), e = px <= 40 ? 25 : 30;
  const circles = px > 40
    ? `<circle class="ln cons" stroke-width="${q(sw * 0.5)}" cx="100" cy="100" r="${R}"/>`
      + `<circle class="ln cons" stroke-width="${q(sw * 0.5)}" cx="${100 - e / 2}" cy="100" r="${e}"/><circle class="ln cons" stroke-width="${q(sw * 0.5)}" cx="${100 + e / 2}" cy="100" r="${e}"/>`
    : "";
  return circles
    + `<g class="dn"><polygon class="ln" stroke-width="${q(sw)}" points="${triangle(R, false)}"/></g>`
    + `<g class="up"><polygon class="ln" stroke-width="${q(sw)}" points="${triangle(R, true)}"/></g>`
    + `<path class="ln" stroke-width="${q(sw * 0.8)}" d="${eyePath(e)}"/><circle class="lf" cx="100" cy="100" r="${q(e * 0.36)}"/>`;
}

/**
 * Opening the app: the Sri Yantra. Its 8 and 16 petals are drawn separately (yantraPetals) so the splash can turn
 * them as their own layer, which the browser animates off the main thread: they glide even while the app loads.
 */
export const yantraPetals = () => scaled(0.8, `<g class="pet">${petals(8, 77, 89)}${petals(16, 88, 99)}</g>`);

/**
 * The Sri Yantra in pieces, for the opening (components/boot-splash.tsx), where each piece is its own layer: the
 * circle and the eye move, the nine triangles stand still. Each piece is full markup for the same 200-unit box, so
 * the layers line up exactly.
 */
export function yantraParts() {
  const R = 74;
  return {
    ring: scaled(0.8, `<circle class="cons" cx="100" cy="100" r="75.5"/>`),
    triangles: scaled(0.8, `<g class="sy syd">${SRI_YANTRA.slice(0, 5).map((t) => sriPolygon(t, R)).join("")}</g>`
      + `<g class="sy syu">${SRI_YANTRA.slice(5).map((t) => sriPolygon(t, R)).join("")}</g>`),
    eye: eye(9),
  };
}

function yantra(): string {
  const p = yantraParts();
  return p.ring + p.triangles + p.eye;
}

export type MarkKind = "sakshi" | "star" | "line" | "yantra";

/** Inner SVG markup of a mark; `px` is the size it's drawn at (the line mark's strokes depend on it). */
export function markInner(kind: MarkKind, id: string, px: number): string {
  if (kind === "line") return line(px);
  if (kind === "yantra") return yantra();
  return sakshi(id, kind === "sakshi");
}
