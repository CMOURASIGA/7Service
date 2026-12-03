import Link from 'next/link';
import { redirect } from 'next/navigation';

import { CfiscalCommercialWorkspace } from '@/features/cfiscal/components/commercial-workspace';
import { resolveCfiscalAccess } from '@/lib/cfiscal/entitlement-server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'CFiscal comercial | Access' };

/**
 * Portal comercial: a verificacao acontece em Server Component a cada pedido.
 * A demonstracao publica continua independente e nao recebe credenciais.
 * Nao incorpora os recursos fiscais estaticos enquanto nao houver API
 * comercial protegida por sessao no servidor.
 */
export default async function CfiscalCommercialPage() {
  const decision = await resolveCfiscalAccess();
  if (!decision.authorized && decision.reason === 'unauthorized') redirect('/entrar');

  if (!decision.authorized) {
    const descriptions: Record<string, string> = {
      not_licensed: 'Nenhuma licenca comercial ativa foi encontrada para esta conta.',
      no_valid_entitlement: 'A licenca nao cumpre os criterios de vigencia, associacao e aceite.',
      identity_not_registered: 'Sua identidade precisa estar ativa no Access.',
      commercial_flow_disabled: 'O ambiente comercial permanece desativado para homologacao.',
    };
    return (
      <main className="mx-auto max-w-2xl space-y-5 p-8">
        <h1 className="text-2xl font-semibold">CFiscal | Acesso comercial</h1>
        <p role="status" className="rounded border p-4">
          {descriptions[decision.reason] ??
            'Nao foi possivel validar seu direito de acesso. O sistema bloqueou a area comercial por seguranca.'}
        </p>
        <p>O pagamento nao esta habilitado neste ambiente.</p>
        <Link href="/meus-sistemas" className="underline">
          Voltar para meus sistemas
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-2xl space-y-5 p-8">
      <h1 className="text-2xl font-semibold">CFiscal | Acesso comercial</h1>
      <p role="status">Licenca CFiscal de sete dias validada pelo Access.</p>
      <p>
        Vigencia ate:{' '}
        <time dateTime={decision.expiresAt}>
          {new Date(decision.expiresAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
        </time>
      </p>
      <CfiscalCommercialWorkspace />
      <p>
        A demonstracao publica do CFiscal continua separada. Os XMLs, clientes e demais
        dados fiscais da versao demonstrativa permanecem somente no navegador do usuario.
      </p>
      <Link href="/meus-sistemas" className="underline">
        Voltar para meus sistemas
      </Link>
    </main>
  );
}
