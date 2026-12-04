// Gemini for the Tasks screen, with Sakshi's fallback chain: tasks from his words (typed or said), and the first
// steps for a task that keeps slipping. Every output is Zod-checked; ids and dates the model invents are dropped.
import { z } from "zod";
import { generateJsonWithFallback, type Provider } from "@/lib/ai/json";
import { loadJson, personalPrompt } from "@/lib/prompts";
import { calendarBlock, localDay, nowLine } from "@/lib/time";

export type ProjectRef = { id: string; name: string; aliases: string[]; description?: string | null };
export type NewTask = { title: string; notes?: string; project_id: string | null; due_date: string | null; due_time: string | null };

const Words = z.strictObject({
  tasks: z.array(z.strictObject({
    title: z.string().trim().min(1).transform((s) => s.slice(0, 500)),
    notes: z.string().trim().transform((s) => s.slice(0, 20_000)),
    due_date: z.string(),
    due_time: z.string(),
    project_id: z.string(),
  })).min(1).max(20),
});
const Steps = z.strictObject({ steps: z.array(z.string().trim().min(1).transform((s) => s.slice(0, 120))).min(1).max(5) });

const realDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/** "call landlord fri, and buy ink" → two tasks with their days, times and projects. Days before today are dropped. */
export async function parseTasks(text: string, projects: ProjectRef[], now = new Date(), opts: { provider?: Provider } = {}) {
  const prompt = await personalPrompt("add-tasks.v3");
  const today = localDay(now);
  const { value, usage, fallbackFrom } = await generateJsonWithFallback(
    {
      system: prompt.body,
      user: [nowLine(now), `CALENDAR:\n${calendarBlock(today)}`, `PROJECTS: ${JSON.stringify(projects)}`, `WORDS:\n"""\n${text.trim()}\n"""`].join("\n\n"),
      schema: loadJson<object>("add-tasks.v1.schema.json"),
    },
    (t) => Words.parse(JSON.parse(t)),
    opts,
  );
  const ids = new Set(projects.map((p) => p.id));
  const tasks: NewTask[] = value.tasks.map((t) => {
    const day = realDay(t.due_date) && t.due_date >= today ? t.due_date : null;
    return {
      title: t.title.replace(/\.$/, ""),
      ...(t.notes && { notes: t.notes }),
      project_id: ids.has(t.project_id) ? t.project_id : null,              // never an invented id
      due_date: day,
      due_time: day && /^([01]\d|2[0-3]):[0-5]\d$/.test(t.due_time) ? t.due_time : null,   // a time needs a day
    };
  });
  return { tasks, models: { ...usage, prompt: prompt.id, fallback_from: fallbackFrom } };
}

/** 2 or 3 small first steps for a task, skipping steps it already has. */
export async function breakdownSteps(task: { title: string; notes: string | null; project: string | null; existing: string[] }, opts: { provider?: Provider } = {}) {
  const prompt = await personalPrompt("breakdown.v2");
  const { value, usage, fallbackFrom } = await generateJsonWithFallback(
    {
      system: prompt.body,
      user: [
        `TASK: ${task.title}`,
        task.project && `PROJECT: ${task.project}`,
        task.notes && `DETAILS:\n${task.notes}`,
        task.existing.length > 0 && `STEPS ALREADY THERE:\n${task.existing.map((s) => `- ${s}`).join("\n")}`,
      ].filter(Boolean).join("\n\n"),
      schema: loadJson<object>("breakdown.v1.schema.json"),
    },
    (t) => Steps.parse(JSON.parse(t)),
    opts,
  );
  return { steps: value.steps.map((s) => s.replace(/\.$/, "")).slice(0, 3), models: { ...usage, prompt: prompt.id, fallback_from: fallbackFrom } };
}
