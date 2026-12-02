-- HOM-CFISCAL-DB-002 | Executar como transação única. Nenhum dado sintético persiste.
-- Requer uma identidade e membership ativos preexistentes do Access.
begin;
do $test$
declare
 v_identity uuid;
 v_client uuid;
 v_terms uuid;
 v_order uuid := gen_random_uuid();
 v_mp text := 'ORDTST0000000000000000000099';
 v_state text;
 v_count integer;
 v_started timestamptz;
 v_ended timestamptz;
begin
 select m.identity_id,m.client_id into v_identity,v_client
 from public.client_memberships m join public.identities i on i.id=m.identity_id
 where m.status='ACTIVE' and i.status='ACTIVE' order by m.created_at limit 1;
 if v_identity is null then raise exception 'No active membership for test'; end if;

 insert into public.cfiscal_terms_versions(version,sha256,content_uri,is_active)
 values('rollback-' || gen_random_uuid()::text, repeat('a',64),'https://example.invalid/test',false)
 returning id into v_terms;
 insert into public.cfiscal_checkout_orders(id,identity_id,client_id,mp_order_id)
 values(v_order,v_identity,v_client,v_mp);
 insert into public.cfiscal_terms_acceptances
 (order_id,identity_id,terms_version_id,receipt_sha256,drive_file_id,archive_status)
 values(v_order,v_identity,v_terms,repeat('b',64),'rollback-synthetic-archive','ARCHIVED');

 -- ID da Order externo não corresponde: deve ser rejeitado.
 begin
  perform public.cfiscal_finalize_paid_order(v_order,'ORDTST0000000000000000000098');
  raise exception 'FAIL: wrong Mercado Pago order accepted';
 exception when others then
  if SQLERRM='FAIL: wrong Mercado Pago order accepted' then raise; end if;
  if SQLERRM<>'cfiscal_order_mismatch' then raise; end if;
 end;

 -- Sem associação ativa, mesmo com recibo arquivado: não concede.
 update public.client_memberships set status='SUSPENDED'
 where identity_id=v_identity and client_id=v_client and status='ACTIVE';
 begin
  perform public.cfiscal_finalize_paid_order(v_order,v_mp);
  raise exception 'FAIL: no membership accepted';
 exception when others then
  if SQLERRM='FAIL: no membership accepted' then raise; end if;
  if SQLERRM<>'cfiscal_membership_inactive' then raise; end if;
 end;
 update public.client_memberships set status='ACTIVE'
 where identity_id=v_identity and client_id=v_client and status='SUSPENDED';

 -- Prazo diferente de 168 horas é impossível por constraint.
 begin
  insert into public.cfiscal_license_periods
  (order_id,identity_id,client_id,starts_at,ends_at)
  values(v_order,v_identity,v_client,clock_timestamp(),clock_timestamp()+interval '169 hours');
  raise exception 'FAIL: 169h accepted';
 exception when check_violation then null;
 end;

 perform public.cfiscal_finalize_paid_order(v_order,v_mp);
 select status,starts_at,ends_at into v_state,v_started,v_ended
 from public.cfiscal_license_periods where order_id=v_order;
 if v_state<>'ACTIVE' or (v_ended-v_started)<>interval '168 hours'
 then raise exception 'FAIL: license invalid'; end if;
 select count(*) into v_count from public.cfiscal_license_periods where order_id=v_order;
 if v_count<>1 then raise exception 'FAIL: duplicate'; end if;

 -- Reembolso e bloqueio de reativação.
 perform public.cfiscal_revoke_order(v_order,v_mp,'REFUNDED');
 select status into v_state from public.cfiscal_license_periods where order_id=v_order;
 if v_state<>'REVOKED' then raise exception 'FAIL: refund did not revoke'; end if;

 raise notice 'PASS HOM-CFISCAL-DB-002: order mismatch, membership, 169h blocked, 168h, one license, refund';
end $test$;
rollback;
