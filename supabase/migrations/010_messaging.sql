-- In-app messaging between buyers and sellers.
-- All writes go through /api/messages (service role), which filters out phone
-- numbers, emails, social handles, links, addresses and outside payment methods.
-- Signed-in users can only read conversations they are part of.

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid references public.listings(id) on delete set null,
  listing_name text not null default '',
  buyer_id uuid not null references auth.users(id) on delete cascade,
  seller_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  last_message_preview text not null default '',
  last_sender_id uuid,
  buyer_last_read_at timestamptz,
  seller_last_read_at timestamptz,
  buyer_notified_at timestamptz,   -- last "new message" email, so replies don't flood inboxes
  seller_notified_at timestamptz,
  reported_at timestamptz,
  constraint conversations_distinct_people check (buyer_id <> seller_id),
  constraint conversations_one_per_listing unique (listing_id, buyer_id)
);
create index if not exists conversations_buyer_idx on public.conversations (buyer_id, last_message_at desc);
create index if not exists conversations_seller_idx on public.conversations (seller_id, last_message_at desc);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists messages_conversation_idx on public.messages (conversation_id, created_at);
create index if not exists messages_sender_idx on public.messages (sender_id, created_at desc);

-- Messages refused by the contact-info filter. Only the category is kept, never the text.
create table if not exists public.message_filter_hits (
  id bigserial primary key,
  sender_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete set null,
  category text not null,
  created_at timestamptz not null default now()
);
create index if not exists message_filter_hits_sender_idx on public.message_filter_hits (sender_id, created_at desc);

create table if not exists public.message_reports (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  reason text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.user_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id)
);

-- 18+ confirmation (Terms require it; messaging asks once for existing accounts).
alter table public.profiles add column if not exists age_confirmed_at timestamptz;

alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.message_filter_hits enable row level security;
alter table public.message_reports enable row level security;
alter table public.user_blocks enable row level security;

drop policy if exists "participants read conversations" on public.conversations;
create policy "participants read conversations" on public.conversations
  for select to authenticated
  using ((select auth.uid()) in (buyer_id, seller_id));

drop policy if exists "participants read messages" on public.messages;
create policy "participants read messages" on public.messages
  for select to authenticated
  using (exists (
    select 1 from public.conversations c
    where c.id = conversation_id and (select auth.uid()) in (c.buyer_id, c.seller_id)
  ));
-- No insert/update/delete policies: only the API (service role) writes.
-- message_filter_hits, message_reports, user_blocks: no client access at all.
