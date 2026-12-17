# Ponte de identidade Access para consulta avulsa

**PR #33 / laboratório exclusivamente.** Não há deploy, Pix real, SMTP externo ou acesso a Supabase operacional.

## Contrato reutilizado

O Access usa autenticação Supabase via `createClient()` e
`supabase.auth.getUser()`, em `src/lib/auth/session.ts`.
Essa rotina exige `internal_users` ativo e função administrativa; ela
**não deve ser usada** como sessão de cliente CFiscal.

A ponte está em `src/lib/cfiscal/avulsa/access-auth-contract-bridge.mjs`,
com operações de provedor `getUser(token)`, `signInWithPassword`
e `createInvitedUser`. A ponte não possui tabela de senha,
não emite credenciais de cliente e não depende de admin.

O retorno autenticado precisa ter `data.user.id`, `data.user.email`
e e-mail confirmado (por `email_confirmed_at` no Supabase).
A ponte consulta exclusivamente
`cfiscal_avulsa_lab.access_customer_links(auth_user_id,customer_id)`.
O identificador `customer_id` vem do crédito confirmado/direito pago,
nunca de campo enviado pelo navegador.

## O único ponto de configuração para implantação

Substituir o `DisposableAccessAuthContract` injetado em
`new AccessCustomerContractBridge({ pool, auth, mailbox })`
por um adaptador da identidade de clientes **já autorizada** no Access,
que implemente as três operações acima. Em especial,
`createInvitedUser` deve respeitar a confirmação de e-mail e a política
de convite do provedor real; NÃO usar provisionamento administrativo
nem marcar e-mails como confirmados artificialmente.

`getUser` deve validar o token no provedor, não decodificá-lo localmente
sem verificar sua autenticidade. A ponte exige identidade verificada,
e busca vínculo estável com direito pago no PostgreSQL isolado.
Na integração operacional, reutilizar o serviço e a fonte autorizados
pelo Access, e não a tabela local `customer_accounts` de homologação.
Se o provedor real ainda não estiver configurado, a ponte permanece
desativada fora do laboratório.

## Fluxos comprovados sem recurso remoto

- Cliente novo: pedido com crédito sintético confirmado; convite local
  de uso único; senha no provedor descartável; login pelo contrato
  `getUser`; vínculo do usuário ao cliente estável; CNPJ pago livre
  para reconsulta e não pago bloqueado.
- Cliente existente: login válido no provedor; vinculação somente com
  direito pago e e-mail verificado; nenhum segundo cadastro de senha.
- Repetição, e-mail de outra conta, token adulterado, convite expirado
  ou conta sem direito não concedem consulta.
- A tabela comercial de senhas `customer_accounts` permanece vazia
  no fluxo da ponte. Senhas do mock são exclusivamente em memória.

## Evidência

`src/lib/cfiscal/avulsa/access-auth-contract-bridge.test.mjs` realiza
quatro testes HTTP com PostgreSQL 16 descartável.
O gate GitHub Actions `develop-quality-gates.yml` exige quatro passes,
zero falhas e zero testes ignorados, além da regressão de motor
Regime Regular em revisão oficial fixa no runner JDK25.

**Limitação explícita:** o contrato e a vinculação estão testados;
não houve login em um Supabase operacional nem provisionamento de contas
reais. A CI usa um provedor descartável com a mesma forma de retorno
`getUser`. A entrega não autoriza piloto externo.
