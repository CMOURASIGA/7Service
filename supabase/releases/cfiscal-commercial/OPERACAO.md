# Histórico e operação do CFiscal comercial

As sete migrações abaixo foram aplicadas sequencialmente no projeto Consult pelo conector oficial, com vendas fechadas. Cada conteúdo foi comparado com `statements` no histórico; os hashes são blobs Git dos arquivos revisados. As 87 versões históricas anteriores foram preservadas.

- 20270101141944_cfiscal_pix_preco.sql — blob 70244d075bf8489c16cc0bb96c61a523b3610738
- 20270101142008_cfiscal_pix_claim.sql — blob 418ffa60f6ef6dcbb044ad685a5fe1d154d37654
- 20270101142013_cfiscal_guest_orders.sql — blob 1847ef95c59684396386d04896575e52f07e2b2d
- 20270101142017_cfiscal_guest_recovery.sql — blob e268b69830cec925cfdae1f9bbadbe1d85218dee
- 20270101142022_cfiscal_guest_delivery.sql — blob 894252069d6787141c33d96e6ebdd83fa4eda142
- 20270101142035_cfiscal_guest_expiry.sql — blob 9d73a9d0bc5c69b4d60e94500a834f9651a111a5
- 20270101142042_cfiscal_guest_recovery_privacy.sql — blob f754da15273c69907ee6d43a1472762f18627cce

Os 87 arquivos `historico_ja_aplicado` são marcadores, não SQL original, e falham caso executados. Nunca execute a raiz principal com `--include-all` nem altere manualmente o histórico. Compare novamente o histórico e o conteúdo antes de qualquer futura implantação: nesta raiz reconciliada, nenhuma dessas sete migrações deve aparecer pendente.

A contagem agregada prévia mostrou apenas o pagamento histórico já confirmado de R$ 15; após a migração permanece um registro pago de 1500 centavos. Não use esse pressuposto para outros projetos ou dados futuros.

Mantenha o fluxo de entrega habilitado ao pausar novas vendas. Preserve webhook, pedidos e schema em uma reversão. Após a existência de pedidos de R$ 10, não retorne à versão 600a5dd, que valida apenas R$ 15; use uma versão que reconheça os preços imutáveis e permita a conciliação de pedidos pendentes. Uma restauração de backup não deve descartar pedidos ou pagamentos posteriores.
