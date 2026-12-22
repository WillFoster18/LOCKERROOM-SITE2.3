-- Local pickup: the seller opts in per listing. The buyer pays on LockerRoom as
-- usual and gets a 6-digit code to hand over once they've checked the gear.
alter table public.listings add column if not exists pickup boolean not null default false;

alter table public.orders
  add column if not exists fulfillment text not null default 'ship',
  add column if not exists pickup_code text,              -- shown only to the buyer, never to the seller
  add column if not exists pickup_attempts int not null default 0,
  add column if not exists picked_up_at timestamptz;
alter table public.orders drop constraint if exists orders_fulfillment_check;
alter table public.orders add constraint orders_fulfillment_check check (fulfillment in ('ship', 'pickup'));
