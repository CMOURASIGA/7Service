-- CFiscal: finalização atômica, no banco CENTRAL do Access. NÃO aplicada automaticamente.
-- Somente migração versionada: deploy autorizado em ambiente apropriado depois.
-- A chamada só pode vir do backend, após GET da Order e validação criptográfica.
create or replace function public.cfiscal_finalize_paid_order(
  p_order_id uuid,
  p_mp_order_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.cfiscal_checkout_orders%rowtype;
  v_acceptance public.cfiscal_terms_acceptances%rowtype;
  v_license public.cfiscal_license_periods%rowtype;
  v_now timestamptz := clock_timestamp();
  v_start timestamptz;
  v_active_until timestamptz;
begin
  -- Bloqueia finalizações simultâneas para a mesma identidade, inclusive pedidos distintos.
  select * into v_order from public.cfiscal_checkout_orders
   where id = p_order_id for update;
  if not found then raise exception 'cfiscal_order_not_found'; end if;

  perform 1 from public.identities
    where id = v_order.identity_id and status = 'ACTIVE'
    for update;
  if not found then raise exception 'cfiscal_identity_inactive'; end if;

  if v_order.plan_code <> 'CFISCAL-7D' or v_order.amount_cents <> 10000
    or v_order.currency <> 'BRL' or v_order.mp_order_id is distinct from p_mp_order_id
    or length(coalesce(p_mp_order_id, '')) < 10 then
    raise exception 'cfiscal_order_mismatch';
  end if;

  if v_order.status not in ('PENDING', 'APPROVED') then
    raise exception 'cfiscal_order_not_payable';
  end if;

  perform 1 from public.client_memberships
    where identity_id = v_order.identity_id
      and client_id = v_order.client_id
      and status = 'ACTIVE';
  if not found then raise exception 'cfiscal_membership_inactive'; end if;

  select * into v_acceptance from public.cfiscal_terms_acceptances
    where order_id = v_order.id and identity_id = v_order.identity_id;
  if not found
    or v_acceptance.archive_status <> 'ARCHIVED'
    or nullif(v_acceptance.drive_file_id, '') is null
    or nullif(v_acceptance.receipt_sha256, '') is null then
    raise exception 'cfiscal_terms_not_archived';
  end if;

  -- Idempotência: um pedido nunca gera mais de um período. Não muda o vencimento no replay.
  select * into v_license from public.cfiscal_license_periods
    where order_id = v_order.id for update;
  if found then
    if v_license.identity_id <> v_order.identity_id
       or v_license.client_id <> v_order.client_id then
      raise exception 'cfiscal_license_identity_mismatch';
    end if;
    if v_order.status <> 'APPROVED' then
      raise exception 'cfiscal_licensing_inconsistent';
    end if;
    return jsonb_build_object('result','already_processed',
      'licenseId',v_license.id,'startsAt',v_license.starts_at,'endsAt',v_license.ends_at);
  end if;

  if v_order.status <> 'PENDING' then
    raise exception 'cfiscal_missing_license_on_approved_order';
  end if;

  -- Renovação antecipada começa ao expirar o último período ainda vigente.
  select max(ends_at) into v_active_until from public.cfiscal_license_periods
    where identity_id = v_order.identity_id and status = 'ACTIVE' and ends_at > v_now;

  v_start := greatest(v_now, coalesce(v_active_until, v_now));

  insert into public.cfiscal_license_periods
    (order_id, identity_id, client_id, starts_at, ends_at, status)
  values
    (v_order.id, v_order.identity_id, v_order.client_id,
     v_start, v_start + interval '168 hours', 'ACTIVE')
  returning * into v_license;

  update public.cfiscal_checkout_orders
    set status = 'APPROVED', mp_order_status = 'processed',
        paid_at = v_now, updated_at = v_now
    where id = v_order.id and status = 'PENDING';

  if not found then raise exception 'cfiscal_order_update_conflict'; end if;
  return jsonb_build_object('result','activated',
    'licenseId',v_license.id,'startsAt',v_license.starts_at,'endsAt',v_license.ends_at);
end;
$$;

revoke all on function public.cfiscal_finalize_paid_order(uuid,text) from public, anon, authenticated;
grant execute on function public.cfiscal_finalize_paid_order(uuid,text) to service_role;
comment on function public.cfiscal_finalize_paid_order(uuid,text) is
 'Somente serviço Access após confirmar pagamento na API Orders; cria período imutável de 168h de forma idempotente.';
