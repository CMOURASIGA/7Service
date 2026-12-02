# CFiscal | Google Drive restrito | Arquivamento de aceite
Data: 02/12/2026 | Conta proprietária: `contactconsultservices@gmail.com`

## Estado e segurança
- Pasta escolhida: `termo`, ID `1glv1LodXRBybiLUumxKPxcylYIRJGKwo`.
- Drive conectado no chat usa `cmourasiga@gmail.com`; com a pasta restrita, essa conexão não tem acesso. **Isso é esperado** e não precisa tornar a pasta pública.
- O código é executado no Google Apps Script **sob `contactconsultservices@gmail.com`**, como proprietário. Pasta permanece "Acesso geral: Restrito".
- O Web App aceita chamadas anônimas exclusivamente para transporte, **mas só grava quando um envelope contém assinatura HMAC-SHA256 válida**. Nunca expor o segredo no GitHub ou ChatGPT.
- O comprovante registra apenas dados do aceite (IDs internos, hash da versão dos termos, data UTC e flags), sem XML, valores fiscais, ou dados tributários.
- **Checkout de clientes permanece bloqueado**. A migration comercial precisa de banco de homologação separado, versão de termos final e processamento transacional do pagamento.

## Passo a passo para o proprietário validar a gravação
1. No navegador, entre com `contactconsultservices@gmail.com`. Abra https://script.google.com/home/projects/create .
2. Dê o nome `CFiscal - Arquivamento de Aceites`.
3. Substitua todo o conteúdo de `Code.gs` pelo código versionado em `integrations/cfiscal-drive-archive/Code.gs`.
4. Salve e, no seletor de funções, execute uma vez `configurarIntegracaoCfiscal`; autorize as permissões do Google com a conta proprietária.
5. Depois execute `validarGravacaoCfiscal`. Deve aparecer no log `VALIDADO: escrita autorizada na pasta privada`. Um arquivo técnico é criado e enviado à lixeira automaticamente, sem dados pessoais.
6. Em `Configurações do projeto → Propriedades do script`, confira `CFISCAL_FOLDER_ID` e `CFISCAL_ARCHIVE_SHARED_SECRET`. **Não compartilhe a segunda propriedade**. Ela é gerada dentro da própria conta.
7. Clique em `Implantar → Nova implantação → Aplicativo da Web`. `Executar como: Eu`; `Quem pode acessar: Qualquer pessoa`. A pasta **não** fica pública. A autorização de upload é feita no Apps Script com HMAC, não por permissão pública do Drive.
8. Copie somente a URL HTTPS terminada em `/exec` para a Vercel: `CFISCAL_GOOGLE_ARCHIVE_URL`, somente `Preview` + `develop`.
9. Copie o segredo das Propriedades do Script diretamente para `CFISCAL_GOOGLE_ARCHIVE_SECRET` na Vercel, tipo `Sensitive`, somente `Preview` + `develop`. Não o cole em chat, prints ou no código.
10. Por enquanto, **não** configure `CFISCAL_ARCHIVE_ENABLED=true` nem `CFISCAL_CHECKOUT_ENABLED=true`. O endpoint só será aberto depois de homologarmos o banco, recibo real e cliente autenticado.

## Contrato de integração
- Endpoint Access: `POST /api/cfiscal/terms/archive`, sessão autenticada Supabase, identidade ativa, pedido e aceite pertencentes à identidade.
- Campos recuperados do banco: pedido, identidade, versão/hash dos termos, data de aceite. Recria a representação canônica e confere SHA256 persistido.
- Gateway assina `JSON.stringify({timestamp, receipt, receiptSha256})` em HMAC-SHA256, enviando `{payload, signature}`.
- Apps Script recusa envelope inválido, assinatura errada, timestamp fora de 5 min e hash divergente.
- Script confirma escrita e devolve `{ok:true,fileId,receiptSha256}`; Access só então grava `archive_status='ARCHIVED'`.
- Repetição do mesmo pedido é idempotente por nome `CFISCAL-ACEITE-{orderId}.json`. Divergência de hash bloqueia novo registro.
- Não se grava termos em Drive por meio da sessão `cmourasiga@gmail.com` do ChatGPT: a conta proprietária executa o script autonomamente.

