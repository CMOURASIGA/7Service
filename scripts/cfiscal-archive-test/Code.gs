/**
 * CFiscal AC-013, web-app exclusively for synthetic archive probes.
 * Deploy as a NEW Apps Script project. Never replace the commercial script.
 *
 * Script properties (server side):
 *   CFISCAL_ARCHIVE_TEST_ENABLED=true
 *   CFISCAL_ARCHIVE_TEST_FOLDER_ID=<private test folder id>
 *   CFISCAL_ARCHIVE_TEST_SECRET=<independent 32+ character secret>
 *
 * The endpoint is public to allow a backend POST, but HMAC, time window and
 * expected test folder are mandatory. There is no payment, license or user data.
 */
var CFISCAL_TEST_MAX_SKEW_MS = 5 * 60 * 1000;
var CFISCAL_TEST_FOLDER_PATTERN = /^[A-Za-z0-9_-]{15,256}$/;
var CFISCAL_TEST_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function cfiscalTestBytesHex_(bytes) {
  return bytes
    .map(function (value) {
      var hex = ((value + 256) % 256).toString(16);
      return ('0' + hex).slice(-2);
    })
    .join('');
}

function cfiscalTestHash_(text) {
  return cfiscalTestBytesHex_(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8),
  );
}

function cfiscalTestHmac_(text, secret) {
  return cfiscalTestBytesHex_(
    Utilities.computeHmacSha256Signature(text, secret, Utilities.Charset.UTF_8),
  );
}

function cfiscalTestFixedTimeEqual_(a, b) {
  if (
    typeof a !== 'string' ||
    typeof b !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(a) ||
    !/^[a-f0-9]{64}$/i.test(b)
  )
    return false;
  var mismatch = 0;
  for (var i = 0; i < 64; i++)
    mismatch |= a.toLowerCase().charCodeAt(i) ^ b.toLowerCase().charCodeAt(i);
  return mismatch === 0;
}

