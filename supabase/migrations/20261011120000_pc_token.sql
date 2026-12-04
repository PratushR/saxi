-- Unify step 5: the PC's F9 dictation syncs the voice profile through /api/voice-profile with its own token.
-- Only the token's SHA-256 is stored; tools/link-pc.ts makes a new one (which revokes the old) and writes it
-- into ~/.voice-dictation/.env. Null = no PC linked.
alter table public.settings add column pc_token_hash text unique;
