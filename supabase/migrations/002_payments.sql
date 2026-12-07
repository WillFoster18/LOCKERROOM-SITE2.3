-- LockerRoom payments (Stripe Connect) — run once in the Supabase SQL Editor.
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
create table if not exists orders (
  id uuid default gen_random_uuid() primary key,
  listing_id uuid references listings on delete set null,
  listing_name text,
  buyer_id uuid references auth.users on delete set null,
  seller_id uuid references auth.users on delete set null,
  buyer_email text,
  amount numeric not null,              -- listing price charged to the buyer (USD)
  currency text default 'usd',
  fee_rate numeric not null,            -- 0.09 individual, 0.05 verified team
  status text not null default 'pending',
    -- pending | paid | shipped | released | problem | refunded | cancelled
  stripe_checkout_session_id text unique,
  stripe_payment_intent_id text,
  stripe_charge_id text,
  stripe_transfer_id text,
  transfer_amount integer,              -- minor units actually sent to the seller
  transfer_currency text,
  shipping jsonb,
  tracking_carrier text,
  tracking_number text,
  problem_note text,
  shipped_at timestamptz,
  release_at timestamptz,
  released_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table orders enable row level security;
drop policy if exists "Buyers and sellers can view their orders" on orders;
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
create or replace function protect_listing_status() returns trigger as $$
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
$$ language plpgsql;

drop trigger if exists listings_protect_status on listings;
create trigger listings_protect_status
  before update on listings
  for each row execute function protect_listing_status();
