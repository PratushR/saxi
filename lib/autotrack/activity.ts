// Automatic time tracking, the pure parts (client-safe). The PC's watcher sends windows: a program and its title from
// a start to an end. Here they become stretches of work, lines for the model, sessions that tile a stretch, and
// what a session's sheet shows. Times are epoch ms inside, ISO strings at the edges.

/** `screen`: words the PC read off the window (scrubbed there), when it reads the screen. */
export type Activity = { app: string; title: string; screen?: string | null; started_at: string; ended_at: string };
export type Span = { start: number; end: number };
export type Line = { app: string; title: string; screen?: string; start: number; end: number };

/** What the tracking sheet can ask for (/api/activity/tracking). */
export const TRACK_ACTIONS = ["pause", "off", "on", "screen-on", "screen-off"] as const;
export type TrackAction = (typeof TRACK_ACTIONS)[number];

/** Two windows' screen words as one: the first's, then the second's words it didn't have, at most `cap` characters. */
export function mergeScreen(a: string | undefined, b: string | undefined, cap = 240): string | undefined {
  if (!a || !b) return (a || b)?.slice(0, cap) || undefined;
  const had = new Set(a.toLowerCase().split(/\s+/));
  const extra = b.split(/\s+/).filter((w) => !had.has(w.toLowerCase())).join(" ");
  return (extra ? `${a} / ${extra}` : a).slice(0, cap);
}

