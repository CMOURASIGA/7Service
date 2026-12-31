begin;
-- A bearer secret identifies only this checkout, never a customer or company.
create table public.cfiscal_guest_orders (
  order_id uuid primary key references public.cfiscal_pix_avulso(id) on delete restrict,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  first_name text not null check (length(first_name) between 1 and 80),
  last_name text not null check (length(last_name) between 1 and 80),
  created_at timestamptz not null default now(),
  provider_window timestamptz,
  provider_attempts integer not null default 0,
  provider_last timestamptz
);
alter table public.cfiscal_guest_orders enable row level security;
revoke all on public.cfiscal_guest_orders from public, anon, authenticated;
grant select, insert, update on public.cfiscal_guest_orders to service_role;

-- Serialized reservation makes limits and open-order uniqueness effective across instances.
create function public.cfiscal_reserve_guest_order(
  p_email text, p_cnpj text, p_collector text, p_token_hash text,
  p_first_name text, p_last_name text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_email is null or p_email <> lower(trim(p_email)) or length(p_email)>254
     or p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or p_cnpj !~ '^[0-9]{14}$' or p_collector !~ '^[1-9][0-9]*$'
     or p_token_hash !~ '^[0-9a-f]{64}$'
     or length(trim(p_first_name)) not between 1 and 80
     or length(trim(p_last_name)) not between 1 and 80 then return null; end if;
  perform pg_catalog.pg_advisory_xact_lock(778465219);
  if (select count(*) from public.cfiscal_guest_orders where created_at > now()-interval '1 hour') >= 100
     or (select count(*) from public.cfiscal_guest_orders g join public.cfiscal_pix_avulso p on p.id=g.order_id
         where p.email=p_email and g.created_at > now()-interval '24 hours') >= 3
  then return null; end if;
  begin
    insert into public.cfiscal_pix_avulso(email,cnpj,collector,identity_id,price_cents)
      values(p_email,p_cnpj,p_collector,null,1000) returning id into v_id;
    insert into public.cfiscal_guest_orders(order_id,token_hash,first_name,last_name)
      values(v_id,p_token_hash,trim(p_first_name),trim(p_last_name));
  exception when unique_violation then return null;
  end;
  return v_id;
end $$;
revoke all on function public.cfiscal_reserve_guest_order(text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.cfiscal_reserve_guest_order(text,text,text,text,text,text) to service_role;
-- Bound both checkout and polling calls before accessing external providers.
create function public.cfiscal_guest_provider_attempt(p_order uuid, p_token_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare g public.cfiscal_guest_orders%rowtype;
begin
  select * into g from public.cfiscal_guest_orders where order_id=p_order and token_hash=p_token_hash for update;
  if not found or (g.provider_last is not null and g.provider_last > now()-interval '8 seconds') then return false; end if;
  if g.provider_window is null or g.provider_window <= now()-interval '1 hour' then
    update public.cfiscal_guest_orders set provider_window=now(),provider_attempts=1,provider_last=now() where order_id=p_order;
    return true;
  end if;
  if g.provider_attempts>=60 then return false; end if;
  update public.cfiscal_guest_orders set provider_attempts=provider_attempts+1,provider_last=now() where order_id=p_order;
  return true;
end $$;
revoke all on function public.cfiscal_guest_provider_attempt(uuid,text) from public,anon,authenticated;
grant execute on function public.cfiscal_guest_provider_attempt(uuid,text) to service_role;
commit;
