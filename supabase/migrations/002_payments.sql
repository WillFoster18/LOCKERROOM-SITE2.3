-- LockerRoom payments (Stripe Connect). Applied to the LockerRoom 2.0 project on 2026-12-07.
-- Safe to re-run.

-- 1. Seller payout accounts. Written ONLY by the server (service role);
--    sellers can read their own row but never edit it.
create table if not exists seller_accounts (
  user_id uuid references auth.users on delete cascade primary key,
  stripe_account_id text unique not null,
  country text not null,
  payouts_ready boolean default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table seller_accounts enable row level security;
drop policy if exists "Sellers can view their own payout account" on seller_accounts;
create policy "Sellers can view their own payout account"
  on seller_accounts for select using (auth.uid() = user_id);

-- 2. Orders. Created and updated ONLY by the server; buyer and seller can read.
--    (An earlier schema may already have a smaller orders table, so columns
--    are added one by one.)
create table if not exists orders (
  id uuid default gen_random_uuid() primary key,
  listing_id uuid references listings on delete set null,
  buyer_id uuid references auth.users on delete set null,
  seller_id uuid references auth.users on delete set null,
  amount numeric not null,
  status text not null default 'pending',
  stripe_checkout_session_id text,
  created_at timestamptz default now()
);
alter table orders
  add column if not exists listing_name text,
  add column if not exists buyer_email text,
  add column if not exists currency text default 'usd',
  add column if not exists fee_rate numeric not null default 0.09,  -- 0.09 individual, 0.05 verified team
  add column if not exists stripe_payment_intent_id text,
  add column if not exists stripe_charge_id text,
  add column if not exists stripe_transfer_id text,
  add column if not exists transfer_amount integer,     -- minor units actually sent to the seller
  add column if not exists transfer_currency text,
  add column if not exists shipping jsonb,
  add column if not exists tracking_carrier text,
  add column if not exists tracking_number text,
  add column if not exists problem_note text,
  add column if not exists shipped_at timestamptz,
  add column if not exists release_at timestamptz,
  add column if not exists released_at timestamptz,
  add column if not exists updated_at timestamptz default now();
-- status: pending | paid | shipped | releasing | released | problem | refunded | cancelled
create unique index if not exists orders_checkout_session_unique on orders (stripe_checkout_session_id);
create index if not exists orders_release_due on orders (status, release_at);
alter table orders enable row level security;
drop policy if exists "Buyers and sellers can view their orders" on orders;
drop policy if exists "Buyers can view their own orders" on orders;
drop policy if exists "Sellers can view orders on their listings" on orders;
create policy "Buyers and sellers can view their orders"
  on orders for select using (auth.uid() = buyer_id or auth.uid() = seller_id);

-- 3. Sellers must not be able to give themselves the 5% team rate.
revoke update on profiles from authenticated, anon;
grant update (id, discipline, preferred_length_cm, boot_length, desired_flex, chest_cm, waist_cm)
  on profiles to authenticated;
revoke insert on profiles from authenticated, anon;
grant insert (id, discipline, preferred_length_cm, boot_length, desired_flex, chest_cm, waist_cm)
  on profiles to authenticated;

-- 4. Sellers can't flip a reserved or sold listing back to active.
create or replace function protect_listing_status() returns trigger
language plpgsql
set search_path = public
as $$
begin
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

drop trigger if exists listings_protect_status on listings;
create trigger listings_protect_status
  before update on listings
  for each row execute function protect_listing_status();
