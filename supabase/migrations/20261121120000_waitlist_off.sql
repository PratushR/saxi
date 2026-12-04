-- The waitlist is retired (W3 copied its codes into accounts.referral_code), but join_waitlist() was still callable
-- with the public anon key: no limit, and each call ranks the whole table. Nobody may call it through the API now.
-- The table and its rows stay.
revoke execute on function public.join_waitlist(text, text, text) from public, anon, authenticated;
