# CFiscal | Comercial no Access sem banco próprio do CFiscal

**Versão:** 2026-12-02 | **Branch:** develop
**Situação:** implementação versionada, não homologada para cobrança ou licença real.

## Arquitetura confirmada
- CFiscal: navegador, LocalStorage, múltiplas empresas analisadas, XMLs e relatórios locais. **Não existe nem será criado Supabase exclusivo do CFiscal.**
- Access Management Service: repositório central que já possui autenticação e persistência de `identities`, `clients`, `client_memberships`, `products` e `user_product_access`; metadados comerciais CFiscal ficam no **mesmo banco central do Access**, quando aprovados.
- Google Drive: pasta restrita `termo`, comprovante de aceite gerado via Apps Script, integração HTTP homologada com dados sintéticos.
- Mercado Pago: Orders API, cobrança única R$ 100, renovação manual; pagamento ainda desabilitado.

## Componentes preparados
- `20261202180000_cfiscal_weekly_checkout.sql`: metadados comerciais de pedido, versão de termos, aceite, notificações e licenças.
- `20261202193000_cfiscal_finalize_paid_order.sql`: função transacional `cfiscal_finalize_paid_order(order_uuid, mp_order_id)`.
- `src/app/api/webhooks/mercadopago/route.ts`: reconciliação server-to-server com MP e invocação do RPC somente quando há pagamento validado e 3 flags ativas.
- `src/app/api/cfiscal/entitlement/route.ts`: consulta nominal ao direito de acesso, com datas no servidor e recibo arquivado.
- `src/app/api/cfiscal/orders/route.ts`, `terms/accept`, `terms/archive`, `checkout`: fluxo comercial preparado, desabilitado.
- `src/app/api/cfiscal/diagnostics/archive/route.ts`: diagnóstico sintético do Access para o Drive aprovado manualmente.

## Garantias de finalização transacional
- Única ativação por pedido (`unique(order_id)`).
- Bloqueio de linha do pedido e da identidade para serializar compras simultâneas.
- Valida valor R$ 100, BRL, plano semanal, identificador da Order MP, comprador ativo, vínculo com cliente e comprovante de aceite arquivado.
- Se houver uma licença ativa, nova compra confirmada inicia um **novo** período de 168 horas no vencimento anterior, evitando perda de dias.
- RPC usa `SECURITY DEFINER`, invocação restrita ao `service_role`, sem acesso público via PostgREST.
- A validação do status financeiro deve ocorrer no backend, por consulta direta à API Orders antes do RPC.

## Bloqueios para produção
1. **Migration não aplicada** ao banco principal do Access. O usuário não autorizou mutação do ambiente operacional; não criar banco separado do CFiscal.
2. **Reembolso, cancelamento e contestação**: a revogação por status `refunded`, `canceled` e `processed/partially_refunded` foi preparada no RPC `cfiscal_revoke_order` (migration `20261202200000_cfiscal_revoke_order.sql`) e webhook, porém **não foi homologada** em banco. Contestação/chargeback por eventos próprios ainda exige mapeamento oficial. Sem liberação para cobrança real.
3. **Confirmar payload real da Orders API** em ambiente de teste seguro e credenciais válidas; validar campos retornados, seller e application ID. Segundo a documentação do Mercado Pago, certas operações de Orders API exigem usuários de teste com credenciais adequadas, e não são equivalentes ao antigo Checkout Preferences. Confirmar `status_detail='accredited'` e `transactions.payments[].status='processed'` antes de conceder acesso; reembolso parcial não pode ser aceito como pagamento integral.
4. **Termos jurídicos definitivos**: criar versão vigente com hash real, revisar aceites e políticas de privacidade e reembolso. Teste anterior empregou hash sintético `aaaaaaaa...`.
5. **Persistência comercial na UI**: ligação do CFiscal ao Access para login e proteção do processamento e das telas. LocalStorage não pode ser autoridade sobre licença ou vencimento.
6. **Idempotência e reprocessamento de eventos**: validar Webhook em duplicidade, eventos fora de ordem e correção em caso de falha ao atualizar o status do evento após RPC.
7. Testes em ambiente isolado ou com estratégia segura de homologação do banco Access. Não aplicar migration com dados reais apenas para testar.

