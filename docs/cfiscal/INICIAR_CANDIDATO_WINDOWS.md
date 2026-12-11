# Candidato Windows com um comando, somente laboratório CFiscal

**PR #33 em rascunho.** Todos os dados, contas, pedidos, créditos e CNPJs são
**sintéticos**. Não conecta bancos operacionais, Supabase, PSP, e-mail ou Pix real.
Não é um piloto comercial nem publicação.

## Único comando para iniciar

No Prompt de Comando ou PowerShell do Windows, **na raiz do repositório 7Service**:

```powershell
.\iniciar-cfiscal-local.cmd
```

O inicializador cria um PostgreSQL 16 **somente em Docker local já instalado**,
com `--pull never`, volume temporário em memória e porta dinâmica publicada
exclusivamente em `127.0.0.1`. Inicializa as tabelas sintéticas e,
pelo reconciliador auditável já aprovado, prepara um crédito de teste
liquidado de R$ 15 para o CNPJ de demonstração `00.000.000/0001-91`.
O convite é colocado somente na caixa postal local; seu token é
pré-preenchido na página do navegador de demonstração.
Nenhuma senha é criada antecipadamente para a conta nova.

O navegador é aberto automaticamente, se o Windows permitir. Caso contrário,
copie a URL `CFISCAL_LOCAL_READY=http://127.0.0.1:PORTA` exibida pelo terminal.

Na página: confirme o e-mail fictício `novo@example.invalid`,
escolha a senha no campo de cadastro, clique **Criar conta pelo convite**
e depois faça login com a senha escolhida. Consulte o mesmo CNPJ e veja
`amountCents=0` sem novo pedido. Para um CNPJ sintético diferente,
o pedido será R$ 15, sempre **sem Pix real**.

A demonstração também prepara uma conta **já existente** no provedor de
identidade descartável, exclusivamente para comparar os direitos de clientes.
Seu endereço e senha sintéticos são mostrados no terminal do servidor.

**Encerramento:** pressione Ctrl+C no terminal. O script para e remove o
contêiner temporário; os dados não são preservados porque o PostgreSQL
roda em `tmpfs`. O Docker não deve deixar serviço remoto ou banco persistente.

## Pré-requisitos explícitos, nenhum instalado automaticamente

- Windows com Node.js 22 ou superior e dependências do projeto já disponíveis
  em `node_modules`, obtidas anteriormente via `npm ci`.
- Docker Desktop ou engine Docker **já instalado, em execução e com contêineres
  Linux disponíveis**. O script não instala nem inicia o Docker.
- Imagem `postgres:16` já presente no cache local. Se não estiver,
  o script falha com `postgres_16_image_not_cached_no_automatic_pull`.
  Qualquer download manual da imagem exige autorização e ação explícita
  do usuário. Nenhum download é feito pelo inicializador.
- Permissão de executar o Docker localmente e de abrir conexões loopback.

Se algum item faltar, a inicialização **falha antes de criar o banco**
e informa a dependência exata; não há fallback para URL remota.

## Limites técnicos e fiscais

Este candidato bloqueia `NODE_ENV=production`, Vercel,
`CFISCAL_AVULSA_LAB_PG_URL` preexistente ou `DATABASE_URL`,
e rejeita configuração de checkout fiscal externo no processo.
A conexão PostgreSQL é formada internamente a partir de credenciais
sintéticas aleatórias e de uma publicação Docker em `127.0.0.1`.
Não aceita URL de banco enviada pelo navegador.

**O motor fiscal oficial NÃO é iniciado nesse modo.**
Sem JDK 25 e motor RTC oficial fixado, a consulta devolve
`engine_unavailable`, com relatório nulo. Não reproduz CBS/IBS
pré-calculados nem chama o stub para apresentá-los como resultado oficial.

O ensaio oficial, separado, continua documentado nas evidências
do GitHub Actions da PR #33, usando JDK 25, Flyway descartável e pin
`f1eebd7ce3157423b1a6aaca7dc1d6c3395452c4`.
O candidato Windows NÃO afirma ter executado esse motor.

## Smoke específico sem repetir as outras baterias

O mesmo inicializador dispõe de `--smoke` para uma execução descartável:
arranque, conciliação sintética, convite, primeiro login, conta existente,
reconsulta gratuita, novo CNPJ cobrado e motor indisponível.

```powershell
.\iniciar-cfiscal-local.cmd --smoke
```

A CI executa esse smoke **em Ubuntu com Docker e PostgreSQL descartável**
e realiza um pré-check do arquivo `.cmd` em `windows-latest`.
Se o runner Windows não tiver Docker com a imagem já presente,
o resultado informa `CFISCAL_WINDOWS_START_NOT_VERIFIED`;
a validação do arranque completo no Windows real **não é declarada**.
Não há instalação silenciosa nem tentativa de contornar a infraestrutura.

Para revisar o programa antes de qualquer execução, leia
`scripts/cfiscal-windows-local.mjs` e `iniciar-cfiscal-local.cmd`.
