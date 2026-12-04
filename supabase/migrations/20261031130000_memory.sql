-- Upgrades cycle 3, Saxi's memory.
-- A3: Saxi's brief (his "system.md"): a living page about him, written nightly in Claude Code (tools/brief-apply.ts),
-- read before every debrief, answer and PC filing.
alter table public.settings add column brief text, add column brief_at timestamptz;
-- A5: debriefs up to here have been read by the night run for notes (tools/debrief-apply.ts moves it on).
alter table public.settings add column debrief_notes_until timestamptz;
-- A9: a review he talks through is an entry of kind 'review', tied to that review so the debrief sees it.
alter table public.entries drop constraint entries_kind_check;
alter table public.entries add constraint entries_kind_check check (kind in ('debrief', 'quick', 'catch_up', 'plan', 'review'));
alter table public.entries add column review_id uuid references public.reviews on delete set null;
-- A9: the monthly review gets its own reminder (the 1st, at the weekly review's time).
alter table public.nudges_log drop constraint nudges_log_kind_check;
alter table public.nudges_log add constraint nudges_log_kind_check check (kind in ('morning', 'evening', 'review', 'month'));
