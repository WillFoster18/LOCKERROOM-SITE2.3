-- Pre-launch hardening (2026-12-22 review).

-- 1. What a signed-in user can put on a listing. The site already sends clean
--    data; this stops anyone calling the database directly with something else.
create or replace function public.guard_listing_client()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  photo text;
  txt text;
  base text := 'https://nhagdtcgguyrfbmwtppg.supabase.co/storage/v1/object/public/listing-photos/';
begin
  if coalesce(auth.role(), '') not in ('authenticated', 'anon') then return new; end if;

  if tg_op = 'INSERT' then
    new.created_at := now();
    new.has_proof_run := false;
    if new.status is distinct from 'active' then raise exception 'Invalid listing status.'; end if;
  else
    new.created_at := old.created_at;
    new.seller_id := old.seller_id;
    if new.has_proof_run and not coalesce(old.has_proof_run, false)
       and not exists (select 1 from proof_runs p where p.listing_id = new.id and p.seller_id = new.seller_id) then
      new.has_proof_run := false;
    end if;
  end if;

  if new.price is null or new.price < 1 or new.price > 20000 then
    raise exception 'Set a price between $1 and $20,000.';
  end if;
  if new.category not in ('Skis', 'Boots', 'Race Suit', 'Poles', 'Protection') then
    raise exception 'Choose a category.';
  end if;
  if char_length(coalesce(new.name, '')) not between 2 and 140 then
    raise exception 'Keep the brand and model under 140 characters.';
  end if;
  if char_length(coalesce(new.raw::text, '')) > 4000 or char_length(coalesce(new.specs::text, '')) > 4000 then
    raise exception 'That listing is too long.';
  end if;

  -- Photos must be the seller's own uploads.
  if coalesce(array_length(new.photos, 1), 0) > 6 then raise exception 'Listings can have up to 6 photos.'; end if;
  foreach photo in array coalesce(new.photos, '{}'::text[]) loop
    if left(photo, length(base || new.seller_id::text || '/')) <> base || new.seller_id::text || '/'
       or substr(photo, length(base) + 1) !~ '^[A-Za-z0-9_./-]+$' then
      raise exception 'Invalid photo.';
    end if;
  end loop;

  -- No contact info in public listing text (same reason as messages).
  if tg_op = 'INSERT' or new.name is distinct from old.name or new.meta is distinct from old.meta
     or new.raw is distinct from old.raw or new.specs is distinct from old.specs or new.location is distinct from old.location then
    txt := lower(concat_ws(' ', new.name, new.meta, new.location, new.raw ->> 'notes'));
    if txt ~ '[a-z0-9._%+-]+\s*@\s*[a-z0-9-]+\s*\.\s*[a-z]{2,}'
       or txt ~ '(https?://|www\.)'
       or txt ~ '(^|[^0-9])(\+?1[ .-]?)?\(?[2-9][0-9]{2}\)?[ .-]?[0-9]{3}[ .-]?[0-9]{4}([^0-9]|$)'
       or txt ~ '(instagram|snapchat|whatsapp|venmo|paypal|e-?transfer|(^|\s)@[a-z0-9_.]{3,})' then
      raise exception 'Leave contact and outside payment details out of the listing. Buyers can message you on LockerRoom.';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.guard_listing_client() from public, anon, authenticated;
drop trigger if exists listings_guard_client on public.listings;
create trigger listings_guard_client before insert or update on public.listings
  for each row execute function public.guard_listing_client();

-- 2. Sellers take listings down (status 'removed'); they never delete the row,
--    which could erase the record behind an order or an open checkout.
drop policy if exists "Sellers can delete their own listings" on public.listings;

-- 3. The public sees listings that are for sale. Sellers also see their own.
drop policy if exists "Listings are viewable by everyone" on public.listings;
drop policy if exists "Active listings are public" on public.listings;
create policy "Active listings are public" on public.listings
  for select using (status = 'active' or (select auth.uid()) = seller_id);

-- 4. Proof Runs: only on your own listing, only your own uploaded video.
drop policy if exists "Sellers can insert their own proof runs" on public.proof_runs;
create policy "Sellers can insert their own proof runs" on public.proof_runs
  for insert to authenticated
  with check (
    (select auth.uid()) = seller_id
    and exists (select 1 from public.listings l where l.id = listing_id and l.seller_id = (select auth.uid()))
    and video_url ~ ('^https://nhagdtcgguyrfbmwtppg\.supabase\.co/storage/v1/object/public/proof-runs/' || (select auth.uid())::text || '/[A-Za-z0-9_.-]+$')
  );
drop policy if exists "Authenticated users can upload proof run videos" on storage.objects;
drop policy if exists "Sellers upload proof runs to their own folder" on storage.objects;
create policy "Sellers upload proof runs to their own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'proof-runs' and (storage.foldername(name))[1] = (select auth.uid())::text);
update storage.buckets
  set file_size_limit = 52428800, allowed_mime_types = array['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v', 'video/3gpp']
  where id = 'proof-runs';

-- 5. Orders are only read through /api/orders, which leaves out fields the
--    other side shouldn't see. Nothing in the browser reads the table.
drop policy if exists "Buyers and sellers can view their orders" on public.orders;

-- 6. Server-only tables: the browser never writes them. Row security already
--    blocks it; this removes the permission as well.
revoke insert, update, delete, truncate on
  public.orders, public.seller_accounts, public.listing_boosts, public.approved_team_emails,
  public.conversations, public.messages, public.message_reports, public.message_filter_hits, public.user_blocks
  from anon, authenticated;
revoke truncate on public.listings, public.profiles, public.proof_runs, public.seller_ship_from from anon, authenticated;
revoke insert, update, delete on public.listings, public.proof_runs, public.seller_ship_from, public.profiles from anon;

-- 7. Late-shipping reminders (sent once per order by the daily job).
alter table public.orders add column if not exists ship_reminded_at timestamptz;
alter table public.orders add column if not exists ship_alerted_at timestamptz;
