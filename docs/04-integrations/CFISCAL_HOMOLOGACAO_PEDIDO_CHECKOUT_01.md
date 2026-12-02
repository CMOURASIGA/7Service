# CFiscal | Homologação comercial 01: pedidos, aceite, pagamento e acesso
Data: 02/12/2026 | Ambiente obrigatório: `develop` + banco de homologação isolado
Situação: **implementação parcial, checkout DESABILITADO**. Não aplicar migration no banco operacional do Access.

## Política de oferta
- R$100,00; compra avulsa, não recorrente; uma pessoa licenciada por 168 horas UTC
- Múltiplos CNPJs de consulta por usuário, mas nenhuma autorização administrativa automática nos tenants dessas empresas
- XMLs, receitas, custos e simulações permanecem em localStorage. Nenhum XML deve chegar aos sistemas de cobrança/licenciamento
- Aceite dos termos **e arquivamento do recibo no Drive** antecedem checkout, conforme regra fail-closed

## Fluxo a homologar
1. Comprador autenticado (identidade ACTIVE, membership ACTIVE) envia pedido no endpoint `POST /api/cfiscal/orders` com `clientId`. Valor sempre fixado no servidor.
2. Exibir íntegra dos termos imutáveis e riscos normativos. Receber duas confirmações obrigatórias no `POST /api/cfiscal/terms/accept`, registrar hora UTC, identidade e hash SHA256.
3. Arquivar comprovante dos termos no Drive privado indicado pelo responsável; só marcar `ARCHIVED` após confirmar o arquivo e seu identificador. Nunca registrar aceite como arquivado sem prova.
4. `POST /api/cfiscal/checkout` recebe `orderId` do pedido pertencente ao comprador, confirma membership e receipt `ARCHIVED`, cria Order de teste no MP com R$100, `external_reference` e idempotency UUID.
5. Receber Webhook Order assinado. Consultar diretamente a Orders API; verificar seller, app, preço, moeda e referência interna. Persistir evento sem permitir processamento duplicado.
6. Transação isolada e idempotente marca pagamento `APPROVED`, confere receipt e cria período UTC de 168 horas no Access; nunca conceder por callback de navegador.
7. O cliente consulta `GET /api/cfiscal/entitlement`; sem licença, cancelamento, estorno, reembolso, expiração ou troca de identidade, bloquear.
8. Após vencimento, permitir baixar/exportar dados locais e renovação por novo pedido; não apagar histórico e não renovar automaticamente.

## Testes bloqueantes antes de ativar pagamento de teste
| ID | Execução | Esperado |
|---|---|---|
| COM-001 | POST de compra sem sessão | 401 |
| COM-002 | POST com clientId pertencente a outro usuário | 403 |
| COM-003 | Tentativa de informar preço menor via body | Ignorado: R$100 fixos no backend |
| COM-004 | Pedido sem versão ativa de termos | 503 |
| COM-005 | Checkout sem aceite, ou com recibo `PENDING` no Drive | 409 |
| COM-006 | Checkout com recibo `ARCHIVED` e credencial de teste | Order test validada |
| COM-007 | Webhook sem assinatura, expirado ou inválido | 401, nenhuma alteração de licença |
| COM-008 | Webhook duplicado ou fora de ordem | Nenhuma duplicação de crédito ou licença |
| COM-009 | Pagamento pendente/rejeitado/refunded/chargeback | Nenhuma licença ativa |
| COM-010 | Pagamento confirmado e receipt arquivado | Uma licença de 168h UTC |
| COM-011 | Vencimento, revogação, outro cliente e identidade | Acesso negado |
| COM-012 | Renovação manual antecipada e tardia | Regra de adição de período aprovada |
| COM-013 | Dados fiscais ao Access/MP/Drive | Nenhum XML ou simulação exportado automaticamente |
| COM-014 | Backup após expiração | Disponível sem pagamento |
| COM-015 | PDF e JSON de múltiplos CNPJs | Isolamento de empresas preservado |

## Estado técnico em 02/12
- Código: API Orders, Webhook de teste e persistência de evento (somente quando há pedido reconhecido); consulta de entitlement; operações de pedido, aceite e checkout preparadas atrás de `CFISCAL_CHECKOUT_ENABLED=true`
- `CFISCAL_CHECKOUT_ENABLED`: **não configurar** até termos banco isolado, contrato jurídico e arquivamento do Drive completos.
- Esquema de banco em `supabase/migrations/20261202180000_cfiscal_weekly_checkout.sql`, **não aplicado**.
- Concessão transacional por pagamento confirmado **não implementada**; o Webhook responde 503 intencionalmente.
- Documentos de contrato ainda são minuta, sujeitos a aprovação jurídica.
- O servidor precisa de `CFISCAL_CHECKOUT_RETURN_ORIGIN` HTTPS confiável para iniciar a compra de teste.
- A CI geral do Access apresenta débito anterior de formatação Prettier; não confundir deploy READY com release comercial homologado.

## Arquivo no Google Drive informado pelo responsável (02/12/2026)
- Pasta: `termo`, ID `1glv1LodXRBybiLUumxKPxcylYIRJGKwo`
- Proprietária: `contactconsultservices@gmail.com`
- Estado observado em 02/12/2026: pasta vazia, **permissão `anyone:writer` (qualquer pessoa com link pode editar)**.
- **BLOQUEIO DE SEGURANÇA:** não arquivar documentos, nem ativar `CFISCAL_CHECKOUT_ENABLED`, antes de revogar a permissão pública de edição, restringir ao operador autorizado e verificar metadados novamente.
- Política de acesso: privada, sem compartilhamento público; o serviço de arquivamento precisa ter identidade Google autorizada a gravar. Não guardar OAuth refresh tokens em GitHub nem expor recibos por URL pública.
- Arquivo do aceite: PDF ou JSON de evidência autenticada, com ID do pedido, identidade, versão e SHA-256 dos termos, data UTC, sinalizadores de concordância, hash do recibo. Não incluir XMLs ou dados de simulação fiscal.
- O código deve marcar `archive_status='ARCHIVED'` somente após o Google Drive confirmar upload e ID. Deve verificar o vínculo comprador/pedido e impedir duplicidade por `order_id`.
