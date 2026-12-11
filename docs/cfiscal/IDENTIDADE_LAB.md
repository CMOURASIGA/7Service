# Identidade de cliente: cadastro local por convite

**Escopo:** PR #33, PostgreSQL 16 descartável, sem Supabase operacional.

## Fluxo comprovado no laboratório

O operador local registra pedido sintético de R$ 15 por e-mail e CNPJ.
A confirmação fictícia é feita no terminal, separada das rotas HTTP.
O convite só é emitido após existir direito pago daquele cliente e CNPJ.
O token aleatório de 32 bytes vai exclusivamente à caixa postal em memória.
No PostgreSQL permanece somente o SHA-256 do token e sua expiração.

A pessoa recebe o token e, na interface web localhost, informa e-mail e
define a própria senha, com no mínimo 12 caracteres.
O resgate consome o token atomicamente na mesma transação que cria a conta.
O banco persiste salt aleatório e hash scrypt, nunca a senha em texto claro.
A coluna role aceita apenas customer. O usuário efetua o primeiro login
com a senha escolhida e recebe sessão assinada de cliente, distinta do admin.

Convites expirados, reutilizados ou de outro e-mail são recusados.
Uma conta existente é encaminhada para login, sem segundo convite.
Após reiniciar o processo, a identidade reidrata os hashes do PostgreSQL.
Direitos e relatórios continuam vinculados a customer_id e CNPJ.
Reconsulta do CNPJ já pago não cria Pix nem novo pedido.

## Operação manual totalmente local

Com um PostgreSQL **novo e descartável**, usar a configuração
documentada em JORNADA_WEB_ISOLADA.md e executar:

```bash
npm run dev:cfiscal-avulsa-web
```

No terminal da aplicação, usar os comandos nesta ordem:

```text
pedido novo@example.invalid 00000000000191
confirmar ID-DO-PEDIDO
convidar ID-DO-PEDIDO
caixa novo@example.invalid
```

Depois, abrir a URL 127.0.0.1 impressa no terminal, informar
`novo@example.invalid`, colar o token local, criar a própria senha
e entrar com o login recém-criado.

As duas contas sintéticas predefinidas permanecem disponíveis para
homologação da conta existente e da autorização cruzada.
Nenhum e-mail externo é enviado; a caixa funciona somente na máquina.

## Pontos de integração ainda necessários

A classe `AccessCustomerLabIdentity` reaproveita o formato de sessão
assinada do laboratório. Não é a autenticação operacional do Access.
Na implantação, substituir a instância de identidade e a sessão sintética
em `createCfiscalLabWeb` por resolução de usuário/tenant autenticado
do Access, com provisionamento e expiração na fonte de identidade real.

`CfiscalLabProvisioner` persiste apenas no schema `cfiscal_avulsa_lab`
do PostgreSQL descartável, criado pela fixture de testes.
O operador sintético não é um PSP, e a caixa local não substitui e-mail.
A integração real precisa conciliar o crédito independentemente,
vincular o cliente ao Access e disponibilizar entrega segura do convite.

A rota local é desabilitada por padrão e inacessível em produção/Vercel.
A AC014-R4, os pins oficiais e a homologação do Regime Regular permanecem
preservados. Não usar este fluxo com clientes ou CNPJ reais.

## Prova automatizada

`src/lib/cfiscal/avulsa/cfiscal-lab-provisioner.test.mjs` comprova
cadastro novo, conta existente, token expirado e acesso após reinício.
O job PostgreSQL 16 exige quatro testes aprovados, zero falhas
e zero testes ignorados.
