-- Public usernames instead of real names.
-- Usernames and clubs are set only through /api/account (service role), which
-- checks format, uniqueness, reserved words and the contact-info filter.
-- Listings always show the seller's current @username and club.

alter table public.profiles
  add column if not exists username text,
  add column if not exists username_changed_at timestamptz,
  add column if not exists club text;

alter table public.profiles drop constraint if exists profiles_username_format;
alter table public.profiles add constraint profiles_username_format
  check (username is null or username ~ '^[A-Za-z0-9_]{3,20}$');
alter table public.profiles drop constraint if exists profiles_club_length;
alter table public.profiles add constraint profiles_club_length
  check (club is null or char_length(club) between 2 and 40);

create unique index if not exists profiles_username_unique on public.profiles (lower(username));

-- Not client-writable: no column grants for username / username_changed_at / club.
revoke update (username, username_changed_at, club) on public.profiles from authenticated, anon;
revoke insert (username, username_changed_at, club) on public.profiles from authenticated, anon;

alter table public.listings add column if not exists seller_club text;

create or replace function public.stamp_listing_seller_name()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  u text; c text; d text;
begin
  select p.username, p.club, p.display_name into u, c, d from profiles p where p.id = new.seller_id;
  if tg_op = 'INSERT' and u is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Choose a username before listing.' using errcode = 'P0001';
  end if;
  new.seller_name := coalesce('@' || u, nullif(trim(d), ''), 'LockerRoom Seller');
  new.seller_club := nullif(trim(c), '');
  return new;
end;
$$;

drop trigger if exists listings_stamp_seller_name on public.listings;
create trigger listings_stamp_seller_name
  before insert or update of seller_id, seller_name, seller_club on public.listings
  for each row execute function public.stamp_listing_seller_name();

-- When someone changes their username or club, update all their listings.
create or replace function public.refresh_seller_listings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.username is distinct from old.username or new.club is distinct from old.club then
    update listings set seller_name = seller_name where seller_id = new.id; -- re-stamped by the trigger above
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_refresh_seller_listings on public.profiles;
create trigger profiles_refresh_seller_listings
  after update of username, club on public.profiles
  for each row execute function public.refresh_seller_listings();

revoke execute on function public.stamp_listing_seller_name() from public, anon, authenticated;
revoke execute on function public.refresh_seller_listings() from public, anon, authenticated;
