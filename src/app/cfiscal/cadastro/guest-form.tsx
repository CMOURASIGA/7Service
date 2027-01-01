'use client';
import Image from 'next/image';
import { useEffect, useRef, useState, type FormEvent } from 'react';

const field = 'block w-full rounded-lg border p-3';
const button = 'rounded-lg bg-brand-600 px-5 py-3 font-semibold text-white disabled:opacity-50';
type State = 'form' | 'reserved' | 'pending' | 'settled';
type WarmState = 'idle' | 'warming' | 'ready' | 'slow' | 'failed';
export default function GuestForm() {
  const [state, setState] = useState<State>('form');
  const [motor, setMotor] = useState('regular');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [warm, setWarm] = useState<WarmState>('idle');
  const [pix, setPix] = useState('');
  const [qr, setQr] = useState('');
  const polls = useRef(0);
  async function run(
    action: string,
    data: Record<string, FormDataEntryValue | string> = {},
    silent = false,
  ) {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/cfiscal/guest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...data, action, motor }),
      });
      const result = await response.json();
      if (action === 'status' && response.status === 403) {
        if (!silent)
          setMessage(
            'Nenhum pedido foi encontrado nesta sessão. Use a recuperação com o e-mail e CNPJ informados no cadastro.',
          );
        return;
      }
      if (response.ok && result.status === 'verification_requested') {
        setMessage(
          'Se o envio estiver disponível, você receberá um link para confirmar o e-mail. Abra-o neste navegador e volte ao pedido. Confira também o spam.',
        );
        return;
      }
      if (result.status === 'verify_email') {
        setMessage(
          'Confirme o e-mail do pedido antes de gerar o Pix. Use o botão de confirmação abaixo.',
        );
        return;
      }
      if (response.ok && result.status === 'recovery_requested') {
        setMessage(
          'Se o envio estiver disponível, você receberá um link para confirmar seu e-mail. Depois, poderá recuperar um pedido do mesmo e-mail e CNPJ. Verifique também o spam.',
        );
        return;
      }
      if (response.ok && result.status === 'recovered') {
        setState('reserved');
        setTimeout(() => void run('status'), 0);
        return;
      }
      if (response.ok && ['reserved', 'pending', 'settled'].includes(result.status)) {
        setState(result.status);
        if (action === 'status' && result.status === 'reserved')
          setMessage('Cadastro encontrado. Ainda não há Pix gerado para este pedido.');
        if (action === 'status' && result.status === 'pending' && !result.pix)
          setMessage(
            'Pedido encontrado. Aguarde a disponibilização do Pix e consulte novamente; não faça outro cadastro.',
          );
        if (typeof result.pix === 'string') setPix(result.pix);
        if (
          typeof result.qr === 'string' &&
          /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(result.qr) &&
          result.qr.length <= 349551
        )
          setQr(result.qr);
        return;
      }
      if (result.status === 'warming') {
        setWarm('warming');
        return setMessage(
          'Preparando o motor fiscal. Acompanhe aqui; o Pix não foi gerado nesta tentativa.',
        );
      }
      if (result.status === 'review') {
        return setMessage(
          'Ainda não foi possível confirmar o pedido anterior. Consulte novamente mais tarde; não gere nem pague outro Pix. Se precisar, recupere o pedido com o e-mail confirmado ou procure o suporte.',
        );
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
    const timer = setTimeout(() => void run('status', {}, true), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (state !== 'pending' || busy || polls.current >= 20) return;
    const timer = setTimeout(() => {
      polls.current += 1;
      void run('status');
    }, 15000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, busy]);
  useEffect(() => {
    if (warm !== 'warming' || state !== 'reserved') return;
    const controller = new AbortController();
    const waits = [8000, 12000, 16000, 20000, 25000, 30000, 30000, 30000];
    let timer: ReturnType<typeof setTimeout>;
    let attempt = 0;
    const check = async () => {
      try {
        const response = await fetch('/api/cfiscal/pix', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'wake', motor }),
          signal: controller.signal,
        });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok && result.ready === true) {
          setWarm('ready');
          setMessage('Motor fiscal pronto. Clique em Gerar Pix para continuar.');
        } else if (response.status === 503 && result.status === 'warming') {
          attempt += 1;
          if (attempt >= waits.length) {
            setWarm('slow');
            setMessage(
              'O motor está demorando mais que o esperado. Nenhum Pix foi gerado nesta tentativa.',
            );
          } else timer = setTimeout(check, waits[attempt]);
        } else {
          setWarm('failed');
          setMessage(
            'Não foi possível verificar o motor fiscal. Nenhum Pix foi gerado nesta tentativa.',
          );
        }
      } catch {
        if (!controller.signal.aborted) {
          setWarm('failed');
          setMessage(
            'Não foi possível verificar o motor fiscal. Nenhum Pix foi gerado nesta tentativa.',
          );
        }
      }
    };
    timer = setTimeout(check, waits[0]);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [warm, state, motor]);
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
            <select
              className={field}
              value={motor}
              onChange={(e) => {
                setWarm('idle');
                setMotor(e.target.value);
              }}
            >
              <option value="regular">Regime regular</option>
              <option value="simples">Simples Nacional</option>
            </select>
          </label>
          <button className={button} disabled={busy}>
            Continuar
          </button>
        </form>
      )}
      {state === 'form' && (
        <section className="space-y-3">
          <p>
            Já possui conta?{' '}
            <a className="text-brand-600 underline" href="/cfiscal/consulta">
              Entre no Access
            </a>{' '}
            e volte aqui para recuperar um pedido com o e-mail confirmado.
          </p>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run('recover', Object.fromEntries(new FormData(e.currentTarget)));
            }}
          >
            <label>
              CNPJ do pedido existente
              <input className={field} name="cnpj" required inputMode="numeric" maxLength={18} />
            </label>
            <button type="submit" className="text-brand-600 underline" disabled={busy}>
              Recuperar pedido com minha conta
            </button>
          </form>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run('recovery_email', Object.fromEntries(new FormData(e.currentTarget)));
            }}
          >
            <p>Sem acesso à conta? Peça um link para confirmar seu e-mail e recuperar o pedido.</p>
            <label>
              E-mail do pedido
              <input className={field} name="email" type="email" maxLength={254} required />
            </label>
            <label>
              CNPJ informado no pedido
              <input className={field} name="cnpj" inputMode="numeric" maxLength={18} required />
            </label>
            <button type="submit" className="text-brand-600 underline" disabled={busy}>
              Enviar orientação de recuperação
            </button>
          </form>
        </section>
      )}
      {state === 'reserved' && (
        <section className="space-y-3">
          <p>
            Cadastro recebido. Confirme o e-mail informado antes de gerar o Pix. Após abrir o link
            neste navegador, volte aqui e clique em Gerar Pix.
          </p>
          <button
            type="button"
            className="text-brand-600 underline"
            disabled={busy}
            onClick={() => void run('verify_email')}
          >
            Enviar link para confirmar meu e-mail
          </button>
          <label>
            Como apura IBS e CBS?
            <select
              className={field}
              value={motor}
              onChange={(e) => {
                setWarm('idle');
                setMotor(e.target.value);
              }}
            >
              <option value="regular">Regime regular</option>
              <option value="simples">Simples Nacional</option>
            </select>
          </label>
          <button
            className={button}
            disabled={busy || warm === 'warming' || warm === 'slow' || warm === 'failed'}
            onClick={() => void run('buy')}
          >
            {warm === 'warming' ? 'Preparando motor fiscal…' : 'Gerar Pix de R$ 10'}
          </button>
          {(warm === 'slow' || warm === 'failed') && (
            <button
              type="button"
              className="text-brand-600 underline"
              onClick={() => setWarm('warming')}
            >
              Verificar motor novamente
            </button>
          )}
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
        <section className="space-y-3" role="status">
          <p>
            Pagamento confirmado. Se já possui conta, entre com o e-mail informado. Caso contrário,
            verifique seu e-mail para ativar o acesso.
          </p>
          <a className="text-brand-600 underline" href="/cfiscal/consulta">
            Entrar ou verificar acesso
          </a>
          <button
            className="text-brand-600 block underline"
            disabled={busy}
            type="button"
            onClick={() => void run('invite_retry')}
          >
            Solicitar novamente a orientação de acesso
          </button>
          <p>Uma nova solicitação fica disponível após 15 minutos, sujeita a limite.</p>
        </section>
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
