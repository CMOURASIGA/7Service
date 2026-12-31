'use client';
import { useState, useRef } from 'react';
import {
  simpleService,
  eligibleSimple,
  standard2027,
  cents,
  compare,
  limit,
  readNote,
  scenario,
} from './operation-data';
import { decimal } from './plan-data';
import Guide from './guide';
import Fiscal from '../consulta/fiscal';
const money = (n: number | null) =>
  n === null
    ? 'Não informado'
    : (n / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const panel = 'rounded-2xl border border-border bg-white p-5 space-y-4 shadow-sm';
const field = 'block w-full rounded-lg border border-border p-3 mt-1';
const button = 'rounded-lg bg-brand-600 px-5 py-3 text-white font-semibold';
type Note = ReturnType<typeof readNote>;
function Simple({ note, company }: { note: Note; company: string }) {
  const [mode, setMode] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  return (
    <section className={panel}>
      <h2 className="text-xl font-semibold">IBS e CBS no Simples Nacional</h2>
      <label>
        Como a empresa recolhe esses tributos neste mês?
        <select
          className={field}
          disabled={busy}
          value={mode}
          onChange={(e) => {
            setMode(e.target.value);
            setResult('');
          }}
        >
          <option value="">Ainda não confirmei</option>
          <option value="inside">Dentro do Simples</option>
          <option value="outside">Fora do Simples (híbrido)</option>
        </select>
      </label>
      {mode === 'outside' || note.collection === '3' ? (
        <p>
          No híbrido, o motor do Simples não apura esses dois tributos. Confirme a opção vigente com
          a contadora. A conferência da nota continua disponível.
        </p>
      ) : mode !== 'inside' ? (
        <p>
          Confirme a opção vigente com a contadora antes de calcular. A seleção inicial do portal
          não comprova o regime.
        </p>
      ) : !eligibleSimple(note) ? (
        <p>
          Esta conferência exige NFS-e de integração de sistemas em 2027, base positiva, tributação
          integral e enquadramento compatível. Confirme os dados ausentes ou divergentes com a
          contadora.
        </p>
      ) : (
        <form
          onChange={() => setResult('')}
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const input = simpleService(
              note,
              f.get('confirmed') === 'on',
              String(f.get('cbs')),
              String(f.get('ibs')),
            );
            if (!input) return setResult('Confira os percentuais finais com duas casas decimais.');
            setBusy(true);
            try {
              const r = await fetch('/api/cfiscal/consulta', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...input, cnpj: company }),
              });
              if (!r.ok)
                return setResult(
                  r.status === 503
                    ? 'Motor em preparação ou indisponível. Tente novamente sem pagar.'
                    : 'Não foi possível confirmar o cálculo. Confira o acesso e os dados.',
                );
              const d = await r.json();
              const c = cents(String(d.cbs)),
                i = cents(String(d.ibs));
              if (d.cnpj !== company || c === null || i === null) throw Error();
              setResult(
                'RTC Simples · CBS ' +
                  money(c) +
                  ' · IBS ' +
                  money(i) +
                  ' · Soma ' +
                  money(c + i) +
                  '. Estimativa com os percentuais informados. Não representa o total do DAS.',
              );
            } catch {
              setResult('Não foi possível confirmar o cálculo.');
            } finally {
              setBusy(false);
            }
          }}
        >
          <fieldset disabled={busy} className="space-y-3">
            <p>
              Base {money(note.base)}. O XML sozinho não determina as alíquotas. Peça à contadora
              que consulte a Tabela de Alíquotas Efetivas do Simples Nacional do PGDAS para o CNPJ e
              o período da nota e confirme os percentuais finais de CBS e IBS desta operação, com
              duas casas decimais. Não use a alíquota total do Simples nem arredonde a tabela por
              conta própria. Sem esses dados, você ainda pode consultar o diagnóstico da nota.
            </p>
            <label className="block">
              <input type="checkbox" name="confirmed" required /> Confirmo a data {note.date},
              serviço interno entre particulares de integração de sistemas sujeito ao fator R
              (atividade 09), Anexo III, sem retenção, benefício, sublimite ou Imposto Seletivo.
            </label>
            {['cbs', 'ibs'].map((name) => (
              <label className="block" key={name}>
                {name.toUpperCase()} efetiva (%)
                <input required name={name} inputMode="decimal" className={field} />
              </label>
            ))}
            <p>
              Ao calcular, o portal recebe o CNPJ e os parâmetros da operação. O XML permanece nesta
              aba.
            </p>
            <button className={button}>Calcular no Simples</button>
          </fieldset>
          <p role="status">{busy ? 'Consultando…' : result}</p>
        </form>
      )}
    </section>
  );
}
function Projection({ note, regime }: { note: Note; regime: string }) {
  const [confirmed, setConfirmed] = useState(false);
  const result = standard2027(note, regime, confirmed);
  if (!standard2027(note, regime, true))
    return (
      <p className={panel}>
        Projeção automática indisponível. A regra testada cobre apenas integração de sistemas de TI
        com tributação integral, base informada e regime regular fora do Simples em 2027. Confirme a
        classificação, a data e o enquadramento com a contadora. Não altere os códigos para obter um
        resultado.
      </p>
    );
  return (
    <section className={panel}>
      <h2 className="text-xl font-semibold">Projeção para integração de sistemas de TI</h2>
      <p>NBS 115025000 · CST 000 · Classificação 000001 · Base {money(note.base)}</p>
      <label className="block">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
        />{' '}
        Confirmo que o fato gerador ocorreu em {note.date}, que a classificação está correta e que é
        um serviço oneroso no Brasil entre particulares, no regime regular, fora do Simples e MEI,
        sem benefício, redução, regime especial ou outra exceção.
      </label>
      <div role="status">
        {result ? (
          <>
            <p className="font-semibold">
              Simulação local para 2027 · CBS {money(result.cbs)} · IBS {money(result.ibs)}
            </p>
            <p>
              IBS estadual {money(result.state)} e municipal {money(result.city)}. A CBS de
              referência de 10,5% cai para 10,4% com a redução de 0,1 ponto percentual. Cada parcela
              do IBS usa 0,05%.
            </p>
            <p>
              Compare com os destaques da nota antes de emitir outra. A projeção não confirma o
              imposto a pagar nem considera créditos.
            </p>
          </>
        ) : (
          <p>Sem confirmação, a projeção fica bloqueada.</p>
        )}
      </div>
      <p className="text-sm">
        Vigência desta projeção de 01/03 a 31/12/2027. Janeiro e fevereiro exigem verificação
        própria.{' '}
        <a
          className="underline"
          href="https://legis.senado.gov.br/norma/44612226/publicacao/44616287"
        >
          Resolução 61/2026, art. 1º
        </a>{' '}
        ·{' '}
        <a
          className="underline"
          href="https://www.planalto.gov.br/ccivil_03/constituicao/constituicao.htm"
        >
          ADCT, art. 127
        </a>{' '}
        ·{' '}
        <a className="underline" href="https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp214.htm">
          LC 214, arts. 344 e 347
        </a>
      </p>
    </section>
  );
}
export default function Operation({ company, regime }: { company: string; regime: string }) {
  const [view, setView] = useState('entry');
  const [note, setNote] = useState<Note | null>(null);
  const [gross, setGross] = useState<number | null>(null);
  const [cost, setCost] = useState<number | null>(null);
  const [count, setCount] = useState(1);
  const [kind, setKind] = useState('Serviço');
  const [date, setDate] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [operationErrors, setOperationErrors] = useState({ price: false, cost: false });
  const file = useRef<HTMLInputElement>(null);
  function go(next: string) {
    setView(next);
    window.scrollTo(0, 0);
  }
  function clear() {
    setNote(null);
    setGross(null);
    setCost(null);
    setCount(1);
    setDate('');
    setKind('Serviço');
    setError('');
    go('entry');
  }
  const back = (
    <button
      className="bg-brand-50 text-brand-700 w-full p-4 underline"
      onClick={() => go(gross === null && !note ? 'entry' : 'result')}
    >
      Voltar à operação
    </button>
  );
  if (view === 'guide')
    return (
      <>
        {back}
        <Guide company={company} regime={regime} />
      </>
    );
  if (view === 'rtc')
    return (
      <>
        {back}
        <Fiscal company={company} regime={regime} source={note ?? undefined} />
      </>
    );
  const delta = note ? compare(note.state, note.city, note.ibs) : null;
  const projection = gross !== null && cost !== null ? scenario(gross, cost, count) : null;
  const missing = note
    ? Object.entries({
        'valor do serviço': note.gross,
        competência: date,
        'base de cálculo': note.base,
        'IBS estadual': note.state,
        'IBS municipal': note.city,
        'IBS total': note.ibs,
        CBS: note.cbs,
      })
        .filter(([, v]) => v === null || v === '')
        .map(([key]) => key)
    : [];
  return (
    <main className="bg-bg-muted text-foreground min-h-screen">
      <header className="bg-brand-600 border-brand-500 border-b-4 text-white">
        <div className="mx-auto flex max-w-3xl justify-between px-5 py-5">
          <strong>CFiscal</strong>
          <span>Access · Consult Services</span>
        </div>
      </header>
      <div className="mx-auto max-w-3xl space-y-5 px-4 py-7 leading-relaxed">
        <p className="text-muted text-sm">CNPJ final {company.slice(-4)} · Reconsulta gratuita</p>
        {view === 'entry' ? (
          <>
            <h1 className="text-brand-700 text-2xl font-bold">
              Confira uma operação da sua empresa
            </h1>
            <section className={panel}>
              <h2 className="text-xl font-semibold">Já emitiu uma nota de serviço?</h2>
              <p>
                Confira se as parcelas do IBS fecham com o total e veja quais dados faltam para
                revisar a nota.
              </p>
              <label className="block font-medium">
                XML de NFS-e nacional do CNPJ liberado
                <input
                  className={field}
                  type="file"
                  accept=".xml"
                  ref={file}
                  disabled={reading}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    e.target.value = '';
                    setReading(true);
                    setError('');
                    try {
                      if (f.size > limit) throw Error();
                      const n = readNote(await f.text(), company);
                      setNote(n);
                      setKind('Serviço');
                      setGross(n.gross);
                      setDate(n.date);
                      go('result');
                    } catch {
                      setError(
                        'Confira se é uma NFS-e nacional válida, de até 5 MiB, emitida pelo CNPJ liberado.',
                      );
                    } finally {
                      setReading(false);
                    }
                  }}
                />
              </label>
              <p className="text-muted text-sm">
                Leitura nesta aba. O arquivo não é enviado nem salvo. A conferência não autentica a
                assinatura da nota.
              </p>
              {error && (
                <p role="alert" className="text-danger">
                  {error}
                </p>
              )}
            </section>
            <form
              className={panel}
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                const v = decimal(String(f.get('price')), 9_999_999_999, true),
                  c = decimal(String(f.get('cost')), 9_999_999_999, true);
                const errors = { price: v === null || v <= 0, cost: c === null };
                setOperationErrors(errors);
                if (errors.price || errors.cost || v === null || c === null) return;
                setGross(v);
                setCost(c);
                setCount(Number(f.get('count')));
                setKind(String(f.get('type')));
                setDate(String(f.get('date')));
                go('result');
              }}
            >
              <h2 className="text-xl font-semibold">Vai emitir ou vender?</h2>
              <p>
                Compare preço e custo antes dos tributos. Simule quantas vezes pretende repetir a
                operação no mês.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <label>
                  Operação
                  <select className={field} name="type">
                    <option>Serviço</option>
                    <option>Produto</option>
                  </select>
                </label>
                <label>
                  Mês planejado
                  <input className={field} type="month" name="date" required />
                </label>
                {['Preço por operação (R$)', 'Custo por operação (R$)'].map((label, i) => (
                  <label key={label}>
                    {label}
                    <input
                      name={i ? 'cost' : 'price'}
                      required
                      className={field}
                      type="text"
                      inputMode="decimal"
                      aria-invalid={i ? operationErrors.cost : operationErrors.price}
                      aria-describedby={
                        (i ? operationErrors.cost : operationErrors.price)
                          ? `operation-${i ? 'cost' : 'price'}-error`
                          : undefined
                      }
                    />
                    {(i ? operationErrors.cost : operationErrors.price) && (
                      <span id={`operation-${i ? 'cost' : 'price'}-error`} role="alert">
                        {i
                          ? 'Informe um custo válido igual ou maior que zero.'
                          : 'Informe um preço válido maior que zero.'}{' '}
                        Use 14132,26 ou 14.132,26.
                      </span>
                    )}
                  </label>
                ))}
                <label>
                  Operações iguais no mês
                  <input
                    className={field}
                    name="count"
                    type="number"
                    min="1"
                    max="1000"
                    defaultValue="1"
                    required
                  />
                </label>
              </div>
              <button className={button} disabled={reading}>
                Analisar operação
              </button>
            </form>
          </>
        ) : (
          <>
            <h1 className="text-brand-700 text-2xl font-bold">
              {kind} · {date || 'Competência ausente'}
            </h1>
            <section className={panel}>
              <p>{note ? 'Valor do serviço no XML' : 'Preço informado'}</p>
              <strong className="text-brand-700 text-3xl">{money(gross)}</strong>
              {note && (
                <>
                  {note.date >= '2027-01-01' && note.date <= '2027-02-28' && (
                    <p>
                      Até 28/02/2027, o destaque documental de IBS e CBS é teste e não gera
                      incidência ou recolhimento desses tributos nesse período. O Simples sem opção
                      pelo regime regular de IBS e CBS não é obrigado a destacá-los até essa data.
                      Confirme com a contabilidade.
                    </p>
                  )}
                  <h2 className="text-xl font-semibold">
                    {delta === null
                      ? 'IBS sem dados para conferência'
                      : delta === 0
                        ? 'As parcelas do IBS fecham'
                        : 'Divergência de ' + money(Math.abs(delta)) + ' no IBS'}
                  </h2>
                  <p>
                    IBS estadual {money(note.state)} · Municipal {money(note.city)} · Total
                    declarado {money(note.ibs)}
                  </p>
                  <p>
                    CBS declarada {money(note.cbs)} · Base {money(note.base)}
                  </p>
                  {delta !== null && delta !== 0 ? (
                    <p>
                      O total está {money(Math.abs(delta))} {delta > 0 ? 'acima' : 'abaixo'} da soma
                      estadual e municipal. Confira ajustes e arredondamento no emissor com a
                      contadora antes de repetir a nota.
                    </p>
                  ) : (
                    <p>
                      A soma não comprova o enquadramento nem a alíquota. Confirme a classificação
                      do serviço antes da próxima emissão.
                    </p>
                  )}
                  {missing.length > 0 && (
                    <p>
                      Dados ausentes ou inválidos no XML — {missing.join(', ')}. Confirme com a
                      contabilidade quais campos se aplicam à data da operação.
                    </p>
                  )}
                </>
              )}
              {projection && gross !== null && (
                <>
                  <h2 className="text-xl font-semibold">
                    Contribuição da operação antes de tributos e demais despesas
                  </h2>
                  <p>
                    Preço menos custo direto de {money(cost)} ={' '}
                    <strong>{money(projection.balance)}</strong> por operação (
                    {projection.margin?.toFixed(1)}%).
                  </p>
                  <p>
                    Com {count} operações iguais em {date}, o faturamento projetado é{' '}
                    {money(projection.volume)} e o saldo antes de tributos e demais despesas é{' '}
                    {money(projection.periodBalance)}.
                  </p>
                  <p>
                    {projection.balance <= 0
                      ? 'O preço não deixa saldo para tributos. Reveja o custo ou renegocie antes de emitir.'
                      : 'Se tributos e demais despesas por operação superarem ' +
                        money(projection.balance) +
                        ', o saldo fica negativo. Confirme esses custos antes de fechar o preço.'}
                  </p>
                  <p>
                    {kind === 'Produto'
                      ? 'Confirme NF-e ou NFC-e e confira quantidade e descontos.'
                      : 'Confira o município da prestação e o valor contratado na NFS-e.'}{' '}
                    O preço não determina sozinho a base fiscal.
                  </p>
                </>
              )}
            </section>
            {note?.simpleOption === '3' ? (
              <Simple note={note} company={company} />
            ) : note?.simpleOption === '2' ? (
              <p className={panel}>
                A conferência do XML continua disponível. O cálculo para MEI exige regras próprias.
              </p>
            ) : (
              <>
                {note && <Projection note={note} regime={regime} />}
                <section className={panel}>
                  <h2 className="text-xl font-semibold">Conferência com a calculadora RTC</h2>
                  <p>
                    Motor ainda não consultado. No regime regular em 2027, esta versão do RTC exige
                    alíquotas explícitas e devolve apenas simulação. O portal não aceita esse
                    retorno como cálculo confirmado. Confirme o regime e as alíquotas aplicáveis à
                    data.{' '}
                    {note
                      ? 'Os campos disponíveis serão preenchidos para revisão.'
                      : 'Faltam base fiscal e classificação da operação.'}{' '}
                    Só ao calcular serão enviados os campos do cálculo e o CNPJ ao portal.
                  </p>
                  <button className={button} onClick={() => go('rtc')}>
                    Conferir no motor RTC
                  </button>
                </section>
              </>
            )}
            <section className={panel}>
              <h2 className="text-xl font-semibold">O que preparar para 2028</h2>
              <p>
                {date.startsWith('2027')
                  ? 'Para o fechamento de 2027, separe esta operação pelo mês e concilie o valor com os recebimentos, inclusive os que entrarem em 2028.'
                  : 'Separe esta operação no período correto. Uma entrega em 2028 pode se referir ao ano anterior.'}{' '}
                {note
                  ? 'Guarde o XML original e os eventos de cancelamento ou substituição.'
                  : 'Quando emitir, compare a projeção com as notas efetivas.'}{' '}
                Confirme com a contadora a declaração do CNPJ aplicável e o prazo.
              </p>
              <button
                className="text-brand-600 underline print:hidden"
                onClick={() => window.print()}
              >
                Imprimir diagnóstico
              </button>
            </section>
            <button className={button} onClick={clear}>
              Outra operação
            </button>
          </>
        )}
        <button
          className="text-brand-600 block underline"
          disabled={reading}
          onClick={() => go('guide')}
        >
          Orientação por regime para 2027 e 2028
        </button>
      </div>
    </main>
  );
}
