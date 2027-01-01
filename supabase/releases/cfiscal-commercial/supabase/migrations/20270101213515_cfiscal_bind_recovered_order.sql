begin;
-- The server must independently verify the provider response before this call.
create function public.cfiscal_guest_bind_recovered(p_order uuid, p_token_hash text, p_payment text, p_paid boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_payment text; v_status text;
begin
 if p_token_hash !~ '^[0-9a-f]{64}$' or p_payment !~ '^ORD(?!TST)[A-Z0-9]{10,100}$' or p_paid is null then return false; end if;
 select payment,status into v_payment,v_status from public.cfiscal_pix_avulso
 where id=p_order and identity_id is null and price_cents=1000 and status in ('pending','settled_unclaimed') for update;
 if not found then return false; end if;
 perform 1 from public.cfiscal_guest_orders where order_id=p_order and token_hash=p_token_hash and token_expires_at>now() for update;
 if not found or (v_payment is not null and v_payment<>p_payment) then return false; end if;
 update public.cfiscal_pix_avulso set payment=p_payment,
  status=case when p_paid then 'settled_unclaimed' else status end
 where id=p_order;
 return true;
end $$;
revoke all on function public.cfiscal_guest_bind_recovered(uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.cfiscal_guest_bind_recovered(uuid,text,text,boolean) to service_role;
-- Refuse a new provider request if the mailbox is tied to a blocked identity.
-- This does not disclose the reason and does not change any identity or membership.
create function public.cfiscal_guest_delivery_possible(p_order uuid, p_token_hash text, p_auth_uid uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_email text;
begin
 select p.email into v_email from public.cfiscal_pix_avulso p
 join public.cfiscal_guest_orders g on g.order_id=p.id
 where p.id=p_order and p.status='pending' and p.identity_id is null and p.payment is null
 and g.token_hash=p_token_hash and g.token_expires_at>now();
 if v_email is null or p_auth_uid is null then return false; end if;
 return not exists(select 1 from public.identities i where lower(i.email)=lower(v_email)
  and i.status not in ('REMOVED','INVITE_EXPIRED')
  and (i.status <> 'ACTIVE' or i.auth_user_id is distinct from p_auth_uid));
end $$;
revoke all on function public.cfiscal_guest_delivery_possible(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.cfiscal_guest_delivery_possible(uuid,text,uuid) to service_role;
commit;
