-- Order Together schema for Neon Postgres. Safe to run more than once: `npm run db:setup`.
-- Combines supabase/schema.sql and every supabase/migrations file, minus Supabase-only parts
-- (storage bucket, row level security). Menu images live in tenant_menu_images instead of Storage.

create table if not exists line_users (
  line_user_id text primary key,
  display_name text not null,
  picture_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) > 0),
  description text,
  currency_code text not null default 'TWD' check (currency_code in ('TWD', 'USD', 'IDR', 'SGD', 'JPY')),
  ordering_deadline timestamptz,
  pickup_notes text,
  payment_notes text,
  owner_line_user_id text not null references line_users(line_user_id) on delete restrict,
  menu_image_updated_at timestamptz,
  is_archived boolean not null default false,
  archived_at timestamptz,
  max_order_quantity integer check (max_order_quantity is null or max_order_quantity > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists tenant_menu_images (
  tenant_id uuid primary key references tenants(id) on delete cascade,
  content_type text not null check (content_type in ('image/webp', 'image/jpeg', 'image/png')),
  data bytea not null,
  updated_at timestamptz not null default now()
);

create table if not exists tenant_archives (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  orders jsonb not null,
  total_items integer not null default 0,
  total_amount numeric(12, 2) not null default 0,
  currency_code text not null default 'TWD' check (currency_code in ('TWD', 'USD', 'IDR', 'SGD', 'JPY')),
  max_order_quantity integer,
  archived_by_line_user_id text not null references line_users(line_user_id) on delete restrict,
  archived_at timestamptz not null default now()
);

create table if not exists tenant_members (
  tenant_id uuid not null references tenants(id) on delete cascade,
  line_user_id text not null references line_users(line_user_id) on delete cascade,
  role text not null check (role in ('owner', 'member')) default 'member',
  created_at timestamptz not null default now(),
  primary key (tenant_id, line_user_id)
);

create table if not exists tenant_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  menu text not null check (char_length(trim(menu)) > 0),
  quantity integer not null check (quantity > 0),
  price numeric(12, 2) not null default 0 check (price >= 0),
  notes text,
  ordered_by_line_user_id text not null references line_users(line_user_id) on delete restrict,
  ordered_by_name text not null,
  is_paid boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists tenant_invites (
  token uuid primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  created_by_line_user_id text not null references line_users(line_user_id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists tenant_members_user_idx on tenant_members(line_user_id);
create index if not exists tenant_orders_tenant_idx on tenant_orders(tenant_id, created_at);
create index if not exists tenant_archives_tenant_idx on tenant_archives(tenant_id, archived_at desc);
create index if not exists tenants_open_deadline_idx on tenants(ordering_deadline) where not is_archived;

-- Maximum Order: caps the total quantity (portions) of active orders in a room.
-- Enforced in the database so concurrent orders cannot exceed the cap.
create or replace function enforce_tenant_max_order() returns trigger
language plpgsql as $$
declare
  v_max integer;
  v_archived boolean;
  v_used integer;
begin
  if tg_op = 'UPDATE' and new.quantity <= old.quantity and new.tenant_id = old.tenant_id then
    return new;
  end if;
  select max_order_quantity, is_archived into v_max, v_archived
    from tenants where id = new.tenant_id for no key update;
  if v_archived then
    raise exception 'ROOM_CLOSED';
  end if;
  if v_max is null then
    return new;
  end if;
  select coalesce(sum(quantity), 0) into v_used
    from tenant_orders where tenant_id = new.tenant_id and id <> new.id;
  if v_used + new.quantity > v_max then
    raise exception 'MAX_ORDER_REACHED'
      using detail = json_build_object('max', v_max, 'used', v_used, 'remaining', greatest(v_max - v_used, 0))::text;
  end if;
  return new;
end;
$$;

drop trigger if exists tenant_orders_max_order on tenant_orders;
create trigger tenant_orders_max_order
  before insert or update of quantity, tenant_id on tenant_orders
  for each row execute function enforce_tenant_max_order();

create or replace function enforce_tenant_max_not_below_current() returns trigger
language plpgsql as $$
declare
  v_used integer;
begin
  if new.max_order_quantity is null then
    return new;
  end if;
  select coalesce(sum(quantity), 0) into v_used from tenant_orders where tenant_id = new.id;
  if new.max_order_quantity < v_used then
    raise exception 'MAX_BELOW_CURRENT'
      using detail = json_build_object('used', v_used)::text;
  end if;
  return new;
end;
$$;

drop trigger if exists tenants_max_order_not_below_current on tenants;
create trigger tenants_max_order_not_below_current
  before update of max_order_quantity on tenants
  for each row execute function enforce_tenant_max_not_below_current();

-- LINE notifications: whether the user has added the Official Account, and a log of every push message.
alter table line_users add column if not exists is_oa_friend boolean;

create table if not exists line_notifications (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('invoice', 'invoice_updated', 'payment_receipt', 'payment_owner', 'reminder')),
  tenant_id uuid references tenants(id) on delete cascade,
  order_id uuid, -- no foreign key: orders are deleted when a room closes
  line_user_id text not null references line_users(line_user_id) on delete cascade,
  status text not null check (status in ('sent', 'failed', 'skipped')),
  error text,
  created_at timestamptz not null default now()
);

create index if not exists line_notifications_tenant_kind_idx on line_notifications(tenant_id, kind, created_at desc);
