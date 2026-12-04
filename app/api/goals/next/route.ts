import { z } from "zod";
import { generateJsonWithFallback } from "@/lib/ai/json";
import { briefBlock } from "@/lib/brief";
import { loadJson, personalPrompt } from "@/lib/prompts";
import { createClient, getUserId } from "@/lib/supabase/server";
import { calendarBlock, localDay, nowLine } from "@/lib/time";
import { oops } from "@/lib/oops";

export const maxDuration = 60;

const Body = z.object({
  qa: z.array(z.object({ q: z.string().max(400), a: z.string().max(5_000) })).min(1).max(8),
  finish: z.boolean().default(false),
});
const Day = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/).catch("");
const Turn = z.object({
  done: z.boolean(),
  question: z.string(),
  goals: z.array(z.object({ title: z.string().trim().min(1).max(120), due_date: Day })).max(5),
  note_title: z.string(),
  note_body: z.string(),
});

/**
 * The goals interview (Upgrades A10): his answers so far → Saxi's next question, or, when enough is said (or he asks
 * to finish, or after 5 answers), the goals and a "Goals and plan" note for him to look over before anything is saved.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  const { qa, finish } = body.data;

  const [settings, goals, projects] = await Promise.all([
    supabase.from("settings").select("brief").maybeSingle(),
    supabase.from("items").select("title, due_date").eq("kind", "goal").eq("status", "open"),
    supabase.from("projects").select("name").eq("status", "active").order("name"),
  ]);
  const now = new Date();
  const prompt = await personalPrompt("goals-interview.v2");
  const user = [
    nowLine(now),
    "CALENDAR:", calendarBlock(localDay(now)),
    briefBlock(settings.data?.brief),
    `OPEN GOALS: ${JSON.stringify(goals.data ?? [])}`,
    `ACTIVE PROJECTS: ${JSON.stringify((projects.data ?? []).map((p) => p.name))}`,
    `FINISH: ${finish || qa.length >= 5 ? "yes" : "no"}`,
    "THE INTERVIEW SO FAR:",
    ...qa.map((x, i) => `${i + 1}. Saxi asked: ${x.q}\n   They answered: ${x.a}`),
  ].join("\n");
  try {
    const { value, usage } = await generateJsonWithFallback(
      { system: prompt.body, user, schema: loadJson<object>("goals-interview.v1.schema.json") },
      (text) => Turn.parse(JSON.parse(text)),
    );
    const done = value.done || finish || qa.length >= 5 || !value.question.trim();
    return Response.json({ ...value, done, prompt: prompt.id, model: usage.model });
  } catch (e) {
    return oops("goals/next", e, 502, "Saxi couldn't think of the next step.");
  }
}
