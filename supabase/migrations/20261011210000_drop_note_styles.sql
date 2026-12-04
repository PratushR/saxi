-- Notes v2 step 2 (docs/NOTES_PLAN.md): colours, labels, pins and checklist mode are gone; a note is Markdown, and a
-- checklist is "- [ ]" lines in its body. None were in use (checked 2026-10-11: 0 coloured, labelled, pinned or
-- checklist notes or versions). Applied only after the app that no longer reads or sends them was deployed; the
-- functions stopped using them in 20261011200000_notes_markdown.sql.

alter table public.notes drop column color, drop column pinned, drop column labels, drop column items;
alter table public.note_versions drop column items;

notify pgrst, 'reload schema';