## Critérios de aceite
- AC-01: pasta continua restrita, proprietário consegue executar teste de escrita e remoção.
- AC-02: arquivo de teste fica na lixeira, não aparecem XMLs ou dados pessoais.
- AC-03: requisições sem assinatura ou com assinatura diferente não criam arquivo.
- AC-04: mesma ordem retorna mesmo `fileId`, hash divergente é rejeitado.
- AC-05: arquivo confirmado deve pertencer exatamente à pasta configurada.
- AC-06: falha de upload mantém aceite `PENDING`, sem acesso e sem cobrança.
- AC-07: fluxo de pagamento permanece bloqueado enquanto migration, licença e termos jurídicos não forem homologados.

## Limitações
- Apps Script tem limites de execução/cotas de conta Google; monitorar erros e repetição antes de habilitar comercialmente.
- Rotas comerciais foram implementadas na branch `develop`; deploy mais recente pode estar bloqueado por limite diário da Vercel.
- O HMAC oferece autenticação de origem do payload e integridade, mas não substitui a política de acesso privada do Drive.
- A versão definitiva do contrato, conservação, atendimento de direitos dos titulares e cancelamento/reembolso exigem revisão jurídica.

## Implantação recebida do proprietário em 02/12/2026
- URL do Google Apps Script: `https://script.google.com/macros/s/AKfycbyjeAz72fx3eV3Tp6oC-Mt34X4CZRO-z7gOxlS3JSqV0zk1VSrPojBORENmSiEqwTOF/exec`
- URL cadastrada na Vercel `7service`, variável `CFISCAL_GOOGLE_ARCHIVE_URL`, Preview / branch `develop`.
- A gravação local de arquivo técnico pelo Apps Script foi validada pelo proprietário; ainda não foi homologado o POST assinado a partir do Access.
- Pendente: configurar `CFISCAL_GOOGLE_ARCHIVE_SECRET` na Vercel com o valor existente em Propriedades do Script, sem enviar a terceiros.
- Não habilitar `CFISCAL_ARCHIVE_ENABLED` nem `CFISCAL_CHECKOUT_ENABLED` antes de executar teste de integração e homologação do banco isolado.

## Reteste pós-cadastro do segredo (02/12/2026)
- `CFISCAL_GOOGLE_ARCHIVE_SECRET`: encontrada na Vercel, Preview. Comprimento mínimo 32 caracteres confirmado sem divulgar valor.
- `CFISCAL_GOOGLE_ARCHIVE_URL`: encontrada na Vercel, Preview / `develop`.
- Código `integrations/cfiscal-drive-archive/Code.gs`: adicionar a função `validarArquivamentoAssinadoCfiscal` e executar **no editor** da conta `contactconsultservices@gmail.com`. A função cria comprovante sintético, testa HMAC, SHA256, idempotência, rejeição de assinatura inválida e envia o arquivo criado à lixeira.
- Saída esperada: `APROVADO: gravação, hash SHA256, assinatura HMAC, duplicidade e recusa de assinatura inválida.`
- Este teste **não confirma ainda** o transporte HTTP Vercel -> Apps Script nem igualdade da chave entre os dois ambientes. Validá-los depois por fluxo autenticado do Access, utilizando banco staging.
- Desabilitados por padrão: `CFISCAL_ARCHIVE_ENABLED`, `CFISCAL_CHECKOUT_ENABLED`. Não ativar pagamentos até testes de reconciliação e licença.

## Evidência de homologação local recebida em 02/12/2026 15:51 (America/Sao_Paulo)
- Função executada: `validarArquivamentoAssinadoCfiscal`
- Resultado reportado: `APROVADO: gravação, hash SHA256, assinatura HMAC, duplicidade e recusa de assinatura inválida.`
- Comprovante sintético: `17w_dq0Msv11tCPFFJhJ9f3GnOfF5WDig`
- Limpeza: `Comprovante de teste enviado à lixeira.`
- Conclusão: **teste interno do Apps Script aprovado**, não é teste externo de HTTP nem verificação de igualdade do segredo entre Vercel/Google.
- Novo caso de homologação: `validarHttpImplantacaoCfiscal` no `Code.gs`, que faz requisições HTTP reais ao `/exec` implantado e descarta o comprovante. Para executá-lo, atualizar o código no editor do Apps Script (sem necessidade de alterar segredos); este teste usa o código já implantado no `/exec`.
- Critério esperado: `APROVADO HTTP: endpoint /exec, HMAC, gravação restrita, idempotência e rejeição.` e comprovante de teste enviado à lixeira.
- Pagamentos continuam desabilitados e a migration comercial não foi aplicada ao banco principal do Access.

