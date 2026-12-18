'use client';
import { useState, useEffect } from 'react';
import Link from 'next/link';
import Operation from './operation';
import Plan from './plan';
export default function Area() {
  const [selection, setSelection] = useState<{ company: string; regime: string } | null>(null);
  const [view, setView] = useState<'plan' | 'note'>('plan');
  const [message, setMessage] = useState('Verificando acesso…');
  useEffect(() => {
    let active = true;
    async function verify() {
      try {
        const { cnpj, motor } = JSON.parse(sessionStorage.getItem('cfiscal.selection') || '{}');
        if (!/^\d{14}$/.test(cnpj || '')) {
          if (active) setMessage('Verifique o acesso ao CNPJ antes de consultar.');
          return;
        }
        const res = await fetch('/api/cfiscal/pix', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'area', cnpj }),
        });
        const data = await res.json();
        if (!active) return;
        if (res.ok && data.status === 'ready' && data.cnpj === cnpj)
          setSelection({ company: data.cnpj, regime: motor === 'simples' ? 'simples' : 'regular' });
        else
          setMessage(
            res.status === 403 || res.status === 401
              ? 'Acesso não confirmado para este CNPJ.'
              : 'Não foi possível verificar o acesso.',
          );
      } catch {
        if (active) setMessage('Não foi possível verificar o acesso.');
      }
    }
    void verify();
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', restore);
    return () => {
      active = false;
      window.removeEventListener('pageshow', restore);
    };
  }, []);
  if (selection)
    return (
      <>
        <nav
          aria-label="Ferramentas do CFiscal"
          className="mx-auto flex max-w-6xl flex-wrap gap-2 px-6 pt-6"
        >
          <button
            type="button"
            aria-pressed={view === 'plan'}
            onClick={() => setView('plan')}
            className="border-border aria-pressed:bg-brand-600 rounded-lg border px-4 py-2 aria-pressed:text-white"
          >
            Planejar 2027
          </button>
          <button
            type="button"
            aria-pressed={view === 'note'}
            onClick={() => setView('note')}
            className="border-border aria-pressed:bg-brand-600 rounded-lg border px-4 py-2 aria-pressed:text-white"
          >
            Conferir nota ou XML
          </button>
        </nav>
        <main hidden={view !== 'plan'} className="mx-auto max-w-6xl px-6 py-5">
          <Plan />
        </main>
        {view === 'note' && <Operation {...selection} />}
      </>
    );
  return (
    <main className="mx-auto max-w-xl space-y-4 p-8">
      <h1 className="text-brand-700 text-xl font-bold">CFiscal</h1>
      <p role="status">{message}</p>
      <Link href="/cfiscal/consulta" className="text-brand-600 underline">
        Verificar acesso
      </Link>
    </main>
  );
}
