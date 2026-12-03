'use client';

import { useState } from 'react';

type AuditResult = {
  ibsDeclared: number;
  state: number;
  municipal: number;
  sum: number;
  difference: number;
  status: 'Valores coincidentes' | 'Divergência';
};

function cents(value: string): number | null {
  if (!/^(?:0|[1-9]\d{0,9})(?:[.,]\d{1,2})?$/.test(value.trim())) return null;
  const parsed = Number(value.trim().replace(',', '.'));
  if (!Number.isFinite(parsed)) return null;
  return Math.round(parsed * 100);
}

function money(value: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    value / 100,
  );
}

export function CfiscalCommercialWorkspace() {
  const [declared, setDeclared] = useState('');
  const [state, setState] = useState('');
  const [municipal, setMunicipal] = useState('');
  const [result, setResult] = useState<AuditResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function authorize(operation: 'audit_ibs_total' | 'export_audit') {
    const response = await fetch('/api/cfiscal/commercial/operations', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation }),
    });
    if (!response.ok) {
      setResult(null);
      throw new Error(
        response.status === 401
          ? 'Sua sessão expirou. Faça login novamente no Access.'
          : response.status === 403
            ? 'Licença inválida, expirada ou revogada. Operação bloqueada.'
            : 'Não foi possível validar o direito de acesso. Operação bloqueada.',
      );
    }
    const data: unknown = await response.json();
    if (
      !data ||
      typeof data !== 'object' ||
      !('authorized' in data) ||
      data.authorized !== true ||
      !('operation' in data) ||
      data.operation !== operation
    ) {
      throw new Error('Resposta de autorização inválida.');
    }
  }

  async function audit() {
    if (busy) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const values = [declared, state, municipal].map(cents);
      if (values.some((value) => value === null))
        throw new Error('Informe os três valores em reais com até duas casas decimais.');
      await authorize('audit_ibs_total');
      const [ibsDeclared, stateValue, municipalValue] = values as number[];
      const sum = stateValue + municipalValue;
      const difference = ibsDeclared - sum;
      setResult({
        ibsDeclared,
        state: stateValue,
        municipal: municipalValue,
        sum,
        difference,
        status: difference === 0 ? 'Valores coincidentes' : 'Divergência',
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Operação indisponível.');
    } finally {
      setBusy(false);
    }
  }

  async function exportAudit() {
    if (busy || !result) return;
    setBusy(true);
    setError('');
    try {
      await authorize('export_audit');
      const content = JSON.stringify(
        {
          tipo: 'CFISCAL_CONFERENCIA_ARITMETICA_LOCAL',
          aviso: 'Não constitui apuração oficial, validação de XML ou conformidade tributária.',
          data: new Date().toISOString(),
          valores: result,
        },
        null,
        2,
      );
      const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'cfiscal-conferencia-local.json';
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Exportação indisponível.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4 rounded border p-5" aria-label="Operações fiscais comerciais">
      <h2 className="text-xl font-semibold">Conferência aritmética local do IBS</h2>
      <p>
        Cada operação exige autorização no servidor Access. Os valores digitados, o cálculo e
        a exportação permanecem neste navegador. Nenhum XML é enviado ao Access.
      </p>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="space-y-1">
          <span>IBS total declarado (R$)</span>
          <input className="w-full rounded border p-2" inputMode="decimal" value={declared}
            onChange={(event) => { setDeclared(event.target.value); setResult(null); }}
            placeholder="1,20" />
        </label>
        <label className="space-y-1">
          <span>IBS estadual (R$)</span>
          <input className="w-full rounded border p-2" inputMode="decimal" value={state}
            onChange={(event) => { setState(event.target.value); setResult(null); }}
            placeholder="0,60" />
        </label>
        <label className="space-y-1">
          <span>IBS municipal (R$)</span>
          <input className="w-full rounded border p-2" inputMode="decimal" value={municipal}
            onChange={(event) => { setMunicipal(event.target.value); setResult(null); }}
            placeholder="0,60" />
        </label>
      </div>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-50"
          onClick={() => void audit()} disabled={busy}>
          Conferir IBS com licença
        </button>
        <button type="button" className="rounded border px-4 py-2 disabled:opacity-50"
          onClick={() => void exportAudit()} disabled={busy || !result}>
          Exportar resultado com licença
        </button>
      </div>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {result && (
        <div role="status" className="space-y-2 rounded border p-4">
          <p className="font-semibold">{result.status}</p>
          <p>IBS declarado: {money(result.ibsDeclared)}</p>
          <p>IBS estadual + municipal: {money(result.sum)}</p>
          <p>Diferença: {money(result.difference)}</p>
        </div>
      )}
      <p className="text-sm text-slate-600">
        Este recurso verifica somente a soma de valores informados. Não confirma imposto
        devido, autenticidade de nota fiscal ou enquadramento tributário.
      </p>
    </section>
  );
}
