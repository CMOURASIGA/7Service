'use client';

import { useState, type FormEvent } from 'react';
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

  function reset() {
    setReady(false);
    setPix('');
    setMessage('');
  }

  async function run(action: string, form?: HTMLFormElement) {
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
      const res = await fetch(calculate ? '/api/cfiscal/consulta' : '/api/cfiscal/pix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          calculate
            ? { ...Object.fromEntries(new FormData(calculate)), motor, cnpj }
            : { email, cnpj, check: action !== 'buy' },
        ),
      });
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
      if (data.status === 'ready') {
        reset();
        setReady(true);
        return;
      }
      if (data.status === 'login') {
        setPix('');
        setLogin(true);
        return setMessage(
          'Pagamento confirmado. Se for seu primeiro acesso, abra o convite por e-mail e crie a senha antes de entrar.',
        );
      }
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
        <form onSubmit={submit('buy')} className="space-y-4">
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
              {!pix && <button className={button}>Gerar Pix de R$ 15</button>}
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
            <select
              aria-label="Regime"
              className={field}
              value={motor}
              onChange={(e) => {
                setMotor(e.target.value);
                setMessage('');
              }}
            >
              <option value="regular">Regime geral</option>
              <option value="simples">Simples Nacional</option>
            </select>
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
            <button className={button}>Calcular sem nova cobrança</button>
          </form>
        )}
      </fieldset>
      <p role="status" className="font-semibold">
        {busy ? 'Consultando…' : message}
      </p>
    </main>
  );
}
