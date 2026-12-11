# CFiscal / PR #33: roteiro GoTrue oficial isolado (pré-check fail-closed)

**Estado:** desligado por padrão. Apenas contas sintéticas e infraestrutura
descartável já disponível. Sem deploy/merge, Pix real, custos, Auth operacional,
SMTP externo ou AC014-R4. Não há autorização para instalar/baixar imagens.

## Comandos exatos

Na raiz do repositório, com Node 22 ou superior já instalado:

```powershell
$env:CFISCAL_ACCESS_GOTRUE_LAB_ENABLED = "true"
node scripts/cfiscal-access-gotrue-local.mjs --preflight
```

O script não instala nada, não inicializa Docker e não faz chamadas remotas.
Verifica exclusivamente: ambiente não produção, ausência de URLs operacionais
em variáveis, migrações originais do Access (`identities` e
`activate_identity_after_auth_atomic`), Docker e Compose já instalados,
imagens **já presentes no cache** (`postgres:16`, imagem oficial
`supabase/gotrue` ou `supabase/auth`, `axllent/mailpit` ou
`mailhog/mailhog`) e dependências Node previamente instaladas.

Se a imagem oficial não estiver disponível, o retorno inclui:
`CFISCAL_ACCESS_GOTRUE_PREFLIGHT=BLOCKED` e
`CFISCAL_ACCESS_GOTRUE_REASON=official_gotrue_image_not_cached`.
O código de saída é 2 e **não** há fallback para Supabase em nuvem.

Quando e somente quando **todos** os recursos e uma ativação isolada
homologável estiverem autorizados, o comando opcional é:

```powershell
node scripts/cfiscal-access-gotrue-local.mjs --run
```

O script só usa imagens já em cache, `docker compose --pull never`,
sem build, e rede Docker **internal**, impossibilitando saída para Internet.
`scripts/cfiscal-access-gotrue-local.compose.yml` configura:

- PostgreSQL 16 em `tmpfs`, somente host `127.0.0.1:54382`.
- GoTrue oficial com ligação interna ao PostgreSQL, somente
  `127.0.0.1:54381`.
- SMTP de captura Mailpit/MailHog, somente
  `127.0.0.1:54383` para consulta local da caixa.
- Segredos aleatórios efêmeros, gerados apenas no processo.
- Remoção de contêineres e volumes ao encerrar.

O arranque de contêineres **não equivale** à execução do fluxo Access.
O roteiro interrompe em seguida, com código 3,
`original_Access_activation_fixture_not_verified`, enquanto não existir
um ambiente de ensaio oficialmente autorizado para executar as migrações
originalmente necessárias ao RPC `activate_identity_after_auth_atomic`.

## Etapas da homologação operacional ainda não realizadas

A sequência a comprovar, sem implementar caminhos paralelos, é:

1. Inicializar **GoTrue real** contra PostgreSQL temporário e aplicar,
   na ordem correta, migrações originais do Access para `identities`,
   `invitations`, permissões RLS e
   `activate_identity_after_auth_atomic`.
2. Preparar a identidade `PENDING_INVITE` e enviar convite
   *somente* à caixa SMTP capturada na rede Docker interna.
3. Usar `/aceitar-convite`, validar o OTP com `verifyOtp`,
   permitir que o cliente defina sua senha com `updateUser` e
   completar **a implementação original** de `/api/auth/activate`.
4. Entrar em `/entrar`, validar `auth.getUser` e identidade
   `ACTIVE` pelo cookie SSR.
5. Validar `POST` e `GET /api/cfiscal/avulsa/session?cnpj=00000000000191`
   contra direito pago sintético por `auth_user_id`; valor R$0
   na reconsulta, R$15 apenas para novo CNPJ. Segunda conta sem direito
   deve ser recusada.
6. Evidenciar IDs e resultados **sanitizados**, registrar zero e-mails
   externos, zero Pix reais e descartar a bancada.

**Não apresentar estas etapas como executadas até existirem logs reais.**
As suítes de contrato SSR baseadas em mocks da PR #33 não substituem
esse ensaio, nem os 12 testes anteriores serão reexecutados como prova.

## Bloqueio objetivo

O último runner de autenticação da PR #33 registrou
`CFISCAL_GOTRUE_LOCAL=not_available`. O novo pré-check confirma
novamente o estado da bancada na revisão atual, sem fazer downloads.
A implantação de uma imagem oficial e a validação das migrações de
ativação originais exigem uma autorização distinta e **não serão feitas
silenciosamente**.

Este roteiro **não** altera a pinagem fiscal, o motor RTC, o
contrato de R$15/CNPJ ou o comportamento de reconsulta gratuita.
