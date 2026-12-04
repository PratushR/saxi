// Where you are in Notes, as a query on /notes (?p=topic&id=…). One page holds every Notes screen, so the
// offline copy of /notes opens all of them, and the phone's Back gesture walks back through them.

export type Place =
  | { kind: "home" | "topics" | "new" | "other" | "archive" | "trash" | "search" }
  | { kind: "topic"; id: string }
  | { kind: "note"; id: string; edit?: boolean };

const LISTS = ["topics", "new", "other", "archive", "trash", "search"] as const;

export function parsePlace(search: string): Place {
  const q = new URLSearchParams(search);
  const p = q.get("p"), id = q.get("id");
  if (p === "topic" && id) return { kind: "topic", id };
  if (p === "note" && id) return { kind: "note", id, ...(q.get("edit") === "1" && { edit: true }) };
  return (LISTS as readonly string[]).includes(p ?? "") ? { kind: p as (typeof LISTS)[number] } : { kind: "home" };
}

export function placeUrl(place: Place): string {
  if (place.kind === "home") return "/notes";
  if (place.kind === "topic") return `/notes?p=topic&id=${place.id}`;
  if (place.kind === "note") return `/notes?p=note&id=${place.id}${place.edit ? "&edit=1" : ""}`;
  return `/notes?p=${place.kind}`;
}