## Feature flags mantidas desligadas
- `CFISCAL_CHECKOUT_ENABLED`
- `CFISCAL_ARCHIVE_ENABLED`
- `CFISCAL_LICENSE_ACTIVATION_ENABLED`

Não alterar estas variáveis até aprovação do roteiro comercial. Não criar novo Supabase para o CFiscal.

## Cenários essenciais de homologação
| ID | Cenário | Resultado |
|---|---|---|
| AC-COM-01 | Pedido pendente | Licença não concedida |
| AC-COM-02 | Pedido confirmado por API Orders e termos arquivados | Exatamente 168h |
| AC-COM-03 | Webhook repetido | Mesmo licenseId e mesmo vencimento |
| AC-COM-04 | Duas compras confirmadas simultaneamente | Períodos sequenciais, sem sobreposição |
| AC-COM-05 | Renovação manual antes do vencimento | Nova vigência começa no vencimento antigo |
| AC-COM-06 | Sem aceite, comprador suspenso ou vínculo inativo | Falha, nenhuma licença |
| AC-COM-07 | Reembolso/chargeback | Revogação ou suspensão e bloqueio de acesso |
| AC-COM-08 | Usuário manipula hora no navegador ou LocalStorage | Nenhum acesso indevido |
| AC-COM-09 | Uma licença, múltiplos CNPJs analisados | Permitido, sem mistura de dados |

## Alterações versionadas nesta etapa
- `20261202193000_cfiscal_finalize_paid_order.sql`: ativa licença com `FOR UPDATE` e 168h exatas por pedido.
- `20261202200000_cfiscal_revoke_order.sql`: revoga licença em reembolso ou cancelamento confirmado.
- `mercado-pago-orders.ts`: valida owner da Order e rejeita `status_detail='partially_refunded'` como crédito integral.
- `webhooks/mercadopago/route.ts`: integra finalização/revogação por RPC com autenticação de webhook e flags desligadas.
- Nenhuma migration aplicada, nenhum segredo exposto, nenhum pagamento enviado à API Orders.
- Tentativa de publicar a última `develop` recebeu novamente Vercel **HTTP 402** por limite diário de deployments. O commit final ainda precisa ser compilado e homologado; deploy READY de commit anterior não confirma esta versão.

## Homologação preparatória em 02/12/2026 (somente leitura)
Adicionada rota `GET /api/cfiscal/diagnostics/commercial-readiness`, de uso restrito a operador interno com `clients.view`. Verifica apenas a existência das cinco tabelas de metadados comerciais no banco **central do Access**, com `SELECT id LIMIT 0` sem ler qualquer registro.
Retorna `readOnly:true`, `accessDatabase.schemaAvailable`, disponibilidade individual de tabelas, flags comerciais e `commercialGoLiveApproved:false`. Não gera pedidos nem concede licenças.
**Esperado no estado atual:** `schemaAvailable:false` (migrations não aplicadas) e `allCommercialFlagsDisabled:true`.
Se o schema estiver ausente, o teste transacional real fica **bloqueado**; testes unitários existentes não substituem execução SQL e webhook integrado.
O roteiro de aplicação de migrations deverá usar a própria infraestrutura central do Access, somente após aprovação explícita de mudança, estratégia de homologação reversível e validação dos riscos de cobrança. Não criar banco próprio para CFiscal.

