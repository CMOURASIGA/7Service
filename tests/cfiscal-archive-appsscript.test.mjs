import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const code = readFileSync(
  new URL('../scripts/cfiscal-archive-test/Code.gs', import.meta.url),
  'utf8',
);
const folderId = '1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6';
const secret = 'X'.repeat(64);
const sha = (s) => createHash('sha256').update(s).digest('hex');

function env() {
  const props = new Map([
    ['R4_VALID_UNTIL_UTC', new Date(Date.now() + 1800000).toISOString()],
    ['CFISCAL_ARCHIVE_TEST_ENABLED', 'true'],
    ['CFISCAL_ARCHIVE_TEST_FOLDER_ID', folderId],
    ['CFISCAL_ARCHIVE_TEST_SECRET', secret],
  ]);
  const files = new Map();
  const folder = {
    getId: () => folderId,
    createFile: (name, content) => {
      const id = 'fileid' + String(files.size + 1).padStart(16, '0');
      const file = {
        getId: () => id,
        getBlob: () => ({ getDataAsString: () => content }),
        getParents: () => iterator([folder]),
        getName: () => name,
      };
      files.set(id, { file, name, content });
      return file;
    },
    getFilesByName: (name) =>
      iterator(
        [...files.values()].filter((record) => record.name === name).map((record) => record.file),
      ),
  };
  const iterator = (entries) => {
    let i = 0;
    return { hasNext: () => i < entries.length, next: () => entries[i++] };
  };
  const propsService = {
    getProperty: (name) => props.get(name) ?? null,
    setProperty: (name, value) => props.set(name, value),
  };
  const lock = { waitLock: () => {}, releaseLock: () => {} };
  const context = {
    Utilities: {
      getUuid: randomUUID,
      Charset: { UTF_8: 'utf-8' },
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (_type, input) => Array.from(createHash('sha256').update(input).digest()),
      computeHmacSha256Signature: (input, key) =>
        Array.from(createHmac('sha256', key).update(input).digest()),
    },
    PropertiesService: { getScriptProperties: () => propsService },
    LockService: { getScriptLock: () => lock },
    DriveApp: {
      getFolderById: (id) => {
        if (id !== folderId) throw new Error('invalid folder');
        return folder;
      },
      getFileById: (id) => {
        const item = files.get(id);
        if (!item) throw new Error('file not found');
        return item.file;
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (body) => ({
        body,
        setMimeType() {
          return this;
        },
      }),
    },
    MimeType: { PLAIN_TEXT: 'text/plain' },
    console: { error: () => {} },
    Date,
    JSON,
    Number,
  };
  runInNewContext(code, context, { filename: 'Code.gs' });
  return {
    invoke: (body) =>
      JSON.parse(
        context.doPost({
          postData: { contents: JSON.stringify(body) },
        }).body,
      ),
    props,
    files,
    context,
  };
}

function envelope({ orderId = randomUUID(), timestamp = new Date().toISOString() } = {}) {
  const receipt = {
    orderId,
    identityId: randomUUID(),
    termsVersionId: randomUUID(),
    termsSha256: sha('CFISCAL_ARCHIVE_PROBE_ONLY_NO_CONTRACT'),
    contractAccepted: true,
    risksAcknowledged: true,
    acceptedAt: timestamp,
    syntheticProbe: true,
  };
  const payload = {
    expectedFolderId: folderId,
    timestamp,
    receipt,
    receiptSha256: sha(JSON.stringify(receipt)),
  };
  return {
    payload,
    signature: createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex'),
  };
}

test('AC-013: HMAC synthetic probe archives once in isolated folder', () => {
  const fake = env();
  const signed = envelope();
  const a = fake.invoke(signed);
  assert.equal(a.ok, true);
  assert.equal(a.folderId, folderId);
  assert.equal(a.receiptSha256, signed.payload.receiptSha256);
  assert.equal(fake.files.size, 1);
  assert.equal(
    [...fake.files.values()][0].name,
    'CFISCAL_PROBE_NO_PAYMENT_' + signed.payload.receipt.orderId + '.json',
  );
  assert.equal(JSON.parse([...fake.files.values()][0].content).syntheticProbe, true);
  const again = fake.invoke(signed);
  assert.equal(again.ok, true);
  assert.equal(again.fileId, a.fileId);
  assert.equal(fake.files.size, 1);
});

test('AC-013: rejects tamper, unsigned, wrong folder and commercial receipts', () => {
  const fake = env();
  const signed = envelope();
  assert.equal(fake.invoke({ ...signed, signature: 'a'.repeat(64) }).ok, false);
  assert.equal(
    fake.invoke({
      ...signed,
      payload: {
        ...signed.payload,
        expectedFolderId: 'other-test-folder-123456',
      },
    }).ok,
    false,
  );
  assert.equal(
    fake.invoke({
      ...signed,
      payload: {
        ...signed.payload,
        receipt: { ...signed.payload.receipt, syntheticProbe: false },
      },
    }).ok,
    false,
  );
  assert.equal(fake.files.size, 0);
});

test('AC-013: stale and future-dated payloads fail closed', () => {
  const fake = env();
  assert.equal(
    fake.invoke(
      envelope({
        timestamp: new Date(Date.now() - 6 * 60 * 1000).toISOString(),
      }),
    ).ok,
    false,
  );
  assert.equal(
    fake.invoke(
      envelope({
        timestamp: new Date(Date.now() + 6 * 60 * 1000).toISOString(),
      }),
    ).ok,
    false,
  );
  assert.equal(fake.files.size, 0);
});

test('AC-013: disabled flag fails before writing', () => {
  const fake = env();
  fake.props.set('CFISCAL_ARCHIVE_TEST_ENABLED', 'false');
  assert.equal(fake.invoke(envelope()).ok, false);
  assert.equal(fake.files.size, 0);
});

test('AC-013: order reuse with different receipt hash never overwrites file', () => {
  const fake = env();
  const first = envelope();
  assert.equal(fake.invoke(first).ok, true);
  const second = envelope({ orderId: first.payload.receipt.orderId });
  assert.notEqual(second.payload.receiptSha256, first.payload.receiptSha256);
  assert.equal(fake.invoke(second).ok, false);
  assert.equal(fake.files.size, 1);
});

test('AC-013: malformed requests cannot write anything', () => {
  const fake = env();
  assert.equal(fake.invoke({}).ok, false);
  const invalid = fake.context.doPost({ postData: { contents: '{bad json' } });
  assert.equal(JSON.parse(invalid.body).ok, false);
  assert.equal(fake.files.size, 0);
});

function wire(envelope, action) {
  const request = { ...envelope.payload, action };
  return {
    request,
    signature: createHmac('sha256', secret).update(JSON.stringify(request)).digest('hex'),
  };
}
test('R4 reconciles missing confirmation and index failure without a second file', () => {
  const f = env(),
    op = envelope();
  assert.equal(f.invoke(wire(op, 'lookup')).state, 'absent');
  assert.equal(f.files.size, 0);
  const set = f.props.set.bind(f.props);
  f.props.set = () => {
    throw new Error('simulated index failure');
  };
  assert.equal(f.invoke(wire(op, 'archive')).ok, false);
  assert.equal(f.files.size, 1);
  f.props.set = set;
  const recovered = f.invoke(wire(op, 'lookup'));
  assert.equal(recovered.ok, true);
  assert.equal(f.invoke(wire(op, 'archive')).fileId, recovered.fileId);
  assert.equal(f.files.size, 1);
  const file = [...f.files.values()][0].file;
  file.getBlob = () => ({ getDataAsString: () => 'tamper' });
  assert.equal(f.invoke(wire(op, 'lookup')).state, 'conflict');
});
test('R4 rejects after closing window even with valid signature', () => {
  const f = env();
  f.props.delete('R4_VALID_UNTIL_UTC');
  assert.equal(f.invoke(wire(envelope(), 'archive')).ok, false);
  assert.equal(f.files.size, 0);
});
