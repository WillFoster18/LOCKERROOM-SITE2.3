-- Sellers now give only a city, province/state and postal code when listing.
-- Shipping is priced from that and a typical box for the kind of gear.
alter table public.seller_ship_from alter column name drop not null;
alter table public.seller_ship_from alter column street1 drop not null;
alter table public.seller_ship_from alter column phone drop not null;
