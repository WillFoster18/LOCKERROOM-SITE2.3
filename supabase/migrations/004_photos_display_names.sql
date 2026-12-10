-- Listing photos + seller display names. Applied 2026-12-09.

-- Listing photos
alter table listings add column if not exists photos text[] not null default '{}';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('listing-photos', 'listing-photos', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp'];

drop policy if exists "Listing photos are public" on storage.objects;
create policy "Listing photos are public" on storage.objects
  for select using (bucket_id = 'listing-photos');

drop policy if exists "Sellers upload photos to their own folder" on storage.objects;
create policy "Sellers upload photos to their own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'listing-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Sellers delete their own photos" on storage.objects;
create policy "Sellers delete their own photos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'listing-photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- Seller display names (shown on listings instead of part of their email)
alter table profiles add column if not exists display_name text
  check (display_name is null or char_length(display_name) between 2 and 40);
grant update (display_name) on profiles to authenticated;
grant insert (display_name) on profiles to authenticated;

-- The seller name on a listing always comes from the seller's profile,
-- so nobody can post as "LockerRoom Official" or as someone else.
create or replace function stamp_listing_seller_name()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  select coalesce(nullif(trim(p.display_name), ''), 'LockerRoom Seller') into new.seller_name
  from profiles p where p.id = new.seller_id;
  if new.seller_name is null then new.seller_name := 'LockerRoom Seller'; end if;
  return new;
end;
$$;
drop trigger if exists listings_stamp_seller_name on listings;
create trigger listings_stamp_seller_name
  before insert or update of seller_id, seller_name on listings
  for each row execute function stamp_listing_seller_name();

-- Trigger-only helpers: nobody needs to call these directly.
revoke execute on function public.stamp_listing_team() from public, anon, authenticated;
revoke execute on function public.stamp_listing_seller_name() from public, anon, authenticated;
revoke execute on function public.refresh_team_listings() from public, anon, authenticated;
