// One-time import of Google Tasks from a Google Takeout export (no OAuth app needed).
// 1. takeout.google.com → Deselect all → tick Tasks → Export once → download and unzip.
// 2. Dry run:  npx tsx --env-file=.env tools/import-google-tasks.ts "<path>/Takeout/Tasks/Tasks.json"
// 3. Import:   add --apply
// Brings in every open task and tasks completed in the last 30 days (as receipts on their day), like the
// BUILD_PLAN backfill. Google's "My Tasks" list → My Tasks; other lists → the project with that name (made if
// missing). Subtasks and order are kept. Safe to re-run: tasks already imported (google_task_id) are skipped.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { localDay } from "@/lib/time";

const GTask = z.looseObject({
  id: z.string(),
  title: z.string().default(""),
  notes: z.string().optional(),
  status: z.string().optional(),            // needsAction | completed
  due: z.string().optional(),               // RFC 3339; Google keeps only the date
  completed: z.string().optional(),
  parent: z.string().optional(),
  position: z.string().optional(),
  deleted: z.boolean().optional(),
});
const Export = z.looseObject({
  items: z.array(z.looseObject({ id: z.string(), title: z.string(), items: z.array(GTask).default([]) })).default([]),
});

export type Planned = {
  google_task_id: string; google_tasklist_id: string; list: string | null; parent: string | null;
  title: string; notes: string | null; status: "open" | "done"; due_date: string | null;
  completed_at: string | null; position: number;
};

/** What to import: open tasks plus tasks done in the last 30 days, in Google's order, parents first. */
export function plan(json: unknown, now = new Date()): Planned[] {
  const since = now.getTime() - 30 * 86_400_000;
  const out: Planned[] = [];
  for (const list of Export.parse(json).items) {
    const listName = /^my tasks$/i.test(list.title.trim()) ? null : list.title.trim();
    const keep = list.items.filter((t) => !t.deleted && t.title.trim()
      && (t.status !== "completed" || (t.completed && Date.parse(t.completed) >= since)));
    const kept = new Set(keep.map((t) => t.id));
    // Positions are zero-padded digit strings: compare characters (localeCompare puts symbols before digits).
    const key = (t: { position?: string }) => t.position ?? "~";      // no position = last ("~" > digits by code)
    const order = [...keep].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    const rank = new Map(order.map((t, i) => [t.id, i + 1]));
    for (const t of [...order.filter((t) => !t.parent), ...order.filter((t) => t.parent)]) {
      out.push({
        google_task_id: t.id, google_tasklist_id: list.id, list: listName,
        parent: t.parent && kept.has(t.parent) ? t.parent : null,
        title: t.title.trim(), notes: t.notes?.trim() || null,
        status: t.status === "completed" ? "done" : "open",
        due_date: t.due ? t.due.slice(0, 10) : null,
        completed_at: t.status === "completed" ? t.completed ?? null : null,
        position: rank.get(t.id)!,
      });
    }
  }
  return out;
}

async function main() {
  const file = process.argv[2];
  const apply = process.argv.includes("--apply");
  if (!file || file.startsWith("--")) throw new Error("Give the path to Tasks.json from Google Takeout");
  const planned = plan(JSON.parse(readFileSync(file, "utf8")));
  const db = createAdminClient();
  const userId = await getOwnerId(db);
  const { data: existing } = await db.from("items").select("google_task_id").eq("user_id", userId).not("google_task_id", "is", null);
  const seen = new Set((existing ?? []).map((r) => r.google_task_id));
  const todo = planned.filter((p) => !seen.has(p.google_task_id));

  const lists = [...new Set(todo.map((p) => p.list).filter((l): l is string => !!l))];
  console.log(`${planned.length} tasks in the export (open + done in 30 days); ${todo.length} new`);
  console.log(`  open ${todo.filter((p) => p.status === "open").length}, done ${todo.filter((p) => p.status === "done").length}, subtasks ${todo.filter((p) => p.parent).length}`);
  console.log(`  lists: My Tasks${lists.length ? `, ${lists.join(", ")}` : ""}`);
  if (!apply) return console.log("Dry run. Add --apply to import.");

  const { data: projects } = await db.from("projects").select("id, name").eq("user_id", userId);
  const projectId = new Map((projects ?? []).map((p) => [p.name.toLowerCase(), p.id as string]));
  for (const name of lists) {
    if (projectId.has(name.toLowerCase())) continue;
    const { data, error } = await db.from("projects").insert({ user_id: userId, name, kind: "personal" }).select("id").single();
    if (error) throw error;
    projectId.set(name.toLowerCase(), data.id);
  }

  const ids = new Map<string, string>();           // google id → item id, so subtasks find their parent
  for (const p of todo) {                          // parents come first in the plan
    const { data, error } = await db.from("items").insert({
      user_id: userId, title: p.title, notes: p.notes, status: p.status, due_date: p.due_date, first_due_date: p.due_date,
      completed_at: p.completed_at, position: p.position, source: "google_tasks",
      project_id: p.list ? projectId.get(p.list.toLowerCase()) : null,
      parent_id: p.parent ? ids.get(p.parent) ?? null : null,
      google_task_id: p.google_task_id, google_tasklist_id: p.google_tasklist_id,
    }).select("id, project_id").single();
    if (error) throw error;
    ids.set(p.google_task_id, data.id);
    if (p.status === "done" && p.completed_at) {   // a receipt on the day it was done
      const { error: e } = await db.from("events").insert({
        user_id: userId, occurred_on: localDay(new Date(p.completed_at)), occurred_at: p.completed_at, type: "done",
        text: p.title, item_id: data.id, project_id: data.project_id, source: "google_tasks", external_ref: `gtask:${p.google_task_id}`,
      });
      if (e && e.code !== "23505") throw e;
    }
  }
  console.log(`Imported ${todo.length} tasks.`);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("tools/import-google-tasks.ts")) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
