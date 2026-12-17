'use client';
import { useState } from 'react';
import Fiscal from '../consulta/fiscal';

const questions = [
  [
    'O que a empresa faz nesta operação?',
    'Presta serviços',
    'Vende mercadorias',
    'Presta serviços e vende mercadorias',
    'Outra atividade ou ainda não sei',
  ],
  ['Que nota pretende emitir?', 'Serviço', 'Produto', 'Ambas', 'Ainda não sei'],
  [
    'Quando pretende realizar a operação?',
    'Janeiro a junho de 2027',
    'Julho a dezembro de 2027',
    'Em 2028',
  ],
  [
    'Qual é o regime atual da empresa?',
    'Simples Nacional (ME ou EPP)',
    'MEI',
    'Outro regime',
    'Não sei',
  ],
  [
    'Já confirmou com a contadora como recolher IBS e CBS no período?',
    'Dentro do Simples',
    'Pelo regime regular, fora do Simples',
    'Ainda não confirmei',
  ],
];
const button = 'bg-brand-600 rounded-lg px-5 py-3 font-semibold text-white';
const panel = 'space-y-4 rounded-2xl bg-white p-5 sm:p-7 border border-border shadow-sm';
export default function Guide({ company, regime }: { company: string; regime: string }) {
  const [answers, setAnswers] = useState<string[]>([]);
  const [advanced, setAdvanced] = useState(false);
  const [activity, note, period, kind, method] = answers;
  const simple = kind === '1',
    service = note === '1' || note === '3',
    goods = note === '2' || note === '3';
  const mixed = activity === '3' || note === '3';
  const when = questions[2][Number(period)];
  if (advanced)
    return (
      <>
        <div className="bg-brand-50 p-4 text-center">
          <button className="text-brand-700 underline" onClick={() => setAdvanced(false)}>
            Voltar à orientação
          </button>
        </div>
        <Fiscal
          company={company}
          regime={
            simple && method === '1' ? 'simples' : simple && method === '2' ? 'regular' : regime
          }
        />
      </>
    );
  return (
    <main className="bg-bg-muted text-foreground min-h-screen">
      <header className="bg-brand-600 border-brand-500 border-b-4 text-white">
        <div className="mx-auto flex max-w-3xl justify-between px-5 py-5">
          <strong>CFiscal</strong>
          <span>Access · Consult Services</span>
        </div>
      </header>
      <div className="mx-auto max-w-3xl space-y-5 px-4 py-7 leading-relaxed">
        <p className="text-muted text-sm">CNPJ com final {company.slice(-4)} · Consulta liberada</p>
        {!answers.length ? (
          <form
            className={panel}
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              setAnswers(questions.map((_, i) => String(form.get(String(i)) || '')));
              window.scrollTo(0, 0);
            }}
          >
            <h1 className="text-brand-700 text-2xl font-bold">
              Como preparar suas notas para 2027 e 2028?
            </h1>
            <p>
              Conte como sua empresa trabalha. Se tiver dúvidas, escolha a opção que indica isso.
              Você não precisa de códigos fiscais.
            </p>
            {questions.map(([title, ...options], i) =>
              i === 4 ? null : (
                <label className="block font-semibold" key={title}>
                  {title}
                  <select
                    className="border-border mt-1 block w-full rounded-lg border p-3 font-normal"
                    name={String(i)}
                    required
                    defaultValue=""
                    onChange={
                      i === 3
                        ? (e) => {
                            const field = e.target.form?.querySelector('fieldset');
                            if (field) {
                              field.hidden = e.target.value !== '1';
                              field.disabled = field.hidden;
                            }
                          }
                        : undefined
                    }
                  >
                    <option disabled value="">
                      Selecione
                    </option>
                    {options.map((x, n) => (
                      <option value={n + 1} key={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                </label>
              ),
            )}
            <fieldset hidden disabled>
              <legend className="font-semibold">{questions[4][0]}</legend>
              {questions[4].slice(1).map((x, n) => (
                <label key={x} className="block py-2">
                  <input type="radio" name="4" required value={n + 1} /> {x}
                </label>
              ))}
            </fieldset>
            <button className={button}>Ver minha orientação</button>
          </form>
        ) : (
          <>
            <h1 className="text-brand-700 text-2xl font-bold">Seu plano de preparação</h1>
            <p>
              {when} · {questions[3][Number(kind)]}
            </p>
            <section className={panel}>
              <h2 className="text-brand-700 text-xl font-bold">Notas fiscais em 2027</h2>
              <p>
                {period === '3'
                  ? 'Use as notas de 2027 como referência. Antes da operação em 2028, confirme as regras então vigentes.'
                  : 'Antes da primeira emissão do semestre, teste uma nota no ambiente de homologação do emissor. Confira se os dados do cliente, a descrição e o valor batem com o contrato ou pedido.'}
              </p>
              {simple ? (
                <p>
                  {method === '1'
                    ? 'Você informou que IBS e CBS serão recolhidos dentro do Simples. Confira se o emissor está configurado para essa opção e valide com a contadora o que vai na guia do Simples.'
                    : method === '2'
                      ? 'Você informou que apura IBS e CBS pelo regime regular. Separe as notas de compras e vendas para conferir a apuração desses tributos fora da guia do Simples.'
                      : 'Peça à contadora o comprovante da opção válida para o semestre. Estar no Simples, por si só, não informa se IBS e CBS serão apurados dentro ou fora dele.'}{' '}
                  {period === '2'
                    ? 'Confira a opção válida para julho a dezembro, que pode diferir da do primeiro semestre.'
                    : 'Confirme a vigência da opção na data de emissão.'}{' '}
                  Pergunte quais campos de IBS e CBS devem aparecer na sua nota.
                </p>
              ) : (
                <p>
                  {kind === '4'
                    ? 'Primeiro, peça à contadora a confirmação do regime do CNPJ e da data de vigência. Não escolha um regime pelo tipo de nota.'
                    : kind === '2'
                      ? 'Confirme se o CNPJ continuará como MEI e quais regras próprias de emissão se aplicam. Não use automaticamente as regras de ME e EPP.'
                      : 'Confirme com a contadora o tratamento da operação e quais informações de IBS e CBS o emissor deve preencher.'}
                </p>
              )}
              {service && (
                <p>
                  <strong>Serviços. </strong>
                  {simple
                    ? 'Se a empresa continuar como ME ou EPP do Simples e o serviço exigir NFS-e, utilize o Emissor Nacional da NFS-e.'
                    : 'Confirme se o serviço exige NFS-e e qual emissor usar.'}{' '}
                  Confira a descrição do serviço, o município e os dados do tomador.
                </p>
              )}
              {goods && (
                <p>
                  <strong>Produtos. </strong>Confirme com a contadora se a venda pede NF-e ou NFC-e.
                  Teste o cadastro do produto e confira quantidade, valor e destinatário.
                </p>
              )}
              {(note === '4' ||
                activity === '4' ||
                (activity === '1' && goods) ||
                (activity === '2' && service)) && (
                <p>
                  Leve um contrato ou pedido à contadora para identificar qual documento corresponde
                  à operação antes de emitir.
                </p>
              )}
              {mixed && (
                <p>
                  Separe os valores de mercadorias e serviços no orçamento. Confirme se a operação
                  exige documentos distintos.
                </p>
              )}
            </section>
            <section className={panel}>
              <h2 className="text-brand-700 text-xl font-bold">O que preparar para 2028</h2>
              <p>
                Apurar é conferir as operações e calcular os tributos do período. Declarar é
                informar os dados exigidos ao Fisco. Uma entrega em 2028 pode tratar de operações de
                2027.
              </p>
              <ol className="list-decimal space-y-3 pl-5">
                <li>
                  Por mês de 2027, reúna notas emitidas e recebidas, cancelamentos e comprovantes de
                  pagamento. Compare o faturamento com os recebimentos e explique diferenças, como{' '}
                  {activity === '1'
                    ? 'um serviço faturado em dezembro e recebido em janeiro.'
                    : 'vendas parceladas ou devoluções.'}
                </li>
                <li>
                  {simple
                    ? 'Peça à contadora que confira as apurações mensais do Simples e confirme se a DEFIS se aplica ao ano-calendário de 2027, qual o prazo e quais dados faltam.'
                    : kind === '2'
                      ? 'Confirme se cabe a declaração anual do MEI e separe a receita de cada atividade.'
                      : 'Peça a lista de declarações do CNPJ, os períodos abrangidos e os prazos conforme o regime e a atividade.'}{' '}
                  Esta orientação trata da empresa e não do imposto de renda pessoal.
                </li>
                <li>
                  Revise os prazos de cancelamento no emissor. Em 2028, a uniformização alcança
                  determinados documentos. Confirme se o seu está entre eles.
                </li>
              </ol>
            </section>
            <p className="text-muted text-sm">
              Orientação baseada nas suas respostas. Confirme as regras vigentes com sua contadora
              antes de emitir ou declarar. Nenhum valor foi calculado.
            </p>
            <div className="flex flex-wrap gap-5">
              <button
                className={button}
                onClick={() => {
                  setAnswers([]);
                  window.scrollTo(0, 0);
                }}
              >
                Nova orientação gratuita
              </button>
              <button
                className="text-brand-600 underline"
                onClick={() => {
                  setAdvanced(true);
                  window.scrollTo(0, 0);
                }}
              >
                Cálculo detalhado (opcional)
              </button>
            </div>
            <section className={panel}>
              <h2 className="font-semibold">Fontes da Receita Federal</h2>
              <a
                className="text-brand-600 block underline"
                target="_blank"
                rel="noopener noreferrer"
                href="https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2026/dezembro/reforma-tributaria-receita-federal-e-comite-gestor-do-ibs-consolidam-regras-sobre-documentos-fiscais-eletronicos"
              >
                Documentos fiscais e cancelamentos
              </a>
              <a
                className="text-brand-600 block underline"
                target="_blank"
                rel="noopener noreferrer"
                href="https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2026/novembro/comite-gestor-do-simples-nacional-publica-novas-regras-para-o-simples-nacional-e-para-a-transicao-da-reforma-tributaria"
              >
                Simples Nacional e transição tributária
              </a>
              <a
                className="text-brand-600 block underline"
                target="_blank"
                rel="noopener noreferrer"
                href="https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2026/agosto/simples-nacional-nfs-e-nacional-sera-obrigatoria-para-me-e-epp-a-partir-de-1o-de-novembro-de-2026/"
              >
                NFS-e nacional para ME e EPP
              </a>
            </section>
          </>
        )}
      </div>
    </main>
  );
}
