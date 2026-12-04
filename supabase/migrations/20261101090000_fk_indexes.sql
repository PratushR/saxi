-- Indexes for the foreign keys the Supabase advisor found uncovered (audit, 2026-11-01). Every table is small today (one
-- user); these keep project pages, merges, deletes and cascades from scanning whole tables once there are many users
-- (the Deploy round). Partial where the column is mostly null.

create index if not exists entries_user_created on public.entries (user_id, created_at desc);
create index if not exists entries_review on public.entries (review_id) where review_id is not null;
create index if not exists events_entry on public.events (entry_id) where entry_id is not null;
create index if not exists events_item on public.events (item_id) where item_id is not null;
create index if not exists events_project_day on public.events (project_id, occurred_on desc) where project_id is not null;
create index if not exists focus_item on public.focus (item_id);
create index if not exists items_created_from_entry on public.items (created_from_entry) where created_from_entry is not null;
create index if not exists items_parent on public.items (parent_id) where parent_id is not null;
create index if not exists items_project on public.items (project_id) where project_id is not null;
create index if not exists note_meta_user on public.note_meta (user_id);
create index if not exists note_versions_user on public.note_versions (user_id);
create index if not exists projects_user on public.projects (user_id);
create index if not exists push_subscriptions_user on public.push_subscriptions (user_id);
create index if not exists time_sessions_item on public.time_sessions (item_id) where item_id is not null;
create index if not exists time_sessions_project on public.time_sessions (project_id) where project_id is not null;
