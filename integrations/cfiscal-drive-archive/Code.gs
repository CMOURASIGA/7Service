/**
 * CFiscal / Google Apps Script.
 * Projeto criado e implantado como Web App PELA CONTA PROPRIETÁRIA DA PASTA.
 * Script Properties:
 * - CFISCAL_FOLDER_ID: ID da pasta privada "termo"
 * - CFISCAL_ARCHIVE_SHARED_SECRET: segredo aleatório de >= 32 caracteres
 *
 * Deploy: Execute as: Me | Who has access: Anyone.
 * A URL recebe apenas envelopes com HMAC-SHA256, timestamp curto e ordem UUID.
 * Nunca colocar tokens, informações fiscais, CPF/CNPJ ou XMLs neste código.
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    if (
      !e ||
      !e.postData ||
      typeof e.postData.contents !== 'string' ||
      e.postData.contents.length > 12000
    ) {
      return respond_({ ok: false, error: 'invalid_payload' });
    }
    var config = PropertiesService.getScriptProperties();
    var folderId = config.getProperty('CFISCAL_FOLDER_ID');
    var secret = config.getProperty('CFISCAL_ARCHIVE_SHARED_SECRET');
    if (!folderId || !secret || secret.length < 32) {
      return respond_({ ok: false, error: 'archive_not_configured' });
    }

    var envelope = JSON.parse(e.postData.contents);
    var payload = envelope && envelope.payload;
    var signature = envelope && envelope.signature;
    if (
      !payload ||
      !payload.receipt ||
      typeof signature !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(signature)
    ) {
      return respond_({ ok: false, error: 'invalid_envelope' });
    }
    var expected = hex_(Utilities.computeHmacSha256Signature(JSON.stringify(payload), secret));
    if (!constantTimeEquals_(expected, signature.toLowerCase())) {
      return respond_({ ok: false, error: 'invalid_signature' });
    }
    var time = new Date(payload.timestamp).getTime();
    if (!isFinite(time) || Math.abs(Date.now() - time) > 5 * 60 * 1000) {
      return respond_({ ok: false, error: 'signature_expired' });
    }

    var receipt = payload.receipt;
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        receipt.orderId || '',
      ) ||
      !/^[0-9a-f-]{36}$/i.test(receipt.identityId || '') ||
      !/^[0-9a-f-]{36}$/i.test(receipt.termsVersionId || '') ||
      !/^[a-f0-9]{64}$/i.test(receipt.termsSha256 || '') ||
      receipt.contractAccepted !== true ||
      receipt.risksAcknowledged !== true ||
      !isFinite(new Date(receipt.acceptedAt).getTime())
    ) {
      return respond_({ ok: false, error: 'invalid_receipt' });
    }
    if (
      !/^[a-f0-9]{64}$/i.test(payload.receiptSha256 || '') ||
      hex_(
        Utilities.computeDigest(
          Utilities.DigestAlgorithm.SHA_256,
          JSON.stringify(receipt),
          Utilities.Charset.UTF_8,
        ),
      ) !== payload.receiptSha256
    ) {
      return respond_({ ok: false, error: 'receipt_hash_mismatch' });
    }
    if (!lock.tryLock(15000)) {
      return respond_({ ok: false, error: 'archive_busy' });
    }
    var folder = DriveApp.getFolderById(folderId);
    var name = 'CFISCAL-ACEITE-' + receipt.orderId.toLowerCase() + '.json';
    var existing = folder.getFilesByName(name);
    while (existing.hasNext()) {
      var file = existing.next();
      try {
        var prior = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
        if (prior.receiptSha256 !== payload.receiptSha256) {
          return respond_({ ok: false, error: 'archive_conflict' });
        }
        return respond_({
          ok: true,
          fileId: file.getId(),
          receiptSha256: prior.receiptSha256,
          duplicate: true,
        });
      } catch (parseError) {
        return respond_({ ok: false, error: 'archive_existing_invalid' });
      }
    }

    var document = {
      schema: 'cfiscal.terms-receipt.v1',
      receiptSha256: payload.receiptSha256,
      receipt: receipt,
      storedAt: new Date().toISOString(),
    };
    var created = folder.createFile(
      Utilities.newBlob(JSON.stringify(document, null, 2), 'application/json', name),
    );
    return respond_({
      ok: true,
      fileId: created.getId(),
      receiptSha256: payload.receiptSha256,
      duplicate: false,
    });
  } catch (error) {
    return respond_({ ok: false, error: 'archive_failed' });
  } finally {
    try {
      if (lock.hasLock()) lock.releaseLock();
    } catch (ignored) {}
  }
}

function hex_(bytes) {
  return bytes
    .map(function (b) {
      var unsigned = (b + 256) % 256;
      return ('0' + unsigned.toString(16)).slice(-2);
    })
    .join('');
}

function constantTimeEquals_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function respond_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

/**
 * Execute uma vez no editor do Apps Script, já autenticado como a conta
 * proprietária da pasta. Gere a chave somente dentro do próprio Google.
 * A chave não é escrita em logs nem enviada à conversa.
 */
