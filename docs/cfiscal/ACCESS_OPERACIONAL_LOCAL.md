# Access operacional para CFiscal, preparação isolada e impedimento reproduzível

**PR #33 em rascunho**, parte da branch comercial, sem merge, deploy, Supabase operacional,
serviço remoto, Pix real, SMTP externo, alteração de pins ou AC014-R4.

## Código original reaproveitado

- `src/app/entrar/page.tsx` autentica clientes com
  `createClient().auth.signInWithPassword({ email, password })`.
- `src/lib/supabase/server.ts` cria o cliente SSR existente a partir da sessão
  do request Next e cookies, usando exclusivamente a chave pública anon.
- `src/app/api/auth/internal-access/route.ts` confirma `auth.getUser()` e
  **separa a administração**, exigindo `requirePermission()`.
- `src/features/auth/components/set-password-form.tsx` utiliza o **fluxo
  original de convite**: `verifyOtp` ou link confirmado,
  `updateUser({ password })`, depois `/api/auth/activate`.
- `src/app/api/v1/identity/self/route.ts` verifica o bearer com
  `auth.getUser(token)` e confirma uma linha de `identities` ACTIVE.

O novo `src/lib/auth/cfiscal-operational-provider.ts` utiliza
**a mesma fábrica `createClient` do Access**, não replica senhas nem
implementa um novo provedor. Os métodos `getUser(token)` e
`signInWithPassword` só delegam ao cliente SSR original. Nunca usa
`service_role`, `auth.admin`, `internal_users` ou um papel administrativo.

Os direitos do CFiscal continuam restritos à tabela segregada
`access_customer_links(auth_user_id,customer_id)` do PostgreSQL descartável
e são resolvidos pela ponte `AccessCustomerContractBridge` **após**
identidade validada; o `customer_id` não vem do e-mail do formulário.
O adaptador sintético `DisposableAccessAuthContract` permanece
exclusivamente nos comandos de laboratório Windows já homologados.

## Bloqueio operacional exato, não substituído por simulação

O serviço real GoTrue/Supabase Auth, as tabelas Access `identities` e a
ativação original `/api/auth/activate` **não estão inicializados** no
runner de integração efêmero que já oferece PostgreSQL 16. Não há
confirmação de que existe uma imagem GoTrue no cache do runner.
Não há SMTP local de convite associado a esse serviço autorizado.

Por isso `createInvitedUser` do adaptador **não** chama
`auth.signUp` nem `auth.admin.createUser`, pois isso seria um
segundo fluxo e poderia ativar uma identidade sem as verificações
originais. Ele devolve
`access_original_invitation_activation_service_required`
até que o Access Auth local e sua ativação estejam disponíveis em
infraestrutura explicitamente autorizada.

O **único encaixe operacional de autenticação** é a injeção do objeto
retornado por `createCfiscalOperationalAccessProvider()` como `auth`
na ponte já existente `AccessCustomerContractBridge`, **dentro de
um request Next.js**. A implementação não tenta usá-lo na CLI Node nem
no demo Windows, pois `createClient` depende do cookie SSR Next.
A autorização por direito continua no PostgreSQL segregado já existente.

## Gate de habilitação

A função `assertCfiscalOperationalAccessLabConfig` nega acesso por
padrão. Para **laboratório local já aprovado**, exige:

- `CFISCAL_ACCESS_OPERATIONAL_AUTH_ENABLED=true`
- `CFISCAL_AVULSA_WEB_LAB_ENABLED=true`
- `APP_ENV=development` e `NODE_ENV` diferente de production
- `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:PORTA/` ou localhost
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` **da instalação local descartável
  explicitamente autorizada**, não credenciais operacionais.

São recusados URLs remotas, HTTPS, credenciais na URL, Vercel,
ambiente de produção e ausência de chave pública local.
Não ative essas variáveis para um Supabase operacional.

## Provas executáveis sem servidores externos

`src/lib/auth/cfiscal-operational-provider.test.ts` valida:
- gate desabilitado, URL remota e produção recusadas;
- `getUser(token)` delegado ao método original do cliente SSR;
- login delegado a `signInWithPassword` (sem `customer_id` do browser);
- convite operacional bloqueado, sem `signUp` nem método administrativo.

A suíte simula **somente a superfície da fábrica SSR**, para testar
encaminhamento e bloqueios de configuração; ela **não afirma que um
GoTrue real foi iniciado**, que uma senha foi verificada por GoTrue ou
que um convite operacional foi concluído.

O workflow de gate consulta **apenas o cache local de imagens Docker**
no runner, sem pull ou criação de serviço. Caso a imagem GoTrue não
esteja disponível, registra `CFISCAL_GOTRUE_LOCAL=not_available`.
Não faz fallback para um projeto Supabase externo.

GO somente para o adaptador e seus bloqueios de configuração.
NO GO para declarar identidade operacional end-to-end sem GoTrue local
e ativação original de convites Access.
