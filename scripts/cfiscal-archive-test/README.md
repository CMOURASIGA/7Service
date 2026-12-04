# Receptor Google Apps Script para homologação CFiscal

**Finalidade:** comprovar o arquivamento de um recibo *sintético* enviado pelo Access. Este projeto Apps Script não processa pagamentos, não registra termos juridicamente válidos e não concede licenças.

## Arquivos

- `Code.gs`: função `doPost`, assinatura HMAC SHA-256, conferência de pasta e gravação idempotente.
- `appsscript.json`: manifesto V8.
- `tests/cfiscal-archive-appsscript.test.mjs` (na raiz do repositório): testes isolados executáveis com `node --test`, sem acesso ao Google Drive real.

## Publicação segregada

1. No Apps Script, criar **novo** projeto, por exemplo `CFiscal-Archive-HOM-AC013`. **Não editar o arquivador comercial existente.**
2. Copiar `Code.gs` e o manifesto do diretório para esse projeto.
3. Em Configurações > Propriedades do script, incluir:
   - `CFISCAL_ARCHIVE_TEST_ENABLED=true`
   - `CFISCAL_ARCHIVE_TEST_FOLDER_ID=1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6`
   - `CFISCAL_ARCHIVE_TEST_SECRET=<segredo novo, exclusivo, mínimo 32 caracteres>`
4. Publicar como aplicativo da Web, executado pela conta autorizada a gravar na pasta de homologação. Acesso externo ao endpoint apenas para o POST assinado; não confiar na URL como proteção.
5. **Somente no Access de homologação**, definir `CFISCAL_ARCHIVE_TEST_URL` com URL `/exec` da implantação nova, o mesmo `CFISCAL_ARCHIVE_TEST_SECRET`, `CFISCAL_ARCHIVE_TEST_FOLDER_ID` e `CFISCAL_ARCHIVE_PROBE_ENABLED=true` temporariamente.
6. Manter o `CFISCAL_GOOGLE_ARCHIVE_URL`/`CFISCAL_GOOGLE_ARCHIVE_SECRET` comerciais inalterados. Manter `CFISCAL_CHECKOUT_ENABLED` e `CFISCAL_LICENSE_ACTIVATION_ENABLED` desligados.
7. Após a prova, desativar ambas as flags `CFISCAL_ARCHIVE_TEST_ENABLED` no Apps Script e `CFISCAL_ARCHIVE_PROBE_ENABLED` no Access.

## Evidências obrigatórias

- Registrar SHA do Access, versão da implantação Apps Script e URL sem revelar segredos.
- Executar uma chamada POST sem corpo pelo Access com usuário administrador autenticado, Origin do próprio domínio e permissão `clients.view`.
- Confirmar `ARCHIVE_RESPONSE_VERIFIED`, `synthetic=true`, `paymentCreated=false`, `licenseActivated=false`, `folderIndependentlyVerified=false` na resposta.
- Consultar o `fileId` retornado **independentemente** no Google Drive e verificar nome `CFISCAL_PROBE_NO_PAYMENT_<uuid>.json`, pasta pai correta e `syntheticProbe=true`.
- A resposta do Apps Script precisa trazer `{ok:true,fileId,receiptSha256,folderId}` com `folderId` real da pasta. A confirmação do Apps Script, sozinha, não substitui conferência independente.
- Testar HMAC inválido, repetição idempotente, destino incorreto e timestamp fora da janela de 5 minutos. Todos devem falhar fechados, exceto o replay idempotente do mesmo pedido na janela permitida.

**Limitação:** o conector atual de Google Drive permite criar e ler arquivos, mas não publica projetos ou versões Apps Script. A implantação em novo projeto exige execução no Google Apps Script por operador autorizado. Nenhum deploy é criado por adicionar arquivos ao GitHub.

Documentação do fluxo principal: `docs/CFISCAL_ARCHIVE_PROBE.md`.
