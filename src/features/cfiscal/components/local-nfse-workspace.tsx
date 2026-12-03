'use client';

import { useState } from 'react';

import {
  LOCAL_NFSE_KEY,
  MAX_LOCAL_NFSE,
  MAX_NFSE_PER_SELECTION,
  excessNfseFiles,
  parseLocalNfse,
  validateLocalNfse,
  type LocalNfseSummary,
} from '@/lib/cfiscal/local-nfse';
import { auditIbsTotal } from '@/lib/cfiscal/local-ibs-audit';

type LocalOperation = 'import_nfse_local' | 'export_nfse_local' | 'list_nfse_local';

async function authorize(operation: LocalOperation): Promise<void> {
  const response = await fetch('/api/cfiscal/commercial/operations', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation }),
  });
  if (!response.ok) {
    throw new Error(
      response.status === 401
        ? 'Sessão não autenticada. Entre novamente no Access.'
        : response.status === 403
          ? 'Licença ausente, expirada ou revogada.'
          : 'Não foi possível validar a licença. Operação bloqueada.',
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
    throw new Error('Resposta de autorização comercial inválida.');
  }
}

function readLocal(): LocalNfseSummary[] {
  const json = localStorage.getItem(LOCAL_NFSE_KEY);
  return json ? validateLocalNfse(JSON.parse(json) as unknown) : [];
}

/**
 * Deliberately stores only invoice summaries, not raw XML. The public CFiscal
 * demo keeps its own independent browser storage. No fiscal payload goes to Access.
 */
export function LocalNfseWorkspace() {
  const [records, setRecords] = useState<LocalNfseSummary[] | null>(null);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);

  async function importFiles(files: File[]) {
    if (!files.length || busy) return;
    setBusy(true);
    setFeedback('');
    try {
      // Do not read a fiscal file until the Access server grants authorization.
      await authorize('import_nfse_local');
      const excluded = excessNfseFiles(files.length);
      const previous = readLocal();
      const next = [...previous];
      let imported = 0;
      let duplicated = 0;
      for (const file of files.slice(0, MAX_NFSE_PER_SELECTION)) {
        if (file.size > 5 * 1024 * 1024) throw new Error('XML acima de 5 MiB.');
        const summary = await parseLocalNfse(await file.text(), new Date().toISOString());
        if (next.some((row) => row.id === summary.id)) {
          duplicated += 1;
          continue;
        }
        if (next.length >= MAX_LOCAL_NFSE) throw new Error('Limite de 150 notas locais atingido.');
        next.push(summary);
        imported += 1;
      }
      const serialized = JSON.stringify(next);
      if (new TextEncoder().encode(serialized).byteLength > 1024 * 1024) {
        throw new Error('Espaço máximo de armazenamento local atingido.');
      }
      localStorage.setItem(LOCAL_NFSE_KEY, serialized);
      setRecords(next);
      setFeedback(
        `${imported} NFS-e importada(s); ${duplicated} duplicada(s).` +
          (excluded > 0
            ? ` ${excluded} arquivo(s) não processado(s) por exceder(em) o limite de ${MAX_NFSE_PER_SELECTION} por seleção. Selecione-os novamente em outro lote.`
            : ''),
      );
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Importação indisponível.');
    } finally {
      setBusy(false);
    }
  }

  async function exportSummaries() {
    if (busy) return;
    setBusy(true);
    setFeedback('');
    try {
      await authorize('export_nfse_local');
      const rows = readLocal();
      const contents = JSON.stringify(
        {
          tipo: 'CFISCAL_NFSE_RESUMOS_LOCAIS',
          aviso: 'Não é DANFSe oficial nem validação fiscal integral.',
          exportadoEm: new Date().toISOString(),
          registros: rows,
        },
        null,
        2,
      );
      const blobUrl = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
      try {
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = 'cfiscal-resumos-nfse-locais.json';
        document.body.append(link);
        link.click();
        link.remove();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      }
      setRecords(rows);
      setFeedback(`Exportação preparada com ${rows.length} NFS-e.`);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Exportação indisponível.');
    } finally {
      setBusy(false);
    }
  }

  async function viewLocal() {
    if (busy) return;
    setBusy(true);
    try {
      await authorize('list_nfse_local');
      const rows = readLocal();
      setRecords(rows);
      setFeedback(`${rows.length} resumo(s) armazenado(s) neste navegador.`);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Dados locais ilegíveis.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="space-y-4 rounded border p-5"
      aria-label="Importação local de NFS-e comercial"
    >
      <h2 className="text-xl font-semibold">NFS-e nacionais, resumo local</h2>
      <p>
        O Access autoriza importar e exportar. Os arquivos XML são lidos apenas neste navegador.
        Guardamos localmente número, emitente, competência e valores declarados de IBS, não o
        arquivo XML original. Faça backup antes de limpar os dados do navegador.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <label className="cursor-pointer rounded border px-4 py-2">
          Importar XMLs autorizados
          <input
            type="file"
            className="sr-only"
            accept=".xml,application/xml"
            multiple
            disabled={busy}
            onChange={(event) => {
              const selectedFiles = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void importFiles(selectedFiles);
            }}
          />
        </label>
        <button
          type="button"
          className="rounded border px-4 py-2 disabled:opacity-50"
          disabled={busy}
          onClick={() => void exportSummaries()}
        >
          Exportar resumos com licença
        </button>
        <button
          type="button"
          className="rounded border px-4 py-2"
          disabled={busy}
          onClick={() => void viewLocal()}
        >
          Consultar resumos locais
        </button>
      </div>
      {feedback && <p role="status">{feedback}</p>}
      {records && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th className="p-2">NFS-e</th>
                <th className="p-2">Emitente</th>
                <th className="p-2">Competência</th>
                <th className="p-2">Conferência IBS</th>
              </tr>
            </thead>
            <tbody>
              {records.map((row) => {
                const audit =
                  row.totalIbs !== null && row.stateIbs !== null && row.municipalIbs !== null
                    ? auditIbsTotal(row.totalIbs, row.stateIbs, row.municipalIbs)
                    : null;
                return (
                  <tr key={row.id} className="border-t">
                    <td className="p-2">{row.number}</td>
                    <td className="p-2">{row.company || row.cnpj}</td>
                    <td className="p-2">{row.competence || 'Não informada'}</td>
                    <td className="p-2">{audit ? audit.status : 'Dados insuficientes'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {records.length === 0 && <p>Nenhum resumo de NFS-e salvo neste navegador.</p>}
        </div>
      )}
      <p className="text-sm text-slate-600">
        Conferência somente aritmética. Assinatura, autenticidade, XSD e cálculo oficial não são
        verificados.
      </p>
    </section>
  );
}
