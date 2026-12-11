-- Payouts release only after the carrier shows the parcel delivered.
alter table public.orders
  add column if not exists tracking_status text,          -- PRE_TRANSIT / TRANSIT / DELIVERED / RETURNED / FAILURE / UNKNOWN
  add column if not exists tracking_status_detail text,
  add column if not exists tracking_checked_at timestamptz,
  add column if not exists delivered_at timestamptz,
  add column if not exists tracking_alerted_at timestamptz; -- when LockerRoom was told a shipment looks stuck
