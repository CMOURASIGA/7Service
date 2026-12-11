# CFiscal | Consulta avulsa por CNPJ - candidata isolada

**Regra vigente em 11/12/2026: R$ 15 uma única vez por CNPJ e por cliente; toda reconsulta subsequente daquele CNPJ é gratuita.** A antiga proposta de R$ 10 por reconsulta foi **revogada**.

## Modelo comercial e mensagens das telas

1. **Solicitação:** "Informe seu e-mail e CNPJ para iniciar a consulta." O CNPJ é normalizado, aceita com/sem máscara, e a identidade fornecida não substitui autenticação no Access. Um CNPJ isolado não garante relatório conclusivo: competência e documentos fiscais podem ser necessários.
2. **Primeira compra do CNPJ:** "Primeira consulta deste CNPJ: R$ 15,00. Pagamento via Pix por pedido." O pedido pendente idêntico é reaproveitado; não cria Pix novo a cada clique.
3. **Comprovante recebido:** "Comprovante recebido para conferência. O acesso não será liberado até confirmação independente do crédito." Arquivo duplicado, divergente ou apenas visual nunca confirma pagamento.
4. **Crédito confirmado:** "Pagamento de R$ 15,00 confirmado. Este CNPJ está liberado para sua conta. As próximas consultas são gratuitas." O direito é persistente por par **cliente autenticado + CNPJ**; não é crédito de uso único.
5. **Reconsulta:** "Este CNPJ já foi liberado para sua conta. Reconsultar gratuitamente." **Nenhum pedido ou Pix**, nenhum consumo de crédito, mesmo que se gere novo relatório ou reabra relatório anterior. Exige sessão autenticada no Access; sessão de outro cliente não herda o benefício.
6. **Outro CNPJ:** "Este CNPJ ainda não foi liberado para sua conta. Primeira consulta: R$ 15,00."
7. **Acesso:** convide uma vez, com expiração e criação da própria senha no Access, ou redirecione para login de uma conta existente. **Nunca enviar senha por e-mail.**
8. **Dados insuficientes:** "Para concluir esta análise, informe competência e documentação fiscal verificável. O CNPJ por si só não permite validar todos os tributos e regras aplicáveis." Não marcar a consulta como concluída sem dados suficientes.
9. **Resultado:** vinculado ao cliente e CNPJ; apresentar escopo, documentos utilizados, competência, limitações e histórico. A leitura de um relatório existente não compra, não consome e não atualiza pagamento.

## Garantias de implementação

- Preço calculado no **backend**, nunca confiado ao navegador. R$ 15,00 (1500 centavos) na primeira liberação de cada CNPJ por cliente.
- Após a confirmação **independente** de um único crédito, criar um direito permanente por cliente+CNPJ; constraint única transacional. Pix/reconsulta posteriores não podem gerar direito duplicado.
- Comprovante enviado = apenas evidência pendente. Usar retorno verificado do PSP/banco ou reconciliação manual auditada do crédito no extrato; identificar transação e impedir reutilização em outros pedidos.
- Cliente autenticado é obtido pela sessão/identidade do Access (não por customerId arbitrário do body); enforce isolamento também no PostgreSQL/RLS e na leitura/exportação de relatórios.
- Alterações concorrentes e reinícios exigem transações ACID e índices únicos no ambiente segregado. Modelo `consulta-avulsa.mjs` em memória é somente laboratório de contrato, não operação comercial.
- Não reutilizar a licença R$ 100/168h; consulta avulsa é um direito distinto. Nenhuma mudança nas rotas AC014 nem na implantação R4.
- Não armazenar XML/relatórios fiscais reais em localStorage público, nem usar o piloto Python/SQLite monousuário na internet.
- Sem PIX real, e-mail externo, alterações em produção, banco operacional, custos ou novas publicações.

## Matriz mínima de regressão

| Caso | Esperado |
|---|---|
| CNPJ `12345678000199` e `12.345.678/0001-99` | Mesmo par cliente+CNPJ |
| Primeiro pedido | R$ 15,00 |
| Pedido pendente duplicado | Mesmo pedido, nenhum novo Pix |
| Crédito confirmado | Liberação do CNPJ somente ao cliente pagador |
| Reconsulta após confirmação | Grátis, sem pedido, Pix ou consumo |
| Abrir o mesmo relatório | Grátis, mesmo registro |
| Nova consulta e relatório do mesmo CNPJ | Grátis, relatório adicional |
| CNPJ distinto do mesmo cliente | Novo pedido de R$ 15,00 |
| Mesmo CNPJ em cliente distinto | Novo pedido de R$ 15,00 |
| Comprovante pendente/divergente/duplicado | Nunca libera |
| Crédito reutilizado ou divergente | Rejeitado |
| Conta existente | Login, sem envio de senha |
| Convite novo | Único, expirável, sem senha enviada |
| Acesso anônimo/cruzado | Rejeitado |
| Dados fiscais insuficientes | Sem relatório conclusivo; direito preservado |

## Estado da candidata

Esta branch contém o **domínio de simulação isolado**, testes e especificação de telas. Ainda faltam adaptadores reais de armazenamento transacional, autenticação/convite Access, confirmação PSP/banco, e fluxo fiscal com dados permitidos. **Não afirmar GO comercial** apenas com estes testes.
