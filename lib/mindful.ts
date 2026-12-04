// Words for the wait while a recording is turned into text (Pratush, 2026-10-13: "instead of Transcribing, something
// that evokes mindfulness"; then "it doesn't always have to be take a deep breath in… keep it engaging and
// unpredictable", with quick practices from the Vigyan Bhairav Tantra; then "remove the attribution… just the matter
// or quote is enough"). Every line is in our own words: the practices and the three scripture lines are paraphrases,
// since published translations are under copyright. Sources stay here, never on screen.

/** Quick practices from the Vigyan Bhairav Tantra's 112: the ones a few seconds can hold. */
const PRACTICES = [
  "Breathe in, and catch the moment it turns into the out-breath.",
  "After the out-breath, rest in the pause before the next one comes.",
  "Listen to the farthest sound you can hear, until it fades.",
  "Feel the space around you: behind, above, on every side at once.",
  "Look at one thing near you, softly, and stay with it.",
  "Let your attention rest in the centre of your chest.",
  "Feel the whole body at once, from the inside.",
  "Hum a long Om inside. Rest in the silence after it.",
  "Catch the gap between this thought and the next.",
  "Feel the body held by what's beneath you.",
  "Picture a clear, open sky. Let the body be that open.",
  "Remember a moment of real joy. Feel it in the body now.",
  "Wherever your attention is right now, let it rest there.",
  "Close your eyes for one breath, and look into the dark.",
];

/** Breath and body. */
const BODY = [
  "Take a deep breath in… and let it go slowly.",
  "Let your shoulders drop.",
  "Breathe out a little longer than you breathe in.",
  "Notice the breath, without changing it.",
  "Unclench your jaw. Soften your eyes.",
];

/** Reflections on the witness. */
const REFLECTIONS = [
  "You are not your thoughts. You are the one who sees them.",
  "Thoughts come and go. The witness remains.",
  "Who is aware, right now?",
  "You are the one witness of everything, and ever free.",                 // Ashtavakra Gita 1.7
  "Watch the mind the way the sky watches clouds.",
  "Like a lamp in a windless place, a still mind does not flicker.",        // Bhagavad Gita 6.19
  "Between one thought and the next, there is you.",
  "That by which the eye sees cannot itself be seen.",                      // Kena Upanishad 1.6
  "Nothing to fix. Nothing to do. Just this breath.",
  "Rest as the awareness in which all of this appears.",
  "Who is listening to these words?",
];

const ALL = [...PRACTICES, ...BODY, ...REFLECTIONS];

/** Short lines, for a wait shown in one line of a screen. */
export const SHORT = [
  "Take a deep breath in…",
  "Let your shoulders drop.",
  "Feel the pause after the out-breath.",
  "Listen to the farthest sound.",
  "Feel the space around you.",
  "Rest in the centre of your chest.",
  "Catch the gap between thoughts.",
  "Who is aware, right now?",
  "Notice this breath.",
  "Soften your eyes.",
];

export const LINE_MS = 7000;
export const SHORT_MS = 4000;

/** A repeatable random sequence from a string (mulberry32 on the string's hash). */
function random(seed: string) {
  let a = 0;
  for (const c of seed) a = (Math.imul(a, 31) + c.charCodeAt(0)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every line once, shuffled by `seed` (the recording's id): each wait opens and runs differently, and never reshuffles. */
export function mindfulOrder(seed: string): string[] {
  const next = random(seed);
  const out = [...ALL];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
