import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createClient, getUserId } from "@/lib/supabase/server";
import { oops } from "@/lib/oops";

const Body = z.object({
  goals: z.array(z.object({ title: z.string().trim().min(1).max(120), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() })).max(5),
  note: z.object({ title: z.string().trim().min(1).max(120), body: z.string().trim().min(1).max(20_000) }).nullable(),
});

/** Saves what he kept from the goals interview: the goals (open items of kind goal) and the "Goals and plan" note. */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  const { goals, note } = body.data;
  if (goals.length) {
    const { error } = await supabase.from("items").insert(goals.map((g) => ({ title: g.title, kind: "goal", due_date: g.due_date })));
    if (error) return oops("goals/apply", error);
  }
  if (note) {
    const { error } = await supabase.from("notes").insert({ id: randomUUID(), title: note.title, body: note.body });
    if (error) return oops("goals/apply", error);
  }
  return Response.json({ goals: goals.length, note: Boolean(note) });
}
