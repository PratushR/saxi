// An LLM's answer that reached the clipboard as plain words. The Gemini app on Android takes its formatting off when it
// copies (his notes, 6 Nov and 9 Dec): titles are plain lines, bullets are " * " with a space before them, arrows are
// LaTeX without its $, tables keep their pipes, and one line break stands between blocks. This gives the shape back as
// Markdown. No word changes; a title's level and a label's bold are a guess.

const ITEM = /^( *)(\*|\d+\.) (?=\S)/;
/** Its marks are still on, or its " * " lines are a code comment's: nothing to give back. */
const MARKED = /\*\*|__|```|\/\*|\*\/|^(?:#{1,6}|[-+*]) /m;
/** How a sentence or a title starts: a capital, a digit, a quote or an emoji. Any other line stays as it came. */
const START = /^[\p{Lu}\p{Lo}\p{N}\p{Pi}\p{Extended_Pictographic}"'(]/u;
const SIGNS = new Map([
  ["rightarrow", "→"], ["longrightarrow", "→"], ["to", "→"], ["leftarrow", "←"], ["Rightarrow", "⇒"], ["times", "×"],
  ["approx", "≈"], ["geq", "≥"], ["ge", "≥"], ["leq", "≤"], ["le", "≤"], ["cdot", "·"],
]);

const words = (s: string) => s.trim().split(/\s+/).length;
const signs = (s: string) => s.replace(/\\text\{([^{}]*)\}/g, "$1")
  .replace(/\\([A-Za-z]+)/g, (m, name: string) => SIGNS.get(name) ?? m).replace(/\\([%$&#_])/g, "$1");
/** A bullet's "Price: one number" → "**Price:** one number". */
const label = (s: string) => s.replace(/^([^:.!?]{1,70}):(?= \S)/, (m, l: string) => (words(l) <= 9 ? `**${l}:**` : m));
const short = (l: string) => START.test(l) && /\p{L}/u.test(l) && words(l) <= 10 && !/[.,;:!?…–—-]["'”’]?$|->|[←→⇒]/u.test(l);

/** The answer as Markdown, or null when the text doesn't clearly look like one: two " * " or " 1. " lines, no marks left. */
export function markdownFromPlain(text: string): string | null {
  if ((text.match(/^ (?:\*|\d+\.) \S/gm) ?? []).length < 2 || MARKED.test(text)) return null;
  const lines = signs(text).split("\n").map((l) => l.trimEnd());
  // Which lines are titles: short ones (t), numbered ones too (n). Three short lines in a row are a verse or an address,
  // numbers that follow each other are a list, and the last line has nothing under it.
  const looks = lines.filter(Boolean).map((l) => (/^\d+\. /.test(l) ? "n" : short(l) ? "t" : "-")).join("")
    .replace(/t{3,}|n{2,}|.$/g, (run) => "-".repeat(run.length));
  const out: string[] = [];
  const items: { at: number; pad: string }[] = [];               // the list items a line can sit under
  let last = "", n = 0;
  const put = (kind: "list" | "table" | "lines" | "block", line: string) => {
    if (last && (kind !== last || kind === "block")) out.push("");
    out.push(line);
    last = kind;
  };
  for (const l of lines) {
    if (!l) {
      if (last) out.push("");
      last = "";
      continue;
    }
    const title = looks[n++] !== "-" && short(l);
    const item = title ? null : ITEM.exec(l);
    if (item) {
      while (items.length && items[items.length - 1].at >= item[1].length) items.pop();
      const pad = items.at(-1)?.pad ?? "", mark = item[2] === "*" ? "- " : `${item[2]} `;
      items.push({ at: item[1].length, pad: pad + " ".repeat(mark.length) });
      put("list", pad + mark + label(l.slice(item[0].length)));
      continue;
    }
    if (items.length && /^\s/.test(l)) { put("list", l); continue; }              // the item above goes on
    items.length = 0;
    if (/^\s*\|/.test(l)) put("table", l.trim());
    else if (title) put("block", `## ${l}`);
    else if (short(l) || !START.test(l)) put("lines", l);
    else if (/^(?!Here\b).*:$/.test(l) && words(l) <= 14) put("block", `**${l}**`);   // "What to do this week:"
    else put("block", l);
  }
  return out.join("\n");
}
