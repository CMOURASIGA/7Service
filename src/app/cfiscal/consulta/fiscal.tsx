'use client';

import Image from 'next/image';
import { StatusBadge } from '@/components/ui/status-badge';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createClient } from '@/lib/supabase/client';

const regular = {
  moment: 'Data e hora com fuso (AAAA-MM-DDThh:mm:ss-03:00)',
  municipio: 'Código IBGE do município',
  uf: 'UF',
  cst: 'CST',
  nbs: 'NBS',
  state: 'IBS estadual (%)',
  city: 'IBS municipal (%)',
};
const simples = {
  date: 'Data da operação',
  crt: 'CRT',
  activity: 'Código da atividade',
  ibs: 'IBS (%)',
  is: 'Imposto seletivo (R$)',
};
const button =
  'rounded-lg bg-brand-600 hover:bg-brand-700 px-5 py-3 font-semibold text-white disabled:opacity-50';
const field =
  'block w-full rounded-lg border border-border p-3 mt-1 bg-white font-normal text-foreground focus:outline-brand-500';

export default function Fiscal({
  source,
  company = '',
  regime = 'regular',
}: {
  source?: ReturnType<typeof import('../area/operation-data').readNote>;
  company?: string;
  regime?: string;
}) {
  const defaults: Record<string, string> = source
    ? {
        base: source.base === null ? '' : (source.base / 100).toFixed(2),
        classification: source.classification,
        nbs: source.nbs,
        cst: source.cst,
      }
    : {};
  const [email, setEmail] = useState('');
  const [cnpj, setCnpj] = useState(company);
  const [qr, setQr] = useState('');
  const [pix, setPix] = useState('');
  const [message, setMessage] = useState('');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [motor, setMotor] = useState(regime);
  const [login, setLogin] = useState(false);

  const [eligible, setEligible] = useState(false);
  const [attempt, retry] = useState(0);
  const [engine, setEngine] = useState({ motor: '', attempt: -1, state: 'warming' });
  const phase = engine.motor === motor && engine.attempt === attempt ? engine.state : 'warming';
  const available = phase === 'ready';
  const canBuy = available && eligible && !ready && !login && !pix;
  const queue = useRef(Promise.resolve());
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const started = Date.now();
    const delays = [8, 12, 16, 20, 24, 28, 30, 30, 30];
    function show(state: string) {
      if (!disposed) setEngine({ motor, attempt, state });
    }
    async function probe(index: number) {
      if (disposed) return;
      if (Date.now() - started >= 240000) return show('slow');
      try {
        const response = await fetch('/api/cfiscal/pix', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'wake', motor }),
          signal: AbortSignal.timeout(16000),
        });
        if (disposed) return;
        const data = await response.json().catch(() => null);
        if (response.status === 200 && data?.ready === true) return show('ready');
        if (
          ![502, 504].includes(response.status) &&
          !(response.status === 503 && data?.status === 'warming')
        )
          return show('failed');
      } catch (error) {
        if (!(error instanceof Error && error.name === 'TimeoutError')) return show('failed');
      }
      if (disposed) return;
      const elapsed = Date.now() - started;
      if (index >= delays.length || elapsed >= 240000) return show('slow');
      show(elapsed >= 90000 ? 'waiting' : 'warming');
      timer = setTimeout(
        () => {
          queue.current = queue.current.then(() => probe(index + 1));
        },
        Math.min(delays[index] * 1000, 240000 - elapsed),
      );
    }
    // Finish an in-flight check before starting the newly selected regime.
    timer = setTimeout(() => {
      queue.current = queue.current.then(() => probe(0));
    }, 350);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [motor, attempt]);

  useEffect(() => {
    if (!pix || busy || login || ready) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh(left: number) {
      try {
        const res = await fetch('/api/cfiscal/pix', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'area', cnpj }),
        });
        if (stopped) return;
        if (res.ok && (await res.json()).cnpj === cnpj && !stopped) {
          setPix('');
          setQr('');
          setMessage('');
          setReady(true);
          return;
        }
      } catch {
        /* Manual verification remains available. */
      }
      if (!stopped && left > 1) timer = setTimeout(() => void refresh(left - 1), 10000);
    }
    timer = setTimeout(() => void refresh(18), 10000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pix, busy, login, ready, cnpj]);

  function openArea() {
    try {
      sessionStorage.setItem('cfiscal.selection', JSON.stringify({ cnpj, motor }));
      // Full navigation forces a fresh entitlement check even after another CNPJ.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign('/cfiscal/area');
    } catch {
      setMessage('Permita o armazenamento nesta aba para abrir a consulta.');
    }
  }

  function reset() {
    setEligible(false);
    setReady(false);
    setQr('');
    setPix('');
    setMessage('');
  }

  async function run(action: string, form?: HTMLFormElement) {
    if (action === 'buy' && !canBuy) return;
    if (action !== 'calculate') {
      setEligible(false);
      setPix('');
      setQr('');
    }
    setBusy(true);
    setMessage('');
    try {
      if (action === 'login' && form) {
        const { error } = await createClient().auth.signInWithPassword({
          email: email.trim(),
          password: String(new FormData(form).get('password')),
        });
        form.reset();
        if (error) return setMessage('Confira o e-mail e a senha do Access.');
        setLogin(false);
      }
      const calculate = action === 'calculate' && form;
      const submitted = calculate ? Object.fromEntries(new FormData(calculate)) : null;
      const res = await fetch(calculate ? '/api/cfiscal/consulta' : '/api/cfiscal/pix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          calculate
            ? { ...submitted, motor, cnpj }
            : { email, cnpj, action, motor, check: action !== 'buy' },
        ),
      });
      if (
        res.status === 503 &&
        (
          await res
            .clone()
            .json()
            .catch(() => null)
        )?.status === 'warming'
      ) {
        retry((n) => n + 1);
        return setMessage(
          calculate
            ? 'Aguarde a preparação e repita o cálculo sem pagar.'
            : 'Aguarde a preparação e tente novamente. Nenhum Pix foi gerado.',
        );
      }
      if (calculate) {
        if (!res.ok)
          return setMessage(
            res.status === 422
              ? 'RTC sem resultado confirmado. Confira os parâmetros e a vigência com a contadora.'
              : res.status === 400
                ? 'Revise os dados da operação. O cálculo não foi concluído.'
                : res.status === 401 || res.status === 403
                  ? 'Verifique novamente seu acesso antes de calcular.'
                  : 'Falha na consulta fiscal. Repita o cálculo sem pagar.',
          );
        const result = await res.json();
        const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
        const operationDate = String(submitted?.date ?? submitted?.moment ?? '').slice(0, 10);
        const transition = operationDate >= '2027-01-01' && operationDate <= '2027-02-28';
        return setMessage(
          'RTC · CALCULADO · ' +
            (motor === 'regular' ? 'Regime geral' : 'Simples Nacional') +
            ' · Base ' +
            money.format(Number(String(submitted?.base).replace(',', '.'))) +
            ' • CBS ' +
            money.format(result.cbs) +
            ' • IBS ' +
            money.format(result.ibs) +
            (transition
              ? ' · Até 28/02/2027, destaque de teste, sem incidência ou recolhimento de IBS e CBS nesse período. Simples sem opção pelo regime regular desses tributos não precisa destacá-los até essa data.'
              : '') +
            (source
              ? ' · Diferença RTC menos XML para os parâmetros informados — ' +
                (['cbs', 'ibs'] as const)
                  .map((k) => {
                    const original = source[k];
                    return (
                      k.toUpperCase() +
                      ' ' +
                      (original === null
                        ? 'ausente na nota'
                        : money.format((Math.round(Number(result[k]) * 100) - original) / 100))
                    );
                  })
                  .join(' · ')
              : ''),
        );
      }
      const data = await res.json();
      if (res.status === 503 && data.status === 'not_created') {
        setPix('');
        return setMessage(
          'Não foi possível validar o pagamento. Nenhuma cobrança foi gerada nesta tentativa. Tente verificar o acesso novamente.',
        );
      }
      if (res.status >= 500)
        return setMessage('Falha no serviço. Verifique o acesso novamente antes de pagar.');
      if (data.status === 'closed')
        return setMessage('Novas compras estão suspensas. Reconsultas continuam disponíveis.');
      setEligible(res.ok && data.status === 'eligible');
      if (res.ok && data.status === 'ready') {
        reset();
        setReady(true);
        return;
      }
      if (data.status === 'login') {
        setEligible(false);
        setPix('');
        setLogin(true);
        return setMessage(
          'Entre com a conta vinculada ao CNPJ para verificar o acesso. Se ainda não tiver conta, clique em Criar primeiro acesso.',
        );
      }
      if (data.status === 'eligible') return setMessage('CNPJ autorizado para compra pelo piloto.');
      if (res.status === 403 && data.status === 'inactive')
        return setMessage('Esta conta ou CNPJ não está habilitado para o piloto.');
      if (res.ok && data.status === 'pending' && typeof data.pix === 'string' && data.pix) {
        setPix(data.pix);
        if (
          typeof data.qr === 'string' &&
          data.qr.length <= 349551 &&
          /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(data.qr)
        )
          setQr(data.qr);
      }
      setMessage(
        data.status === 'pending'
          ? 'Aguardando confirmação do Mercado Pago. Não pague duas vezes.'
          : data.status === 'invalid'
            ? 'Confira o e-mail e o CNPJ.'
            : data.status === 'account'
              ? 'O e-mail informado é diferente da conta conectada. Entre com a conta correta ou, se ainda não tiver conta, abra uma janela anônima e clique em Criar primeiro acesso.'
              : 'Serviço temporariamente indisponível.',
      );
    } catch {
      setMessage(
        action === 'calculate'
          ? 'Falha na consulta. Tente novamente sem pagar.'
          : 'Não foi possível confirmar. Verifique o acesso antes de pagar.',
      );
    } finally {
      setBusy(false);
    }
  }

  function submit(action: string) {
    return (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      void run(action, e.currentTarget);
    };
  }

  return (
    <main className="bg-bg-muted text-foreground min-h-screen">
      <header className="border-brand-500 bg-brand-600 border-b-4 text-white">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-5 py-4">
          <Image
            src="/product-icons/access-management-service.svg"
            width={42}
            height={42}
            alt=""
            className="rounded-xl bg-white p-1"
          />
          <div>
            <strong className="text-lg">Access</strong>
            <p className="text-brand-100 text-xs">Consult Services</p>
          </div>
          <span className="ml-auto border-l border-white/30 pl-4 font-semibold">CFiscal</span>
        </div>
      </header>
      <div className="mx-auto max-w-4xl space-y-5 px-4 py-7 sm:px-6">
        <h1 className="text-brand-700 text-2xl font-bold">
          {company ? 'Consulta fiscal' : 'Acesso ao CFiscal'}
        </h1>
        {!company && (
          <p className="rounded-xl border bg-blue-50 p-4 text-sm">
            O CFiscal ajuda a consultar informações e simular cenários para conversar com sua
            contabilidade. Os resultados dependem dos dados e hipóteses informados e não constituem
            apuração ou declaração fiscal. Confira as conclusões antes de tomar decisões ou emitir
            notas.
          </p>
        )}
        <fieldset disabled={busy} className="min-w-0 space-y-5 text-sm font-medium">
          <section className="border-border grid gap-4 rounded-2xl border bg-white p-5 shadow-sm sm:grid-cols-2 sm:items-center">
            <label>
              Regime tributário
              <select
                aria-label="Regime"
                aria-describedby="regime-ajuda"
                className={field}
                value={motor}
                onChange={(e) => {
                  retry((n) => n + 1);
                  setMotor(e.target.value);
                  setMessage('');
                }}
              >
                <option value="regular">Regime geral</option>
                <option value="simples">Simples Nacional</option>
              </select>
            </label>
            <div role="status" className="space-y-2">
              <StatusBadge
                tone={
                  available
                    ? 'success'
                    : phase === 'failed'
                      ? 'danger'
                      : phase === 'warming'
                        ? 'brand'
                        : 'warning'
                }
                label={
                  available
                    ? 'Motor fiscal pronto'
                    : phase === 'failed'
                      ? 'Falha no serviço fiscal'
                      : phase === 'slow'
                        ? 'Tempo de espera esgotado'
                        : phase === 'waiting'
                          ? 'Preparação demorada'
                          : 'Preparando o motor fiscal'
                }
              />
              {!available && (
                <p className="text-muted font-normal">
                  {phase === 'failed'
                    ? 'Não foi possível confirmar a disponibilidade do motor.'
                    : phase === 'slow'
                      ? 'A verificação automática terminou sem confirmação.'
                      : 'A primeira consulta pode levar alguns minutos. Verificamos automaticamente.'}
                </p>
              )}
              {['failed', 'slow'].includes(phase) && (
                <button
                  type="button"
                  className="text-brand-600 underline"
                  onClick={() => retry((n) => n + 1)}
                >
                  Tentar novamente
                </button>
              )}
            </div>
            <div
              id="regime-ajuda"
              className="bg-brand-50 text-foreground space-y-2 rounded-xl p-4 leading-relaxed font-normal sm:col-span-2"
            >
              <p className="text-brand-700 font-semibold">
                Como a empresa apura IBS e CBS na data da operação?
              </p>
              <ul className="marker:text-brand-600 list-disc space-y-1 pl-5">
                <li>
                  Escolha <strong>Simples Nacional</strong> se a empresa apura os dois tributos
                  dentro do Simples.
                </li>
                <li>
                  Escolha <strong>Regime geral</strong> se a empresa apura esses tributos pelo
                  regime regular, inclusive no Simples híbrido.
                </li>
              </ul>
              <p>
                Essa escolha não altera o enquadramento da empresa nem a cobrança por CNPJ. Em caso
                de dúvida, confirme com sua contabilidade.
              </p>
              <a
                href="https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2026/setembro/receita-federal-alerta-comeca-hoje-o-prazo-para-opcao-pelo-simples-nacional-e-para-a-escolha-do-modelo-de-recolhimento-do-ibs-e-da-cbs-em-2027"
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-600 inline-block underline underline-offset-2"
              >
                Orientação da Receita Federal para 2027
                <span className="sr-only"> (abre em nova aba)</span>
              </a>
            </div>
          </section>
          {company ? (
            <label className="block rounded-xl bg-white p-5">
              CNPJ liberado
              <input className={field} readOnly value={company} />
              <span className="text-muted">Reconsulta sem nova cobrança</span>
            </label>
          ) : ready ? (
            <section className="space-y-4 rounded-2xl bg-white p-6">
              <h2 role="status" className="text-success text-xl font-semibold">
                Pagamento aprovado
              </h2>
              <p>CNPJ {cnpj} liberado para consultas sem nova cobrança.</p>
              <button type="button" className={button} onClick={openArea}>
                Acessar CFiscal
              </button>
              <button type="button" className="text-brand-600 block underline" onClick={reset}>
                Verificar outro CNPJ
              </button>
            </section>
          ) : (
            <section className="border-border space-y-4 rounded-2xl border bg-white p-5 shadow-sm sm:p-6">
              <h2 className="text-brand-700 text-lg font-semibold">Identificação</h2>
              <a className="text-brand-600 underline" href="/cfiscal/cadastro">
                Criar primeiro acesso
              </a>
              <p className="text-muted font-normal">
                R$ 10 por novo CNPJ. A verificação de acesso é gratuita.
              </p>
              <form onSubmit={submit('check')} className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  E-mail
                  <input
                    required
                    type="email"
                    className={field}
                    value={email}
                    onChange={(e) => {
                      reset();
                      setEmail(e.target.value);
                    }}
                  />
                </label>
                <label className="block">
                  CNPJ
                  <input
                    required
                    inputMode="numeric"
                    className={field}
                    value={cnpj}
                    onChange={(e) => {
                      reset();
                      setCnpj(e.target.value.replace(/\D/g, '').slice(0, 14));
                    }}
                  />
                </label>
                {!ready && (
                  <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
                    {eligible && !available && !login && !pix && (
                      <div className="w-full space-y-2">
                        <button
                          type="button"
                          disabled
                          className={button}
                          aria-describedby="pix-espera"
                        >
                          Pix em espera
                        </button>
                        <p role="status" id="pix-espera" className="text-muted font-normal">
                          {phase === 'failed' || phase === 'slow'
                            ? 'Use “Tentar novamente” para verificar o motor fiscal. '
                            : ''}
                          O botão para exibir o Pix será habilitado automaticamente quando o motor
                          do {motor === 'simples' ? 'Simples Nacional' : 'Regime geral'} estiver
                          pronto.
                        </p>
                      </div>
                    )}
                    {canBuy && (
                      <button type="button" onClick={() => run('buy')} className={button}>
                        Exibir Pix
                      </button>
                    )}
                    <button type="submit" className={canBuy ? 'text-brand-600 underline' : button}>
                      Verificar acesso
                    </button>
                    <button
                      className="text-brand-600 underline"
                      type="button"
                      onClick={() => setLogin(!login)}
                    >
                      Entrar
                    </button>
                  </div>
                )}
              </form>
              {pix && qr && (
                <figure className="text-center">
                  <Image
                    unoptimized
                    src={qr}
                    width={256}
                    height={256}
                    className="mx-auto h-auto max-w-full bg-white"
                    alt="QR Code do Pix"
                    onError={() => setQr('')}
                  />
                  <figcaption className="text-muted">
                    Escaneie no aplicativo do banco ou use o código abaixo. Pague apenas uma vez.
                  </figcaption>
                </figure>
              )}
              {pix && (
                <label className="block">
                  Pix copia e cola
                  <textarea
                    className={field}
                    readOnly
                    value={pix}
                    onFocus={(e) => e.target.select()}
                  />
                </label>
              )}
              {login && !ready && (
                <form onSubmit={submit('login')} className="space-y-3">
                  <label>
                    Senha do Access
                    <input
                      className={field}
                      name="password"
                      required
                      type="password"
                      autoComplete="current-password"
                    />
                  </label>
                  <button className={button}>Entrar e verificar acesso</button>
                </form>
              )}
            </section>
          )}
          {company && (
            <form
              onChange={() => setMessage('')}
              onSubmit={submit('calculate')}
              className="border-border grid gap-4 rounded-2xl border bg-white p-5 shadow-sm sm:grid-cols-2 sm:p-6"
            >
              <h2 className="text-brand-700 text-xl font-semibold sm:col-span-2">
                Calcular IBS e CBS
              </h2>

              {source && (
                <p className="sm:col-span-2">
                  Confira os dados extraídos da nota. Competência {source.date || 'ausente'}.
                  Confirme a data do fato gerador, o regime e os campos em branco com a contadora. O
                  resultado vale apenas para os parâmetros enviados.
                </p>
              )}
              {Object.entries({
                base: 'Base de cálculo (R$)',
                classification: 'Classificação tributária',
                cbs: 'CBS (%)',
                ...(motor === 'regular' ? regular : simples),
              }).map(([name, label]) => (
                <label className="block" key={name}>
                  {label}
                  <input
                    required
                    name={name}
                    defaultValue={defaults[name]}
                    className={field}
                    type={name === 'date' ? 'date' : 'text'}
                  />
                </label>
              ))}
              <button disabled={!available} className={button + ' sm:col-span-2'}>
                Calcular sem nova cobrança
              </button>
            </form>
          )}
        </fieldset>
        <p
          role="status"
          className="border-brand-500 text-brand-700 rounded-xl border-l-4 bg-white p-4 font-semibold empty:hidden"
        >
          {busy ? 'Consultando…' : message}
        </p>
      </div>
    </main>
  );
}
