// Markdown in and out (docs/NOTES_PLAN.md step 3). A note is a Markdown document, so a note and a .md file map
// one to one: the file name is the title and the file is the body, unchanged. Copying adds the title as a
// heading, for pasting into an AI chat. Summaries link notes as [Title](note:<id>); a copy turns those into plain
// titles, the Obsidian vault into [[Title]].

const NOTE_LINK = /\[([^\]\n]+)\]\(note:([0-9a-fA-F-]{36})\)/g;

/** A file name that works on Windows, macOS, Android and in Obsidian links. */
export function safeName(title: string): string {
  const s = title.replace(/[\\/:*?"<>|#^[\]\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 100).trim();
  return s || "Untitled";
}

/** A note as a .md file: its title names the file, its body is the file. */
export const noteFile = (title: string, body: string) => ({ name: `${safeName(title)}.md`, text: body });

/** A .md (or .txt) file as a note: the file name becomes the title, the text stays exactly as it was. */
export function fromFile(name: string, text: string) {
  return { title: name.replace(/\.(md|markdown|txt)$/i, "").trim(), body: text.replace(/\r\n?/g, "\n") };
}

/** A note for pasting into an AI chat: the title as a heading, then the note. */
export const noteAsMarkdown = (title: string, body: string) => (title.trim() ? `# ${title.trim()}\n\n${body.trim()}\n` : `${body.trim()}\n`);

/** [Title](note:<id>) → Title, for a copy that leaves the app. */
export const plainNoteLinks = (md: string) => md.replace(NOTE_LINK, "$1");

/** [Title](note:<id>) → [[Title]] (the note's current title when known), for the Obsidian vault. */
export const wikiNoteLinks = (md: string, titleOf: (id: string) => string | undefined) =>
  md.replace(NOTE_LINK, (_, text: string, id: string) => `[[${titleOf(id.toLowerCase()) ?? text}]]`);

/** Everything about a topic in one document: the librarian's summary, then every note, newest first. */
export function topicAsMarkdown(
  name: string, summary: string, notes: { title: string; body: string; day: string }[], summaryLine: string,
): string {
  const quoted = summary.trim()
    ? `> ${summaryLine}\n>\n${plainNoteLinks(summary.trim()).split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n")}\n\n`
    : "";
  const parts = notes.map((n) => `## ${n.title || "Untitled"}\n*${n.day}*\n\n${n.body.trim()}\n`);
  return `# ${name}\n\n${quoted}${parts.join("\n")}`;
}

/** A summary as the librarian writes it ("**Settled**" right under a bullet) made to read as intended: a bold-only
 * line always starts a new block, instead of running on as part of the bullet above it. */
export const summaryMarkdown = (md: string) => md.replace(/^(\*\*[^*\n]+\*\*:?)[ \t]*$/gm, "\n$1\n").replace(/\n{3,}/g, "\n\n").trim();