## HTTP do Apps Script aprovado em 02/12/2026, 15h54 (America/Sao_Paulo)
- Operador informou aprovação da função `validarHttpImplantacaoCfiscal`: HTTP `/exec`, HMAC, gravação na pasta restrita, idempotência e recusa de assinatura inválida.
- ID técnico sintético: `1v8EEIQqGTN5fcy98klwg8Qbb1b4Nxdwq`, movido à lixeira pela própria função.
- **A aprovação do Apps Script não é ainda aprovação da comunicação partindo da Vercel.**

### Caso CT-DRIVE-HTTP-ACCESS-01 (novo)
- Endpoint: `POST /api/cfiscal/diagnostics/archive`, disponível somente quando `CFISCAL_CHECKOUT_MODE=test` e mediante operador autenticado com permissão `clients.view`.
- Cria recibo sintético sem nenhum dado fiscal ou comprador real e chama `CFISCAL_GOOGLE_ARCHIVE_URL` por HMAC usando a variável de servidor `CFISCAL_GOOGLE_ARCHIVE_SECRET`.
- Esperado: HTTP 201 com `ok:true`, `testOnly:true`, `fileId`, `receiptSha256` e `manualCleanupRequired:true`.
- Verificar que o arquivo `CFISCAL-ACEITE-{UUID}.json` foi criado na pasta `termo` e que `receiptSha256` e `fileId` conferem. Mover manualmente esse arquivo sintético para a lixeira ao final. Caso 503, investigar diferença entre segredo no Google e na Vercel, URL/implantação ou limites Apps Script, sem enviar a chave ou logs sensíveis ao chat.
- **Não configurar** `CFISCAL_ARCHIVE_ENABLED` ou `CFISCAL_CHECKOUT_ENABLED` para este diagnóstico.
- Falta homologar pedido, aceite persistido, arquivamento real, reconciliação de Order e ativação de licença em banco isolado.

## CT-DRIVE-HTTP-ACCESS-01 | Resultado observado em 02/12/2026 16h07 (America/Sao_Paulo)
- **APROVADO quanto ao transporte e confirmação remota**, conforme evidência visual enviada pelo operador.
- Access Preview `develop` respondeu HTTP `201`, `ok:true`, `testOnly:true`, `paymentsEnabled:false`, `manualCleanupRequired:true`.
- Retornou `fileId`, `filename` (prefixo `CFISCAL-ACEITE-`, extensão `.json`) e `receiptSha256`, evidenciando confirmação pela integração assinada.
- Teste anterior no Apps Script já aprovou gravação, HMAC, hash, idempotência e rejeição de assinatura inválida.
- **Pendente de evidência**: inspeção direta do conteúdo/hash do arquivo na pasta `termo` pelo proprietário, seguida de envio manual à lixeira. A conta Google conectada ao ChatGPT não tem acesso à pasta privada.
- Este teste **não** valida uma compra comercial, autorização pública do usuário final, processamento transacional do Mercado Pago, aceite real ou prazo da licença; esses componentes permanecem bloqueados e devem ser homologados em banco isolado.

## CT-DRIVE-HTTP-ACCESS-01 | Conferência do arquivo em 02/12/2026
- O responsável forneceu captura do conteúdo `CFISCAL-ACEITE-4d1fccc9-c4cb-4ad1-aaec-49014e7c8398.json` na pasta privada.
- A estrutura observada possui `schema: cfiscal.terms-receipt.v1`, `receiptSha256`, `receipt.orderId`, `identityId`, `termsVersionId`, `termsSha256`, flags de aceite e `acceptedAt` / `storedAt` em UTC.
- O `receiptSha256` mostrado no documento coincide com o retorno HTTP 201 apresentado no teste Access -> Google Apps Script -> Drive. O pedido é sintético, sem XML ou dado fiscal.
- **Resultado: aprovado quanto ao armazenamento do comprovante e à consistência visual do hash retornado.** A captura não demonstra a limpeza definitiva. Enviar à lixeira o arquivo sintético após a conferência.
- Nota: o hash `termsSha256` é um valor sintético, preenchido com caracteres `a`; não corresponde a uma versão jurídica aprovada dos termos.
- Ainda não homologados: dados comerciais em banco staging, consentimento real, pagamento Orders e criação transacional de licença.
