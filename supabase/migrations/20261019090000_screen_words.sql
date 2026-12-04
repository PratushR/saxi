-- Reading the screen (docs/ITERATIONS_PLAN.md, item 3): the PC's watcher reads the words on the window in front with
-- Windows' own OCR, on the PC, and sends a few scrubbed words with each window (no image, no numbers, no emails).
-- They help the filer name the work and pick the project. Kept as long as the window itself (90 days).
alter table public.activity add column screen text;

-- "Read the screen" on the automatic-tracking sheet. On by default: Pratush asked for it (2026-10-18).
alter table public.settings add column tracking_screen boolean not null default true;
