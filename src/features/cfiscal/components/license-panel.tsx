'use client';

import { useCallback, useEffect, useState } from 'react';

import { CfiscalCommercialWorkspace } from '@/features/cfiscal/components/commercial-workspace';
import { LocalNfseWorkspace } from '@/features/cfiscal/components/local-nfse-workspace';
import {
  formatRemaining,
  remainingSeconds,
  type CfiscalLicenseClock,
} from '@/lib/cfiscal/license-clock';

type LicenseState = CfiscalLicenseClock & { reason: string | null };

export function CfiscalLicensePanel(props: { expiresAt: string; serverNow: string }) {
  const [license, setLicense] = useState<LicenseState>({
    authorized: true,
    expiresAt: props.expiresAt,
    serverNow: props.serverNow,
    reason: null,
  });
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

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
        setElapsedSeconds(0);
        setLicense({
          authorized: false,
          expiresAt: null,
          serverNow: null,
          reason:
            data && typeof data === 'object' && 'reason' in data && typeof data.reason === 'string'
              ? data.reason
              : 'license_check_failed',
        });
        return;
      }
      setElapsedSeconds(0);
      setLicense({
        authorized: true,
        expiresAt: data.expiresAt,
        serverNow: data.serverNow,
        reason: null,
      });
    } catch {
      setElapsedSeconds(0);
      setLicense({
        authorized: false,
        expiresAt: null,
        serverNow: null,
        reason: 'license_check_failed',
      });
    }
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setElapsedSeconds((value) => value + 15);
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
    const initialCheck = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(initialCheck);
      window.clearInterval(timer);
      window.clearInterval(entitlementTimer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  // Countdown is display-only; server rechecks the entitlement per operation.
  const serverRemaining = remainingSeconds(license);
  const remaining = serverRemaining === null ? null : Math.max(0, serverRemaining - elapsedSeconds);
  const canUse = license.authorized && remaining !== null && remaining > 0;

  return (
    <div className="space-y-5">
      <section aria-label="Situação da licença comercial" className="space-y-2 rounded border p-4">
        <h2 className="font-semibold">Licença comercial CFiscal</h2>
        <p role="status">
          {canUse ? 'Licença vigente' : 'Acesso comercial bloqueado'} · {formatRemaining(remaining)}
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
        <div className="space-y-5">
          <CfiscalCommercialWorkspace />
          <LocalNfseWorkspace />
        </div>
      ) : (
        <p className="rounded border p-4">
          Operações comerciais indisponíveis. Os dados fiscais já armazenados no navegador não são
          apagados pelo vencimento.
        </p>
      )}
    </div>
  );
}
