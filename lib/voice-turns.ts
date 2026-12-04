/**
 * One Saxi voice at a time (his bug of 7 Nov: after a debrief the answer and the questions spoke over each other).
 * A card takes its turn when it mounts, so voices play in the order the cards appear; a voice that isn't ready
 * holds the line until it plays, is stopped, or gives its turn up. A tap plays at once and stops whatever is playing.
 */
type Player = Pick<HTMLAudioElement, "play" | "pause" | "addEventListener">;

let tail: Promise<void> = Promise.resolve();
let current: Player | null = null;

/** Plays now, stopping any other Saxi voice. For taps. */
export function playNow(a: Player): Promise<void> {
  if (current && current !== a) current.pause();
  current = a;
  return a.play();
}

/** Reserve the next turn. `play` waits for the voices before it; `cancel` gives the turn up (unmount, error, no autoplay). */
export function takeTurn() {
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const before = tail;
  tail = before.then(() => mine);
  let cancelled = false;
  return {
    async play(a: Player): Promise<boolean> {
      await before;
      if (cancelled) return false;
      a.addEventListener("pause", release, { once: true });   // also fires when it ends
      a.addEventListener("ended", release, { once: true });
      try {
        await playNow(a);
        return true;
      } catch (e) {
        release();
        throw e;
      }
    },
    cancel() {
      cancelled = true;
      release();
    },
  };
}
