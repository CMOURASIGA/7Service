export type LocalNfseSummary = {
  id: string;
  number: string;
  cnpj: string;
  company: string;
  competence: string;
  totalIbs: string | null;
  stateIbs: string | null;
  municipalIbs: string | null;
  importedAt: string;
};

export const LOCAL_NFSE_KEY = 'cfiscal:commercial:nfse:v1';
export const MAX_LOCAL_NFSE = 150;
export const MAX_NFSE_PER_SELECTION = 20;

export function excessNfseFiles(selected: number): number {
  return Math.max(0, selected - MAX_NFSE_PER_SELECTION);
}
const XML_NS = 'http://www.sped.fazenda.gov.br/nfse';

function child(parent: Element | undefined, name: string): Element | undefined {
  return Array.from(parent?.children ?? []).find((node) => node.localName === name);
}

function field(parent: Element | undefined, path: string): string {
  let node = parent;
  for (const part of path.split('/')) node = child(node, part);
  return node?.textContent?.trim() ?? '';
}

/**
 * Browser-only parser for national NFS-e summaries.
 * Does not validate XSD, XML signature, tax legislation or invoice authenticity.
 */
export async function parseLocalNfse(xml: string, importedAt: string): Promise<LocalNfseSummary> {
  if (
    typeof xml !== 'string' ||
    new TextEncoder().encode(xml).byteLength > 5 * 1024 * 1024 ||
    /<!DOCTYPE|<!ENTITY/i.test(xml)
  ) {
    throw new Error('XML inválido ou acima de 5 MiB.');
  }
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.querySelector('parsererror')) throw new Error('XML malformado.');
  const root = document.documentElement;
  if (root.localName !== 'NFSe' || root.namespaceURI !== XML_NS) {
    throw new Error('Importe uma NFS-e do padrão nacional.');
  }
  const groups = Array.from(root.children).filter((node) => node.localName === 'infNFSe');
  if (groups.length !== 1) throw new Error('A NFS-e deve conter um único infNFSe.');
  const group = groups[0];
  const number = field(group, 'nNFSe');
  const cnpj = field(group, 'emit/CNPJ');
  if (!number || !/^[0-9]{14}$/.test(cnpj)) {
    throw new Error('Número ou CNPJ do emitente inválido.');
  }
  const idText = group.getAttribute('Id') || `${cnpj}/${number}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(idText));
  const id = Array.from(new Uint8Array(digest), (part) => part.toString(16).padStart(2, '0')).join(
    '',
  );
  const optional = (path: string): string | null => {
    const value = field(group, path);
    return /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value) ? value : null;
  };
  return {
    id,
    number: number.slice(0, 60),
    cnpj,
    company: field(group, 'emit/xNome').slice(0, 150),
    competence: field(group, 'DPS/infDPS/dCompet').slice(0, 10),
    totalIbs: optional('IBSCBS/totCIBS/gIBS/vIBSTot'),
    stateIbs: optional('IBSCBS/totCIBS/gIBS/gIBSUFTot/vIBSUF'),
    municipalIbs: optional('IBSCBS/totCIBS/gIBS/gIBSMunTot/vIBSMun'),
    importedAt,
  };
}

/** Fail closed if local storage was corrupted or contains an unknown schema. */
export function validateLocalNfse(value: unknown): LocalNfseSummary[] {
  if (!Array.isArray(value) || value.length > MAX_LOCAL_NFSE) {
    throw new Error('Arquivo local de NFS-e inválido.');
  }
  if (
    !value.every(
      (row) =>
        row &&
        typeof row === 'object' &&
        typeof row.id === 'string' &&
        /^[0-9a-f]{64}$/.test(row.id) &&
        typeof row.number === 'string' &&
        typeof row.cnpj === 'string' &&
        /^[0-9]{14}$/.test(row.cnpj) &&
        typeof row.company === 'string' &&
        typeof row.competence === 'string' &&
        typeof row.importedAt === 'string' &&
        ['totalIbs', 'stateIbs', 'municipalIbs'].every(
          (key) => row[key] === null || typeof row[key] === 'string',
        ),
    )
  ) {
    throw new Error('Registros locais de NFS-e inválidos.');
  }
  return value as LocalNfseSummary[];
}
