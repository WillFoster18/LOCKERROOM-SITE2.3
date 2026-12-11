-- Suits are fitted by height, not chest/waist.
alter table public.profiles
  add column if not exists height_cm numeric(5,1) check (height_cm is null or (height_cm between 100 and 230));
grant insert (height_cm), update (height_cm) on public.profiles to authenticated;
