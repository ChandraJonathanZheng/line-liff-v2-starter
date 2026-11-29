-- Maximum Order: caps the total quantity (portions) of active orders in a room.
alter table public.tenants
  add column if not exists max_order_quantity integer check (max_order_quantity is null or max_order_quantity > 0);

alter table public.tenant_archives
  add column if not exists max_order_quantity integer;

-- Enforced in the database so concurrent orders cannot exceed the cap.
create or replace function public.enforce_tenant_max_order() returns trigger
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
    from public.tenants where id = new.tenant_id for no key update;
  if v_archived then
    raise exception 'ROOM_CLOSED';
  end if;
  if v_max is null then
    return new;
  end if;
  select coalesce(sum(quantity), 0) into v_used
    from public.tenant_orders where tenant_id = new.tenant_id and id <> new.id;
  if v_used + new.quantity > v_max then
    raise exception 'MAX_ORDER_REACHED'
      using detail = json_build_object('max', v_max, 'used', v_used, 'remaining', greatest(v_max - v_used, 0))::text;
  end if;
  return new;
end;
$$;

drop trigger if exists tenant_orders_max_order on public.tenant_orders;
create trigger tenant_orders_max_order
  before insert or update of quantity, tenant_id on public.tenant_orders
  for each row execute function public.enforce_tenant_max_order();

create or replace function public.enforce_tenant_max_not_below_current() returns trigger
language plpgsql as $$
declare
  v_used integer;
begin
  if new.max_order_quantity is null then
    return new;
  end if;
  select coalesce(sum(quantity), 0) into v_used from public.tenant_orders where tenant_id = new.id;
  if new.max_order_quantity < v_used then
    raise exception 'MAX_BELOW_CURRENT'
      using detail = json_build_object('used', v_used)::text;
  end if;
  return new;
end;
$$;

drop trigger if exists tenants_max_order_not_below_current on public.tenants;
create trigger tenants_max_order_not_below_current
  before update of max_order_quantity on public.tenants
  for each row execute function public.enforce_tenant_max_not_below_current();
