'use client';

import { useEffect, useState, type FormEvent } from 'react';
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
const button = 'rounded-lg bg-teal-800 px-5 py-3 font-semibold text-white disabled:opacity-50';
const field = 'block w-full rounded-lg border border-slate-400 p-3 mt-1 bg-white text-slate-900';

export default function Fiscal() {
  const [email, setEmail] = useState('');
  const [cnpj, setCnpj] = useState('');
  const [pix, setPix] = useState('');
  const [message, setMessage] = useState('');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [motor, setMotor] = useState('regular');
  const [login, setLogin] = useState(false);

  const [eligible, setEligible] = useState(false);
  const [attempt, retry] = useState(0);
  const [engine, setEngine] = useState({ motor: '', attempt: -1, sales: false, failed: false });
  const checked = engine.motor === motor && engine.attempt === attempt;
  const available = checked && !engine.failed;
  const canBuy = available && engine.sales && eligible && !ready && !login && !pix;
  useEffect(() => {
    const controller = new AbortController();
    async function wake() {
      try {
        const response = await fetch('/api/cfiscal/pix', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'wake', motor }),
          signal: controller.signal,
        });
        const data = await response.json();
        if (!controller.signal.aborted)
          setEngine({
            motor,
            attempt,
            sales: data.sales === true,
            failed: !response.ok || data.ready !== true,
          });
      } catch {
        if (!controller.signal.aborted) setEngine({ motor, attempt, sales: false, failed: true });
      }
    }
    void wake();
    return () => controller.abort();
  }, [motor, attempt]);

  function reset() {
    setEligible(false);
    setReady(false);
    setPix('');
    setMessage('');
  }

  async function run(action: string, form?: HTMLFormElement) {
    if (action === 'buy' && !canBuy) return;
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
        retry((n) => n + 1);
      }
      const calculate = action === 'calculate' && form;
      const res = await fetch(calculate ? '/api/cfiscal/consulta' : '/api/cfiscal/pix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          calculate
            ? { ...Object.fromEntries(new FormData(calculate)), motor, cnpj }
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
          'O motor está iniciando. Aguarde e tente novamente. Nenhum Pix foi gerado.',
        );
      }
      if (calculate) {
        if (!res.ok)
          return setMessage(
            res.status === 400 || res.status === 422
              ? 'Revise os dados da operação. O cálculo não foi concluído.'
              : 'Confira seu acesso e tente novamente sem pagar.',
          );
        const result = await res.json();
        const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
        return setMessage(
          'CNPJ ' +
            result.cnpj +
            ' • CBS ' +
            money.format(result.cbs) +
            ' • IBS ' +
            money.format(result.ibs),
        );
      }
      const data = await res.json();
      setEligible(['eligible', 'pending'].includes(data.status));
      if (data.status === 'ready') {
        reset();
        setReady(true);
        return;
      }
      if (data.status === 'login') {
        setEligible(false);
        setPix('');
        setLogin(true);
        return setMessage('Entre com sua conta Access para verificar o CNPJ.');
      }
      if (data.status === 'eligible') return setMessage('CNPJ autorizado para compra pelo piloto.');
      if (data.status === 'inactive')
        return setMessage('Nova compra indisponível para esta conta ou CNPJ.');
      if (data.pix) setPix(data.pix);
      setMessage(
        data.status === 'pending'
          ? 'Aguardando confirmação do Mercado Pago. Não pague duas vezes.'
          : data.status === 'invalid'
            ? 'Confira o e-mail e o CNPJ.'
            : data.status === 'account'
              ? 'Use o e-mail da sessão ativa.'
              : 'Serviço temporariamente indisponível.',
      );
    } catch {
      setMessage('Não foi possível confirmar. Verifique o acesso antes de pagar.');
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
    <main className="mx-auto w-full max-w-xl space-y-6 px-5 py-12">
      <h1 className="text-3xl font-bold">CFiscal</h1>
      <p>R$ 15 por novo CNPJ. Consulte novamente sem custo com o mesmo Access.</p>
      <fieldset disabled={busy} className="space-y-5">
        <select
          aria-label="Regime"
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
        {!available && (
          <div role="status">
            {checked
              ? 'Motor fiscal iniciando ou indisponível. Aguarde alguns segundos.'
              : 'Preparando a consulta fiscal…'}{' '}
            {checked && (
              <button type="button" className={button} onClick={() => retry((n) => n + 1)}>
                Tentar novamente
              </button>
            )}
          </div>
        )}
        {available && !engine.sales && !ready && (
          <p>Entre no Access para verificar o acesso. Novas compras restritas ao piloto.</p>
        )}
        <form onSubmit={submit(canBuy ? 'buy' : 'check')} className="space-y-4">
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
            <div className="flex flex-wrap gap-4">
              {canBuy && <button className={button}>Exibir Pix de R$ 15</button>}
              <button type="button" onClick={() => run('check')}>
                Verificar acesso
              </button>
              <button type="button" onClick={() => setLogin(!login)}>
                Entrar
              </button>
            </div>
          )}
        </form>
        {pix && (
          <label className="block">
            Pix copia e cola
            <textarea className={field} readOnly value={pix} onFocus={(e) => e.target.select()} />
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
        {ready && (
          <form onSubmit={submit('calculate')} className="space-y-4">
            <h2 className="text-xl font-semibold">Calcular IBS e CBS</h2>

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
                  className={field}
                  type={name === 'date' ? 'date' : 'text'}
                />
              </label>
            ))}
            <button disabled={!available} className={button}>
              Calcular sem nova cobrança
            </button>
          </form>
        )}
      </fieldset>
      <p role="status" className="font-semibold">
        {busy ? 'Consultando…' : message}
      </p>
    </main>
  );
}
