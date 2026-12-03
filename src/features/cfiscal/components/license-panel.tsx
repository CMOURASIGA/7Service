'use client';

import { useCallback, useEffect, useState } from 'react';

import { CfiscalCommercialWorkspace } from '@/features/cfiscal/components/commercial-workspace';
import {
  formatRemaining,
  remainingSeconds,
  type CfiscalLicenseClock,
} from '@/lib/cfiscal/license-clock';

type LicenseState = CfiscalLicenseClock & { checkedAt: number; reason: string | null };

export function CfiscalLicensePanel(props: { expiresAt: string; serverNow: string }) {
  const [license, setLicense] = useState<LicenseState>({
    authorized: true,
    expiresAt: props.expiresAt,
    serverNow: props.serverNow,
    checkedAt: Date.now(),
    reason: null,
  });
  const [tick, setTick] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/cfiscal/entitlement', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const data: unknown = await response.json();
      if (
        !response.ok ||
        !data ||
        typeof data !== 'object' ||
        !('authorized' in data) ||
        data.authorized !== true ||
        !('expiresAt' in data) ||
        typeof data.expiresAt !== 'string' ||
        !('serverNow' in data) ||
        typeof data.serverNow !== 'string' ||
        remainingSeconds({
          authorized: true,
          expiresAt: data.expiresAt,
          serverNow: data.serverNow,
        }) === null
      ) {
        setLicense({
          authorized: false,
          expiresAt: null,
          serverNow: null,
          checkedAt: Date.now(),
          reason:
            data && typeof data === 'object' && 'reason' in data &&
            typeof data.reason === 'string'
              ? data.reason
              : 'license_check_failed',
        });
        return;
      }
      setLicense({
        authorized: true,
        expiresAt: data.expiresAt,
        serverNow: data.serverNow,
        checkedAt: Date.now(),
        reason: null,
      });
    } catch {
      setLicense({
        authorized: false,
        expiresAt: null,
        serverNow: null,
        checkedAt: Date.now(),
        reason: 'license_check_failed',
      });
    }
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setTick((value) => value + 1);
    }, 15_000);
    const entitlementTimer = window.setInterval(() => {
      void refresh();
    }, 60_000);
    const onFocus = () => void refresh();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    void refresh();
    return () => {
      window.clearInterval(timer);
      window.clearInterval(entitlementTimer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  // Date.now() is only for presentation between server responses.
  // Access always rechecks license and session before accepting operations.
  const elapsed = Math.max(0, Math.floor((Date.now() - license.checkedAt) / 1000));
  const serverRemaining = remainingSeconds(license);
  const remaining = serverRemaining === null ? null : Math.max(0, serverRemaining - elapsed);
  const canUse = license.authorized && remaining !== null && remaining > 0;
  void tick;

  return (
    <div className="space-y-5">
      <section aria-label="Situação da licença comercial" className="space-y-2 rounded border p-4">
        <h2 className="font-semibold">Licença comercial CFiscal</h2>
        <p role="status">
          {canUse ? 'Licença vigente' : 'Acesso comercial bloqueado'} ·{' '}
          {formatRemaining(remaining)}
        </p>
        {canUse && license.expiresAt && (
          <p>
            Válida até{' '}
            <time dateTime={license.expiresAt}>
              {new Date(license.expiresAt).toLocaleString('pt-BR', {
                timeZone: 'America/Sao_Paulo',
              })}
            </time>
          </p>
        )}
        {!canUse && (
          <p role="alert">
            Sem autorização comercial vigente. Consulte sua licença no Access. Motivo:{' '}
            {license.reason ?? 'período encerrado'}.
          </p>
        )}
        <button type="button" onClick={() => void refresh()} className="rounded border px-3 py-2">
          Verificar licença agora
        </button>
      </section>
      {canUse ? (
        <CfiscalCommercialWorkspace />
      ) : (
        <p className="rounded border p-4">
          Operações comerciais indisponíveis. Os dados fiscais já armazenados no navegador não
          são apagados pelo vencimento.
        </p>
      )}
    </div>
  );
}