## Banco central do Access instalado, 02/12/2026
Autorização explícita do responsável: criar estruturas comerciais no banco do Access antes de depender do deploy. **Aplicadas com sucesso** três migrations na infraestrutura central existente `mwsqzumudqoqlhwlwquf`, sem criar Supabase próprio do CFiscal:
1. `cfiscal_weekly_checkout_access_central`: 5 tabelas comerciais, índices, restrições, RLS e acesso apenas `service_role`.
2. `cfiscal_finalize_paid_order_access_central`: função transacional de licença por 168 horas, compra repetida e renovação manual.
3. `cfiscal_revoke_paid_order_access_central`: função de revogação por reembolso e cancelamento.
Foi aplicada restrição de banco mais forte do que a primeira migration original: `CHECK (ends_at = starts_at + interval '168 hours')`. A migration versionada no GitHub foi atualizada para corresponder exatamente à mudança executada.

### Testes transacionais diretos no PostgreSQL
Teste executado em **transação BEGIN / ROLLBACK** com uma identidade e membership ativos previamente existentes, sem uso de pagamento real, criando dois pedidos e aceites **sintéticos** exclusivamente na transação:
- Sem arquivo de aceite arquivado: falha `cfiscal_terms_not_archived`.
- Primeiro pagamento simulado, por chamada interna de teste ao RPC: `activated`; duração exatamente 168 horas.
- Mesmo pedido repetido: `already_processed` com mesmo `licenseId`.
- Renovação antecipada: início do novo período igual ao término do anterior.
- Reembolso simulado: `reversed` e licença `REVOKED`.
- Evento repetido de reembolso: `already_reversed`.
- Tentativa de ativação após refund: rejeitada com `cfiscal_order_not_payable`.
O bloco SQL concluiu sem erro e toda a massa sintética foi revertida. Leitura após a transação confirmou **zero registros em todas as 5 tabelas comerciais**.

### Segurança
- Verificado: `anon_execute=false`, `authenticated_execute=false`, `service_execute=true` nas duas funções.
- Verificado: RLS habilitado em todas as cinco tabelas, com permissões diretas a `anon` e `authenticated` revogadas.
- Auditor de segurança Supabase sinalizou INFO `rls_enabled_no_policy` para essas tabelas. Neste cenário é intencional: **nenhuma política pública deve existir**; toda leitura/escrita ocorre via backend protegido e `service_role`. Não adicionar policy permissiva para eliminar aviso informativo.
- Flags comerciais da Vercel continuam desligadas. Banco pronto não significa fluxo de pagamento homologado.
- Não foi feita alteração no conteúdo de tabelas existentes de outros produtos.
- **Ainda pendente**: testar cenários integrados com API Orders (sem pagamento real), idempotência de webhooks, conferência da versão jurídica do contrato e validação via UI/Access, após deploy disponível.

## HOM-CFISCAL-DB-002 | Testes negativos diretamente no Access (02/12/2026)
Executado `tests/database/cfiscal-commercial-rollback.sql` no banco central já existente, em `BEGIN/ROLLBACK`, sem criar contas ou banco do CFiscal. SQL concluído sem erro.
- ID de Order divergente → recusado `cfiscal_order_mismatch`.
- Remoção temporária de vínculo ativo (dentro do rollback) → recusado `cfiscal_membership_inactive`.
- Inserção de período com 169h → recusada pela constraint de duração exata.
- Ativação de Order sintética com aceite sintético marcado `ARCHIVED` → licença com 168h exatas, uma por pedido.
- Reembolso sintético → licença `REVOKED`.
- A verificação de permissões confirma RLS `true` nas 5 tabelas; `anon` e `authenticated` não possuem `SELECT`; `service_role` possui `SELECT`.
- **Atenção:** os testes chamam a função de finalização diretamente para simular uma confirmação financeira. **Não provam** operação real da API Orders, pagamento, recebimento de Webhook ou legitimidade jurídica do aceite.
- **Pendências comerciais relevantes:** cobrança real ou de teste com credenciais homologadas, assinatura de webhook de produção/teste, validação da conta vendedora, texto de termos versionado, processamento de contestação/chargeback e coerência da programação de períodos futuros se uma licença anterior for reembolsada.
- As flags continuam desativadas; instalação do schema não é autorização de cobrança.
