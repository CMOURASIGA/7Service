# CFiscal | Prova isolada de arquivamento no Drive (AC-012)

**Escopo:** teste exclusivamente sintético, sem checkout, pedido comercial, aceite juridicamente válido ou licença CFiscal. Nenhuma execução é autorizada em produção.

## Pasta de homologação
- ID: `1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6`
- Criada e verificada em 04/12/2026 no Google Drive, sem compartilhamento.
- Prova separada de escrita pela conexão Drive: documento `TESTE-CFISCAL-DRIVE-20261204-SEM-PAGAMENTO`, criado e relido nesta pasta.
- Essa prova de escrita **não** é prova da integração do Access com Google Apps Script.

## Configuração exigida APENAS no ambiente preview isolado
- `CFISCAL_ARCHIVE_PROBE_ENABLED=true` (desligada por padrão).
- `CFISCAL_ARCHIVE_TEST_FOLDER_ID=1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6`.
- `CFISCAL_GOOGLE_ARCHIVE_URL`: URL HTTPS de implantação Google Apps Script do arquivador.
- `CFISCAL_GOOGLE_ARCHIVE_SECRET`: segredo HMAC existente, mantido exclusivamente no servidor.
- Auth/DB segregados, sem contas de clientes ou pedidos reais.

**Nunca** ligar `CFISCAL_CHECKOUT_ENABLED` nem `CFISCAL_LICENSE_ACTIVATION_ENABLED` para esta prova. O limite de builds do preview na Vercel precisa ser resolvido sem contratar upgrade ou promover produção antes de tentar a chamada.

## Contrato do Apps Script
- Receber `{payload, signature}` no POST, verificar HMAC SHA-256 usando bytes UTF-8 de `JSON.stringify(payload)`, e confirmar `payload.receiptSha256`.
- Caso `payload.expectedFolderId` exista, aceitar somente `payload.receipt.syntheticProbe === true` e gravar na pasta de homologação configurada no Apps Script. Rejeitar diferenças de pasta.
- Conferir o timestamp, evitar replay e preservar a idempotência por pedido sintético.
- Retornar JSON `{ "ok": true, "fileId": "...", "receiptSha256": "...", "folderId": "..." }`. O `folderId` deve representar a pasta **efetivamente usada**, não apenas repetir o valor informado pelo cliente.
- Não mover arquivos nem direcionar recibos sintéticos à pasta comercial.

## Execução controlada
1. Confirmar o deployment **exato** da revisão homologada, seu domínio HTTPS e separação de Auth/banco.
2. Entrar com operador Access com `clients.view` no preview e realizar POST vazio, com Origin do próprio domínio, em `/api/cfiscal/commercial/archive-probe`.
3. Verificar resposta `ARCHIVE_RESPONSE_VERIFIED`, `synthetic=true`, `paymentCreated=false`, `licenseActivated=false`, e registrar o `fileId`.
4. Consultar o Google Drive **independentemente** com o `fileId`; comprovar o parent `1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6`, nome e conteúdo sintético. Só então a pasta estará validada.
5. Desabilitar `CFISCAL_ARCHIVE_PROBE_ENABLED` após o teste.
6. Depois, homologar FIN-02...FIN-10 com checkout Mercado Pago **sandbox**, sem ativar cobranças reais.

O retorno do Access sempre contém `folderIndependentlyVerified=false`, pois o Access não possui credencial para consultar Drive e nunca deve afirmar o contrário. Falta de `folderId` ou hash diferente implica erro `archive_probe_unconfirmed` sem bypass. O endpoint continua não operacional por padrão.
