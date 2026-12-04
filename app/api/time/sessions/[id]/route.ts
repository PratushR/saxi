import { z } from "zod";
import { clearAuto } from "@/lib/autotrack/file";
import { createClient, getUserId } from "@/lib/supabase/server";
import { SESSION_COLUMNS, sessionSeconds, type Session } from "@/lib/timer/session";
import { summarizeSession } from "@/lib/timer/summarize";
import { oops, told } from "@/lib/oops";

export const maxDuration = 60;

const Patch = z.strictObject({
  description: z.string().max(20_000).optional(),
  started_at: z.iso.datetime({ offset: true }).optional(),      // a corrected start; must be before the end
  ended_at: z.iso.datetime({ offset: true }).optional(),        // "I stopped earlier"; a finished session only, not in the future
  focus_level: z.number().int().min(1).max(10).nullable().optional(),
  effective_seconds: z.number().min(0).nullable().optional(),
  input_mode: z.enum(["text", "voice"]).optional(),
  project_id: z.uuid().nullable().optional(),                   // his pick (null = no project); Gemini won't override it
  add_project: z.string().trim().min(1).max(60).optional(),     // create this project and file the session under it
  regenerate: z.boolean().optional(),                           // summarise the saved description again
});

/**
 * Save his input first, always; then summarise. A slow or failing model never loses what he wrote:
 * failure leaves ai_status 'failed' and a warning, and the session shows "Summarise again".
 */
export async function PATCH(request: Request, ctx: RouteContext<"/api/time/sessions/[id]">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const parsed = Patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const body = parsed.data;

  const { data: stored } = await supabase.from("time_sessions").select(SESSION_COLUMNS).eq("id", id).maybeSingle<Session>();
  if (!stored) return Response.json({ error: "Session not found" }, { status: 404 });

  const patch: Record<string, unknown> = {};
  let startedAt = stored.started_at;
  let endedAt = stored.ended_at;
  if (body.ended_at !== undefined) {
    if (!stored.ended_at) return Response.json({ error: "Stop the timer first" }, { status: 400 });
    if (Date.parse(body.ended_at) > Date.now() + 60_000) return Response.json({ error: "The end can't be in the future" }, { status: 400 });
    endedAt = patch.ended_at = new Date(body.ended_at).toISOString();
  }
  if (body.started_at !== undefined) {
    const endMs = endedAt ? Date.parse(endedAt) : Date.now();
    if (Date.parse(body.started_at) >= endMs) {
      const error = endedAt ? "The start has to be before the session ended" : "The start can't be in the future";
      return Response.json({ error }, { status: 400 });
    }
    startedAt = patch.started_at = new Date(body.started_at).toISOString();
  }
  if (endedAt && Date.parse(endedAt) <= Date.parse(startedAt)) {
    return Response.json({ error: "The end has to be after the start" }, { status: 400 });
  }
  if (patch.started_at || patch.ended_at) {                       // his times win over what Saxi filed from the PC
    try {
      await clearAuto(supabase, startedAt, endedAt ?? new Date().toISOString(), id);
    } catch (e) {
      return oops("time/sessions", e);
    }
  }
  const duration = sessionSeconds({ started_at: startedAt, ended_at: endedAt });

  if (body.description !== undefined) patch.description = body.description.trim() || null;
  if (body.focus_level !== undefined) patch.focus_level = body.focus_level;
  if (body.input_mode !== undefined) patch.input_mode = body.input_mode;
  // "Could have taken longer than it did" means nothing and would push efficiency past 100%, so clamp,
  // including when a moved start shrinks the session below an estimate saved earlier.
  if (body.effective_seconds !== undefined) {
    patch.effective_seconds = body.effective_seconds === null ? null : Math.min(Math.round(body.effective_seconds), duration);
  } else if (stored.effective_seconds !== null && stored.effective_seconds > duration) {
    patch.effective_seconds = duration;
  }

  // His pick wins over Gemini's; so does the project of the task the timer was started on.
  let pinned = body.project_id !== undefined || (stored.item_id !== null && stored.project_id !== null);
  if (body.project_id !== undefined) Object.assign(patch, { project_id: body.project_id, project_suggestion: null, project_by_him: true });
  if (body.add_project) {
    const exact = body.add_project.replace(/[%_\\]/g, "\\$&");          // a name, not a pattern
    const { data: existing } = await supabase.from("projects").select("id").ilike("name", exact).limit(1).maybeSingle();
    const created = existing ?? (await supabase.from("projects").insert({ name: body.add_project }).select("id").single()).data;
    if (!created) return Response.json({ error: "The project didn't save" }, { status: 500 });
    Object.assign(patch, { project_id: created.id, project_suggestion: null, project_by_him: true });
    pinned = true;
  }

  // He moved a session Saxi filed from his PC to another project: remembered, so the filer learns from it (A11).
  if (stored.auto && "project_id" in patch && patch.project_id !== stored.project_id) {
    const { data: was } = await supabase.from("time_sessions").select("models").eq("id", id).maybeSingle();
    patch.models = { ...(was?.models ?? {}), fixed_by_him: { from: stored.project_id, at: new Date().toISOString() } };
  }

  const description = (body.description ?? stored.description ?? "").trim();
  const wantsAi = body.regenerate === true || body.description !== undefined;
  if (wantsAi) {
    // No words left: a session Saxi filed from the PC keeps the title it was given; others go back to untitled.
    Object.assign(patch, description ? { ai_status: "pending" } : stored.auto ? {}
      : { ai_status: "skipped", title: null, summary: null, ...(pinned ? {} : { project_suggestion: null }) });
  }

  const saved = await supabase.from("time_sessions").update(patch).eq("id", id).select(SESSION_COLUMNS).single<Session>();
  if (saved.error) return oops("time/sessions/[id]", saved.error);
  if (!wantsAi || !description) return Response.json({ session: saved.data });

  try {
    const { data: projects } = await supabase.from("projects").select("id, name, aliases, description").eq("status", "active").order("name");
    const r = await summarizeSession(description, duration, (projects ?? []).map((p) => ({ ...p, aliases: p.aliases ?? [] })));
    const done = await supabase.from("time_sessions").update({
      title: r.title, summary: r.summary, ai_status: "ok", models: { ...(patch.models as object | undefined), ...r.models },
      ...(pinned ? {} : { project_id: r.project_id, project_suggestion: r.project_suggestion }),
    }).eq("id", id).select(SESSION_COLUMNS).single<Session>();
    if (done.error) throw done.error;
    return Response.json({ session: done.data });
  } catch (e) {
    const failed = await supabase.from("time_sessions").update({ ai_status: "failed" }).eq("id", id).select(SESSION_COLUMNS).single<Session>();
    return Response.json({ session: failed.data ?? saved.data, warning: (console.error("time/sessions summary", e instanceof Error ? e.message : e), told(e, "try again")) });
  }
}

export async function DELETE(_request: Request, ctx: RouteContext<"/api/time/sessions/[id]">) {
  const { id } = await ctx.params;
  const supabase = await createClient();
  if (!(await getUserId(supabase))) return Response.json({ error: "Sign in first" }, { status: 401 });
  const { error } = await supabase.from("time_sessions").delete().eq("id", id);
  if (error) return oops("time/sessions/[id]", error);
  return Response.json({ ok: true });
}
