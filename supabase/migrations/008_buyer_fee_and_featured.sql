-- Buyer protection fee on orders, and paid featured listings.

alter table public.orders
  add column if not exists buyer_fee numeric(10,2) not null default 0;

alter table public.listings
  add column if not exists featured_until timestamptz;

-- Log of promotion purchases (server-only; no client access).
create table if not exists public.listing_boosts (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  seller_id uuid not null references auth.users(id) on delete cascade,
  days int not null check (days in (7, 14)),
  amount numeric(10,2) not null,
  stripe_checkout_session_id text unique,
  status text not null default 'pending' check (status in ('pending','paid','cancelled')),
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
alter table public.listing_boosts enable row level security;

-- Only the server (service role) can set featured_until; sellers can't
-- feature their own listing without paying.
create or replace function public.protect_featured_until()
returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    if tg_op = 'INSERT' then
      new.featured_until := null;
    elsif new.featured_until is distinct from old.featured_until then
      new.featured_until := old.featured_until;
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.protect_featured_until() from public, anon, authenticated;
drop trigger if exists protect_featured_until on public.listings;
create trigger protect_featured_until before insert or update on public.listings
  for each row execute function public.protect_featured_until();

-- Buyer Protection is optional (ticked by default). Unprotected orders pay no
-- buyer fee and can't use "Report a problem".
alter table public.orders
  add column if not exists buyer_protection boolean not null default true;
