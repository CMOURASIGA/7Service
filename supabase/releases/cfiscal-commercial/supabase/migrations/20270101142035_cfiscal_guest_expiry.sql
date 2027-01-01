begin;
-- Browser expiry alone does not invalidate a copied checkout token.
alter table public.cfiscal_guest_orders add column token_expires_at timestamptz;
update public.cfiscal_guest_orders set token_expires_at=created_at+interval '24 hours';
alter table public.cfiscal_guest_orders alter column token_expires_at set not null;
alter table public.cfiscal_guest_orders alter column token_expires_at set default (now()+interval '24 hours');

-- Preserve lock order and existing limits while enforcing expiry in the DB.
create or replace function public.cfiscal_guest_provider_attempt(p_order uuid,p_token_hash text)
returns boolean language plpgsql security definer set search_path='' as $$
declare g public.cfiscal_guest_orders%rowtype;
begin
 perform 1 from public.cfiscal_pix_avulso where id=p_order and status='pending' and identity_id is null for update;
 if not found then return false; end if;
 select * into g from public.cfiscal_guest_orders where order_id=p_order and token_hash=p_token_hash and token_expires_at>now() for update;
 if not found or (g.provider_last is not null and g.provider_last>now()-interval '8 seconds') then return false; end if;
 if g.provider_window is null or g.provider_window<=now()-interval '1 hour' then
  update public.cfiscal_guest_orders set provider_window=now(),provider_attempts=1,provider_last=now() where order_id=p_order; return true;
 end if;
 if g.provider_attempts>=60 then return false; end if;
 update public.cfiscal_guest_orders set provider_attempts=provider_attempts+1,provider_last=now() where order_id=p_order;
 return true;
end $$;

-- A confirmed mailbox can rotate an expired token; it does not alter payment.
create or replace function public.cfiscal_recover_guest_order(p_cnpj text,p_token_hash text)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_email text; v_order uuid;
begin
 if auth.uid() is null or p_cnpj !~ '^[0-9]{14}$' or p_token_hash !~ '^[0-9a-f]{64}$' then return false; end if;
 select lower(email) into v_email from auth.users where id=auth.uid() and email_confirmed_at is not null;
 if v_email is null then return false; end if;
 select id into v_order from public.cfiscal_pix_avulso where email=v_email and cnpj=p_cnpj
  and identity_id is null and status in ('pending','settled_unclaimed') for update;
 if v_order is null then return false; end if;
 update public.cfiscal_guest_orders set token_hash=p_token_hash,token_expires_at=now()+interval '24 hours' where order_id=v_order;
 return found;
end $$;
commit;
