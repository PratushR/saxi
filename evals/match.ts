// Scores extracted ops against a fixture: each expectation must be met by its own op, and no op may
// match a forbidden rule. Only the fields an expectation lists are compared. Questions are scored by
// regular expressions (ignoring case): each expected one must match a question, no forbidden one may.
import type { Op } from "@/lib/extraction/schema";

export type Rule = { op: string; title_like?: string; text_matches?: string } & Partial<
  Record<"item_id" | "note_id" | "project_id" | "due_date" | "occurred_on" | "kind" | "text", string>
>;

export function matches(rule: Rule, op: Op): boolean {
  return Object.entries(rule).every(([key, want]) =>
    key === "title_like"
      ? op.title.toLowerCase().includes(String(want).toLowerCase())
      : key === "text_matches"
        ? new RegExp(String(want), "i").test(op.text)
        : op[key as keyof Op] === want,
  );
}

export function score(expect: Rule[], forbid: Rule[], ops: Op[], questions: string[] = [], expectQ: string[] = [], forbidQ: string[] = []) {
  const used = new Set<number>();
  const missing: Rule[] = [];
  // Most specific expectations first, so a loose rule can't take the op a strict one needs.
  for (const rule of [...expect].sort((a, b) => Object.keys(b).length - Object.keys(a).length)) {
    const i = ops.findIndex((op, idx) => !used.has(idx) && matches(rule, op));
    if (i === -1) missing.push(rule);
    else used.add(i);
  }
  const violations = forbid.flatMap((rule) => ops.filter((op) => matches(rule, op)).map((op) => ({ rule, op })));
  const brokenRules = new Set(violations.map((v) => v.rule)).size;
  const asked = (re: string) => questions.some((q) => new RegExp(re, "i").test(q));
  const notAsked = expectQ.filter((re) => !asked(re));
  const wronglyAsked = forbidQ.filter(asked);
  return {
    passed: expect.length - missing.length + forbid.length - brokenRules + expectQ.length - notAsked.length + forbidQ.length - wronglyAsked.length,
    total: expect.length + forbid.length + expectQ.length + forbidQ.length,
    missing,
    violations,
    notAsked,
    wronglyAsked,
    extra: ops.filter((_, idx) => !used.has(idx)),
  };
}
