-- Price drops shown on listings, and Proof Runs sellers can replace or remove.
alter table public.listings
  add column if not exists previous_price numeric,        -- the "was" price; set only by the trigger below
  add column if not exists price_dropped_at timestamptz,
  add column if not exists price_raised_at timestamptz;

-- The database decides what counts as a price drop, so nobody can invent a "was" price.
create or replace function public.track_price_drop()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.previous_price := null; new.price_dropped_at := null; new.price_raised_at := null;
    return new;
  end if;
  new.previous_price := old.previous_price;
  new.price_dropped_at := old.price_dropped_at;
  new.price_raised_at := old.price_raised_at;
  if new.price > old.price then
    -- Raised: any earlier drop no longer applies.
    new.previous_price := null; new.price_dropped_at := null; new.price_raised_at := now();
  elsif new.price < old.price then
    if old.price_raised_at is not null and old.price_raised_at > now() - interval '14 days' then
      null; -- raised recently, then cut: not a real discount
    elsif new.price < old.price * 0.3 then
      new.previous_price := null; new.price_dropped_at := null; -- almost certainly fixing a typo
    else
      new.previous_price := coalesce(old.previous_price, old.price);
      new.price_dropped_at := now();
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.track_price_drop() from public, anon, authenticated;
drop trigger if exists listings_track_price_drop on public.listings;
create trigger listings_track_price_drop before insert or update on public.listings
  for each row execute function public.track_price_drop();

-- Sellers can remove their own Proof Runs (to replace or take down a video).
drop policy if exists "Sellers can delete their own proof runs" on public.proof_runs;
create policy "Sellers can delete their own proof runs" on public.proof_runs
  for delete to authenticated using ((select auth.uid()) = seller_id);
drop policy if exists "Sellers delete their own proof run videos" on storage.objects;
create policy "Sellers delete their own proof run videos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'proof-runs' and (storage.foldername(name))[1] = (select auth.uid())::text);
