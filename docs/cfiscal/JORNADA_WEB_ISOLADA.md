# Jornada web isolada CFiscal no Access

**Somente homologação, 11/12/2026. NÃO usar como serviço comercial.**

## Arquitetura e acesso

A interface é servida por `src/lib/cfiscal/avulsa/cfiscal-lab-web.mjs` no endereço **127.0.0.1**, sem roteamento no Next.js/Vercel. Não existe página ou API acessível em produção. O servidor só inicia quando `CFISCAL_AVULSA_WEB_LAB_ENABLED=true` e se recusa a iniciar em `NODE_ENV=production` ou Vercel. Só aceita PostgreSQL descartável em loopback, definido por variável própria e sem fallback para Supabase.

Reaproveita `ConsultaAvulsaPostgres` aprovada no laboratório, sem recrear o mecanismo de compra ou direitos. As sessões de cliente são cookies HttpOnly e SameSite=Strict, vinculadas a tokens assinados de `AccessCustomerLabIdentity`. Nenhum token administrativo é aceito; não há produção, e o emissor de login é explicitamente sintético, não o módulo de identidade real do Access.

## Comando local

Preparar banco PostgreSQL descartável separado, com permissão para criar o schema `cfiscal_avulsa_lab`. Na raiz do 7Service:

```bash
npm ci
export CFISCAL_AVULSA_WEB_LAB_ENABLED=true
export CFISCAL_AVULSA_LAB_PG_URL='postgres://postgres:postgres_test_pw@127.0.0.1:5432/cfiscal_avulsa_disposable'
npm run dev:cfiscal-avulsa-web
```

O terminal imprime o link `http://127.0.0.1:PORTA` onde a porta é escolhida automaticamente. Não há publicação externa. Opcionalmente defina `CFISCAL_LAB_PORT` para uma porta livre.

Contas sintéticas locais:
- `cliente@example.invalid` / `synthetic-password-01`
- `outro@example.invalid` / `synthetic-password-02`

A interface permite entrar, verificar/criar pedido de R$ 15, registrar comprovante sintético, consultar estado, preparar e resgatar convite de uso único, consultar o resultado do motor RTC oficial local quando disponível (ou receber estado explícito sem cálculo) e reconsultar o mesmo CNPJ gratuitamente.

**Confirmação independente:** a rota web do cliente não aprova crédito. Para aprovar um pedido sintético, digite no terminal do servidor:
```text
confirmar ID-DO-PEDIDO
```
O processo local confere a ordem pendente, aprova exclusivamente no verificador fictício em memória e chama a transação PostgreSQL do `ConsultaAvulsaPostgres`. Não existe endpoint HTTP público ou financeiro para essa ação. O comprovante sozinho nunca concede direito.

## Teste HTTP com duas contas, banco efêmero CI

```bash
export CFISCAL_AVULSA_LAB_PG_URL='postgres://postgres:postgres_test_pw@127.0.0.1:5432/cfiscal_avulsa_disposable'
export CFISCAL_AVULSA_LAB_REQUIRED=true
npm run test:cfiscal-avulsa-web
```

O workflow `.github/workflows/develop-quality-gates.yml` cria um PostgreSQL 16 descartável e executa a suíte HTTP com `# skipped 0` como condição obrigatória. A suíte acessa a página HTML e os endpoints HTTP por `fetch`, autentica duas contas, comprova pedido R$ 15, comprovante pendente, confirmação de teste separada, caixa postal/convite, contrato HTTP fiscal com stub explicitamente identificado, reconsulta grátis sem Pix, outro CNPJ com novo pedido e isolamento. O stub não grava um relatório fiscal nem comprova o cálculo real. Valida rejeição de sessão administrativa, sem sessão e Origin divergente.

**Cuidado:** os testes HTTP limpam as tabelas do schema descartável de laboratório. Jamais apontar para dados existentes ou banco operacional.

## Limites para piloto

- O login é apenas simulador de contas Access, com credenciais estáticas fictícias e sessions em memória. Não é a autenticação de clientes real nem um mecanismo de provisionamento de senha.
- O convite é emitido para caixa postal local; o resgate confirma uso único, mas ainda não provisiona conta real.
- A confirmação bancária vem de aprovador sintético por terminal; nenhum PSP, extrato real ou webhook foi conectado.
- O contrato fiscal está conectado aos endpoints oficiais do Regular (porta 8080) e do Simples (8082), mas o teste HTTP usa um stub identificado. Nenhum valor retornado pelo stub é salvo ou descrito como cálculo real. Sem motores locais aptos, o resultado é `engine_unavailable` e o relatório permanece inexistente.
- Para cálculo verdadeiro, iniciar localmente os motores segundo `CMOURASIGA/Cfiscal/INTEGRACOES.md` e apontar as variáveis `CFISCAL_RTC_REGULAR_CHECKOUT` e `CFISCAL_RTC_SIMPLES_CHECKOUT` para os checkouts com SHAs fixados. O adaptador verifica `git rev-parse HEAD` antes de enviar o vetor de teste. O pacote Java 25 e o banco Flyway offline usados pelo CFiscal devem estar disponíveis, além dos serviços escutando apenas em loopback.
- A integração aceita apenas os vetores 101, 102 e 201 definidos nas amostras do CFiscal. Para CNPJ diferente, competência divergente ou documento não autorizado, retorna `awaiting_fiscal_data`; não cria alíquota nem regras fiscais novas.
- O cálculo real, quando possível, apresenta `CALCULADO` ou `CALCULO_SIMULADO`, versão do motor, IBS/CBS calculados e divergências do exemplo. Não garante validade fiscal, assinatura, XSD ou enquadramento real.
- Não há envio de e-mail externo, Pix real, produção, Supabase operacional, novos custos, reabertura da AC014-R4 ou alteração de pins da Receita.

**Conclusão possível:** aceite técnico da jornada web local isolada, após log CI verde com zero testes ignorados. **Não é GO para piloto externo**.

## Evidência de contrato versus cálculo efetivo

Os testes `src/lib/cfiscal/avulsa/cfiscal-existing-engine.test.mjs` verificam payloads dos vetores e recusa de valores fictícios. A suíte HTTP passa pelo pedido pago, autorização de duas identidades sintéticas e resposta do contrato; quando a resposta vem do stub, confirma `contract_test_only`, `calculationConfirmed=false` e `report=null`. Não declarar GO fiscal sem executar o motor oficial na revisão adotada. A versão do código do CFiscal e os pins não foram alterados.
