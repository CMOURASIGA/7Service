# CFiscal | Arquivamento sintético R4

Execute exclusivamente em homologação, com Supabase Auth e PostgreSQL segregados. Checkout, arquivamento comercial e ativação de licenças devem permanecer desligados. A versão 2 e a implantação R3 arquivada não são destinos da R4.

## Preparação

Crie um projeto Apps Script exclusivo com o código e o manifesto de `scripts/cfiscal-archive-test/`. Use uma chave nova de pelo menos 32 caracteres em `CFISCAL_ARCHIVE_TEST_SECRET` nos dois lados. Fixe `CFISCAL_ARCHIVE_TEST_FOLDER_ID` em `1oaLhlv8no0dmYs021GXiWsRzJdeEp5O6`. Com a flag do receptor em false, verifique o pareamento por desafio e faça o inventário da pasta. Aponte `CFISCAL_ARCHIVE_TEST_URL` do Access somente para o novo /exec. Configure no receptor `R4_VALID_UNTIL_UTC` com data ISO UTC até 60 minutos no futuro. Habilite `CFISCAL_ARCHIVE_TEST_ENABLED` e `CFISCAL_ARCHIVE_PROBE_ENABLED` unicamente durante a prova.

## Chamada e recuperação

Use POST sem corpo para `/api/cfiscal/commercial/archive-probe`, sessão real com clients.view e Origin local. Antes da primeira chamada, gere e guarde uma única Idempotency-Key UUIDv7 minúscula. O UUID é público e não substitui a sessão. Em Node.js, o comando abaixo produz uma chave para uma operação nova.

```sh
node -e "const t=Date.now().toString(16).padStart(12,'0'),r=require('node:crypto').randomUUID();console.log(t.slice(0,8)+'-'+t.slice(8)+'-7'+r.slice(15,18)+r.slice(18))"
```

Envie a chave no cabeçalho `Idempotency-Key`. O mesmo operador e a mesma chave reconstituem os mesmos bytes mesmo após reinício. O relógio na chave fornece exclusivamente a data sintética do recibo. Cada envio assina seu timestamp atual. O identificador Access não precisa ser enviado ao Google. Somente os campos sintéticos derivados chegam ao receptor.

| HTTP | Significado | Conduta |
|---|---|---|
| 200 | ID, hash e pasta confirmados pelo receptor | Conferir os bytes e a pasta pelo Drive. |
| 202 | Operação inconclusiva | Repetir o POST com a mesma chave e X-Archive-Action: lookup. A consulta nunca cria arquivo. |
| 404 com ARCHIVE_NOT_FOUND | Ausente no momento da consulta autenticada | Se for necessário gravar, usar a mesma chave com a ação archive. |
| 409 | Conteúdo ou hash conflitante | Preservar o original e interromper. |
| 400, 401, 403, 503 | Requisição inválida, sessão ausente, acesso negado ou prova desligada/incompleta | Corrigir a condição de entrada. |

O transporte tem 45 s para o ciclo completo, dentro de uma rota com maxDuration de 60 s onde a plataforma o suporta. Houve perda da confirmação aos 15,1 s na R3. O novo limite é um orçamento de teste, sem garantia de latência. Os logs medem conexão TLS (zero em conexão reutilizada), cabeçalhos, redirecionamento por GET, leitura e análise do JSON. A rota de consulta usa HMAC e o mesmo bloqueio do receptor. A busca por nome e verificação dos bytes preservam o arquivo quando a gravação do índice falha. A resposta pública exclui HMAC, cookies, URL de redirecionamento e conteúdo do recibo.

## Encerramento

Desligue as duas flags, remova a validade, arquive a implantação e revogue o OAuth exclusivo. Registre HTTP 503 no Access, encerramento do endpoint externo, contagens comerciais antes e depois e inventário da pasta. Preserve os comprovantes. Uma prova em memória ou com Google simulado não autoriza GO.
