# CFiscal: laboratório transacional local SQLite

**Data:** 11/12/2026. **Estado:** aprovado somente para testes isolados; NÃO é candidata comercial integrada.

## Implementação

- `src/lib/cfiscal/avulsa/consulta-avulsa-sqlite.mjs`: adaptador SQLite Node >=22 para **banco local descartável**, sem APIs, sem Vercel, sem Supabase, sem PSP real e sem envio de e-mail.
- `src/lib/cfiscal/avulsa/consulta-avulsa-sqlite.test.mjs`: testes de negócio executáveis com `node:test`. Cada teste cria diretório e banco SQLite temporários, com limpeza ao finalizar.
- Comando: `npm run test:cfiscal-avulsa-sqlite` (ou `node --test src/lib/cfiscal/avulsa/consulta-avulsa-sqlite.test.mjs`).

## Integridade e concorrência

O adaptador usa `BEGIN IMMEDIATE`, `COMMIT` e `ROLLBACK` a cada mutação, chaves únicas e `foreign_keys=ON`, no arquivo SQLite segregado. Restrições:
- `orders.id` único e índice parcial `orders(customer, cnpj) WHERE state='pending'`.
- `credits.credit_id` único e `credits.order_id` único, impossibilitando reutilização do mesmo crédito entre pedidos.
- `rights PRIMARY KEY(customer, cnpj)` e `UNIQUE(order_id,credit_id)`; um único direito permanente por cliente autenticado + CNPJ normalizado.
- O cadastro de novo pedido consulta primeiro o direito existente; se existe, retorna reconsulta gratuita de R$ 0 sem Pix; se pendente, retorna o mesmo pedido.
- `reports` tem cliente e CNPJ vinculados à tabela `rights`, com chave de relatório única e leitura condicionada a verificação do proprietário.
- Comprovante apenas alimenta `receipts` com estado pendente; não libera direito.

**Regra de preço única:** R$ 15,00 (1500 centavos) apenas na primeira liberação por par cliente+CNPJ; reconsultas gratuitas independentemente do número de relatórios. CNPJ com/sem máscara é normalizado. Outro cliente ou outro CNPJ exige novo pagamento.

## Fronteiras de confiança

- `verifyAccessSession(session)` é callback **obrigatório**, com resultado `{authenticated:true,customerId,email}` somente após checagem confiável no Access. O cliente jamais envia `customerId` autorizado pelo corpo da requisição. O laboratório injeta identidades sintéticas em memória; integração real com cookie/token e papéis do Access **não foi realizada**.
- `verifyBankCredit(...)` é callback **obrigatório** do verificador do PSP/banco ou da conciliação auditada. O laboratório usa aprovador de teste explicitamente injetado. **Não representa confirmação bancária real.** Crédito com transação, valor e txid divergentes é negado; conciliação manual requer ID do extrato e pelo menos dois auditores.
- O convite é preparado em `outbox` em memória, sem SMTP. Só o hash SHA-256 do token fica no banco; token tem expiração, uso único e nenhum envio de senha. A conta existente segue para login.
- A conferência fiscal do relatório recebe `sourceData.documentsVerified` sintético; ainda exige integração confiável com documentos e motor fiscal; CNPJ isolado não comprova tributos.

## Evidências executadas no ambiente local

Execução: Node v22.16.0, `node:sqlite`, banco descartável em diretórios do sistema operacional.

| Caso | Resultado |
|---|---|
| Pedido único, Pix simulado R$15, comprovante pendente, reconsulta grátis | PASS |
| Persistência do direito após reinício e CNPJ diferente R$15 | PASS |
| Duas conexões sem pedido ou direito duplicados; crédito não reutilizável | PASS |
| Acesso cruzado e acesso anônimo bloqueados pelo adaptador Access | PASS |
| Comprovante divergente, valor/txid incorretos bloqueados | PASS |
| Convite único com expiração e caixa de saída local; conta existente | PASS |
| Dados fiscais insuficientes preservam direito e não geram relatório | PASS |
| Conciliação manual com extrato e duas pessoas, falha fechada | PASS |
| `BEGIN IMMEDIATE` impede escrita concorrente até rollback | PASS |

**Resultado:** 9/9 aprovados, 0 falhas, 0 ignorados. A prova exercitou SQLite local real, não Supabase, nem verificador bancário ou autenticação externos.

## Limites e próximo passo

Este SQLite local é **somente backend descartável de teste** e não deve ser exposto na internet. `node:sqlite` é experimental no Node 22; antes de integração multiusuária usar o padrão PostgreSQL já previsto no Access, com transações e índices únicos equivalentes. Não criar projetos Supabase adicionais nem usar banco operacional.

Faltam: implementar repositório PostgreSQL/RLS com isolamento real; conectar o verificador de sessão do Access; ligar confirmação PIX verificável/conciliador auditado e e-mail de teste; executar fluxo fiscal com documentos sintéticos no backend; executar E2E completo no ambiente segregado. Não há impedimento de hospedagem para seguir essa implementação local.

**Restrições preservadas:** não alteradas rotas AC014, R4 encerrada e seus sete casos aprovados; sem produção, sem dinheiro real, sem e-mails a clientes, sem alterações nos pins da Receita.
