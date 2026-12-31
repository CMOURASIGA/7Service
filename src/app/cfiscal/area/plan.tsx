'use client';

import { useState } from 'react';
import { decimal, emptyInputs, inputFields, months, parsePlan, type Inputs } from './plan-data';

const panel = 'space-y-4 rounded-2xl border border-border bg-white p-5 shadow-sm';
const field = 'mt-1 block w-full rounded-lg border border-border p-3';
const money = (n: number | null) =>
  n === null
    ? 'Não estimado'
    : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n / 100);

export default function Plan() {
  const [base, setBase] = useState<Inputs>(emptyInputs);
  const [monthly, setMonthly] = useState<Partial<Inputs>[]>([]);
  const [regime, setRegime] = useState('');
  const [target, setTarget] = useState('');
  const [snapshot, setSnapshot] = useState<ReturnType<typeof parsePlan> | null>(null);
  const [openMonth, setOpenMonth] = useState('0');
  const [attempted, setAttempted] = useState(false);
  const invalid = (raw: string, rate = false, margin = false) =>
    raw.trim() !== '' &&
    decimal(raw, margin ? 94.99 : rate ? 99.99 : 100_000_000, !rate && !margin) === null;
  const baseErrors = inputFields.some(([key]) => invalid(base[key], key === 'rate'));
  const monthErrors = monthly.map((row) =>
    inputFields.some(([key]) => invalid(row?.[key] ?? '', key === 'rate')),
  );
  const hasErrors = baseErrors || monthErrors.some(Boolean) || invalid(target, false, true);
  const monthIndex = Number(openMonth);

  return (
    <div className="space-y-5">
      <header className="space-y-2">
        <h1 className="text-brand-700 text-3xl font-bold">Planejar 2027</h1>
        <p>
          Veja quanto reservar, quanto pode sobrar no mês e o que confirmar com a contabilidade. Não
          precisa de nota ou XML para começar.
        </p>
      </header>
      <aside className={panel} aria-label="Calendário e orientação">
        <h2 className="font-semibold">O que muda em 2027</h2>
        <p>
          No Simples Nacional, as tabelas de tributação de dezembro de 2026 continuam em janeiro e
          fevereiro de 2027. Diversas mudanças passam a valer em 1º de março. O regime de caixa no
          Simples termina em 1º de janeiro de 2027. O adiamento para março das mudanças de IBS e
          CBS, inclusive para quem optou pelo regime regular desses tributos, não altera essa data.
          Confirme com a contabilidade como tratar sua competência e seus recebimentos. Destaque na
          nota e recolhimento são assuntos distintos. Até 28/02/2027, o destaque documental de IBS e
          CBS é teste e não gera incidência ou recolhimento desses tributos nesse período. O Simples
          Nacional sem opção pelo regime regular de IBS e CBS não é obrigado a destacá-los até essa
          data. Confirme as regras da sua nota com a contabilidade.
        </p>
        <a
          className="underline"
          href="https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2026/dezembro/simples-nacional-mudancas-na-tributacao-decorrentes-da-reforma-tributaria-ficam-para-marco-de-2027"
        >
          Leia a orientação da Receita Federal
        </a>
      </aside>
      <form
        className={panel}
        onChange={() => setSnapshot(null)}
        onSubmit={(event) => {
          event.preventDefault();
          setAttempted(true);
          if (hasErrors) {
            setSnapshot(null);
            const first = monthErrors.findIndex(Boolean);
            if (first >= 0) setOpenMonth(String(first));
            return;
          }
          setSnapshot(parsePlan(regime, base, monthly, target));
        }}
      >
        <h2 className="text-xl font-semibold">Dados do seu cenário</h2>
        <details className="rounded-lg bg-blue-50 p-4">
          <summary className="cursor-pointer font-semibold">Ajuda para preencher</summary>
          <p>
            Receita é o faturamento mensal previsto. Informe custos e despesas sem repetir folha ou
            tributos. Folha inclui salários e encargos; use zero apenas se não houver.
          </p>
          <p>
            A reserva é uma hipótese para todos os tributos, confirmada com a contabilidade. Não
            acrescente IBS e CBS novamente se já estiverem no DAS. A margem desejada é opcional.
          </p>
          <p>
            Separe despesas pessoais, investimentos e parcelas de dívidas ao avaliar a margem da
            empresa. Esses pagamentos podem ser relevantes para planejar seu caixa.
          </p>
        </details>
        <div className="grid gap-4 md:grid-cols-2">
          <label>
            Regime previsto para a projeção
            <select
              className={field}
              value={regime}
              onChange={(e) => {
                setRegime(e.target.value);
                setBase((p) => ({ ...p, rate: '' }));
                setMonthly((p) => p.map((m) => ({ ...m, rate: '' })));
              }}
            >
              <option value="">Ainda não confirmei</option>
              <option value="das">Simples Nacional, IBS e CBS no DAS</option>
              <option value="hybrid">Simples Nacional, IBS e CBS fora do DAS</option>
              <option value="regular">Regime regular de IBS e CBS</option>
            </select>
          </label>
          <label>
            Margem desejada (%) <span className="text-sm">(opcional)</span>
            <input
              className={field}
              inputMode="decimal"
              aria-invalid={attempted && invalid(target, false, true)}
              aria-describedby={
                attempted && invalid(target, false, true) ? 'target-error' : undefined
              }
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            />
            {attempted && invalid(target, false, true) && (
              <span id="target-error" role="alert">
                Informe percentual entre 0 e 94,99, com até duas casas decimais.
              </span>
            )}
          </label>
          {inputFields.map(([key, label]) => (
            <label key={key}>
              {label}
              {key === 'rate' ? '' : ' por mês (R$)'}
              <input
                className={field}
                inputMode="decimal"
                disabled={key === 'rate' && !regime}
                aria-invalid={attempted && invalid(base[key], key === 'rate')}
                aria-describedby={
                  attempted && invalid(base[key], key === 'rate') ? `base-${key}-error` : undefined
                }
                value={base[key]}
                onChange={(e) => setBase({ ...base, [key]: e.target.value })}
              />
              {attempted && invalid(base[key], key === 'rate') && (
                <span id={`base-${key}-error`} role="alert">
                  {key === 'rate'
                    ? 'Informe percentual entre 0 e 99,99, com até duas casas decimais.'
                    : 'Valor inválido. Use 14132,26 ou 14.132,26; não use valores negativos.'}
                </span>
              )}
            </label>
          ))}
        </div>
        <p className="text-sm">
          Use 15000,00 ou 15.000,00. Preencha 0 só quando o valor for realmente zero.
          {regime === 'das'
            ? ' Informe o percentual total para reserva já incluindo o que for recolhido no DAS. Não some IBS/CBS de novo.'
            : ' Peça à contabilidade um percentual total de reserva para o seu cenário, sem repetir tributos. Não use uma alíquota nominal isolada.'}
        </p>
        <details open={attempted && monthErrors.some(Boolean) ? true : undefined}>
          <summary className="cursor-pointer font-semibold">
            Ajustar um mês com receita ou despesas diferentes
          </summary>
          <div className="mt-4 space-y-3">
            <label>
              Mês
              <select
                className={field}
                value={openMonth}
                onChange={(e) => setOpenMonth(e.target.value)}
              >
                {months.map((month, i) => (
                  <option value={i} key={month}>
                    {month}/2027
                  </option>
                ))}
              </select>
            </label>
            <p className="text-sm">Deixe em branco para usar o valor mensal acima.</p>
            <div className="grid gap-4 md:grid-cols-2">
              {inputFields.map(([key, label]) => (
                <label key={key}>
                  {label}
                  {key === 'rate' ? ' deste mês' : ' deste mês (R$)'}
                  <input
                    className={field}
                    inputMode="decimal"
                    disabled={key === 'rate' && !regime}
                    aria-invalid={
                      attempted && invalid(monthly[monthIndex]?.[key] ?? '', key === 'rate')
                    }
                    aria-describedby={
                      attempted && invalid(monthly[monthIndex]?.[key] ?? '', key === 'rate')
                        ? `month-${key}-error`
                        : undefined
                    }
                    value={monthly[monthIndex]?.[key] ?? ''}
                    onChange={(e) => {
                      const value = e.target.value;
                      setMonthly((prev) => {
                        const next = prev.slice();
                        next[monthIndex] = { ...next[monthIndex], [key]: value };
                        return next;
                      });
                    }}
                  />
                  {attempted && invalid(monthly[monthIndex]?.[key] ?? '', key === 'rate') && (
                    <span id={`month-${key}-error`} role="alert">
                      {key === 'rate'
                        ? 'Informe percentual entre 0 e 99,99, com até duas casas decimais.'
                        : 'Valor inválido. Use 14132,26 ou 14.132,26; não use valores negativos.'}
                    </span>
                  )}
                </label>
              ))}
            </div>
          </div>
        </details>
        {attempted && hasErrors && (
          <p role="alert">Corrija os campos destacados antes de projetar.</p>
        )}
        <button
          className="bg-brand-600 rounded-lg px-5 py-3 font-semibold text-white"
          type="submit"
        >
          Projetar 2027
        </button>
      </form>
      {snapshot && (
        <section className={panel} aria-live="polite">
          <h2 className="text-xl font-semibold">Relatório do cenário de 2027</h2>
          <p>
            Regime informado:{' '}
            {regime === 'das'
              ? 'Simples Nacional, IBS e CBS no DAS'
              : regime === 'hybrid'
                ? 'Simples Nacional, IBS e CBS fora do DAS'
                : regime === 'regular'
                  ? 'Regime regular'
                  : 'Não confirmado'}
            .
          </p>
          <p>
            Receita mensal base: {base.revenue || 'Não informada'}; custos e despesas mensais:{' '}
            {base.costs || 'Não informados'}; folha mensal: {base.payroll || 'Não informada'}.
            Margem desejada: {target ? target + '%' : 'Não informada'}. As alterações mensais
            constam nos resultados abaixo.
          </p>
          <p>
            Percentual de reserva informado por mês:{' '}
            {snapshot.rows
              .map(
                (r) =>
                  r.month +
                  ' ' +
                  (r.rate === null
                    ? 'não informado'
                    : (r.rate / 100).toLocaleString('pt-BR') + '%'),
              )
              .join(' · ')}
            .
          </p>
          <p>
            Valores preenchidos pelo usuário. O percentual é uma hipótese, não uma alíquota
            individual obtida pelo CFiscal.
          </p>
          <dl className="grid gap-3 md:grid-cols-2">
            <div>
              <dt>Receita no ano</dt>
              <dd className="font-semibold">{money(snapshot.annual.revenue)}</dd>
            </div>
            <div>
              <dt>Resultado antes da reserva</dt>
              <dd className="font-semibold">{money(snapshot.annual.operating)}</dd>
            </div>
            <div>
              <dt>Total para reservar</dt>
              <dd className="font-semibold">{money(snapshot.annual.reserve)}</dd>
            </div>
            <div>
              <dt>Resultado após a reserva</dt>
              <dd className="font-semibold">{money(snapshot.annual.result)}</dd>
            </div>
          </dl>
          {snapshot.annual.operating === null && (
            <p>
              Complete receita, custos e folha em todos os meses para fechar o total operacional.
            </p>
          )}
          {snapshot.annual.reserve === null && (
            <p>
              Confirme o regime e o percentual total com a contabilidade para projetar a reserva do
              ano.
            </p>
          )}
          {snapshot.softest && (
            <p>
              Mês de menor resultado após a reserva: {snapshot.softest.month}/2027 (
              {money(snapshot.softest.result)}).
            </p>
          )}
          <p className="text-sm">
            Projeção, não apuração fiscal. O resultado só aproxima o caixa se receitas e despesas
            forem recebidas e pagas no mesmo mês; não inclui saldo inicial, dívidas ou prazos de
            recebimento.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Projeção financeira mensal de 2027</caption>
              <thead>
                <tr>
                  {[
                    'Mês',
                    'Receita',
                    'Antes da reserva',
                    'Reserva',
                    'Após reserva',
                    'Margem',
                    'Faturamento-alvo',
                  ].map((h) => (
                    <th className="p-2" key={h} scope="col">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {snapshot.rows.map((r) => (
                  <tr key={r.month} className="border-border border-t">
                    <th className="p-2" scope="row">
                      {r.month}
                    </th>
                    {[r.revenue, r.operating, r.reserve, r.result].map((v, i) => (
                      <td key={i} className="p-2">
                        {money(v)}
                      </td>
                    ))}
                    <td className="p-2">
                      {r.margin === null
                        ? 'Não estimada'
                        : r.margin.toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + '%'}
                    </td>
                    <td className="p-2">{money(r.targetRevenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm">
            Faturamento-alvo: receita mensal necessária para cobrir custos, reserva e a margem
            desejada. Revise preço e volume de vendas juntos.
          </p>
          <button
            type="button"
            className="bg-brand-600 rounded-lg px-5 py-3 text-white print:hidden"
            onClick={() => window.print()}
          >
            Imprimir ou salvar relatório em PDF
          </button>
          <p>
            Este cenário é uma simulação baseada nos valores informados. Não é apuração, declaração
            nem garantia de resultado. Confirme os dados e as hipóteses com sua contabilidade.
          </p>
          <p>
            Até 28/02/2027, o destaque de IBS e CBS na nota é teste, sem incidência ou recolhimento
            desses tributos nesse período. O Simples sem opção pelo regime regular de IBS e CBS não
            precisa destacá-los até essa data. A reserva financeira acima usa apenas os percentuais
            informados e não adiciona automaticamente o destaque da nota.
          </p>
          <h3 className="font-semibold">O que levar à contabilidade</h3>
          <p>
            Confirme o regime e a reserva por período, inclusive se IBS e CBS já estão no DAS.
            Pergunte como tratar competência e recebimento, quais campos da nota se aplicam e quais
            documentos guardar. Separe gastos pessoais, investimentos e dívidas antes de chamar a
            sobra de lucro empresarial.
          </p>
        </section>
      )}
    </div>
  );
}
