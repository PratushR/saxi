"use client";

import { Fragment, type ReactNode } from "react";
import { Marked, type Token, type Tokens } from "marked";
import { CheckIcon, CopyIcon } from "lucide-react";
import { cn } from "@/lib/utils";

// GFM plus [[Title]] links. Tokens become React elements here, so raw HTML in a note shows as text, never runs.
const md = new Marked({ gfm: true }).use({
  extensions: [{
    name: "wikilink",
    level: "inline",
    start: (src: string) => {
      const i = src.indexOf("[[");
      return i < 0 ? undefined : i;
    },
    tokenizer: (src: string) => {
      const m = /^\[\[([^\]\n]+)\]\]/.exec(src);
      return m ? { type: "wikilink", raw: m[0], title: m[1].trim() } : undefined;
    },
  }],
});

export type MarkdownActions = {
  /** [Title](note:<id>), as the librarian writes them. */
  onNote?: (id: string) => void;
  /** [[Title]]; `canLink` says whether it points anywhere (otherwise it's shown dimmed). */
  onLink?: (title: string) => void;
  canLink?: (title: string) => boolean;
  /** A checkbox, counted in document order (lib/notes/model.ts toggleTask counts the same way). */
  onToggle?: (index: number) => void;
};
type Ctx = MarkdownActions & { task: number };

const safeHref = (href: string) => (/^(https?:|mailto:)/i.test(href) ? href : null);

function inline(tokens: Token[] | undefined, ctx: Ctx): ReactNode {
  return tokens?.map((t, i) => <Fragment key={i}>{inlineOne(t, ctx)}</Fragment>);
}

function inlineOne(t: Token, ctx: Ctx): ReactNode {
  switch (t.type) {
    case "text": return "tokens" in t && t.tokens?.length ? inline(t.tokens, ctx) : t.text;
    case "escape": return t.text;
    case "strong": return <strong>{inline(t.tokens, ctx)}</strong>;
    case "em": return <em>{inline(t.tokens, ctx)}</em>;
    case "del": return <del>{inline(t.tokens, ctx)}</del>;
    case "codespan": return <code>{t.text}</code>;
    case "br": return <br />;
    case "checkbox": return checkbox(t as Tokens.Checkbox, ctx);
    case "wikilink": {
      const title = (t as unknown as { title: string }).title;
      const ok = ctx.canLink?.(title) ?? false;
      return ok
        ? <button type="button" className="md-link" onClick={(e) => { e.stopPropagation(); ctx.onLink?.(title); }}>{title}</button>
        : <span className="md-link-missing" title="No note with this title yet">{title}</span>;
    }
    case "link": {
      const l = t as Tokens.Link;
      if (l.href.startsWith("note:")) {
        return <button type="button" className="md-link" onClick={(e) => { e.stopPropagation(); ctx.onNote?.(l.href.slice(5)); }}>{inline(l.tokens, ctx)}</button>;
      }
      const href = safeHref(l.href);
      return href
        ? <a href={href} target="_blank" rel="noreferrer noopener" className="md-link" onClick={(e) => e.stopPropagation()}>{inline(l.tokens, ctx)}</a>
        : inline(l.tokens, ctx);
    }
    case "image": {
      const href = safeHref((t as Tokens.Image).href);     // no remote images load inside a note: a link instead
      const label = (t as Tokens.Image).text || "image";
      return href ? <a href={href} target="_blank" rel="noreferrer noopener" className="md-link" onClick={(e) => e.stopPropagation()}>{label}</a> : label;
    }
    default: return "raw" in t ? t.raw : null;          // inline HTML and anything else: as plain text
  }
}

function checkbox(t: { checked: boolean }, ctx: Ctx) {
  const index = ctx.task++;
  return (
    <button type="button" role="checkbox" aria-checked={t.checked} aria-label={t.checked ? "Done" : "Not done"}
      disabled={!ctx.onToggle} className="md-check" onClick={(e) => { e.stopPropagation(); ctx.onToggle?.(index); }}>
      {t.checked && <CheckIcon className="size-3.5" strokeWidth={3} />}
    </button>
  );
}

function CodeBlock({ text }: { text: string }) {
  return (
    <div className="md-code">
      <button type="button" className="md-copy" onClick={(e) => { e.stopPropagation(); void navigator.clipboard?.writeText(text); }}>
        <CopyIcon className="size-3.5" /> Copy
      </button>
      <pre><code>{text}</code></pre>
    </div>
  );
}

function blocks(tokens: Token[] | undefined, ctx: Ctx): ReactNode {
  return tokens?.map((t, i) => <Fragment key={i}>{block(t, ctx)}</Fragment>);
}

function block(t: Token, ctx: Ctx): ReactNode {
  switch (t.type) {
    case "space": case "def": return null;
    case "heading": {
      const H = `h${Math.min(6, (t as Tokens.Heading).depth)}` as "h1";
      return <H>{inline(t.tokens, ctx)}</H>;
    }
    case "paragraph": return <p>{inline(t.tokens, ctx)}</p>;
    case "text": return <p>{"tokens" in t && t.tokens?.length ? inline(t.tokens, ctx) : t.text}</p>;
    case "blockquote": return <blockquote>{blocks(t.tokens, ctx)}</blockquote>;
    case "code": return <CodeBlock text={(t as Tokens.Code).text} />;
    case "hr": return <hr />;
    case "list": {
      const l = t as Tokens.List;
      const items = l.items.map((item, i) => (
        <li key={i} className={cn(item.task && "md-task", item.checked && "md-done") || undefined}>
          {item.task ? <>{blocks(item.tokens.slice(0, 1), ctx)}<div>{item.loose ? blocks(item.tokens.slice(1), ctx) : inlineItem(item.tokens.slice(1), ctx)}</div></>
            : item.loose ? blocks(item.tokens, ctx) : inlineItem(item.tokens, ctx)}
        </li>
      ));
      const start = Number(l.start) || 1;
      return l.ordered ? <ol start={start === 1 ? undefined : start}>{items}</ol> : <ul>{items}</ul>;
    }
    case "checkbox": return checkbox(t as Tokens.Checkbox, ctx);
    case "table": {
      const tb = t as Tokens.Table;
      return (
        <div className="md-table">
          <table>
            <thead><tr>{tb.header.map((c, i) => <th key={i}>{inline(c.tokens, ctx)}</th>)}</tr></thead>
            <tbody>{tb.rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k}>{inline(c.tokens, ctx)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    }
    default: return "raw" in t && t.raw.trim() ? <p className="whitespace-pre-wrap">{t.raw.trim()}</p> : null;
  }
}

/** A tight list item: its text tokens inline, nested lists as blocks. */
function inlineItem(tokens: Token[], ctx: Ctx): ReactNode {
  return tokens.map((t, i) => <Fragment key={i}>{t.type === "text" ? inline((t as Tokens.Text).tokens ?? [t], ctx) : block(t, ctx)}</Fragment>);
}

/** A note or summary as formatted Markdown. Links and checkboxes call the actions; nothing else is interactive. */
export function Markdown({ text, className, ...actions }: { text: string; className?: string } & MarkdownActions) {
  const ctx: Ctx = { ...actions, task: 0 };
  return <div className={cn("md", className)}>{blocks(md.lexer(text), ctx)}</div>;
}
