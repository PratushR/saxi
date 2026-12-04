"use client";

import { useRouter } from "next/navigation";
import { AskAnswer } from "@/components/ask-answer";
import { createClient } from "@/lib/supabase/client";

/**
 * "Talk it through" under a weekly or monthly review (Upgrades A9): what he says becomes a debrief of kind review,
 * tied to this review, so "move those two to Monday" finds the tasks it means. It opens on the usual review screen.
 */
export function TalkThrough({ reviewId, period }: { reviewId: string; period: "week" | "month" }) {
  const router = useRouter();
  return (
    <AskAnswer label="Talk it through"
      questions={[period === "week" ? "What stood out this week, and what should next week hold?" : "How did the month go, and what should next month be about?"]}
      onSend={async (transcript) => {
        const id = crypto.randomUUID();
        const { error } = await createClient().from("entries").insert({ id, kind: "review", source: "text", transcript, review_id: reviewId });
        if (error) return error.message;
        const res = await fetch(`/api/entries/${id}/process`, { method: "POST" });
        if (!res.ok && res.status !== 409) return "Saved, but Saxi couldn't start reading it. Open it from the timeline to retry.";
        router.push(`/entries/${id}`);
        return null;
      }} />
  );
}