// The watcher scrubs the words it reads off a screen before they leave the computer (desktop/saxi-watcher.py: SECRET,
// SCRUB, NUMBER_WORDS, scrub). The same rules run again here, so the words of an older watcher, whose rules were
// looser, are held to them too, and so is anything sent with a watcher's token by something else. Keep the two in step.
const SECRET = new RegExp([
  "pass ?(word|code|phrase|key)|\\bpass\\b|passwd|\\bpwd\\b|credential|\\botp\\b|one[- ]time|\\bpin\\b|cvv|\\bcvc\\b|card|\\bvisa\\b",
  "mastercard|\\bamex\\b|rupay|expir|\\bexp\\b|account (no|number)|\\bifsc\\b|\\biban\\b|\\bswift\\b|routing|sort code",
  "api[ _-]?key|secret|token|bearer|private key|recovery|mnemonic|seed phrase|verif|authenticat|\\b2fa\\b|\\bmfa\\b",
  "security (code|question)|aadhaar|\\bpan\\b|\\bssn\\b|social security|sign ?in|log ?in|user ?name|balance|\\bupi\\b",
].join("|"), "i");
const CODE = /\d|[@₹$€£¥₩₽!#%^&*=+~|\\<>]|.{25,}/;
const NUMBER_WORDS = new Set(("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen "
  + "eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand lakh lakhs crore crores million billion").split(" "));
const JOINS = new Set(["|", "·", "/"]);  // what the watcher puts between its lines, before its frequent words, and between two reads

/**
 * Screen words as Saxi keeps them: a part about a secret (a password, a card, a code, a sign-in) goes whole; of the
 * rest, every word holding a digit, an @, a sign of money or a mark codes are made of goes, and numbers written as words.
 */
export function scrubScreen(screen: string): string {
  const parts: string[][] = [[]];
  const joins: string[] = [];
  for (const word of screen.split(/\s+/).filter(Boolean)) {
    if (JOINS.has(word)) {
      joins.push(word);
      parts.push([]);
    } else parts.at(-1)!.push(word);
  }
  let out = "";
  parts.forEach((part, i) => {
    if (SECRET.test(part.join(" "))) return;
    const text = part.filter((w) => !CODE.test(w) && !NUMBER_WORDS.has(w.toLowerCase().replace(/^[.,:;!?()]+|[.,:;!?()]+$/g, ""))).join(" ");
    if (text) out += (out ? ` ${joins[i - 1] ?? "/"} ` : "") + text;
  });
  return out;
}

export const DAY_MS = 86_400_000;
export const GAP_MS = 5 * 60_000;        // nothing in front for this long ends a stretch (Rize treats idle as a break)
export const SETTLE_MS = 5 * 60_000;     // a stretch is filed once nothing new has come for this long
export const MIN_MS = 5 * 60_000;        // shorter pieces don't become sessions
const NOISE_MS = 20_000;                 // a window in front for less than this is a pass-through

const ms = (iso: string) => Date.parse(iso);
const iso = (t: number) => new Date(t).toISOString();

// ---- names ----

const KNOWN: Record<string, string> = {
  "code.exe": "VS Code", "cursor.exe": "Cursor", "windsurf.exe": "Windsurf", "chrome.exe": "Chrome", "msedge.exe": "Edge",
  "firefox.exe": "Firefox", "brave.exe": "Brave", "arc.exe": "Arc", "opera.exe": "Opera", "windowsterminal.exe": "Terminal",
  "powershell.exe": "PowerShell", "pwsh.exe": "PowerShell", "cmd.exe": "Command Prompt", "explorer.exe": "File Explorer",
  "winword.exe": "Word", "excel.exe": "Excel", "powerpnt.exe": "PowerPoint", "outlook.exe": "Outlook", "olk.exe": "Outlook",
  "onenote.exe": "OneNote", "ms-teams.exe": "Teams", "teams.exe": "Teams", "zoom.exe": "Zoom", "slack.exe": "Slack",
  "discord.exe": "Discord", "whatsapp.exe": "WhatsApp", "whatsapp.root.exe": "WhatsApp", "telegram.exe": "Telegram",
  "spotify.exe": "Spotify", "notion.exe": "Notion", "obsidian.exe": "Obsidian", "figma.exe": "Figma", "claude.exe": "Claude",
  "chatgpt.exe": "ChatGPT", "acrobat.exe": "Acrobat", "acrord32.exe": "Acrobat Reader", "vlc.exe": "VLC",
  "notepad.exe": "Notepad", "notepad++.exe": "Notepad++", "photoshop.exe": "Photoshop", "premiere pro.exe": "Premiere Pro",
  "capcut.exe": "CapCut", "resolve.exe": "DaVinci Resolve", "obs64.exe": "OBS", "postman.exe": "Postman",
};

/** "Code.exe" → "VS Code"; an unknown program keeps its name without ".exe". */
export function appName(exe: string): string {
  return KNOWN[exe.toLowerCase()] ?? exe.replace(/\.exe$/i, "");
}

/** A window title without the program's own name on the end ("… - Google Chrome", "… and 3 more pages"). */
export function cleanTitle(title: string): string {
  return title
    .replace(/\s+[-—–]\s+(Google Chrome|Microsoft\W{0,2}Edge|Mozilla Firefox|Brave|Opera|Visual Studio Code|Cursor|Windsurf)$/i, "")
    .replace(/\s+[-—–]\s+(Personal|Work|Profile \d+)$/i, "")
    .replace(/ and \d+ more pages?$/i, "")
    .trim();
}

// ---- stretches ----

/** Activity grouped into stretches of work: a pause of `gap` or more starts a new one. */
export function stretches<T extends Activity>(events: T[], gap = GAP_MS): (Span & { events: T[] })[] {
  const out: (Span & { events: T[] })[] = [];
  for (const e of [...events].sort((a, b) => ms(a.started_at) - ms(b.started_at))) {
    const [s, t] = [ms(e.started_at), ms(e.ended_at)];
    const last = out.at(-1);
    if (last && s - last.end < gap) {
      last.end = Math.max(last.end, t);
      last.events.push(e);
    } else out.push({ start: s, end: t, events: [e] });
  }
  return out;
}

/** The parts of a span that none of the busy spans cover. */
export function subtract(span: Span, busy: Span[]): Span[] {
  let parts = [span];
  for (const b of busy) {
    parts = parts.flatMap((p) => (b.end <= p.start || b.start >= p.end ? [p] : [
      ...(b.start > p.start ? [{ start: p.start, end: b.start }] : []),
      ...(b.end < p.end ? [{ start: b.end, end: p.end }] : []),
    ]));
  }
  return parts;
}

/** Events cut to a span; the ones outside it dropped. */
export function clip<T extends Activity>(events: T[], span: Span): T[] {
  return events.flatMap((e) => {
    const [s, t] = [Math.max(ms(e.started_at), span.start), Math.min(ms(e.ended_at), span.end)];
    return t > s ? [{ ...e, started_at: iso(s), ended_at: iso(t) }] : [];
  });
}

/**
 * The part of a window outside a pause (or a turned-off stretch, until = Infinity), or null when none is left.
 * Saxi keeps nothing from while tracking was paused, even what the watcher saw before it heard about the pause.
 */
export function outsidePause(start: number, end: number, from: number | null, until: number | null): Span | null {
  if (from === null || until === null || end <= from || start >= until) return end >= start ? { start, end } : null;
  if (start < from) return { start, end: from };
  if (end > until) return { start: until, end };
  return null;
}

// ---- lines for the model ----

function merged(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (const l of lines) {
    const prev = out.at(-1);
    if (prev && prev.app === l.app && prev.title === l.title && l.start - prev.end < GAP_MS) {
      prev.end = Math.max(prev.end, l.end);
      prev.screen = mergeScreen(prev.screen, l.screen);
    } else out.push({ ...l });
  }
  return out;
}

/**
 * What the model reads: consecutive windows with the same program and title as one line (their screen words
 * together), pass-throughs under 20 s dropped, at most `max` lines (the longest, in order).
 */
export function toLines(events: Activity[], max = 300): Line[] {
  const all = merged([...events].sort((a, b) => ms(a.started_at) - ms(b.started_at))
    .map((e) => ({ app: e.app, title: e.title, screen: e.screen || undefined, start: ms(e.started_at), end: ms(e.ended_at) })));
  let lines = merged(all.filter((l) => l.end - l.start >= NOISE_MS));
  if (!lines.length) lines = all;
  if (lines.length > max) {
    const floor = lines.map((l) => l.end - l.start).sort((a, b) => b - a)[max - 1];
    lines = lines.filter((l) => l.end - l.start >= floor).slice(0, max);
  }
  return lines;
}

// ---- the model's blocks → sessions ----

export type Block = { first_line: number; last_line: number; title: string; summary: string; project_id: string; new_project_name: string };

/**
 * The model's blocks made safe, as sessions that tile the span: in order, every line in exactly one block, each
 * starting where the one before ended, none shorter than `min` (folded into the block before it). Lines are 1-based.
 * Empty when the model gave nothing usable.
 */
export function tile<B extends Block>(blocks: B[], lines: Line[], span: Span, min = MIN_MS): (B & Span)[] {
  const n = lines.length;
  const out: (B & Span)[] = [];
  let next = 1;
  for (const b of [...blocks].filter((b) => Number.isFinite(b.last_line)).sort((a, b) => a.first_line - b.first_line)) {
    if (next > n) break;
    const last = Math.min(n, Math.max(next, Math.round(b.last_line)));
    out.push({ ...b, first_line: next, last_line: last, start: lines[next - 1].start, end: lines[last - 1].end });
    next = last + 1;
  }
  if (!out.length) return [];
  out.at(-1)!.last_line = n;
  out[0].start = span.start;
  out.at(-1)!.end = span.end;
  for (let i = 0; i < out.length - 1; i++) out[i].end = out[i + 1].start;
  const kept: (B & Span)[] = [];
  for (const b of out) {
    const prev = kept.at(-1);
    if (prev && b.end - b.start < min) Object.assign(prev, { end: b.end, last_line: b.last_line });
    else kept.push(b);
  }
  if (kept.length > 1 && kept[0].end - kept[0].start < min) {
    Object.assign(kept[1], { start: kept[0].start, first_line: kept[0].first_line });
    kept.shift();
  }
  return kept;
}

// ---- making room for his own sessions ----

/**
 * How to clear [from, to) of auto sessions when he adds or moves one of his own: drop the ones inside it, cut back the
 * ones that stick out (one that spans it keeps its longer side). His sessions win over what Saxi filed.
 */
export function makeRoom(auto: { id: string; started_at: string; ended_at: string | null }[], from: number, to: number) {
  const remove: string[] = [];
  const change: { id: string; started_at?: string; ended_at?: string }[] = [];
  for (const s of auto) {
    const [a, b] = [ms(s.started_at), s.ended_at ? ms(s.ended_at) : Infinity];
    if (b <= from || a >= to) continue;
    const [before, after] = [from - a, b - to];
    if (before < 60_000 && after < 60_000) remove.push(s.id);
    else if (before >= after) change.push({ id: s.id, ended_at: iso(from) });
    else change.push({ id: s.id, started_at: iso(to) });
  }
  return { remove, change };
}

// ---- what the Timer screen shows ----

/**
 * The stretch the PC is in, or just finished, that isn't filed yet: since when, whether it's still going (a window in
 * the last 3 minutes), the top programs; null under a minute. `settled`: some stretch is ready to be filed.
 */
export function unfiled(events: Activity[], now: number) {
  const all = stretches(events);
  const last = all.at(-1);
  const settled = all.some((s) => s.end <= now - SETTLE_MS);
  if (!last || last.end - last.start < 60_000) return { witnessing: null, settled };
  return {
    witnessing: { since: iso(last.start), until: iso(last.end), live: now - last.end < 3 * 60_000, apps: breakdown(last.events, 3).apps },
    settled,
  };
}

/** Automatic tracking as the Timer screen gets it from /api/time/sessions. paused_until "infinity" = turned off. */
export type Tracking = {
  paused_until: string | null; device: string | null; last_seen: string | null; screen: boolean;
  witnessing: ReturnType<typeof unfiled>["witnessing"]; filing: boolean;
};

// ---- what a session's sheet shows ----

/** Time per program and the windows that took the most of it, biggest first. */
export function breakdown(events: Activity[], top = 5) {
  const apps = new Map<string, number>(), titles = new Map<string, { app: string; title: string; ms: number }>();
  for (const e of events) {
    const d = Math.max(0, ms(e.ended_at) - ms(e.started_at));
    const app = appName(e.app), title = cleanTitle(e.title);
    apps.set(app, (apps.get(app) ?? 0) + d);
    if (title) {
      const k = `${app}\n${title}`;
      titles.set(k, { app, title, ms: (titles.get(k)?.ms ?? 0) + d });
    }
  }
  return {
    apps: [...apps].sort((a, b) => b[1] - a[1]).slice(0, top).map(([app, t]) => ({ app, seconds: Math.round(t / 1000) })),
    windows: [...titles.values()].sort((a, b) => b.ms - a.ms).slice(0, top).map((w) => ({ app: w.app, title: w.title, seconds: Math.round(w.ms / 1000) })),
  };
}
