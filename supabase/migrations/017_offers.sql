-- Price offers inside conversations. Written and read only by /api/messages.
create table if not exists public.offers (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  listing_id uuid not null references public.listings(id) on delete cascade,
  buyer_id uuid not null references auth.users(id) on delete cascade,
  seller_id uuid not null references auth.users(id) on delete cascade,
  made_by text not null check (made_by in ('buyer', 'seller')),   -- seller = counteroffer
  amount numeric(10,2) not null check (amount >= 1 and amount <= 20000),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'replaced')),
  expires_at timestamptz not null default now() + interval '48 hours', -- answer by; after accepting, buy by
  responded_at timestamptz,
  created_at timestamptz not null default now()
);
-- Only one live offer per conversation at a time.
create unique index if not exists offers_one_pending on public.offers (conversation_id) where status = 'pending';
create index if not exists offers_buyer_idx on public.offers (buyer_id, status);
create index if not exists offers_listing_idx on public.offers (listing_id, buyer_id);
alter table public.offers enable row level security;
revoke all on public.offers from anon, authenticated;

alter table public.messages add column if not exists offer_id uuid references public.offers(id) on delete set null;
alter table public.orders add column if not exists offer_id uuid references public.offers(id) on delete set null;
