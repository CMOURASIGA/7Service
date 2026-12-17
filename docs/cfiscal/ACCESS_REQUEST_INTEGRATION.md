# Encaixe operacional Access na jornada CFiscal, PR #33

**Status:** branch comercial em rascunho. Endpoint Next.js desabilitado por padrão. Dados de laboratório exclusivamente sintéticos. Sem deploy/merge, Supabase operacional, e-mails externos ou Pix real.

## Código de integração no contexto da requisição

- `src/app/api/cfiscal/avulsa/session/route.ts`: endpoint Next.js. `GET` verifica direito por CNPJ, **sem gerar pedido ou direito**; `POST` vincula uma conta Access já ativada a um direito pago existente, sem criar cobrança. `GET` pago retorna 0 centavos; não pago retorna 1500 centavos, apenas como informação.
- `src/lib/auth/cfiscal-operational-provider.ts`: usa `createClient()` do `src/lib/supabase/server.ts`, original do Access, **dentro da requisição SSR**. Obtém token dos cookies pelo `auth.getSession()` somente para transporte e, antes de confiar na identidade, verifica o token no serviço Auth com `auth.getUser(token)`. Depois exige `identities.status=ACTIVE` pelo cliente SSR; nenhum login pendente de convite é autorizado. O endpoint exige que esse acesso à linha própria de identidade seja permitido pela política de RLS do ambiente descartável.
- `AccessCustomerContractBridge`: permanece o contrato aprovado para `auth_user_id → customer_id` em `cfiscal_avulsa_lab.access_customer_links`. O `customer_id` vem da ordem paga e de identidade verificada, não dos campos enviados pelo navegador. Uma conta sem direito ao CNPJ não recebe autorização.
- A rotina original do Access de aceitar convite continua `/aceitar-convite` com OTP, `auth.updateUser({password})` e `/api/auth/activate`. Nenhuma nova senha, cadastro de usuário ou alternativa `signUp` foi criada.

## Gate obrigatório antes de qualquer conexão

`CFISCAL_ACCESS_OPERATIONAL_AUTH_ENABLED=true` e `CFISCAL_AVULSA_WEB_LAB_ENABLED=true` somente em modo não produção, sem Vercel, com:
- `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:PORTA/` e chave pública local da instância Auth explicitamente aprovada.
- `CFISCAL_AVULSA_LAB_PG_URL=postgres://USUARIO:SENHA_SINTETICOS@127.0.0.1:PORTA/cfiscal_avulsa_disposable`

O endpoint rejeita serviços remotos ou bancos com nome diferente, e não abre conexão antes de verificar o gate. Esta configuração é exclusiva do ambiente descartável e **não pode** apontar para infraestrutura operacional.

O endpoint não participa do candidato Windows, que continua exclusivamente sintético.

## Verificações concluídas e limites

Testes focalizados em:
- gates recusados por padrão e banco remoto rejeitado;
- cookies de cliente Access validados por `getUser(token)` e identidade `ACTIVE`;
- convite `PENDING_INVITE`, sessão inválida e usuário não confirmado negados;
- `POST` usa exclusivamente UID verificado para vincular direito já pago;
- `GET` não cria crédito, link ou pedido;
- um CNPJ pago retorna `amountCents=0`; o mesmo CNPJ não pago por outro cliente continua `amountCents=1500`;
- mismatch do UID verificado negado.

**Não foi executado o fluxo real GoTrue de convite, ativação e login.**
O runner anteriormente retornou `CFISCAL_GOTRUE_LOCAL=not_available`. A ausência de imagem local aprovada impede afirmar homologação operacional de senha, OTP ou ativação. Não foi criado recurso remoto, baixada imagem, nem alterada configuração operacional.

**Pré-requisito exato para o único ensaio operacional faltante:** disponibilizar localmente (com autorização independente) GoTrue com PostgreSQL descartável e caixa postal local, mais o esquema Access `identities` com RLS que permita à própria identidade autenticada ler seu status `ACTIVE` após o fluxo original `/api/auth/activate`. Só então um teste real pode percorrer OTP → senha → ativação → login → `POST /api/cfiscal/avulsa/session?cnpj=...` → `GET` gratuito e isolamento do segundo cliente.

A ausência desse serviço não interfere no motor fiscal RTC fixado nem nas regras comerciais de R$ 15 por CNPJ e gratuidade das reconsultas. NÃO utilizar a suíte sintética existente para declarar esse trecho operacional aprovado.
