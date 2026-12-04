// Request pieces shared by the task routes (route files may only export handlers).
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

export const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
export const Time = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, "HH:MM");
export const RepeatBody = z.strictObject({ every: z.number().int().min(1).max(99), unit: z.enum(["day", "week", "month", "year"]) });

/** He chose this task's list himself (moved it, or made it inside a list): the nightly filing tidy never moves it. */
export async function markHisPick(supabase: SupabaseClient, ids: string[]) {
  if (!ids.length) return;
  const { error } = await supabase.from("items").update({ project_by_him: true }).in("id", ids);
  if (error) console.error(JSON.stringify({ route: "tasks", markHisPick: error.message }));   // the move itself already saved
}

/** He moved a task to another list: his pick, and its ledger lines (and its steps') follow it, so reviews count it there. */
export async function movedByHim(supabase: SupabaseClient, id: string, projectId: string | null) {
  await markHisPick(supabase, [id]);
  const steps = await supabase.from("items").select("id").eq("parent_id", id);
  const { error } = await supabase.from("events").update({ project_id: projectId })
    .in("item_id", [id, ...(steps.data ?? []).map((s) => s.id as string)]);
  if (error) console.error(JSON.stringify({ route: "tasks", movedByHim: error.message }));
}
