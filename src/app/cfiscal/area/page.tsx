'use client';
import { useState, useEffect } from 'react';
import Link from 'next/link';
import Operation from './operation';
export default function Area() {
  const [selection, setSelection] = useState<{ company: string; regime: string } | null>(null);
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
  if (selection) return <Operation {...selection} />;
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
