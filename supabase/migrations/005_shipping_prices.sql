-- Seller-set shipping prices (USD), charged to the buyer at checkout.
-- null = the seller doesn't ship to that country.
alter table public.listings
  add column if not exists ship_ca numeric(10,2) check (ship_ca is null or (ship_ca >= 0 and ship_ca <= 500)),
  add column if not exists ship_us numeric(10,2) check (ship_us is null or (ship_us >= 0 and ship_us <= 500));

-- What the buyer paid for shipping on each order, and where it ships.
alter table public.orders
  add column if not exists shipping_amount numeric(10,2) not null default 0,
  add column if not exists ship_country text;
