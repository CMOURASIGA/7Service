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
- `CFISCAL_ARCHIVE_TEST_URL`: URL HTTPS de implantação Google Apps Script do arquivador.
- `CFISCAL_ARCHIVE_TEST_SECRET`: segredo HMAC existente, mantido exclusivamente no servidor.
- Auth/DB segregados, sem contas de clientes ou pedidos reais.

**Nunca** ligar `CFISCAL_CHECKOUT_ENABLED` nem `CFISCAL_LICENSE_ACTIVATION_ENABLED` para esta prova. O limite de builds do preview na Vercel precisa ser resolvido sem contratar upgrade ou promover produção antes de tentar a chamada.

## Receptor exclusivo de homologação (AC-013)

Criar **um projeto novo** Google Apps Script com os arquivos de `scripts/cfiscal-archive-test/`. Não modificar o Apps Script comercial já existente. A pasta de teste é a única autorizada para este receptor.

Configurar nas **propriedades do projeto Apps Script**:
- `CFISCAL_ARCHIVE_TEST_ENABLED=true`
- `CFISCAL_ARCHIVE_TEST_FOLDER_ID=1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6`
- `CFISCAL_ARCHIVE_TEST_SECRET` com pelo menos 32 caracteres, exclusivo deste teste

Implantar como Web App em nome do proprietário da pasta, com acesso à URL por quem a conhece. A segurança vem de HMAC, prazo, idempotência e travas de pasta, não da obscuridade da URL. O script deve ser publicado usando apenas autorização apropriada à conta de testes. Conferir as permissões antes de testar.

No **Access de homologação**, configurar separadamente:
- `CFISCAL_ARCHIVE_PROBE_ENABLED=true`, temporariamente
- `CFISCAL_ARCHIVE_TEST_FOLDER_ID=1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6`
- `CFISCAL_ARCHIVE_TEST_URL` apontando à implantação nova de homologação
- `CFISCAL_ARCHIVE_TEST_SECRET` com o mesmo segredo da implantação nova, **não** o segredo do arquivador comercial

**Não reutilizar** `CFISCAL_GOOGLE_ARCHIVE_URL` e `CFISCAL_GOOGLE_ARCHIVE_SECRET` nesta prova; eles pertencem ao fluxo comercial e permanecem inalterados. Deixar `CFISCAL_CHECKOUT_ENABLED` e `CFISCAL_LICENSE_ACTIVATION_ENABLED` desligados.

O teste sem criptografia real de ponta a ponta é evidência de código apenas. Para confirmar a implantação, executar o endpoint do Access e inspecionar o arquivo por ID diretamente no Drive.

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
