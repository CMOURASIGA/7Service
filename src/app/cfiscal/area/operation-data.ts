// Adapted from Cfiscal develop 3846e1a, web/browser-store.js and finance-engine.js.
// Only retain selected numeric fields, never the source document or personal details.
export const limit = 5 * 1024 * 1024;
const ns = 'http://www.sped.fazenda.gov.br/nfse';
export function cents(value: string) {
  if (!/^\d{1,10}([.,]\d{1,2})?$/.test(value)) return null;
  const [whole, part = ''] = value.split(/[.,]/);
  return Number(whole) * 100 + Number(part.padEnd(2, '0'));
}
export function compare(state: number | null, city: number | null, total: number | null) {
  return state === null || city === null || total === null ? null : total - state - city;
}
export function scenario(gross: number, cost: number, quantity: number) {
  const balance = gross - cost;
  return {
    balance,
    margin: gross ? (balance / gross) * 100 : null,
    volume: gross * quantity,
    periodBalance: balance * quantity,
  };
}
export function readNote(xml: string, company: string) {
  if (
    new TextEncoder().encode(xml).length > limit ||
    /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml)
  )
    throw Error();
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (root.localName !== 'NFSe' || root.namespaceURI !== ns || doc.querySelector('parsererror'))
    throw Error();
  function field(path: string) {
    let node: Element = root;
    for (const key of ('infNFSe/' + path).split('/')) {
      const matches = Array.from(node.children).filter((x) => x.localName === key);
      if (!matches.length) return '';
      if (matches.length !== 1 || matches[0].namespaceURI !== ns) throw Error();
      node = matches[0];
    }
    if (node.children.length) throw Error();
    return node.textContent?.trim() || '';
  }
  if (!/^\d{14}$/.test(company) || field('emit/CNPJ') !== company || !/^\d+$/.test(field('nNFSe')))
    throw Error();
  const dps = 'DPS/infDPS/',
    tax = 'IBSCBS/totCIBS/',
    ibs = tax + 'gIBS/',
    group = dps + 'IBSCBS/valores/trib/gIBSCBS/';
  const code = (path: string) => {
    const v = field(path);
    return /^\d{1,12}$/.test(v) ? v : '';
  };
  const date = field(dps + 'dCompet');
  return {
    collection: code(dps + 'prest/regTrib/regApIBSCBSSN'),
    taxRegime: code(dps + 'prest/regTrib/regApTribSN'),
    simpleOption: code(dps + 'prest/regTrib/opSimpNac'),
    special: code(dps + 'prest/regTrib/regEspTrib'),
    abroad: !!field(dps + 'serv/locPrest/cPaisPrestacao') || !!field(dps + 'toma/end/endExt/cPais'),
    gross: cents(field(dps + 'valores/vServPrest/vServ')),
    base: cents(field('IBSCBS/valores/vBC')),
    date: /^\d{4}-\d\d-\d\d$/.test(date) ? date : '',
    cbs: cents(field(tax + 'gCBS/vCBS')),
    ibs: cents(field(ibs + 'vIBSTot')),
    state: cents(field(ibs + 'gIBSUFTot/vIBSUF')),
    city: cents(field(ibs + 'gIBSMunTot/vIBSMun')),
    classification: code(group + 'cClassTrib'),
    cst: code(group + 'CST'),
    nbs: code(dps + 'serv/cServ/cNBS'),
  };
}

// RTC regular f1eebd7, migration 73. Only the tested domestic service.
// Rates in basis points, per-component HALF_EVEN as in ArredondamentoUtils.
export function standard2027(
  n: Pick<
    ReturnType<typeof readNote>,
    'date' | 'base' | 'simpleOption' | 'special' | 'abroad' | 'nbs' | 'classification' | 'cst'
  >,
  regime: string,
  confirmed: boolean,
) {
  if (
    !confirmed ||
    regime !== 'regular' ||
    n.simpleOption !== '1' ||
    n.special !== '0' ||
    n.abroad ||
    n.cst !== '000' ||
    n.classification !== '000001' ||
    n.nbs !== '115025000' ||
    !/^2027-\d\d-\d\d$/.test(n.date) ||
    n.date < '2027-03-01' ||
    !Number.isFinite(Date.parse(n.date)) ||
    new Date(n.date).toISOString().slice(0, 10) !== n.date ||
    !n.base ||
    n.base < 1 ||
    !Number.isSafeInteger(n.base * 1040)
  )
    return null;
  const base = n.base;
  function apply(points: number) {
    const raw = base * points,
      q = Math.floor(raw / 10000),
      r = raw % 10000;
    return q + Number(r > 5000 || (r === 5000 && q % 2 === 1));
  }
  const state = apply(5),
    city = apply(5);
  return { cbs: apply(1040), state, city, ibs: state + city };
}

// RTC Simples 1.0.2, classic contract 2.0.0. Rates must already be resolved for this service.
export function eligibleSimple(n: ReturnType<typeof readNote>) {
  return (
    n.simpleOption === '3' &&
    n.taxRegime === '1' &&
    (!n.collection || n.collection === '1') &&
    n.special === '0' &&
    !n.abroad &&
    n.nbs === '115025000' &&
    n.cst === '000' &&
    n.classification === '000001' &&
    !!n.base &&
    /^2027-\d\d-\d\d$/.test(n.date) &&
    n.date >= '2027-03-01' &&
    Number.isFinite(Date.parse(n.date)) &&
    new Date(n.date).toISOString().slice(0, 10) === n.date
  );
}
export function simpleService(
  n: ReturnType<typeof readNote>,
  confirmed: boolean,
  cbs: string,
  ibs: string,
) {
  const valid = (v: string) => /^\d{1,2}[.,]\d{2}$/.test(v) && Number(v.replace(',', '.')) > 0;
  if (!confirmed || !eligibleSimple(n) || !n.base || !valid(cbs) || !valid(ibs)) return null;
  return {
    motor: 'simples',
    date: n.date,
    base: (n.base / 100).toFixed(2),
    classification: n.classification,
    activity: '09',
    crt: '1',
    is: '0',
    cbs: cbs.replace(',', '.'),
    ibs: ibs.replace(',', '.'),
  };
}
