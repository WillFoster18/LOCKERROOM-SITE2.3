-- Live carrier-calculated shipping (Shippo).

-- Seller's private ship-from address. Only the seller can read or write it;
-- the server (service role) reads it to quote rates and buy labels.
create table if not exists public.seller_ship_from (
  user_id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 80),
  street1 text not null check (char_length(street1) between 3 and 120),
  street2 text check (street2 is null or char_length(street2) <= 120),
  city text not null check (char_length(city) between 2 and 80),
  state text not null check (char_length(state) between 2 and 40),
  zip text not null check (char_length(zip) between 3 and 12),
  country text not null check (country in ('CA', 'US')),
  phone text not null check (char_length(phone) between 7 and 25),
  updated_at timestamptz not null default now()
);
alter table public.seller_ship_from enable row level security;
drop policy if exists "own ship-from: read" on public.seller_ship_from;
drop policy if exists "own ship-from: insert" on public.seller_ship_from;
drop policy if exists "own ship-from: update" on public.seller_ship_from;
create policy "own ship-from: read" on public.seller_ship_from for select to authenticated using (user_id = auth.uid());
create policy "own ship-from: insert" on public.seller_ship_from for insert to authenticated with check (user_id = auth.uid());
create policy "own ship-from: update" on public.seller_ship_from for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Listing: boxed size/weight (cm, kg), which countries it ships to, and the
-- public ship-from region (country + first 3 postal chars) for buyer display.
alter table public.listings
  add column if not exists parcel jsonb,
  add column if not exists ships_to text[],
  add column if not exists ship_from_region text;

-- Order: the quoted carrier service and the purchased label.
alter table public.orders
  add column if not exists ship_quote jsonb,
  add column if not exists label_url text,
  add column if not exists label_error text,
  add column if not exists shippo_transaction_id text;
