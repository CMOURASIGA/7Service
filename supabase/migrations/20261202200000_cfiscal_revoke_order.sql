-- CFiscal: revogação atômica após refund, chargeback ou cancelamento
-- Registro central do Access; migration apenas versionada, NÃO aplicada à produção.
create or replace function public.cfiscal_revoke_order(
  p_order_id uuid,
  p_mp_order_id text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order public.cfiscal_checkout_orders%rowtype;
  v_license public.cfiscal_license_periods%rowtype;
  v_target_status text;
begin
  if p_reason not in ('REFUNDED','CHARGED_BACK','CANCELLED') then
    raise exception 'cfiscal_invalid_reversal_reason';
  end if;
  v_target_status := p_reason;
  select * into v_order from public.cfiscal_checkout_orders
    where id = p_order_id for update;
  if not found then raise exception 'cfiscal_order_not_found'; end if;
  if v_order.mp_order_id is distinct from p_mp_order_id then
    raise exception 'cfiscal_order_reference_mismatch';
  end if;
  if v_order.status not in ('PENDING','APPROVED','REFUNDED','CHARGED_BACK','CANCELLED') then
    raise exception 'cfiscal_invalid_order_state';
  end if;
  if v_order.status in ('REFUNDED','CHARGED_BACK','CANCELLED') then
    -- O webhook não pode restaurar uma licença revogada.
    select * into v_license from public.cfiscal_license_periods
      where order_id = v_order.id;
    if found and v_license.status = 'ACTIVE' then
      update public.cfiscal_license_periods set status = 'REVOKED'
        where id = v_license.id;
    end if;
    return jsonb_build_object('result','already_reversed','reason',v_order.status);
  end if;

  update public.cfiscal_checkout_orders
    set status = v_target_status,
        mp_order_status = case when p_reason = 'CANCELLED' then 'canceled' else 'refunded' end,
        updated_at = clock_timestamp()
    where id = v_order.id;

  update public.cfiscal_license_periods
    set status = 'REVOKED'
    where order_id = v_order.id and status <> 'REVOKED';

  return jsonb_build_object('result','reversed','reason',v_target_status);
end;
$$;

revoke all on function public.cfiscal_revoke_order(uuid,text,text) from public,anon,authenticated;
grant execute on function public.cfiscal_revoke_order(uuid,text,text) to service_role;
comment on function public.cfiscal_revoke_order(uuid,text,text) is
 'Revogação idempotente por reembolso, chargeback ou cancelamento, chamada somente após reconciliação server-to-server.';
