'use client';
import Image from 'next/image';
import { useEffect, useState, type FormEvent } from 'react';

const field = 'block w-full rounded-lg border p-3';
const button = 'rounded-lg bg-brand-600 px-5 py-3 font-semibold text-white disabled:opacity-50';
type State = 'form' | 'reserved' | 'pending' | 'settled';
export default function GuestForm() {
  const [state, setState] = useState<State>('form');
  const [motor, setMotor] = useState('regular');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [pix, setPix] = useState('');
  const [qr, setQr] = useState('');
  async function run(action: string, data: Record<string, FormDataEntryValue | string> = {}) {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/cfiscal/guest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...data, action, motor }),
      });
      const result = await response.json();
      if (action === 'status' && response.status === 403) return;
      if (response.ok && ['reserved', 'pending', 'settled'].includes(result.status)) {
        setState(result.status);
        if (typeof result.pix === 'string') setPix(result.pix);
        if (
          typeof result.qr === 'string' &&
          /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(result.qr) &&
          result.qr.length <= 349551
        )
          setQr(result.qr);
        return;
      }
      if (result.status === 'void') {
        setPix('');
        setQr('');
      }
      setMessage(
        result.status === 'void'
          ? 'Este Pix expirou ou foi cancelado. Procure o suporte antes de tentar uma nova compra.'
          : result.status === 'warming'
            ? 'Aguarde o motor fiscal ficar pronto e tente novamente.'
            : result.status === 'wait'
              ? 'Aguarde alguns segundos antes de consultar novamente.'
              : result.status === 'resume'
                ? 'Há um pedido nesta sessão. Consulte o pedido existente.'
                : result.status === 'invalid'
                  ? 'Confira o nome, e-mail e CNPJ.'
                  : 'Não foi possível continuar. Se você já gerou um Pix, consulte o pedido existente antes de tentar novamente.',
      );
    } catch {
      setMessage('Não foi possível consultar o pedido. Tente novamente sem gerar outro Pix.');
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    // No payment is created on page load.
    const timer = setTimeout(() => void run('status'), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void run('start', Object.fromEntries(new FormData(e.currentTarget)));
  }
  return (
    <main className="text-foreground mx-auto max-w-3xl space-y-5 p-6">
      <h1 className="text-brand-700 text-2xl font-bold">Criar acesso ao CFiscal</h1>
      <p>
        Consulta e simulação para apoiar a conversa com a contabilidade. O resultado depende das
        informações fornecidas e não é apuração nem declaração fiscal.
      </p>
      <p>
        R$ 10 por novo CNPJ, com reconsultas para o mesmo acesso. A liberação depende da confirmação
        do pagamento e do e-mail.
      </p>
      {state === 'form' && (
        <form className="grid gap-4 sm:grid-cols-2" onSubmit={submit}>
          <label>
            Nome
            <input className={field} name="firstName" maxLength={80} required />
          </label>
          <label>
            Sobrenome
            <input className={field} name="lastName" maxLength={80} required />
          </label>
          <label>
            E-mail
            <input className={field} name="email" type="email" maxLength={254} required />
          </label>
          <label>
            CNPJ da consulta
            <input className={field} name="cnpj" inputMode="numeric" maxLength={18} required />
          </label>
          <label>
            Como apura IBS e CBS?
            <select className={field} value={motor} onChange={(e) => setMotor(e.target.value)}>
              <option value="regular">Regime regular</option>
              <option value="simples">Simples Nacional</option>
            </select>
          </label>
          <button className={button} disabled={busy}>
            Continuar
          </button>
        </form>
      )}
      {state === 'reserved' && (
        <section className="space-y-3">
          <p>
            Cadastro recebido. Confira o e-mail informado: ele será necessário para acessar após o
            pagamento.
          </p>
          <label>
            Como apura IBS e CBS?
            <select className={field} value={motor} onChange={(e) => setMotor(e.target.value)}>
              <option value="regular">Regime regular</option>
              <option value="simples">Simples Nacional</option>
            </select>
          </label>
          <button className={button} disabled={busy} onClick={() => void run('buy')}>
            Gerar Pix de R$ 10
          </button>
        </section>
      )}
      {state === 'pending' && (
        <section className="space-y-3">
          <h2 className="font-semibold">Aguardando confirmação</h2>
          {qr && (
            <Image src={qr} alt="QR Code Pix do pedido" width={220} height={220} unoptimized />
          )}
          {pix && (
            <label>
              Pix copia e cola
              <textarea className={field} readOnly value={pix} rows={4} />
            </label>
          )}
          <p>Use o mesmo pedido para acompanhar o pagamento. Não gere outra cobrança.</p>
        </section>
      )}
      {state === 'settled' && (
        <p role="status">
          Pagamento confirmado. A etapa de convite e primeiro acesso ainda precisa ser concluída.
        </p>
      )}
      {(state !== 'form' || message) && (
        <button
          className="text-brand-600 underline"
          disabled={busy}
          type="button"
          onClick={() => void run('status')}
        >
          Consultar pedido existente
        </button>
      )}
      {message && <p role="status">{message}</p>}
    </main>
  );
}
