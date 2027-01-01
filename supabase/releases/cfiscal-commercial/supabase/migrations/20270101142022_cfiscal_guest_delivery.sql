begin;
alter table public.cfiscal_guest_orders add column motor text check (motor in ('regular','simples'));
alter table public.cfiscal_guest_orders add column recovery_attempts integer not null default 0;
alter table public.cfiscal_guest_orders add column recovery_requested_at timestamptz;
alter table public.cfiscal_guest_orders add column invite_attempts integer not null default 0;
alter table public.cfiscal_guest_orders add column invite_requested_at timestamptz;

-- Exactly one automatic attempt; explicit recovery can retry at most twice,
-- no more often than every 15 minutes. Never invite a confirmed Auth account.
create function public.cfiscal_begin_guest_invite(p_order uuid,p_retry boolean)
returns text language plpgsql security definer set search_path='' as $$
declare v_email text; v_guest public.cfiscal_guest_orders%rowtype;
begin
 select email into v_email from public.cfiscal_pix_avulso where id=p_order
  and status='settled_unclaimed' and identity_id is null and payment is not null for update;
 if v_email is null then return null; end if;
 select * into v_guest from public.cfiscal_guest_orders where order_id=p_order for update;
 if not found then return null; end if;
 if exists(select 1 from auth.users where lower(email)=v_email and email_confirmed_at is not null) then return null; end if;
 if v_guest.invite_attempts>=3 or (v_guest.invite_attempts>0 and (not p_retry
  or v_guest.invite_requested_at>now()-interval '15 minutes')) then return null; end if;
 update public.cfiscal_guest_orders set invite_attempts=invite_attempts+1,invite_requested_at=now() where order_id=p_order;
 return v_email;
end $$;
revoke all on function public.cfiscal_begin_guest_invite(uuid,boolean) from public,anon,authenticated;
grant execute on function public.cfiscal_begin_guest_invite(uuid,boolean) to service_role;

-- A bounded mailbox-proof request cannot reveal whether an account exists.
create function public.cfiscal_begin_guest_recovery(p_email text,p_cnpj text)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_order uuid; g public.cfiscal_guest_orders%rowtype;
begin
 if p_email is null or p_email<>lower(trim(p_email)) or p_cnpj !~ '^[0-9]{14}$' then return false; end if;
 select id into v_order from public.cfiscal_pix_avulso where email=p_email and cnpj=p_cnpj
  and identity_id is null and status in ('pending','settled_unclaimed') for update;
 if v_order is null then return false; end if;
 select * into g from public.cfiscal_guest_orders where order_id=v_order for update;
 if not found then return false; end if;
 if g.recovery_requested_at is not null and g.recovery_requested_at>now()-interval '15 minutes' then return false; end if;
 if g.recovery_requested_at is not null and g.recovery_requested_at>now()-interval '24 hours' and g.recovery_attempts>=3 then return false; end if;
 update public.cfiscal_guest_orders set recovery_attempts=case when g.recovery_requested_at is null or g.recovery_requested_at<=now()-interval '24 hours' then 1 else g.recovery_attempts+1 end,
 recovery_requested_at=now() where order_id=v_order;
 return true;
end $$;
revoke all on function public.cfiscal_begin_guest_recovery(text,text) from public,anon,authenticated;
grant execute on function public.cfiscal_begin_guest_recovery(text,text) to service_role;

-- Only a confirmed authenticated mailbox with a settled guest purchase can
-- create its own identity. It receives no company membership or other grants.
create function public.cfiscal_prepare_guest_identity(p_pending boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_uid uuid:=auth.uid(); v_email text; v_first text; v_last text;
begin
 if v_uid is null or p_pending is null then return false; end if;
 select lower(email) into v_email from auth.users where id=v_uid and email_confirmed_at is not null;
 if v_email is null then return false; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_uid::text,0));
 if exists(select 1 from public.identities where auth_user_id=v_uid) then return false; end if;
 if exists(select 1 from public.identities where lower(email)=v_email and status not in ('REMOVED','INVITE_EXPIRED')) then return false; end if;
 select g.first_name,g.last_name into v_first,v_last from public.cfiscal_pix_avulso p
 join public.cfiscal_guest_orders g on g.order_id=p.id
 where p.email=v_email and p.status='settled_unclaimed' and p.identity_id is null and p.payment is not null
 order by p.created_at limit 1;
 if v_first is null then return false; end if;
 begin
  insert into public.identities(auth_user_id,client_id,first_name,last_name,email,status,activated_at)
  values(v_uid,null,v_first,v_last,v_email,case when p_pending then 'PENDING_INVITE' else 'ACTIVE' end,
    case when p_pending then null else now() end);
 exception when unique_violation then return false;
 end;
 return true;
end $$;
revoke all on function public.cfiscal_prepare_guest_identity(boolean) from public,anon;
grant execute on function public.cfiscal_prepare_guest_identity(boolean) to authenticated;
commit;
