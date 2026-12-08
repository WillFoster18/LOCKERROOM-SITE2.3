-- Verified teams: only emails LockerRoom has approved get the 5% team rate
-- and a "Verified Team" badge. Managed by LockerRoom in the Supabase Table
-- Editor (table: approved_team_emails). Sellers can't read or change it.

create table if not exists approved_team_emails (
  email text primary key check (email = lower(email)),
  team_name text not null,
  note text,
  created_at timestamptz default now()
);
alter table approved_team_emails enable row level security;
-- No policies: only the server (service role) and the dashboard can read/write.

-- The signed-in user's verified team, if any (used by the Sell page to show their rate).
create or replace function my_team()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select team_name from approved_team_emails
  where email = lower(coalesce(auth.jwt() ->> 'email', ''))
$$;
revoke all on function my_team() from public, anon;
grant execute on function my_team() to authenticated;

-- Listings carry the team name for the badge. Set by the database, never by the browser.
alter table listings add column if not exists seller_team_name text;

create or replace function stamp_listing_team()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  select a.team_name into new.seller_team_name
  from approved_team_emails a
  join auth.users u on lower(u.email) = a.email
  where u.id = new.seller_id;
  return new;
end;
$$;

drop trigger if exists listings_stamp_team on listings;
create trigger listings_stamp_team
  before insert or update of seller_id, seller_team_name on listings
  for each row execute function stamp_listing_team();

-- When LockerRoom adds or removes a team email, update that seller's existing listings.
create or replace function refresh_team_listings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare target_email text := coalesce(new.email, old.email);
begin
  update listings l
  set seller_team_name = (select a.team_name from approved_team_emails a where a.email = target_email
                          and tg_op <> 'DELETE')
  from auth.users u
  where u.id = l.seller_id and lower(u.email) = target_email;
  return null;
end;
$$;

drop trigger if exists approved_team_emails_refresh on approved_team_emails;
create trigger approved_team_emails_refresh
  after insert or update or delete on approved_team_emails
  for each row execute function refresh_team_listings();

-- Let team-badge refreshes through the "sold/reserved listings are locked" rule.
create or replace function protect_listing_status() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (to_jsonb(new) - 'seller_team_name') = (to_jsonb(old) - 'seller_team_name') then
    return new;
  end if;
  if coalesce(auth.role(), '') <> 'service_role' then
    if old.status in ('reserved', 'sold') then
      raise exception 'This listing has an order in progress and cannot be edited.';
    end if;
    if new.status not in ('active', 'removed') then
      raise exception 'Invalid listing status.';
    end if;
  end if;
  return new;
end;
$$;
