import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export const CFISCAL_RTC_PINS = Object.freeze({
  regular: 'f1eebd7ce3157423b1a6aaca7dc1d6c3395452c4',
  simples: 'a926d5a76095ac0295a6612a9a54db7ffead2396',
});
const ROUTES = Object.freeze({
  regular: 'http://127.0.0.1:8080/api/calculadora/observabilidade/regime-geral',
  simples: 'http://127.0.0.1:8082/api/calculadora/observabilidade/simples-nacional',
});
// Precisamente as premissas dos exemplos 101/102/201 e web/app.js do CMOURASIGA/Cfiscal.
// Nao inferir aliquotas, classificacao ou regime para documentos de terceiros.
export const APPROVED_SAMPLES = Object.freeze({
  101: Object.freeze({
    cnpj: '00000000000191',
    competence: '2027-03',
    motor: 'regular',
    base: 1200,
    classification: '200028',
    nbs: '122011200',
    cst: '200',
    uf: 'RS',
    municipio: 4314902,
    moment: '2027-03-10T10:00:00-03:00',
    cbs: 8.8,
    state: 0.05,
    city: 0.05,
    declared: { cbs: '42.24', ibs: '0.48' },
    note: '101',
  }),
  102: Object.freeze({
    cnpj: '00000000000191',
    competence: '2027-03',
    motor: 'regular',
    base: 1200,
    classification: '200028',
    nbs: '122011200',
    cst: '200',
    uf: 'RS',
    municipio: 4314902,
    moment: '2027-03-10T10:00:00-03:00',
    cbs: 8.8,
    state: 0.05,
    city: 0.05,
    declared: { cbs: '42.24', ibs: '1.48' },
    note: '102',
  }),
  201: Object.freeze({
    cnpj: '00000000000272',
    competence: '2027-03',
    motor: 'simples',
    base: 1000,
    classification: '000001',
    crt: '1',
    activity: '07',
    cbs: 2.75,
    ibs: 1.25,
    is: 0,
    date: '2027-03-15',
    declared: { cbs: '27.50', ibs: '12.50' },
    note: '201',
  }),
});
const normalize = (value) => String(value ?? '').replace(/\D/g, '');
const numericCents = (value) => {
  const match = /^(0|[1-9]\\d{0,15})(?:\\.(\\d{1,24}))?$/.exec(String(value ?? ''));
  if (!match) return null;
  const fraction = match[2] ?? '';
  // BigDecimal do RTC pode serializar centavos como 42.2400000.
  // Não arredondar frações não nulas depois da segunda casa.
  if (/[1-9]/.test(fraction.slice(2))) return null;
  const cents = Number(match[1]) * 100 + Number((fraction + '00').slice(0, 2));
  return Number.isSafeInteger(cents) ? cents : null;
};
export function samplePayload(sampleId, cnpj, competence) {
  const sample = APPROVED_SAMPLES[String(sampleId)];
  if (!sample || normalize(cnpj) !== sample.cnpj || competence !== sample.competence) {
    return {
      status: 'awaiting_fiscal_data',
      required: ['exemplo_sintetico_autorizado_para_o_cnpj', 'competencia_compativel'],
    };
  }
  const common = { numero: 1, cClassTrib: sample.classification, baseCalculo: sample.base };
  // Mesmo ID de fiscal.py: sha256(infNFSe@Id), truncado em web/app.js.
  const id = createHash('sha256')
    .update('DEMO' + sample.note)
    .digest('hex');
  if (sample.motor === 'regular')
    return {
      sample,
      motor: 'regular',
      payload: {
        id: id.slice(0, 32),
        versao: '1.0.0',
        dhFatoGerador: sample.moment,
        municipio: sample.municipio,
        uf: sample.uf,
        itens: [
          {
            ...common,
            cst: sample.cst,
            nbs: sample.nbs,
            aliquotasNominais: {
              cbs: sample.cbs,
              ibsEstadual: sample.state,
              ibsMunicipal: sample.city,
            },
          },
        ],
      },
    };
  return {
    sample,
    motor: 'simples',
    payload: {
      id: id.slice(0, 24),
      versao: '2.0.0',
      data: sample.date,
      tpDoc: '91',
      CRT: sample.crt,
      itens: [
        {
          ...common,
          cAtivSN: sample.activity,
          pIBSSN: sample.ibs,
          pCBSSN: sample.cbs,
          valorImpostoSeletivo: sample.is,
        },
      ],
    },
  };
}
export function validateEngineCheckout(motor, paths) {
  const expected = CFISCAL_RTC_PINS[motor],
    folder = paths?.[motor];
  if (!expected || !folder) return { ok: false, reason: 'checkout_do_motor_nao_configurado' };
  try {
    const actual = execFileSync('git', ['-C', folder, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      timeout: 2500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return {
      ok: actual === expected,
      reason: actual === expected ? 'pin_verificado' : 'pin_divergente',
      pin: expected,
    };
  } catch {
    return { ok: false, reason: 'checkout_inacessivel' };
  }
}
export async function runExistingCfiscalEngine({
  sampleId,
  cnpj,
  competence,
  checkouts,
  fetchImpl = fetch,
  contractStub = false,
} = {}) {
  const selected = samplePayload(sampleId, cnpj, competence);
  if (selected.status) return selected;
  const { sample, motor, payload } = selected;
  const provenance = contractStub ? 'http_contract_stub' : 'motor_oficial_pin_verificado';
  if (!contractStub) {
    const pinned = validateEngineCheckout(motor, checkouts);
    if (!pinned.ok)
      return {
        status: 'engine_unavailable',
        reason: pinned.reason,
        motor,
        pin: CFISCAL_RTC_PINS[motor],
      };
  }
  let response;
  try {
    response = await fetchImpl(ROUTES[motor], {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
  } catch {
    return {
      status: 'engine_unavailable',
      reason: 'motor_http_local_indisponivel',
      motor,
      pin: CFISCAL_RTC_PINS[motor],
    };
  }
  if (!response.ok)
    return {
      status: 'engine_unavailable',
      reason: 'motor_http_' + response.status,
      motor,
      pin: CFISCAL_RTC_PINS[motor],
    };
  let body;
  try {
    body = await response.json();
  } catch {
    return { status: 'engine_invalid', reason: 'resposta_nao_json' };
  }
  if (!Array.isArray(body?.objetos) || body.objetos.length !== 1)
    return { status: 'engine_invalid', reason: 'itens_incompativeis' };
  const item = body.objetos[0];
  if (!['CALCULADO', 'CALCULO_SIMULADO'].includes(item?.estadoItem)) {
    return {
      status: 'engine_pending',
      reason: 'estado_item_' + String(item?.estadoItem || 'ausente'),
      motor,
      provenance,
      pin: CFISCAL_RTC_PINS[motor],
    };
  }
  const tax = item.tribCalc;
  const groups = tax?.IBSCBS?.gIBSCBS;
  const cbs = motor === 'simples' ? tax?.vCBSSN : groups?.gCBS?.vCBS;
  const ibs = motor === 'simples' ? tax?.vIBSSN : groups?.gIBS?.vIBS;
  const amounts = [sample.declared.cbs, cbs, sample.declared.ibs, ibs].map(numericCents);
  if (amounts.some((v) => v === null))
    return {
      status: 'engine_insufficient',
      reason: 'cbs_ibs_ausentes_para_comparacao',
      motor,
      provenance,
      diagnostic: {
        itemState: item.estadoItem,
        hasTax: Boolean(tax),
        hasIbscbs: Boolean(tax?.IBSCBS),
        hasGroup: Boolean(groups),
        cbsPresent: cbs !== undefined && cbs !== null,
        ibsPresent: ibs !== undefined && ibs !== null,
        cbsScale: typeof cbs === 'string' ? (cbs.split('.')[1] ?? '').length : null,
        ibsScale: typeof ibs === 'string' ? (ibs.split('.')[1] ?? '').length : null,
      },
    };
  const result = {
    status: contractStub ? 'contract_test_only' : 'calculated',
    provenance,
    motor,
    pin: CFISCAL_RTC_PINS[motor],
    sampleId: sample.note,
    engineItemState: item.estadoItem,
    declaredCbsCents: amounts[0],
    motorCbsCents: amounts[1],
    declaredIbsCents: amounts[2],
    motorIbsCents: amounts[3],
    differenceCbsCents: amounts[0] - amounts[1],
    differenceIbsCents: amounts[2] - amounts[3],
    limitations:
      'Comparação apenas dos totalizadores IBS/CBS do exemplo sintético. Não valida assinatura, XSD, regime real, conformidade ou obrigação tributária.',
  };
  return result;
}
