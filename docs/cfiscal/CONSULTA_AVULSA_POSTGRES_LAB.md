# CFiscal consulta avulsa | Integração PostgreSQL isolada

**11/12/2026. Candidata técnica, não homologada de ponta a ponta. Sem deploy em produção.**

## Arquivos

- `tests/integration/fixtures/cfiscal-avulsa-postgres.sql`: schema `cfiscal_avulsa_lab` no PostgreSQL descartável de teste, sem usar migrations do Supabase operacional.
- `src/lib/cfiscal/avulsa/consulta-avulsa-postgres.mjs`: adaptador transacional que recebe uma Pool PG, um resolvedor de identidade do Access e um verificador independente de crédito.
- `src/lib/cfiscal/avulsa/consulta-avulsa-postgres.test.mjs`: regressão E2E de laboratório com dados sintéticos.
- `scripts/cfiscal-avulsa-postgres-local.mjs`: entrada CLI do cliente sintético, exercita pedido, recibo, confirmação fictícia, convite na outbox local, relatório sintético e reconsulta gratuita.

## Requisitos de execução

O projeto já inclui `pg` em devDependencies e `tests/integration/setup.ts` com infraestrutura PostgreSQL efêmera. Este caso usa exclusivamente uma conexão local separada, **não** as variáveis de conexão do projeto operacional:

```bash
# Exemplo. Utilize somente uma instância PostgreSQL local criada para testes.
export CFISCAL_AVULSA_LAB_PG_URL='postgres://lab:senha-local@127.0.0.1:5432/cfiscal_avulsa_disposable'
npm ci
npm run test:cfiscal-avulsa-postgres
node scripts/cfiscal-avulsa-postgres-local.mjs
```

Se `CFISCAL_AVULSA_LAB_PG_URL` não estiver definido, os testes PostgreSQL são marcados como **SKIP**, e isso **não** é aprovação. O script de CLI se recusa a executar; ambos rejeitam hostname não local. Não apontar para Supabase ou banco compartilhado, pois os testes limpam as tabelas `cfiscal_avulsa_lab`.

## Fluxo e invariantes

1. Identidade `session` é resolvida por `resolveAccessIdentity`, nunca por `customerId` arbitrário do usuário. A integração presente usa resolvedor sintético de teste; uma sessão real do Access ainda exige adaptador verificável.
2. `order` normaliza CNPJ, trava por `customer+CNPJ` com advisory lock transacional; o primeiro pedido custa 1500 centavos, reabertura do pedido pendente usa o mesmo ID e direito já pago devolve `amount_cents=0`, sem novo Pix.
3. `pix` fornece apenas intenção sintética, `receipt` guarda hash do comprovante como pendente, jamais libera.
4. `settle` é reservado ao operador verificador. O verificador é injetado e precisa confirmar independentemente o crédito; em seguida a transação insere crédito e direito único por cliente/CNPJ, atualiza pedido e grava auditoria. Não expor essa operação como endpoint cliente.
5. `account` encaminha conta existente ao login ou cria convite único com token expirável, persistindo somente hash e evento/outbox local. Nenhum SMTP é chamado, nenhuma senha é enviada.
6. `report` valida identidade, direito e dados fiscais, grava relatório e limitações no escopo cliente+CNPJ; `readReport` aplica as mesmas condições. Reconsulta pode criar outro relatório gratuitamente.
7. Todas as tabelas novas estão em schema isolado. `REVOKE ALL` de `PUBLIC` evita acesso direto; a Pool de serviço de teste deve ter grants específicos. Autenticação e autorização de usuário final pertencem ao Access, não ao cliente SQL.

## Teste de aceite preparado

| Caso | Critério |
|---|---|
| Pedido + Pix R$ 15 | Primeiro CNPJ do cliente, uma só cobrança |
| Comprovante enviado | Permanece pendente |
| Crédito não confirmado | Sem direito |
| Crédito sintético independente | Direito persistente |
| Convite local/conta existente | Token único e expirável, sem senha |
| Relatório com documento sintético | Relatório com escopo e limitações |
| Reconsulta mesmo CNPJ | R$ 0, sem novo pedido nem Pix |
| Concorrência | Uma ordem pendente; um direito; crédito não reutilizável |
| Reinício do adaptador | Direito continua no PostgreSQL |
| Acesso anônimo ou outro cliente | Negado, inclusive relatório |
| Outro CNPJ | Novo pedido de R$ 15 |
| Auditoria | Eventos para compra, Pix, crédito, convite e relatório |

## Evidência e limites observados

A infraestrutura desta sessão possui Node v22, mas não disponibiliza `postgres`, `pg_ctl` ou `psql`, e não foi criada nenhuma instância remota. O adaptador foi verificado sintaticamente; **não foi possível rodar a suíte PostgreSQL nem o fluxo CLI contra um banco real nesta sessão**. Portanto, não há alegação de GO para transações PostgreSQL ou E2E integrada.

O mecanismo de sessão atual do Access em `src/lib/auth/session.ts` é administrativo, exige `internal_users` ativo e papel interno. **Não deve ser reutilizado diretamente para os clientes do CFiscal**. Falta plugar uma identidade de cliente de teste confiável no contrato `resolveAccessIdentity`, depois validar a implementação de sessão/convites do Access. O motor fiscal real também não foi invocado: o documento e a resposta são sintéticos.

**Próxima peça concreta**: executar a regressão no PostgreSQL efêmero já previsto em `tests/integration/setup.ts`, conectar a autenticação real de cliente e validar no navegador em ambiente segregado. Nenhuma decisão de hospedagem é pré-requisito para rodar este teste.

**Preservado:** SQLite anterior e seus 9 casos, AC014-R4 encerrada com sete aprovados, versão Receita fixada; sem PIX real, SMTP externo, credencial real, alteração de banco operacional ou produção.
