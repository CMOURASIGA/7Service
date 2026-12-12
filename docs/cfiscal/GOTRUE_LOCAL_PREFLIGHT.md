# CFiscal / PR #33: ensaio isolado de convite e primeiro login

O pré-check e o ensaio são desligados por padrão e rejeitam arquivos `.env`,
configuração operacional e Vercel. Executar somente em checkout limpo,
em Linux, com Node 22+, Docker Compose e imagens públicas já em cache.

```bash
export CFISCAL_ACCESS_GOTRUE_LAB_ENABLED=true
export CFISCAL_LAB_SMTP_IMAGE=axllent/mailpit:v1.24.2
node scripts/cfiscal-access-gotrue-local.mjs --preflight
node scripts/cfiscal-access-gotrue-local.mjs --run
```

A bancada inicializa PostgreSQL oficial Supabase em armazenamento temporário,
GoTrue, PostgREST e Mailpit em rede interna. Um gateway permite somente Auth
e REST via loopback. Sem portas Docker publicadas: os acessos locais usam relays temporários restritos aos três serviços descartáveis. O portal original e o navegador rodam no próprio
executor, usando as portas locais do laboratório. Não há conexão com
Supabase operacional, SMTP externo, banco de clientes ou Pix real.
O serviço de objetos não faz parte do teste; só a migração que define seus
buckets e políticas fica explicitamente fora do escopo. O resultado não
valida arquivos, armazenamento ou a migração completa de produção.

O teste usa duas liquidações sintéticas, faz o convite pela interface
original, abre o link capturado, define senha, ativa a identidade e entra em uma
sessão nova. Confere que o mesmo CNPJ pode ser reconsultado de graça e que o
pagamento de um cliente não libera o CNPJ para o outro. Contêineres,
volumes e portal de ensaio são descartados ao final.

O workflow `cfiscal-access-real-local-lab.yml` está restrito à branch isolada.
Exige o campo de execução explícito no acionamento manual ou, antes de o
workflow existir na branch padrão, o marcador `[cfiscal-lab-run]` na mensagem
do commit enviado à branch de teste. A etapa baixa dependências e imagens
públicas no runner descartável **antes** de iniciar a bancada. Não há deploy.
Somente `CFISCAL_ACCESS_GOTRUE_E2E=PASS` prova que a jornada passou.
Pré-check bloqueado, erro de teste ou limpeza falha deixam o workflow vermelho.
