// The editor's Markdown: CommonMark + GFM (tables, task lists, strikethrough, autolinks) from @codemirror/lang-markdown,
// plus [[Title]] links the way Obsidian writes them.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { MarkdownConfig } from "@lezer/markdown";

const BRACKET = 91;   // "["

export const wikiLinks: MarkdownConfig = {
  defineNodes: [{ name: "WikiLink" }, { name: "WikiLinkMark" }],
  parseInline: [{
    name: "WikiLink",
    before: "Link",
    parse(cx, next, pos) {
      if (next !== BRACKET || cx.char(pos + 1) !== BRACKET) return -1;
      const rest = cx.slice(pos, cx.end);
      const close = rest.indexOf("]]");
      if (close < 3 || rest.slice(2, close).includes("[")) return -1;      // "[[]]", or no closing on this line
      const end = pos + close + 2;
      return cx.addElement(cx.elt("WikiLink", pos, end, [cx.elt("WikiLinkMark", pos, pos + 2), cx.elt("WikiLinkMark", end - 2, end)]));
    },
  }],
};

export const notesMarkdown = () => markdown({ base: markdownLanguage, extensions: [wikiLinks] });
