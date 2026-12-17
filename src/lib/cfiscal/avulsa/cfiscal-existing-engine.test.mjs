import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  samplePayload,
  runExistingCfiscalEngine,
  CFISCAL_RTC_PINS,
} from './cfiscal-existing-engine.mjs';

test('vetores 101, 102 e 201 mantêm contrato do CFiscal e versões fixadas', () => {
  const a = samplePayload('101', '00.000.000/0001-91', '2027-03');
  assert.equal(a.motor, 'regular');
  assert.equal(a.payload.itens[0].baseCalculo, 1200);
  assert.deepEqual(a.payload.itens[0].aliquotasNominais, {
    cbs: 8.8,
    ibsEstadual: 0.05,
    ibsMunicipal: 0.05,
  });
  const b = samplePayload('102', '00000000000191', '2027-03');
  assert.equal(b.sample.declared.ibs, '1.48');
  const sn = samplePayload('201', '00000000000272', '2027-03');
  assert.equal(sn.motor, 'simples');
  assert.equal(sn.payload.itens[0].pCBSSN, 2.75);
  assert.equal(CFISCAL_RTC_PINS.regular, 'f1eebd7ce3157423b1a6aaca7dc1d6c3395452c4');
  assert.equal(CFISCAL_RTC_PINS.simples, 'a926d5a76095ac0295a6612a9a54db7ffead2396');
});
test('amostra divergente ou documento insuficiente não chama motor', async () => {
  let calls = 0;
  const r = await runExistingCfiscalEngine({
    sampleId: '101',
    cnpj: '11111111000111',
    competence: '2027-03',
    fetchImpl: async () => {
      calls++;
      throw Error('unexpected');
    },
  });
  assert.equal(r.status, 'awaiting_fiscal_data');
  assert.equal(samplePayload('101', '00000000000191').status, 'awaiting_fiscal_data');
  assert.equal(calls, 0);
});
test('motor sem checkout verificável não produz resultado calculado', async () => {
  let calls = 0;
  const r = await runExistingCfiscalEngine({
    sampleId: '101',
    cnpj: '00000000000191',
    competence: '2027-03',
    checkouts: {},
    fetchImpl: async () => {
      calls++;
      throw Error('unexpected');
    },
  });
  assert.equal(r.status, 'engine_unavailable');
  assert.equal(r.reason, 'checkout_do_motor_nao_configurado');
  assert.equal(calls, 0);
});
test('contrato HTTP stub preserva origem fictícia e nunca declara cálculo real', async () => {
  const r = await runExistingCfiscalEngine({
    sampleId: '102',
    cnpj: '00000000000191',
    competence: '2027-03',
    contractStub: true,
    fetchImpl: async (url, options) => {
      assert.match(url, /127.0.0.1:8080/);
      const payload = JSON.parse(options.body);
      assert.equal(payload.itens.length, 1);
      return {
        ok: true,
        json: async () => ({
          objetos: [
            {
              estadoItem: 'CALCULO_SIMULADO',
              tribCalc: {
                IBSCBS: { gIBSCBS: { gCBS: { vCBS: '42.24' }, vIBS: '0.48' } },
              },
            },
          ],
        }),
      };
    },
  });
  assert.equal(r.status, 'contract_test_only');
  assert.equal(r.provenance, 'http_contract_stub');
  assert.equal(r.differenceIbsCents, 100);
  assert.equal(r.differenceCbsCents, 0);
});
test('HTTP 200 com item pendente ou campos ausentes nunca gera cálculo', async () => {
  const p = { sampleId: '101', cnpj: '00000000000191', competence: '2027-03', contractStub: true };
  const p1 = await runExistingCfiscalEngine({
    ...p,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ objetos: [{ estadoItem: 'ERRO_VALIDACAO' }] }),
    }),
  });
  assert.equal(p1.status, 'engine_pending');
  const p2 = await runExistingCfiscalEngine({
    ...p,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ objetos: [{ estadoItem: 'CALCULADO', tribCalc: {} }] }),
    }),
  });
  assert.equal(p2.status, 'engine_insufficient');
  const p3 = await runExistingCfiscalEngine({
    ...p,
    fetchImpl: async () => {
      throw Error('offline');
    },
  });
  assert.equal(p3.status, 'engine_unavailable');
});

test('BigDecimal com zeros após centavos preserva valores sem arredondamento', async () => {
  const p = { sampleId: '101', cnpj: '00000000000191', competence: '2027-03', contractStub: true };
  const response = (cbs, ibs) => async () => ({
    ok: true,
    json: async () => ({
      objetos: [
        {
          estadoItem: 'CALCULO_SIMULADO',
          tribCalc: { IBSCBS: { gIBSCBS: { gCBS: { vCBS: cbs }, vIBS: ibs } } },
        },
      ],
    }),
  });
  const valid = await runExistingCfiscalEngine({
    ...p,
    fetchImpl: response('42.24000000', '0.48000000'),
  });
  assert.equal(valid.status, 'contract_test_only');
  assert.equal(valid.motorCbsCents, 4224);
  assert.equal(valid.motorIbsCents, 48);
  const invalid = await runExistingCfiscalEngine({ ...p, fetchImpl: response('42.241', '0.48') });
  assert.equal(invalid.status, 'engine_insufficient');
});
