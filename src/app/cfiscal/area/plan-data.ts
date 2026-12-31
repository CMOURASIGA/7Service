// Adaptação do finance-engine.js do CFiscal: cenário financeiro, não apuração fiscal.
export const months = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez',
];

export const inputFields = [
  ['revenue', 'Receita projetada'],
  ['costs', 'Custos e despesas sem folha e tributos'],
  ['payroll', 'Folha e encargos'],
  ['rate', 'Percentual total para reserva tributária (%)'],
] as const;

export type Field = (typeof inputFields)[number][0];
export type Inputs = Record<Field, string>;

export const emptyInputs: Inputs = { revenue: '', costs: '', payroll: '', rate: '' };

export function decimal(raw: string, limit: number, money = false): number | null {
  let value = raw.trim();
  const groupedDecimal = /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/;
  const groupedInteger = /^\d{1,3}(?:\.\d{3}){2,}$/;
  if (money && (groupedDecimal.test(value) || groupedInteger.test(value)))
    value = value.replaceAll('.', '');
  if (!/^\d{1,10}([,.]\d{1,2})?$/.test(value)) return null;
  const n = Number(value.replace(',', '.'));
  return n <= limit ? Math.round(n * 100) : null;
}

export function parsePlan(
  regime: string,
  base: Inputs,
  monthly: Partial<Inputs>[],
  target: string,
) {
  const desired = decimal(target, 94.99);
  const rows = months.map((month, i) => {
    const raw = Object.fromEntries(
      inputFields.map(([key]) => [key, monthly[i]?.[key]?.trim() ? monthly[i][key] : base[key]]),
    ) as Inputs;
    const revenue = decimal(raw.revenue, 100_000_000, true);
    const costs = decimal(raw.costs, 100_000_000, true);
    const payroll = decimal(raw.payroll, 100_000_000, true);
    const rate = regime ? decimal(raw.rate, 99.99) : null;
    const operating =
      revenue === null || costs === null || payroll === null ? null : revenue - costs - payroll;
    const reserve =
      revenue === null || rate === null ? null : Math.round(revenue * (rate / 10_000));
    const result = operating === null || reserve === null ? null : operating - reserve;
    const denominator = rate === null || desired === null ? null : 1 - (rate + desired) / 10_000;
    const targetRevenue =
      costs !== null && payroll !== null && denominator !== null && denominator > 0
        ? Math.round((costs + payroll) / denominator)
        : null;
    return {
      month,
      revenue,
      rate,
      operating,
      reserve,
      result,
      targetRevenue,
      margin: revenue && result !== null ? (result / revenue) * 100 : null,
    };
  });
  const total = (key: 'revenue' | 'operating' | 'reserve' | 'result') =>
    rows.every((r) => r[key] !== null) ? rows.reduce((sum, r) => sum + (r[key] ?? 0), 0) : null;
  const softest = rows.every((r) => r.result !== null)
    ? rows.reduce((lowest, r) =>
        (r.result ?? Infinity) < (lowest.result ?? Infinity) ? r : lowest,
      )
    : null;
  return {
    rows,
    annual: {
      revenue: total('revenue'),
      operating: total('operating'),
      reserve: total('reserve'),
      result: total('result'),
    },
    softest,
  };
}
