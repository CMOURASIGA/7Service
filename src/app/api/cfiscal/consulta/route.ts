import { rtcReady } from '@/lib/cfiscal/rtc-ready';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { currentCustomer, database, ledger, validCnpj } from '@/lib/cfiscal/pix';

const number = z
  .string()
  .regex(/^\d{1,12}([,.]\d{1,6})?$/)
  .transform((s) => Number(s.replace(',', '.')));
const code = z.string().regex(/^\d{1,12}$/);
const common = {
  cnpj: z.string().refine(validCnpj),
  base: number,
  classification: code,
  cbs: number,
};
const form = z.discriminatedUnion('motor', [
  z.object({
    ...common,
    motor: z.literal('regular'),
    moment: z.iso.datetime({ offset: true }),
    municipio: code,
    uf: z.string().regex(/^[A-Z]{2}$/),
    cst: code,
    nbs: code,
    state: number,
    city: number,
  }),
  z.object({
    ...common,
    motor: z.literal('simples'),
    date: z.iso.date(),
    crt: code,
    activity: code,
    ibs: number,
    is: number,
  }),
]);

export async function POST(req: Request) {
  try {
    const origin = process.env.CFISCAL_RTC_ORIGIN;
    const token = process.env.CFISCAL_RTC_TOKEN;
    if (
      process.env.VERCEL_ENV !== 'production' ||
      !origin?.startsWith('https://') ||
      new URL(origin).origin !== origin ||
      origin.includes('cfiscal-preview') ||
      !token
    )
      throw Error('configuration');
    if (req.headers.get('origin') !== process.env.CFISCAL_ORIGIN)
      return new Response(null, { status: 403 });
    const customer = await currentCustomer();
    if (!customer) return new Response(null, { status: 401 });
    const input = form.safeParse(await req.json());
    if (!input.success) return new Response(null, { status: 400 });
    const f = input.data;
    const { data, error } = await database()
      .from(ledger)
      .select('id,cnpj')
      .eq('identity_id', customer.id)
      .eq('cnpj', f.cnpj)
      .eq('status', 'paid')
      .maybeSingle();
    if (error) throw Error('rights');
    if (!data) return new Response(null, { status: 403 });
    if (!(await rtcReady(f.motor))) return Response.json({ status: 'warming' }, { status: 503 });
    const id = createHash('sha256')
      .update(JSON.stringify([data.id, f]))
      .digest('hex');
    const item = { numero: 1, cClassTrib: f.classification, baseCalculo: f.base };
    const payload =
      f.motor === 'regular'
        ? {
            id: id.slice(0, 32),
            versao: '1.0.0',
            dhFatoGerador: f.moment,
            municipio: Number(f.municipio),
            uf: f.uf,
            itens: [
              {
                ...item,
                cst: f.cst,
                nbs: f.nbs,
                aliquotasNominais:
                  Number(f.moment.slice(0, 4)) >= 2027
                    ? { cbs: f.cbs, ibsEstadual: f.state, ibsMunicipal: f.city }
                    : undefined,
              },
            ],
          }
        : {
            id: id.slice(0, 24),
            versao: '2.0.0',
            data: f.date,
            tpDoc: '91',
            CRT: f.crt,
            itens: [
              {
                ...item,
                cAtivSN: f.activity,
                pIBSSN: f.ibs,
                pCBSSN: f.cbs,
                valorImpostoSeletivo: f.is,
              },
            ],
          };
    const path = f.motor === 'regular' ? 'regime-geral' : 'simples-nacional';
    const res = await fetch(origin + '/api/calculadora/observabilidade/' + path, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'X-CFiscal-CNPJ': data.cnpj,
      },
      body: JSON.stringify(payload),
    });
    if (res.status === 503) return new Response(null, { status: 503 });
    if (res.status === 422) return new Response(null, { status: 422 });
    if (!res.ok) throw Error('rtc');
    const { objetos } = await res.json();
    if (!Array.isArray(objetos) || objetos.length !== 1 || objetos[0]?.estadoItem !== 'CALCULADO')
      return new Response(null, { status: 422 });
    const tax = objetos[0].tribCalc;
    const groups = tax?.IBSCBS?.gIBSCBS;
    const cbs = f.motor === 'simples' ? tax?.vCBSSN : groups?.gCBS?.vCBS;
    const ibs = f.motor === 'simples' ? tax?.vIBSSN : groups?.vIBS;
    if (
      ![cbs, ibs].every(
        (v) => ['string', 'number'].includes(typeof v) && /^\d+(\.\d+)?$/.test(String(v)),
      )
    )
      throw Error('incomplete');
    return Response.json(
      { cnpj: data.cnpj, cbs, ibs },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return new Response(null, { status: 503 });
  }
}
