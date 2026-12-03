/** Operação aritmética local. Este módulo não acessa rede nem banco. */
export type CfiscalLocalAudit = {
  ibsDeclared: number;
  state: number;
  municipal: number;
  sum: number;
  difference: number;
  status: 'Valores coincidentes' | 'Divergência';
};

export function parseMoneyCents(value: string): number | null {
  if (!/^(?:0|[1-9]\d{0,9})(?:[.,]\d{1,2})?$/.test(value.trim())) return null;
  const parsed = Number(value.trim().replace(',', '.'));
  if (!Number.isFinite(parsed)) return null;
  return Math.round(parsed * 100);
}

/** Quantias inteiras em centavos evitam discrepâncias por ponto flutuante. */
export function auditIbsTotal(
  total: string,
  state: string,
  municipal: string,
): CfiscalLocalAudit | null {
  const values = [total, state, municipal].map(parseMoneyCents);
  if (values.some((value) => value === null)) return null;
  const [ibsDeclared, stateValue, municipalValue] = values as number[];
  const sum = stateValue + municipalValue;
  const difference = ibsDeclared - sum;
  return {
    ibsDeclared,
    state: stateValue,
    municipal: municipalValue,
    sum,
    difference,
    status: difference === 0 ? 'Valores coincidentes' : 'Divergência',
  };
}
