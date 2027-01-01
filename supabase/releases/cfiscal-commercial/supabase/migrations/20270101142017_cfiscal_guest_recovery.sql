begin;
-- Existing provider attempts may have created a Pix despite a timeout. Never
-- expire those reservations without provider reconciliation.
create or replace function public.cfiscal_reserve_guest_order(
 p_email text,p_cnpj text,p_collector text,p_token_hash text,p_first_name text,p_last_name text
) returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid; v_previous uuid; v_guest public.cfiscal_guest_orders%rowtype;
begin
 if p_email is null or p_email<>lower(trim(p_email)) or length(p_email)>254
 or p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
 or p_cnpj !~ '^[0-9]{14}$' or p_collector !~ '^[1-9][0-9]*$'
 or p_token_hash !~ '^[0-9a-f]{64}$' or length(trim(p_first_name)) not between 1 and 80
 or length(trim(p_last_name)) not between 1 and 80 then return null; end if;
 perform pg_catalog.pg_advisory_xact_lock(778465219);
 if (select count(*) from public.cfiscal_guest_orders where created_at>now()-interval '1 hour')>=100
 or (select count(*) from public.cfiscal_guest_orders g join public.cfiscal_pix_avulso p on p.id=g.order_id
     where p.email=p_email and g.created_at>now()-interval '24 hours')>=3 then return null; end if;
 select id into v_previous from public.cfiscal_pix_avulso where email=p_email and cnpj=p_cnpj
   and status='pending' and identity_id is null and payment is null for update;
 if v_previous is not null then
   select * into v_guest from public.cfiscal_guest_orders where order_id=v_previous for update;
   if found and v_guest.created_at < now()-interval '30 minutes' and v_guest.provider_attempts=0 then
     update public.cfiscal_pix_avulso set status='void' where id=v_previous and status='pending' and payment is null;
   end if;
 end if;
 begin
   insert into public.cfiscal_pix_avulso(email,cnpj,collector,identity_id,price_cents)
    values(p_email,p_cnpj,p_collector,null,1000) returning id into v_id;
   insert into public.cfiscal_guest_orders(order_id,token_hash,first_name,last_name)
    values(v_id,p_token_hash,trim(p_first_name),trim(p_last_name));
 exception when unique_violation then return null;
 end;
 return v_id;
end $$;

-- Locks are consistently ordered ledger -> guest, matching expiration.
create or replace function public.cfiscal_guest_provider_attempt(p_order uuid,p_token_hash text)
returns boolean language plpgsql security definer set search_path='' as $$
declare g public.cfiscal_guest_orders%rowtype;
begin
 perform 1 from public.cfiscal_pix_avulso where id=p_order and status='pending' and identity_id is null for update;
 if not found then return false; end if;
 select * into g from public.cfiscal_guest_orders where order_id=p_order and token_hash=p_token_hash for update;
 if not found or (g.provider_last is not null and g.provider_last>now()-interval '8 seconds') then return false; end if;
 if g.provider_window is null or g.provider_window<=now()-interval '1 hour' then
  update public.cfiscal_guest_orders set provider_window=now(),provider_attempts=1,provider_last=now() where order_id=p_order; return true;
 end if;
 if g.provider_attempts>=60 then return false; end if;
 update public.cfiscal_guest_orders set provider_attempts=provider_attempts+1,provider_last=now() where order_id=p_order;
 return true;
end $$;

-- Authenticated, verified mailbox controls recovery; CNPJ alone proves nothing.
create function public.cfiscal_recover_guest_order(p_cnpj text,p_token_hash text)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_email text; v_order uuid;
begin
 if auth.uid() is null or p_cnpj !~ '^[0-9]{14}$' or p_token_hash !~ '^[0-9a-f]{64}$' then return false; end if;
 select lower(email) into v_email from auth.users where id=auth.uid() and email_confirmed_at is not null;
 if v_email is null then return false; end if;
 select id into v_order from public.cfiscal_pix_avulso where email=v_email and cnpj=p_cnpj
  and identity_id is null and status in ('pending','settled_unclaimed') for update;
 if v_order is null then return false; end if;
 update public.cfiscal_guest_orders set token_hash=p_token_hash where order_id=v_order;
 return found;
end $$;
revoke all on function public.cfiscal_recover_guest_order(text,text) from public,anon;
grant execute on function public.cfiscal_recover_guest_order(text,text) to authenticated;
commit;
