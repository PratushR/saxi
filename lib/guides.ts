import { storeFor } from "@/lib/stores";

/**
 * The guide clips: short silent loops that show a feature being used (his note "Saxi deploy 2026-10-31" → Onboarding:
 * "cheatcodes" with motion-graphic demos, one feature at a time, install first). Made in video/guides with HyperFrames,
 * rendered to public/guides/<id>-<light|dark>.mp4 by tools/render-guides.ts. Shown on the welcome step (install), once on
 * a screen's first visit (components/guides.tsx), and all together in More → Cheatcodes.
 */
export type GuideId = "install-android" | "install-iphone" | "install-iphone-chrome" | "install-laptop" | "debrief" | "timeline-zoom"
  | "timer" | "tasks" | "swipe-tabs" | "notes" | "hive-views" | "map-fold" | "map-ties" | "reader" | "note-holds" | "keys";
export type Guide = { id: GuideId; title: string; line: string; wide?: boolean };

export const GUIDE_GROUPS: { label: string; guides: Guide[] }[] = [
  {
    label: "Get set up",                                      // the phones' three: only on a copy without store apps (lib/stores.ts)
    guides: [
      { id: "install-android", title: "Install on Android", line: "In Chrome: the ⋮ menu → Add to home screen → Install." },
      { id: "install-iphone", title: "Install on iPhone (Safari)", line: "In Safari: ⋯ → Share → Add to Home Screen → Add." },
      { id: "install-iphone-chrome", title: "Install on iPhone (Chrome)", line: "In Chrome: Share at the end of the address bar → Add to Home Screen → Add." },
      { id: "install-laptop", title: "Install on a laptop", line: "In Chrome: ⋮ → Cast, save and share → Install Saxi… → Install. In Edge: ⋯ → Apps → Install Saxi.", wide: true },
    ],
  },
  {
    label: "Saxi",
    guides: [
      { id: "debrief", title: "Talk for a minute", line: "Tap the dial and say what got done, what moved and what's next. Saxi sorts it; one tap puts it on your timeline." },
      { id: "timeline-zoom", title: "Pinch the Timeline", line: "Fingers apart go into the day under them; together step out to the week, the month and the year. On a laptop: Ctrl + scroll." },
    ],
  },
  {
    label: "Quest",
    guides: [
      { id: "timer", title: "Time what you're doing", line: "Tap ▶ on a pick to start. Tap the clock to stop: the session lands in Today." },
      { id: "tasks", title: "Say tasks the way you'd say them", line: "One sentence can hold several tasks: Saxi splits them and reads each one's day. Tap the circle when one's done." },
      { id: "swipe-tabs", title: "Swipe between Timer and Tasks", line: "Slide the screen sideways to move between them." },
    ],
  },
  {
    label: "Hive",
    guides: [
      { id: "notes", title: "Notes that file themselves", line: "Write or talk. Overnight, Saxi gives each note a title and a topic." },
      { id: "hive-views", title: "Three ways to see your notes", line: "The icons at the top switch between the outline, the map and recent first. In the outline, a chevron opens a topic in place." },
      { id: "map-fold", title: "Fold a branch of the map", line: "Hold a topic to fold it into one pill with its count; hold again to open it. A tap opens the topic with the librarian's summary." },
      { id: "map-ties", title: "See what a note is tied to", line: "Hold a note on the map: the notes it's linked to light up and a preview shows. Tap the preview to open it. On a laptop, rest the pointer on it." },
      { id: "reader", title: "Read a note in flow", line: "▶ in a note's toolbar reads it a block at a time. A tap shows the whole block, the next tap moves on, ‹ goes back." },
      { id: "note-holds", title: "Hold for more", line: "While writing a note: hold the list button for today's date in the title. Tap Undo to undo; hold it to redo." },
      { id: "keys", title: "Keyboard cheatcodes", line: "In a note on the laptop: Ctrl+R today's date · Ctrl+B bold · Alt+↑ or ↓ moves a line · Tab indents. ⌘ instead of Ctrl on a Mac.", wide: true },
    ],
  },
];

const ALL = new Map(GUIDE_GROUPS.flatMap((g) => g.guides).map((g) => [g.id, g]));
export const guide = (id: GuideId): Guide => ALL.get(id)!;

/** A screen's guide shows once ever, and no more than one guide a day, so a new person meets one feature at a time. */
export function shouldShowGuide(seen: boolean, lastShownDay: string | null, today: string): boolean {
  return !seen && lastShownDay !== today;
}

/**
 * The install clip for this device and browser. Chrome on iOS says "CriOS": about 1 in 5 iPhone users browse with it
 * (4 in 10 in India, StatCounter 2026), and its steps differ from Safari's.
 */
export function installGuideFor(userAgent: string, touchPoints = 0): GuideId {
  const device = storeFor(userAgent, touchPoints);
  if (device === "ios") return /CriOS/.test(userAgent) ? "install-iphone-chrome" : "install-iphone";
  return device === "android" ? "install-android" : "install-laptop";
}
