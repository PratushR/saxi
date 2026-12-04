// A paste from an app that copies its formatting as HTML and only plain words as text (the Gemini app on the phone:
// his note, 6 Nov, "it came back unformatted"): the HTML is turned into the Markdown the note keeps. Browser only.

const BLOCKS = /^(P|DIV|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|TABLE|HR|SECTION|ARTICLE)$/;

/** Inline content as Markdown: bold, italic, strikethrough, code and links; line breaks kept. */
function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\s+/g, " ");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const inner = () => [...el.childNodes].map(inline).join("");
  const wrap = (mark: string) => {
    const text = inner();
    const m = /^(\s*)([^]*?)(\s*)$/.exec(text)!;              // "** word**" isn't bold in Markdown: marks hug the words
    return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : text;
  };
  switch (el.tagName) {
    case "BR": return "\n";
    case "STRONG": return wrap("**");
    case "B": return /normal|[1-4]00/.test(el.style.fontWeight) ? inner() : wrap("**");   // Google Docs wraps all in <b>
    case "EM": case "I": return wrap("*");
    case "S": case "DEL": case "STRIKE": return wrap("~~");
    case "CODE": return `\`${el.textContent ?? ""}\``;
    case "A": {
      const href = el.getAttribute("href");
      const text = inner().trim();
      return href && /^(https?:|mailto:)/i.test(href) && text ? `[${text}](${href})` : inner();
    }
    default: return inner();
  }
}

/** Block content as Markdown lines; `indent` for lists inside lists. */
function blocks(parent: Node, indent = ""): string[] {
  const out: string[] = [];
  let line = "";
  const flush = () => {
    if (line.trim()) out.push(indent + line.trim(), "");
    line = "";
  };
  for (const node of parent.childNodes) {
    const el = node as HTMLElement;
    if (node.nodeType !== Node.ELEMENT_NODE || !BLOCKS.test(el.tagName)) { line += inline(node); continue; }
    flush();
    const tag = el.tagName;
    if (/^H[1-6]$/.test(tag)) out.push(`${"#".repeat(Number(tag[1]))} ${inline(el).trim()}`, "");
    else if (tag === "UL" || tag === "OL") {
      let n = Number(el.getAttribute("start") ?? 1);
      for (const li of el.children) {
        if (li.tagName !== "LI") continue;
        const mark = tag === "OL" ? `${n++}. ` : "- ";
        const nested = [...li.children].filter((c) => c.tagName === "UL" || c.tagName === "OL");
        const own = [...li.childNodes].filter((c) => !nested.includes(c as Element));
        const text = own.map(inline).join("").trim();
        out.push(`${indent}${mark}${text}`);
        for (const list of nested) out.push(...blocks({ childNodes: [list] } as unknown as Node, indent + " ".repeat(mark.length)).filter(Boolean));
      }
      out.push("");
    } else if (tag === "BLOCKQUOTE") out.push(...blocks(el).map((l) => (l ? `> ${l}` : ">")).slice(0, -1), "");
    else if (tag === "PRE") out.push("```", (el.textContent ?? "").replace(/\n$/, ""), "```", "");
    else if (tag === "HR") out.push("---", "");
    else if (tag === "TABLE") {
      const rows = [...el.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => inline(c).trim().replace(/\|/g, "\\|").replace(/\n/g, " ")));
      if (rows.length) {
        out.push(`| ${rows[0].join(" | ")} |`, `| ${rows[0].map(() => "---").join(" | ")} |`, ...rows.slice(1).map((r) => `| ${r.join(" | ")} |`), "");
      }
    } else out.push(...blocks(el, indent));
  }
  flush();
  return out;
}

/** The HTML as Markdown. */
export function htmlToMarkdown(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return blocks(doc.body).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Markdown for a paste, or null to paste the plain text as it is: only when the HTML carries headings, bold, lists or
 * tables that the plain text lost (a paste that is already Markdown, or from a plain editor, stays untouched).
 */
export function markdownFromPaste(html: string, plain: string): string | null {
  if (!html || !/<(h[1-6]|strong|b|em|li|table|pre|blockquote)[\s>]/i.test(html)) return null;
  if (/^#{1,6} |\*\*|__|^\|.*\|\s*$/m.test(plain)) return null;
  const md = htmlToMarkdown(html);
  return md.trim() ? md : null;
}
