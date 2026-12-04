// Projects he names himself: from Tasks' "New list", the project pickers' "New project…" and Edit projects.
import type { SupabaseClient } from "@supabase/supabase-js";

/** Create a project, or bring back one of the same name (a closed one reopens). Names compare without case. */
export async function createOrReopen(db: SupabaseClient, name: string): Promise<{ id: string; name: string; status: string }> {
  // The API also reads * as "anything" and has no way to write it literally: ask wide, then compare the names here.
  const { data: found, error: findError } = await db.from("projects").select("id, name, status")
    .ilike("name", name.replace(/[%_\\]/g, "\\$&")).limit(50);
  if (findError) throw findError;
  const existing = (found ?? []).find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    if (existing.status !== "active") {
      const { error } = await db.from("projects").update({ status: "active" }).eq("id", existing.id);
      if (error) throw error;
    }
    return { ...existing, status: "active" };
  }
  const { data, error } = await db.from("projects").insert({ name }).select("id, name, status").single();
  if (error) throw error;
  return data;
}
