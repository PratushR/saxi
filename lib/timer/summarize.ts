// A finished session's description → title, summary and project (Gemini with Sakshi's fallback chain).
// The project must be an id the model was given. A proposed new name is checked against existing projects
// by words, then by meaning; if nothing matches it stays a suggestion he can add with one tap.
import { z } from "zod";
import { generateJsonWithFallback } from "@/lib/ai/json";
import { meaningMatch, wordMatch } from "@/lib/extraction/dedupe";
import { loadJson, personalPrompt } from "@/lib/prompts";
import { formatDuration } from "@/lib/time";

export type Project = { id: string; name: string; aliases: string[]; description?: string | null };

const Summary = z.strictObject({
  title: z.string().trim().min(1).transform((s) => s.slice(0, 120)),
  project_id: z.string(),
  new_project_name: z.string().trim().transform((s) => s.slice(0, 60)),
  summary: z.string().trim().min(1),
});

export async function summarizeSession(description: string, seconds: number, projects: Project[]) {
  const prompt = await personalPrompt("summarize-session.v3");
  const { value, usage, fallbackFrom } = await generateJsonWithFallback(
    {
      system: prompt.body,
      user: [
        `SESSION LENGTH: ${formatDuration(seconds)}`,
        `PROJECTS: ${JSON.stringify(projects)}`,
        `DESCRIPTION:\n"""\n${description.trim()}\n"""`,
      ].join("\n"),
      schema: loadJson<object>("summarize-session.v1.schema.json"),
    },
    (text) => Summary.parse(JSON.parse(text)),
  );
  const models: Record<string, unknown> = { summary: { ...usage, prompt: prompt.id, fallback_from: fallbackFrom } };
  const picked = await pickProject(value.project_id, value.new_project_name, projects, models);
  return { title: value.title, summary: value.summary, ...picked, models };
}

/**
 * A model's project pick made safe: an id it was given, else its proposed new name matched to an existing project by
 * words, then by meaning; else the name stays a suggestion he can add with one tap. Notes the matcher's use in `models`.
 */
export async function pickProject(projectId: string, newName: string, projects: Project[], models: Record<string, unknown>) {
  let id = projects.some((p) => p.id === projectId) ? projectId : null;   // never an invented id
  let suggestion = id ? null : newName.trim() || null;
  if (suggestion) {
    const hit = wordMatch(suggestion, projects);
    if (hit) [id, suggestion] = [hit.id, null];
  }
  if (suggestion && projects.length) {
    try {
      const { matches, usage } = await meaningMatch([suggestion], projects);
      models.project_match = { ...usage, prompt: "match-project.v2" };
      const hit = matches.get(suggestion.toLowerCase());
      if (hit) [id, suggestion] = [hit.id, null];
    } catch (e) {
      models.project_match = { error: e instanceof Error ? e.message : String(e) };   // the suggestion stays
    }
  }
  return { project_id: id, project_suggestion: suggestion };
}