function configurarIntegracaoCfiscal() {
  var config = PropertiesService.getScriptProperties();
  config.setProperty('CFISCAL_FOLDER_ID', '1glv1LodXRBybiLUumxKPxcylYIRJGKwo');
  if (!config.getProperty('CFISCAL_ARCHIVE_SHARED_SECRET')) {
    var secret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    config.setProperty('CFISCAL_ARCHIVE_SHARED_SECRET', secret);
  }
  var pasta = DriveApp.getFolderById(config.getProperty('CFISCAL_FOLDER_ID'));
  Logger.log('Pasta encontrada: ' + pasta.getName());
  Logger.log('Configuração concluída. Copie a propriedade secreta DIRETAMENTE para a Vercel.');
}

/** Cria e descarta um arquivo técnico de teste na pasta privada. */
function validarGravacaoCfiscal() {
  var config = PropertiesService.getScriptProperties();
  var folder = DriveApp.getFolderById(config.getProperty('CFISCAL_FOLDER_ID'));
  var file = folder.createFile(
    Utilities.newBlob(
      'VALIDACAO CFISCAL ' + new Date().toISOString(),
      'text/plain',
      'CFISCAL-TESTE-DE-GRAVACAO.txt',
    ),
  );
  var id = file.getId();
  var owned = file.getParents();
  if (!owned.hasNext() || owned.next().getId() !== folder.getId()) {
    throw new Error('Arquivo não foi salvo na pasta esperada');
  }
  file.setTrashed(true);
  Logger.log(
    'VALIDADO: escrita autorizada na pasta privada; arquivo de teste enviado à lixeira. ID: ' + id,
  );
}

/**
 * Homologação ponta-a-ponta DENTRO da conta proprietária.
 * Sem dados de cliente e sem Mercado Pago, valida assinatura, hash,
 * duplicidade, gravação e recusa de assinatura adulterada.
 * O comprovante sintético é enviado à lixeira ao final.
 */
function validarArquivamentoAssinadoCfiscal() {
  var config = PropertiesService.getScriptProperties();
  var folderId = config.getProperty('CFISCAL_FOLDER_ID');
  var secret = config.getProperty('CFISCAL_ARCHIVE_SHARED_SECRET');
  if (!folderId || !secret || secret.length < 32) {
    throw new Error('Configure primeiro configurarIntegracaoCfiscal');
  }
  var receipt = {
    orderId: Utilities.getUuid(),
    identityId: Utilities.getUuid(),
    termsVersionId: Utilities.getUuid(),
    termsSha256: Array(65).join('a'),
    contractAccepted: true,
    risksAcknowledged: true,
    acceptedAt: new Date().toISOString(),
  };
  var receiptSha256 = hex_(
    Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      JSON.stringify(receipt),
      Utilities.Charset.UTF_8,
    ),
  );
  var payload = {
    timestamp: new Date().toISOString(),
    receipt: receipt,
    receiptSha256: receiptSha256,
  };
  var signature = hex_(Utilities.computeHmacSha256Signature(JSON.stringify(payload), secret));
  var envelope = JSON.stringify({ payload: payload, signature: signature });
  var firstId = null;
  try {
    var first = JSON.parse(doPost({ postData: { contents: envelope } }).getContent());
    if (first.ok !== true || !first.fileId || first.receiptSha256 !== receiptSha256) {
      throw new Error('Teste de upload assinado falhou: ' + JSON.stringify(first));
    }
    firstId = first.fileId;
    var stored = DriveApp.getFileById(firstId);
    var parents = stored.getParents();
    if (!parents.hasNext() || parents.next().getId() !== folderId) {
      throw new Error('O recibo não foi criado na pasta restrita');
    }
    var storedPayload = JSON.parse(stored.getBlob().getDataAsString('UTF-8'));
    if (
      storedPayload.receiptSha256 !== receiptSha256 ||
      storedPayload.receipt.orderId !== receipt.orderId
    ) {
      throw new Error('O comprovante gravado diverge do pedido sintético');
    }
    var second = JSON.parse(doPost({ postData: { contents: envelope } }).getContent());
    if (second.ok !== true || second.fileId !== firstId || second.duplicate !== true) {
      throw new Error('Falha no teste de idempotência');
    }
    var invalid = JSON.parse(
      doPost({
        postData: {
          contents: JSON.stringify({
            payload: payload,
            signature: Array(65).join('0'),
          }),
        },
      }).getContent(),
    );
    if (invalid.ok !== false || invalid.error !== 'invalid_signature') {
      throw new Error('Requisição não autorizada foi aceita');
    }
    Logger.log(
      'APROVADO: gravação, hash SHA256, assinatura HMAC, duplicidade e recusa de assinatura inválida.',
    );
    Logger.log('Comprovante sintético de teste: ' + firstId);
  } finally {
    if (firstId) {
      DriveApp.getFileById(firstId).setTrashed(true);
      Logger.log('Comprovante de teste enviado à lixeira.');
    }
  }
}

