import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "@/app/notes/markdown-view";
import { fromFile, noteAsMarkdown, noteFile, plainNoteLinks, safeName, summaryMarkdown, topicAsMarkdown, wikiNoteLinks } from "./markdown";
import { isChecklist, toggleTask, wikiTargets } from "./model";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const ID = "6f1c2a9e-0b7d-4c3e-9a51-2d8f7e6b4c10";
const html = (text: string, extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(Markdown, { text, ...extra }));

describe("a note and a .md file", () => {
  it.each(["ai-answer.md", "obsidian-note.md"])("%s comes back unchanged after import and export", (name) => {
    const text = fixture(name);
    const note = fromFile(name, text);
    expect(note.title).toBe(name.replace(".md", ""));
    expect(noteFile(note.title, note.body)).toEqual({ name, text });
  });

  it("makes safe file names", () => {
    expect(safeName('Landlord call: deposit terms / "v2"?')).toBe("Landlord call deposit terms v2");
    expect(safeName("  ")).toBe("Untitled");
    expect(fromFile("Plan.markdown", "a\r\nb").body).toBe("a\nb");
  });

  it("copies a note with its title as a heading", () => {
    expect(noteAsMarkdown("Rent", "\nIt's 40k.\n\n")).toBe("# Rent\n\nIt's 40k.\n");
    expect(noteAsMarkdown("", "Just text")).toBe("Just text\n");
  });
});

describe("summaries leaving the app", () => {
  const summary = `**Settled**\n- Rent is 40k ([Landlord call](note:${ID}))`;
  it("turn note links into plain titles for a copy, and into [[links]] for Obsidian", () => {
    expect(plainNoteLinks(summary)).toBe("**Settled**\n- Rent is 40k (Landlord call)");
    expect(wikiNoteLinks(summary, (id) => (id === ID ? "Landlord call: deposit terms" : undefined)))
      .toBe("**Settled**\n- Rent is 40k ([[Landlord call: deposit terms]])");
  });

  it("put a whole topic in one document", () => {
    expect(topicAsMarkdown("Office", summary, [{ title: "Landlord call", body: "40k.\n", day: "11 Oct" }], "Summary by the librarian, from 1 note"))
      .toBe("# Office\n\n> Summary by the librarian, from 1 note\n>\n> **Settled**\n> - Rent is 40k (Landlord call)\n\n## Landlord call\n*11 Oct*\n\n40k.\n");
  });
});

describe("checkboxes", () => {
  const text = fixture("ai-answer.md");
  it("toggles the n-th box the way the reading view counts them, skipping code blocks", () => {
    const next = toggleTask(text, 2);
    expect(next).toContain("- [x] Send 10 a day");
    expect(next).toContain("- [ ] this line is inside a code block");
    expect(toggleTask(next, 2)).toBe(text);
    expect((html(text).match(/role="checkbox"/g) ?? []).length).toBe(3);
  });

  it("knows a note that ends in checkboxes", () => {
    expect(isChecklist("Groceries\n\n- [x] milk\n- [ ] eggs\n")).toBe(true);
    expect(isChecklist("- [ ] eggs\n\nAnd a closing line")).toBe(false);
  });
});

describe("the reading view", () => {
  it("shows raw HTML as text and never makes a script or an image tag", () => {
    const out = html("Hi <script>alert(1)</script> & <b>bold</b>\n\n<img src=x onerror=alert(1)>\n\n![pic](https://example.com/a.png)");
    expect(out).not.toMatch(/<script|<img|<b>/);
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain("Hi");
  });

  it("formats an AI answer: headings, lists, a table, code with a copy button", () => {
    const out = html(fixture("ai-answer.md"));
    for (const tag of ["<h2>", "<h3>", "<ol>", "<table>", "<pre><code>", "<blockquote>", "<strong>"]) expect(out).toContain(tag);
    expect(out).toContain('href="https://example.com/guide"');
    expect(out).toContain("&amp; keep notes");
  });

  it("links [[titles]] that exist and dims the rest", () => {
    const out = html(fixture("obsidian-note.md"), { canLink: (t: string) => t === "MG Road visit" });
    expect(out).toMatch(/<button[^>]*class="md-link"[^>]*>MG Road visit<\/button>/);
    expect(out).toMatch(/class="md-link-missing"[^>]*>Rent budget</);
    expect(wikiTargets(fixture("obsidian-note.md"))).toEqual(["mg road visit", "rent budget", "floor-plan.png"]);
  });
});

describe("summaryMarkdown", () => {
  it("gives a bold heading line its own block, so it doesn't join the bullet above", () => {
    expect(summaryMarkdown("**Settled**\n- a\n**Open**\n- b")).toBe("**Settled**\n\n- a\n\n**Open**\n\n- b");
    expect(summaryMarkdown("**Settled**\n\n- a")).toBe("**Settled**\n\n- a");
    expect(html(summaryMarkdown("**Settled**\n- a\n**Open**\n- b"))).toContain("</ul><p><strong>Open</strong></p><ul>");
  });
});
