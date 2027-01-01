begin;
-- A confirmed provider payment can await account activation without granting a right.
alter table public.cfiscal_pix_avulso drop constraint cfiscal_pix_avulso_status_check;
alter table public.cfiscal_pix_avulso add constraint cfiscal_pix_avulso_status_check
  check (status in ('pending','settled_unclaimed','paid','void'));
alter table public.cfiscal_pix_avulso add constraint cfiscal_pix_settled_has_payment
  check (status <> 'settled_unclaimed' or payment is not null);

-- Only a verified Access session with an existing active identity may claim.
-- This grants no client membership and never treats CNPJ as proof of identity.
create function public.cfiscal_claim_settled_order(p_order uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_email text;
  v_identity uuid;
  v_order public.cfiscal_pix_avulso%rowtype;
begin
  if v_user is null then return false; end if;
  select lower(email) into v_email from auth.users
    where id = v_user and email_confirmed_at is not null and email is not null;
  if v_email is null then return false; end if;
  select id into v_identity from public.identities
    where auth_user_id = v_user and status = 'ACTIVE' and lower(email) = v_email;
  if v_identity is null then return false; end if;
  select * into v_order from public.cfiscal_pix_avulso where id = p_order for update;
  if not found or v_order.email <> v_email or v_order.payment is null then return false; end if;
  if v_order.status = 'paid' then return v_order.identity_id = v_identity; end if;
  if v_order.status <> 'settled_unclaimed' or v_order.identity_id is not null then return false; end if;
  begin
    update public.cfiscal_pix_avulso set identity_id = v_identity, status = 'paid' where id = p_order;
  exception when unique_violation then
    return false;
  end;
  return true;
end;
$$;
revoke all on function public.cfiscal_claim_settled_order(uuid) from public, anon;
grant execute on function public.cfiscal_claim_settled_order(uuid) to authenticated;
commit;
