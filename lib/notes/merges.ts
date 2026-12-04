// The librarian's merges, reviewed once a week (his note of 9 Nov): it merges true duplicates on its own; on Wednesday,
// Thursday and Friday Notes Home shows the week's merges with Keep / Undo. Answering all of them closes the card; on
// Saturday it's gone either way and nothing waits on it. Pure, so the phone and the tests agree.
import { addDays, dayOfWeek, localDay } from "@/lib/time";

export type Merge = { id: string; into_title: string; from_title: string; merged_at: string; answer: "keep" | "undo" | null };

const WEDNESDAY = 3, FRIDAY = 5;

/**
 * The merges this week's card shows on `today` (a Saxi day): Wednesday to Friday, the unanswered merges made on the
 * seven days before that Wednesday. A merge made Wednesday to Friday waits for next week's card, so none shows twice.
 */
export function mergesToReview<T extends Pick<Merge, "merged_at" | "answer">>(merges: T[], today: string): T[] {
  const dow = dayOfWeek(today);
  if (dow < WEDNESDAY || dow > FRIDAY) return [];
  const wednesday = addDays(today, WEDNESDAY - dow);
  const from = addDays(wednesday, -7);
  return merges.filter((m) => {
    const day = localDay(new Date(m.merged_at));
    return !m.answer && day >= from && day < wednesday;
  });
}
