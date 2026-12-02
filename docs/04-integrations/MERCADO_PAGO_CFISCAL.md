# Mercado Pago + CFiscal | Configuração inicial para Checkout Pro
**Data:** 02/12/2026 | **Branch:** develop | **Status:** integração em preparação, pagamento real DESABILITADO

## Oferta aprovada pelo responsável
- Produto: CFiscal
- Plano: `CFISCAL-7D`
- Preço: **R$ 100,00 por compra**
- Duração: **168 horas**
- Renovação: **manual, mediante novo pagamento**
- Abrangência: **múltiplos CNPJs consultados pelo mesmo usuário nominal**, mantendo dados no navegador
- Responsável pelo licenciamento: **Access Management Service**
- Serviços fiscais **não são oficialmente apurados**, não há integração plena com a Receita nesta modalidade.

## 1. Ações do titular da conta Mercado Pago (sem compartilhar credenciais no chat)
1. Acesse **https://www.mercadopago.com.br/developers/panel/app** ou menu "Suas integrações" em https://www.mercadopago.com.br/developers/.
2. Entre com a conta vendedora já existente. Se não houver uma aplicação exclusiva CFiscal, clique em **Criar aplicação** e escolha pagamentos online / Checkout Pro, conforme as opções disponíveis no painel.
3. Nome sugerido: **Consult Services CFiscal**. Guarde o **ID da aplicação**, que é um identificador administrativo, não uma credencial secreta.
4. Abra a aplicação > **Credenciais de teste**. Ative-as se solicitado. O painel fornece **Public Key de teste** e **Access Token de teste**.
5. Configure **Webhooks** para o evento de pagamentos, inicialmente com URL HTTPS do backend de testes do Access (ainda não criada). O painel emitirá uma **chave secreta de assinatura de Webhook**.
6. Não crie plano recorrente no menu **Assinaturas**, porque nossa operação usa um pagamento avulso por semana. O preço será enviado pela nossa API em cada preferência.
7. Use as **contas de teste** e realize uma transação completa para conferir webhook, pagamento, aceite, licenciamento, expiração e renovação.
8. Somente após homologação, configure as credenciais de produção na Vercel do Access com ambiente separado.

Documentação:
- https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/overview
- https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/test-accounts
- https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/payment-notifications
- https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/additional-content/credentials

## 2. Variáveis reservadas no backend Access (NÃO INSERIR NO NAVEGADOR)
- `MERCADOPAGO_ACCESS_TOKEN_TEST`: credencial privada de teste no cofre de variáveis da Vercel develop.
- `MERCADOPAGO_WEBHOOK_SECRET_TEST`: segredo de validação de assinatura de Webhook para teste.
- `MERCADOPAGO_ACCESS_TOKEN_PROD`: somente em produção após homologação.
- `MERCADOPAGO_WEBHOOK_SECRET_PROD`: somente em produção após homologação.
- `CFISCAL_CHECKOUT_MODE`: **test** na develop; mudar somente após homologação.
- `CFISCAL_TERMS_VERSION` e `CFISCAL_TERMS_SHA256`: versão aprovada e hash do texto imutável.
- `CFISCAL_TERMS_DRIVE_FOLDER_ID`: ID da pasta privada que será fornecida pelo gestor.
- Credenciais do Drive: preferir mecanismo da conexão/conta de serviço autorizada com escopo mínimo; não usar chaves em código.
- Segredos não podem aparecer em logs, GitHub, frontend, capturas de tela, PDFs ou conversas.

## 3. O que já está em código
- `src/lib/cfiscal/commercial-policy.ts`: plano, vigência, renovação e decisão fail-closed em datas UTC do servidor.
- `src/lib/cfiscal/mercado-pago-checkout.ts`: prepara preferências `POST /checkout/preferences` com item fixo R$100, `external_reference` do pedido, callback HTTPS e token privado no backend. O modo de teste requer `sandbox_init_point`, sem redirecionar para o pagamento real.
- Testes unitários para preço, período, suspensão, expiração, troca de usuário e checkout.
- **Ainda não há endpoint público e nenhuma cobrança foi ativada.**

## 4. O que falta implementar ANTES de aceitar dinheiro
1. Confirmar esquema e migrações Supabase do Access para pedidos, pagamentos, aceites, licenças e Webhooks idempotentes. É proibido atualizar status sem transação auditável.
2. Login autenticado de usuário final fora do painel administrativo, preservando Access como control plane. Validar JWT/sessão e vínculo pessoal do pedido.
3. `POST /api/cfiscal/orders`: pedido persistido no banco **antes** da preferência MP, com `external_reference`/UUID interno imutável.
4. `POST /api/webhooks/mercadopago`: verificar `x-signature`, `x-request-id`, `data.id`, persistir evento, consultar `GET /v1/payments/{id}` com token privado, validar `status=approved`, valor 100 BRL, seller e referência. Tratamento de eventos duplicados e fora de ordem.
5. Registrar aceite expresso e versionado dos termos no backend com vínculo usuário/pedido/CNPJ de contratante; disponibilizar recibo baixável.
6. Arquivar automaticamente recibo na pasta **privada** do Google Drive, vinculando fileId/hash à evidência no Access. Falha de Drive não deve ser ocultada; enfileirar retentativa e auditar.
7. Conceder acesso ao produto CFiscal somente quando pagamento aprovado E termos aceitos. Calcular vigência no backend. Renovação sempre por novo pedido pago.
8. Adotar controle real de acesso ao CFiscal no servidor, antes de publicar para clientes. Somente esconder menus ou verificar localStorage é insuficiente.
9. Proteger relatório final como operação autenticada/licenciada; **dados fiscais continuam no navegador** conforme política declarada.
10. Disponibilizar exportação e exclusão dos dados locais mesmo após vencimento, além de avisos antes do prazo.
11. Testes de pagamento pendente, aprovado, cancelado, estornado, chargeback, webhook falso/duplicado, expiração 168h, reentrada, renovação antecipada, dispositivo novo, logout e autorização revogada.
12. Revisão jurídica dos termos, privacidade e cancelamento, mais validação contábil do escopo tributário antes de lançamento real.

## 5. Política de empresas
A licença é vinculada a **uma pessoa** e a um contrato no Access, mas permite analisar quantos CNPJs forem necessários no navegador. Esses CNPJs são dados de análise e **não** significam que o usuário adquiriu acesso ao tenant/conta de terceiros no Access. O titular é responsável por deter autorização para processar os XMLs que importar.

## 6. Decisões ainda aguardadas
- Link/ID da pasta privada do Google Drive para termos.
- Nome empresarial e CNPJ da pessoa jurídica vendedora e canal de suporte/contato.
- Publicação de política de privacidade, cancelamento/reembolso e termos aprovados por revisão jurídica.
- Aplicação MP configurada, com credenciais TESTE armazenadas **somente no backend**.
- Domínio final comercial e fluxo de login final.
