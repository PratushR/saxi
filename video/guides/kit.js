// Shared by every guide clip (load after the markup, before the clip script): the theme from the `theme` variable,
// lucide icons (data-icon), Saxi star marks (data-star), and helpers for the camera, the finger and the pointer.
// Everything is a function of timeline time; positions are measured once, before any tween.
(function () {
  const ICONS = {"flag":"<path d=\"M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528\"/>","mic":"<path d=\"M12 19v3\"/><path d=\"M19 10v2a7 7 0 0 1-14 0v-2\"/><rect x=\"9\" y=\"2\" width=\"6\" height=\"13\" rx=\"3\"/>","play":"<path d=\"M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z\"/>","plus":"<path d=\"M5 12h14\"/><path d=\"M12 5v14\"/>","keyboard":"<path d=\"M10 8h.01\"/><path d=\"M12 12h.01\"/><path d=\"M14 8h.01\"/><path d=\"M16 12h.01\"/><path d=\"M18 8h.01\"/><path d=\"M6 8h.01\"/><path d=\"M7 16h10\"/><path d=\"M8 12h.01\"/><rect width=\"20\" height=\"16\" x=\"2\" y=\"4\" rx=\"2\"/>","check":"<path d=\"M20 6 9 17l-5-5\"/>","square":"<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\"/>","ellipsis-vertical":"<circle cx=\"12\" cy=\"12\" r=\"1\"/><circle cx=\"12\" cy=\"5\" r=\"1\"/><circle cx=\"12\" cy=\"19\" r=\"1\"/>","ellipsis":"<circle cx=\"12\" cy=\"12\" r=\"1\"/><circle cx=\"19\" cy=\"12\" r=\"1\"/><circle cx=\"5\" cy=\"12\" r=\"1\"/>","share":"<path d=\"M12 2v13\"/><path d=\"m16 6-4-4-4 4\"/><path d=\"M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8\"/>","search":"<path d=\"m21 21-4.34-4.34\"/><circle cx=\"11\" cy=\"11\" r=\"8\"/>","list-tree":"<path d=\"M8 5h13\"/><path d=\"M13 12h8\"/><path d=\"M13 19h8\"/><path d=\"M3 10a2 2 0 0 0 2 2h3\"/><path d=\"M3 5v12a2 2 0 0 0 2 2h3\"/>","waypoints":"<path d=\"m10.586 5.414-5.172 5.172\"/><path d=\"m18.586 13.414-5.172 5.172\"/><path d=\"M6 12h12\"/><circle cx=\"12\" cy=\"20\" r=\"2\"/><circle cx=\"12\" cy=\"4\" r=\"2\"/><circle cx=\"20\" cy=\"12\" r=\"2\"/><circle cx=\"4\" cy=\"12\" r=\"2\"/>","chevron-left":"<path d=\"m15 18-6-6 6-6\"/>","chevron-right":"<path d=\"m9 18 6-6-6-6\"/>","chevron-down":"<path d=\"m6 9 6 6 6-6\"/>","x":"<path d=\"M18 6 6 18\"/><path d=\"m6 6 12 12\"/>","moon":"<path d=\"M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401\"/>","monitor-down":"<path d=\"M12 13V7\"/><path d=\"m15 10-3 3-3-3\"/><rect width=\"20\" height=\"14\" x=\"2\" y=\"3\" rx=\"2\"/><path d=\"M12 17v4\"/><path d=\"M8 21h8\"/>","star":"<path d=\"M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z\"/>","square-plus":"<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\"/><path d=\"M8 12h8\"/><path d=\"M12 8v8\"/>","rotate-cw":"<path d=\"M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8\"/><path d=\"M21 3v5h-5\"/>","bookmark":"<path d=\"M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z\"/>","lock":"<rect width=\"18\" height=\"11\" x=\"3\" y=\"11\" rx=\"2\" ry=\"2\"/><path d=\"M7 11V7a5 5 0 0 1 10 0v4\"/>","signpost":"<path d=\"M12 13v8\"/><path d=\"M12 3v3\"/><path d=\"M2.354 10.354a1.207 1.207 0 0 1 0-1.708l2.06-2.06A2 2 0 0 1 5.828 6h12.344a2 2 0 0 1 1.414.586l2.06 2.06a1.207 1.207 0 0 1 0 1.708l-2.06 2.06a2 2 0 0 1-1.414.586H5.828a2 2 0 0 1-1.414-.586z\"/>","layers":"<path d=\"M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z\"/><path d=\"M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12\"/><path d=\"M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17\"/>","copy":"<rect width=\"14\" height=\"14\" x=\"8\" y=\"8\" rx=\"2\" ry=\"2\"/><path d=\"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2\"/>","printer":"<path d=\"M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2\"/><path d=\"M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6\"/><rect x=\"6\" y=\"14\" width=\"12\" height=\"8\" rx=\"1\"/>","book-open":"<path d=\"M12 5v16\"/><path d=\"M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z\"/>","arrow-up":"<path d=\"m5 12 7-7 7 7\"/><path d=\"M12 19V5\"/>","calendar":"<path d=\"M8 2v3\"/><path d=\"M16 2v3\"/><rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"2\"/><path d=\"M3 9h18\"/>","sun":"<circle cx=\"12\" cy=\"12\" r=\"4\"/><path d=\"M12 2v2\"/><path d=\"M12 20v2\"/><path d=\"m4.93 4.93 1.41 1.41\"/><path d=\"m17.66 17.66 1.41 1.41\"/><path d=\"M2 12h2\"/><path d=\"M20 12h2\"/><path d=\"m6.34 17.66-1.41 1.41\"/><path d=\"m19.07 4.93-1.41 1.41\"/>","hourglass":"<path d=\"M5 22h14\"/><path d=\"M5 2h14\"/><path d=\"M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22\"/><path d=\"M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2\"/>","notebook-text":"<path d=\"M2 6h4\"/><path d=\"M2 10h4\"/><path d=\"M2 14h4\"/><path d=\"M2 18h4\"/><rect width=\"16\" height=\"20\" x=\"4\" y=\"2\" rx=\"2\"/><path d=\"M9.5 8h5\"/><path d=\"M9.5 12H16\"/><path d=\"M9.5 16H14\"/>","folder-kanban":"<path d=\"M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z\"/><path d=\"M8 10v4\"/><path d=\"M12 10v2\"/><path d=\"M16 10v6\"/>","settings":"<path d=\"M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/>","clock":"<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"M12 6v6l4 2\"/>","volume-2":"<path d=\"M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z\"/><path d=\"M16 9a5 5 0 0 1 0 6\"/><path d=\"M19.364 18.364a9 9 0 0 0 0-12.728\"/>","link-2":"<path d=\"M9 17H7A5 5 0 0 1 7 7h2\"/><path d=\"M15 7h2a5 5 0 1 1 0 10h-2\"/><line x1=\"8\" x2=\"16\" y1=\"12\" y2=\"12\"/>","a-large-small":"<path d=\"m15 16 2.536-7.328a1.02 1.02 1 0 1 1.928 0L22 16\"/><path d=\"M15.697 14h5.606\"/><path d=\"m2 16 4.039-9.69a.5.5 0 0 1 .923 0L11 16\"/><path d=\"M3.304 13h6.392\"/>","list":"<path d=\"M3 5h.01\"/><path d=\"M3 12h.01\"/><path d=\"M3 19h.01\"/><path d=\"M8 5h13\"/><path d=\"M8 12h13\"/><path d=\"M8 19h13\"/>","undo-2":"<path d=\"M9 14 4 9l5-5\"/><path d=\"M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11\"/>","info":"<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"M12 16v-4\"/><path d=\"M12 8h.01\"/>","pencil":"<path d=\"M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z\"/><path d=\"m15 5 4 4\"/>"};
  // Hive (components/bottom-nav.tsx): a hive cell with a lightning-shaped pen.
  ICONS.hive = '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M13.46 5.96L9.45 12.93L12.17 12.93L9.88 18.03L15 11.65L12.92 11.65L15.34 7.44Z" fill="currentColor" stroke-width="1"/>';
  const STAR = "<clipPath id=\"mkSc\"><circle cx=\"142.72\" cy=\"100\" r=\"14\"/><circle cx=\"78.64\" cy=\"137\" r=\"14\"/><circle cx=\"78.64\" cy=\"63\" r=\"14\"/></clipPath><mask id=\"mkS\" maskUnits=\"userSpaceOnUse\" x=\"-20\" y=\"-20\" width=\"240\" height=\"240\"><rect x=\"-20\" y=\"-20\" width=\"240\" height=\"240\" fill=\"#fff\"/><g clip-path=\"url(#mkSc)\"><polygon points=\"100,174 35.91,63 164.09,63\" fill=\"none\" stroke=\"#000\" stroke-width=\"15\" stroke-linejoin=\"round\"/></g></mask><g class=\"dn\"><polygon class=\"band\" points=\"100,174 35.91,63 164.09,63\"/></g><g class=\"up\" mask=\"url(#mkS)\"><polygon class=\"halo\" points=\"100,26 164.09,137 35.91,137\"/><polygon class=\"band\" points=\"100,26 164.09,137 35.91,137\"/></g><g class=\"eye\"><path class=\"ew\" d=\"M100 74.02A30 30 0 0 1 100 125.98A30 30 0 0 1 100 74.02Z\"/><circle class=\"ei\" cx=\"100\" cy=\"100\" r=\"11\"/><circle class=\"ep\" cx=\"100\" cy=\"100\" r=\"4.6\"/><circle class=\"eg\" cx=\"103.6\" cy=\"95.6\" r=\"2.2\"/></g>";
  let vars = {};
  try { vars = (window.__hyperframes && window.__hyperframes.getVariables && window.__hyperframes.getVariables()) || {}; } catch { vars = {}; }
  const theme = vars.theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = theme;

  document.querySelectorAll("[data-icon]").forEach((el) => {
    el.classList.add("ico");
    el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${el.dataset.w || 2}" stroke-linecap="round" stroke-linejoin="round">${ICONS[el.dataset.icon] || ""}</svg>`;
  });
  document.querySelectorAll("[data-star]").forEach((el, i) => {
    el.innerHTML = `<svg class="mk" viewBox="0 0 200 200" width="100%" height="100%">${STAR.replaceAll("mkS", "mkS" + i)}</svg>`;
  });

  const cam = document.getElementById("cam");
  const W = Number(document.getElementById("root").dataset.width);
  const H = Number(document.getElementById("root").dataset.height);
  const q = (t) => (typeof t === "string" ? document.querySelector(t) : t);

  /** The centre of an element in screen (cam) units, measured before the camera moves. */
  function at(target, dx = 0, dy = 0) {
    const r = q(target).getBoundingClientRect(), c = cam.getBoundingClientRect();
    const s = Number(gsap.getProperty(cam, "scaleX")) || 1;
    return { x: (r.left - c.left + r.width / 2) / s + dx, y: (r.top - c.top + r.height / 2) / s + dy };
  }

  /** Camera framing: point (x, y) of the screen at the canvas centre, at scale s. */
  const frame = (x, y, s) => ({ x: W / 2 - x * s, y: H / 2 - y * s, scale: s });
  function shot(tl, x, y, s, t, dur = 0.8, ease = "power3.inOut") {
    const f = frame(x, y, s);
    if (dur === 0 && t === 0) gsap.set(cam, f); else if (dur === 0) tl.set(cam, f, t); else tl.to(cam, { ...f, duration: dur, ease }, t);
  }

  /** The finger glides to a target and presses it at time t. Returns where it pressed. */
  function tap(tl, target, t, opt = {}) {
    const p = typeof target === "object" && "x" in target ? target : at(target, opt.dx, opt.dy);
    const move = opt.move ?? 0.5;
    tl.to("#finger", { x: p.x, y: p.y, duration: move, ease: "power2.inOut" }, t - move - 0.05);
    tl.to("#finger .tip", { scale: 0.8, duration: 0.09, ease: "power2.in" }, t);
    tl.to("#finger .tip", { scale: 1, duration: 0.22, ease: "power2.out" }, t + 0.1);
    tl.fromTo("#finger .rip", { scale: 0.6, opacity: 0.7 }, { scale: 2.1, opacity: 0, duration: 0.55, ease: "power2.out" }, t);
    return p;
  }
  function fingerIn(tl, from, t) {
    const p = typeof from === "object" && "x" in from ? from : at(from);
    gsap.set("#finger", { x: p.x, y: p.y });
    tl.fromTo("#finger", { opacity: 0 }, { opacity: 1, duration: 0.3 }, t);
  }
  const fingerOut = (tl, t) => tl.to("#finger", { opacity: 0, duration: 0.3 }, t);

  /** The pointer glides to a target and clicks at time t. */
  function click(tl, target, t, opt = {}) {
    const p = typeof target === "object" && "x" in target ? target : at(target, opt.dx, opt.dy);
    const move = opt.move ?? 0.55;
    tl.to("#pointer", { x: p.x, y: p.y, duration: move, ease: "power2.inOut" }, t - move - 0.05);
    tl.to("#pointer svg", { scale: 0.86, duration: 0.08 }, t);
    tl.to("#pointer svg", { scale: 1, duration: 0.18 }, t + 0.09);
    tl.fromTo("#pointer .rip", { scale: 0.5, opacity: 0.8 }, { scale: 1.8, opacity: 0, duration: 0.5, ease: "power2.out" }, t);
    return p;
  }

  /** Text that types itself out between t and t + dur. */
  function type(tl, target, text, t, dur) {
    const el = q(target), state = { n: 0 };
    el.textContent = "";
    tl.to(state, { n: text.length, duration: dur, ease: "none", onUpdate: () => { el.textContent = text.slice(0, Math.round(state.n)); } }, t);
  }

  /** A counter, e.g. the timer, as mm:ss from a to b seconds between t and t + dur. */
  function clock(tl, target, a, b, t, dur, fmt) {
    const el = q(target), s = { v: a };
    const f = fmt || ((v) => `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(Math.floor(v % 60)).padStart(2, "0")}`);
    el.textContent = f(a);
    tl.to(s, { v: b, duration: dur, ease: "none", onUpdate: () => { el.textContent = f(s.v); } }, t);
  }

  /** Fade the whole clip in at the start and out at the end, so the loop meets itself on the background. */
  function loop(tl, end) {
    tl.fromTo("#stage", { opacity: 0 }, { opacity: 1, duration: 0.35, ease: "none" }, 0);
    tl.to("#stage", { opacity: 0, duration: 0.4, ease: "none" }, end - 0.42);
  }

  /** A theme colour, e.g. css("--mfg"), for tweens that can't read CSS variables. */
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  /** Swap one text for another at time t (two stacked spans, no text tweening). Hide `to` at the start yourself. */
  function swap(tl, from, to, t, dur = 0.2) {
    tl.to(from, { opacity: 0, duration: dur }, t);
    tl.to(to, { opacity: 1, duration: dur }, t);
  }

  /** The finger presses and holds at time t: a ring fills over `hold` seconds, then it lets go. Needs .hold in #finger. */
  function hold(tl, target, t, opt = {}) {
    const p = typeof target === "object" && "x" in target ? target : at(target, opt.dx, opt.dy);
    const move = opt.move ?? 0.5, h = opt.hold ?? 0.5;
    tl.to("#finger", { x: p.x, y: p.y, duration: move, ease: "power2.inOut" }, t - move - 0.05);
    tl.to("#finger .tip", { scale: 0.8, duration: 0.1, ease: "power2.in" }, t);
    tl.fromTo("#finger .hold", { opacity: 1, "--h": 0 }, { "--h": 100, duration: h, ease: "none" }, t);
    tl.to("#finger .hold", { opacity: 0, duration: 0.15 }, t + h);
    tl.fromTo("#finger .rip", { scale: 0.6, opacity: 0.7 }, { scale: 2.1, opacity: 0, duration: 0.55, ease: "power2.out" }, t + h);
    tl.to("#finger .tip", { scale: 1, duration: 0.2, ease: "power2.out" }, t + h + (opt.lift ?? 0.25));
    return p;
  }

  /**
   * Stems from a pill to its children, as map.tsx draws them on the phone: down from under the pill, then round into
   * each child. Returns one path per child (in cam units), for an <svg class="stems">.
   */
  function stems(svg, hub, kids, colour) {
    const h = q(hub).getBoundingClientRect(), c = cam.getBoundingClientRect();
    const s = Number(gsap.getProperty(cam, "scaleX")) || 1;
    const x0 = (h.left - c.left) / s + 18, y0 = (h.bottom - c.top) / s;
    return kids.map((k) => {
      const r = q(k).getBoundingClientRect();
      const x1 = (r.left - c.left) / s, y1 = (r.top - c.top + r.height / 2) / s;
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", `M${x0},${y0} L${x0},${y1 - 14} C${x0},${y1 - 3} ${x0 + 4},${y1} ${x0 + 14},${y1} L${x1},${y1}`);
      p.setAttribute("stroke", colour);
      p.setAttribute("pathLength", "1");
      q(svg).append(p);
      return p;
    });
  }

  window.kit = { hold, stems, css, swap, theme, W, H, at, frame, shot, tap, fingerIn, fingerOut, click, type, clock, loop };
})();