function cfiscalTestJson_(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

/**
 * Validate all constraints before touching Drive.
 * Dependencies can be injected for local, fake-only contract testing.
 */
function cfiscalTestValidate_(body, settings, nowMs) {
  if (!settings || settings.enabled !== 'true') throw new Error('disabled');
  if (typeof settings.secret !== 'string' || settings.secret.length < 32)
    throw new Error('invalid_secret');
  if (typeof settings.folderId !== 'string' || !CFISCAL_TEST_FOLDER_PATTERN.test(settings.folderId))
    throw new Error('invalid_folder');
  if (!body || typeof body !== 'object' || !body.payload || typeof body.payload !== 'object')
    throw new Error('invalid_payload');

  var payload = body.payload;
  var receipt = payload.receipt;
  if (!receipt || typeof receipt !== 'object') throw new Error('invalid_receipt');
  if (
    receipt.syntheticProbe !== true ||
    receipt.contractAccepted !== true ||
    receipt.risksAcknowledged !== true
  )
    throw new Error('non_synthetic_receipt');
  if (payload.expectedFolderId !== settings.folderId) throw new Error('folder_mismatch');
  if (
    !CFISCAL_TEST_UUID_PATTERN.test(receipt.orderId || '') ||
    !CFISCAL_TEST_UUID_PATTERN.test(receipt.identityId || '') ||
    !CFISCAL_TEST_UUID_PATTERN.test(receipt.termsVersionId || '')
  )
    throw new Error('invalid_identifiers');
  if (typeof receipt.acceptedAt !== 'string' || !Number.isFinite(Date.parse(receipt.acceptedAt)))
    throw new Error('invalid_acceptance');
  var timestamp = Date.parse(payload.timestamp);
  if (!Number.isFinite(timestamp) || Math.abs(nowMs - timestamp) > CFISCAL_TEST_MAX_SKEW_MS)
    throw new Error('stale_timestamp');
  if (
    typeof payload.receiptSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(payload.receiptSha256) ||
    payload.receiptSha256 !== cfiscalTestHash_(JSON.stringify(receipt))
  )
    throw new Error('receipt_hash_mismatch');
  if (
    typeof receipt.termsSha256 !== 'string' ||
    receipt.termsSha256 !== cfiscalTestHash_('CFISCAL_ARCHIVE_PROBE_ONLY_NO_CONTRACT')
  )
    throw new Error('not_a_probe');
  if (
    !cfiscalTestFixedTimeEqual_(
      body.signature,
      cfiscalTestHmac_(JSON.stringify(payload), settings.secret),
    )
  )
    throw new Error('invalid_signature');
  return payload;
}

function cfiscalTestWrite_(payload, folder, cache) {
  var receipt = payload.receipt;
  // LockService serializes parallel calls before checking idempotency.
  var key = 'cfiscal-probe-' + cfiscalTestHash_(receipt.orderId).slice(0, 40);
  var stored = cache.getProperty(key);
  if (stored) {
    var saved = JSON.parse(stored);
    if (saved.receiptSha256 !== payload.receiptSha256)
      throw new Error('order_id_reused_with_different_hash');
    var existing = DriveApp.getFileById(saved.fileId);
    if (!existing || !cfiscalTestFileInFolder_(existing, folder.getId()))
      throw new Error('existing_file_not_in_test_folder');
    return {
      ok: true,
      fileId: existing.getId(),
      receiptSha256: saved.receiptSha256,
      folderId: folder.getId(),
    };
  }

  var filename = 'CFISCAL_PROBE_NO_PAYMENT_' + receipt.orderId + '.json';
  // Avoid a second file if an earlier write succeeded but property persist failed.
  var found = folder.getFilesByName(filename);
  var file = null;
  if (found.hasNext()) {
    file = found.next();
    var content = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
    if (
      !content ||
      content.syntheticProbe !== true ||
      cfiscalTestHash_(JSON.stringify(content)) !== payload.receiptSha256
    )
      throw new Error('existing_file_hash_mismatch');
  } else {
    file = folder.createFile(filename, JSON.stringify(receipt), MimeType.PLAIN_TEXT);
  }
  if (!cfiscalTestFileInFolder_(file, folder.getId())) throw new Error('file_not_in_test_folder');

  cache.setProperty(
    key,
    JSON.stringify({
      fileId: file.getId(),
      receiptSha256: payload.receiptSha256,
    }),
  );
  return {
    ok: true,
    fileId: file.getId(),
    receiptSha256: payload.receiptSha256,
    folderId: folder.getId(),
  };
}

function cfiscalTestFileInFolder_(file, expectedFolderId) {
  var parents = file.getParents();
  while (parents.hasNext()) {
    if (parents.next().getId() === expectedFolderId) return true;
  }
  return false;
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    if (
      !e ||
      !e.postData ||
      typeof e.postData.contents !== 'string' ||
      e.postData.contents.length > 12000
    )
      throw new Error('invalid_request');
    var body = JSON.parse(e.postData.contents);
    var config = PropertiesService.getScriptProperties();
    var settings = {
      enabled: config.getProperty('CFISCAL_ARCHIVE_TEST_ENABLED'),
      folderId: config.getProperty('CFISCAL_ARCHIVE_TEST_FOLDER_ID'),
      secret: config.getProperty('CFISCAL_ARCHIVE_TEST_SECRET'),
    };
    var payload = cfiscalTestValidate_(body, settings, Date.now());
    lock.waitLock(10000);
    locked = true;
    var folder = DriveApp.getFolderById(settings.folderId);
    var stored = cfiscalTestWrite_(payload, folder, config);
    return cfiscalTestJson_(stored);
  } catch (error) {
    // Do not reveal HMAC, folder IDs, documents, or request data.
    console.error(
      'CFiscal synthetic archive rejected: ' +
        (error && error.message ? String(error.message).slice(0, 80) : 'unknown'),
    );
    return cfiscalTestJson_({ ok: false, error: 'archive_probe_rejected' });
  } finally {
    if (locked) lock.releaseLock();
  }
}

function doGet() {
  return cfiscalTestJson_({ ok: false, error: 'method_not_allowed' });
}
