-- When a room was closed. Drives the 30-day History window and records auto-archiving.
alter table public.tenants add column if not exists archived_at timestamptz;

-- Backfill rooms that were closed before this column existed: latest archive snapshot, else last update.
update public.tenants t
set archived_at = coalesce(
  (select max(a.archived_at) from public.tenant_archives a where a.tenant_id = t.id),
  t.updated_at
)
where t.is_archived and t.archived_at is null;

-- Finds rooms whose deadline passed more than a day ago without scanning every open room.
create index if not exists tenants_open_deadline_idx on public.tenants(ordering_deadline) where not is_archived;
