-- Profiles hold names entered before usernames, plus body measurements.
-- They were readable by everyone; now each user can read only their own row.
-- Other people's usernames and clubs reach the site through listings
-- (seller_name, seller_club) and /api/messages, both filled in server-side.
drop policy if exists "Profiles are viewable by everyone" on public.profiles;
drop policy if exists "Users can view their own profile" on public.profiles;
create policy "Users can view their own profile" on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);
