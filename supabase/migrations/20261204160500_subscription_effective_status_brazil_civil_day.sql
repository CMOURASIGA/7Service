-- AC-006: carencia geral por dia civil contratual brasileiro.
-- Esta migracao nao modifica a licencia CFiscal, cujo prazo e 168 horas exatas.
-- Fonte verificada: public.subscription_effective_status(public.subscriptions).
-- ALTERACAO DE CODIGO APENAS: nao executar diretamente na base operacional.
CREATE OR REPLACE FUNCTION public.subscription_effective_status(sub public.subscriptions)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN sub.status IN ('SUSPENDED', 'CANCELLED', 'DRAFT') THEN sub.status
    WHEN sub.end_date IS NULL THEN 'ACTIVE'
    WHEN (CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date <= sub.end_date THEN 'ACTIVE'
    WHEN (CURRENT_TIMESTAMP AT TIME ZONE 'America/Sao_Paulo')::date <= sub.end_date + sub.grace_days THEN 'GRACE_PERIOD'
    ELSE 'BLOCKED'
  END;
$function$;
