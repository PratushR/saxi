// The Obsidian vault export (docs/NOTES_PLAN.md step 3): one folder per topic with a note named after the topic
// (its summary, then links to every note in it), notes in no topic at the top, Threads/ and Archive/. Links become
// [[Title]], so Obsidian's graph shows the librarian's web. A note's file is its text, unchanged, plus a small
// front matter block (topic, related notes) unless the note already starts with its own.
import { noteFile, safeName, summaryMarkdown, wikiNoteLinks } from "./markdown";
import { archivedNotes, notesIn, otherNotes, newNotes, relatedTo, titleOf, type Library, type Note } from "./model";

export type VaultFile = { path: string; text: string };

const day = (iso: string) => iso.slice(0, 10);

export function vaultFiles(lib: Library): VaultFile[] {
  const files: VaultFile[] = [];
  const taken = new Set<string>();
  const nameOf = new Map<string, string>();                 // note id -> its file name (without .md), unique vault-wide
  const unique = (base: string) => {
    let name = base, i = 2;
    while (taken.has(name.toLowerCase())) name = `${base} (${i++})`;
    taken.add(name.toLowerCase());
    return name;
  };
  const live = lib.notes.filter((n) => !n.trashed_at && (n.title.trim() || n.body.trim()));
  for (const n of live) nameOf.set(n.id, unique(safeName(titleOf(lib, n))));
  const link = (n: Note) => `[[${nameOf.get(n.id)}]]`;
  const topics = lib.topics.filter((t) => !t.archived && t.kind === "topic");

  const write = (folder: string, n: Note, topic?: string) => {
    if (!nameOf.has(n.id)) return;
    const related = relatedTo(lib, n).filter((r) => nameOf.has(r.id));
    const front = n.body.startsWith("---\n") ? "" : [
      "---",
      ...(topic ? [`topic: "[[${topic}]]"`] : []),
      ...(related.length ? [`related: [${related.map((r) => `"${link(r)}"`).join(", ")}]`] : []),
      `created: ${day(n.created_at)}`,
      "---",
      "",
    ].join("\n");
    files.push({ path: `${folder}${noteFile(nameOf.get(n.id)!, "").name}`, text: front + n.body });
  };

  for (const t of topics) {
    const folder = `${safeName(t.name)}/`;
    const notes = notesIn(lib, t);
    for (const n of notes) write(folder, n, safeName(t.name));
    const summary = t.summary.trim() ? `${wikiNoteLinks(summaryMarkdown(t.summary), (id) => nameOf.get(id))}\n\n` : "";
    files.push({ path: `${folder}${safeName(t.name)}.md`, text: `${summary}## Notes\n\n${notes.filter((n) => nameOf.has(n.id)).map((n) => `- ${link(n)}`).join("\n")}\n` });
  }
  for (const t of lib.topics.filter((x) => !x.archived && x.kind === "thread")) {
    const notes = notesIn(lib, t).filter((n) => nameOf.has(n.id));
    files.push({
      path: `Threads/${safeName(t.name)}.md`,
      text: `${wikiNoteLinks(summaryMarkdown(t.summary), (id) => nameOf.get(id))}\n\n## Notes\n\n${notes.map((n) => `- ${link(n)}`).join("\n")}\n`,
    });
  }
  for (const n of [...newNotes(lib), ...otherNotes(lib)]) write("", n);
  for (const n of archivedNotes(lib)) write("Archive/", n);
  return files;
}