/**
 * Validação HTTP real do aplicativo Web implantado.
 * Execute no editor, autenticado como proprietário, após atualizar Code.gs.
 * NÃO prova comunicação Access -> Apps Script; prova que o endpoint /exec
 * aceita envelope válido, rejeita assinatura inválida e confirma duplicidade.
 * Nenhum segredo é exposto e o comprovante sintético é enviado à lixeira.
 */
function validarHttpImplantacaoCfiscal() {
  var scriptProps = PropertiesService.getScriptProperties();
  var folderId = scriptProps.getProperty('CFISCAL_FOLDER_ID');
  var secret = scriptProps.getProperty('CFISCAL_ARCHIVE_SHARED_SECRET');
  var url =
    'https://script.google.com/macros/s/AKfycbyjeAz72fx3eV3Tp6oC-Mt34X4CZRO-z7gOxlS3JSqV0zk1VSrPojBORENmSiEqwTOF/exec';
  if (!folderId || !secret || secret.length < 32) {
    throw new Error('Configuração do script ausente');
  }
  var receipt = {
    orderId: Utilities.getUuid(),
    identityId: Utilities.getUuid(),
    termsVersionId: Utilities.getUuid(),
    termsSha256: Array(65).join('a'),
    contractAccepted: true,
    risksAcknowledged: true,
    acceptedAt: new Date().toISOString(),
  };
  var hash = hex_(
    Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      JSON.stringify(receipt),
      Utilities.Charset.UTF_8,
    ),
  );
  var payload = { timestamp: new Date().toISOString(), receipt: receipt, receiptSha256: hash };
  var signature = hex_(Utilities.computeHmacSha256Signature(JSON.stringify(payload), secret));
  var body = { payload: payload, signature: signature };
  var fileId = null;
  function send_(value) {
    var response = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'text/plain; charset=utf-8',
      payload: JSON.stringify(value),
      followRedirects: true,
      muteHttpExceptions: true,
    });
    var status = response.getResponseCode();
    if (status !== 200) throw new Error('HTTP do Apps Script retornou ' + status);
    return JSON.parse(response.getContentText('UTF-8'));
  }
  try {
    var first = send_(body);
    if (first.ok !== true || !first.fileId || first.receiptSha256 !== hash) {
      throw new Error('HTTP assinado não confirmou gravação: ' + JSON.stringify(first));
    }
    fileId = first.fileId;
    var saved = DriveApp.getFileById(fileId);
    var parents = saved.getParents();
    if (!parents.hasNext() || parents.next().getId() !== folderId) {
      throw new Error('Comprovante HTTP criado fora da pasta autorizada');
    }
    var again = send_(body);
    if (again.ok !== true || again.duplicate !== true || again.fileId !== fileId) {
      throw new Error('HTTP não é idempotente');
    }
    var denied = send_({ payload: payload, signature: Array(65).join('0') });
    if (denied.ok !== false || denied.error !== 'invalid_signature') {
      throw new Error('HTTP aceitou assinatura inválida');
    }
    Logger.log('APROVADO HTTP: endpoint /exec, HMAC, gravação restrita, idempotência e rejeição.');
    Logger.log('ID técnico do comprovante sintético: ' + fileId);
  } finally {
    if (fileId) {
      DriveApp.getFileById(fileId).setTrashed(true);
      Logger.log('Comprovante HTTP de teste enviado à lixeira.');
    }
  }
}
