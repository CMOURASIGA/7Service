# Conciliação independente de Pix: extrato sintético, somente laboratório

**Escopo:** PR #33, PostgreSQL 16 descartável, usuário e CNPJ fictícios.
Não recebe Pix, não consulta bancos, não usa credenciais reais ou ambiente operacional.

## Mecanismo

A rota web do cliente mantém o comprovante apenas como `receipt_unverified`.
O recebimento do comprovante nunca atualiza `rights` nem `orders.state`.
Nenhuma rota HTTP permite registrar um extrato, verificar crédito ou executá-lo.

O processo do servidor local cria uma credencial aleatória de operador
`reconciliation_operator` na memória. Somente o terminal do mesmo processo
consegue importar um lançamento sintético e conciliar. O adaptador
`CfiscalSyntheticStatementReconciler` usa duas tabelas novas do schema
descartável: `statement_credits` e `statement_audit`. Cada `credit_id`
é único; o lançamento não pode ser substituído ou reutilizado.

A conciliação chama o serviço transacional `ConsultaAvulsaPostgres.settle`
já existente, com `source=bank_statement_sandbox`, identificador do
extrato e dois identificadores distintos de revisão sintética.
O verificador só confirma se o lançamento estiver **settled**,
tiver exatamente **1.500 centavos**, identificador único, `txid` idêntico,
`order_id` idêntico, data de liquidação válida e pedido pendente ou
já pago com o mesmo crédito. O PostgreSQL mantém a unicidade de
`credits` e `rights(customer_id,cnpj)`; reprocessar a mesma confirmação
é idempotente, mas registrar duas vezes a referência é bloqueado.

Somente depois da confirmação, o cliente passa a ter direito daquele
CNPJ e o operador pode preparar o convite local. Outro cliente não
herda o acesso; uma reconsulta não gera novo Pix.

## Abrir o piloto de laboratório sem criar infraestrutura remota

Use uma instância **nova, local e descartável** de PostgreSQL 16 e um
banco vazio `cfiscal_avulsa_disposable`. Em terminal Bash, na raiz do
repositório 7Service:

```bash
npm ci
export CFISCAL_AVULSA_WEB_LAB_ENABLED=true
export CFISCAL_AVULSA_LAB_PG_URL='postgres://postgres:postgres_test_pw@127.0.0.1:5432/cfiscal_avulsa_disposable'
npm run dev:cfiscal-avulsa-web
```

O terminal informa o endereço de navegador `http://127.0.0.1:PORTA`.
Exemplo de sessão de operador local, usando apenas referências fictícias:

```text
pedido novo@example.invalid 00000000000191
```

Anote o **ID** e **TXID** impressos pelo comando. Depois:

```text
extrato ID credito-sintetico-001 TXID 1500 settled
conciliar ID credito-sintetico-001
convidar ID
caixa novo@example.invalid
```

No navegador local, informe o e-mail, resgate o token da caixa local,
escolha uma senha sintética e entre para consultar o CNPJ.
Ao repetir a consulta deste mesmo CNPJ, o valor é zero e nenhum novo
pedido Pix é criado. Para CNPJ diferente, haverá pedido de R$ 15
sintético. Sem motor RTC local verificado, a resposta fiscal aparece
como `engine_unavailable`, e nunca como cálculo real.

## Testes negativos reproduzíveis

Para um **novo pedido pendente**, inserir lançamentos separados com
referências distintas e depois tentar conciliar:

```text
extrato ID credito-pendente-002 TXID 1500 pending
conciliar ID credito-pendente-002
extrato ID credito-valor-003 TXID 1499 settled
conciliar ID credito-valor-003
```

Ambos são recusados sem liberar direito ou convite. Repetir o comando
`extrato` com a mesma referência rejeita a duplicação.
O comprovante pela rota web retorna estado pendente, sem concessão
de acesso. A trilha de auditoria guarda tentativas aceitas, rejeitadas
e reprocessadas no banco descartável.

## Regressões

`src/lib/cfiscal/avulsa/cfiscal-synthetic-statement.test.mjs` executa
quatro cenários com PostgreSQL 16 efêmero, via o serviço e a jornada
HTTP existente. A CI exige **4 testes executados, zero falhas e zero
ignorados**. As demais suítes Access, convite e RTC seguem ativas.

Este adaptador é um **fallback de conciliação sintética**, não um
conector bancário ou uma prova de pagamento real. A liberação comercial
depende de um extrato/PSP autêntico, autenticado e auditável no
ambiente autorizado, além dos demais controles do piloto.
