# Comparação executada da Receita: Regime Regular 1.7.2 × 1.7.3 (V0074)

**Execução real:** GitHub Actions [48895192983](https://github.com/CMOURASIGA/7Service/actions/runs/48895192983), JDK 25, dois JARs oficiais compilados, cada qual com Flyway e banco temporário distintos. **Não é** equivalência SQLite, fixture mockada ou resposta fabricada.

## Versões fixas e fontes

| Papel | Versão do POM | SHA do código oficial |
|---|---|---|
| Base atualmente fixada, não substituída | 1.7.2 | `f1eebd7ce3157423b1a6aaca7dc1d6c3395452c4` |
| Candidata apenas para comparação | 1.7.3 | `354241487cc78173aa4836084b4a29c4da29d353` |

Origem: `https://github.com/ReceitaFederal/calculadora-rtc-regime-regular`. A V0074 muda o fim de vigência de **30/11/2026 para 06/12/2026** e o início de **01/12/2026 para 07/12/2026** nas tabelas `CLASSIF_NBS_INDOP_LC` e `INDICADOR_OPERACAO_IBS_CBS`. Ver `flyway/sql/manutencao/V0074__ajustes_vigencia_cindop.sql` da tag 1.7.3.

## Execução reproduzível

Workflow isolado: `.github/workflows/rtc-regular-v0074-real-binary-compare.yml`.
Em cada runner descartável JDK25:

```bash
git clone --filter=blob:none https://github.com/ReceitaFederal/calculadora-rtc-regime-regular.git "$RTC_COMPARE_CHECKOUT"
git -C "$RTC_COMPARE_CHECKOUT" checkout --detach "$RTC_COMPARE_SHA"
cd "$RTC_COMPARE_CHECKOUT"
mkdir -p calculadora/db
sh ./mvnw flyway:migrate -Dflyway.configFiles=./flyway/flyway-pro.conf --batch-mode --errors
sh ./mvnw package -DskipTests --batch-mode --errors
# Na raiz da branch de comparação, com as variáveis de versão/checkout definidas:
node scripts/rtc-172-173-binary-compare.mjs
node scripts/rtc-172-173-diff.mjs /tmp/rtc-comparison
```

O programa inicia **`java -Dspring.profiles.active=offline -Dserver.address=127.0.0.1 -jar target/api-regime-geral.jar`** e solicita `POST /api/calculadora/observabilidade/regime-geral`, `GET /api/calculadora/nfse/situacoes-classificacoes-tributarias` e `GET /api/calculadora/nfse/indicador-operacao` por HTTP 127.0.0.1.

Vetor fictício constante: NFS-e 101, base **R$ 1.200**, NBS **122011200**, cClassTrib **200028**, CST **200**, UF RS, município 4314902. Variam somente as datas de fato gerador (30/11, 01/12, 06/12, 07/12/2026) e o modo **com ou sem alíquotas nominais preenchidas na entrada**. A entrada não é uma nota real.

## Resultado de verdade dos JARs

| Fato gerador | Sem alíquota manual 1.7.2 | Sem alíquota manual 1.7.3 | Indicadores NBS 1.7.2 | Indicadores NBS 1.7.3 |
|---|---|---|---:|---:|
| 30/11/2026 | CALCULADO: CBS R$ 4,32; IBS R$ 0,48 | CALCULADO: CBS R$ 4,32; IBS R$ 0,48 | 4 | 4 |
| 01/12/2026 | CALCULADO: CBS R$ 4,32; IBS R$ 0,48 | CALCULADO: CBS R$ 4,32; IBS R$ 0,48 | 2 | 4 |
| 06/12/2026 | CALCULADO: CBS R$ 4,32; IBS R$ 0,48 | CALCULADO: CBS R$ 4,32; IBS R$ 0,48 | 2 | 4 |
| 07/12/2026 | CALCULADO: CBS R$ 4,32; IBS R$ 0,48 | CALCULADO: CBS R$ 4,32; IBS R$ 0,48 | 2 | 2 |

**Classificações retornadas para a NBS:** em todos os quatro dias, ambos os JARs retornaram exatamente **uma combinação** de classificação e situação tributária, com conteúdo idêntico (hash do conjunto igual). O campo cClassTrib `200028` foi fornecido pelo vetor na entrada, e **não** deve ser descrito como classificação inferida automaticamente pela API do cálculo.

**Regras de indicador de operação:** a listagem oficial NBS retornou quatro indicadores ainda vigentes em 01–06/12 na 1.7.3, contra dois na 1.7.2. Os hashes dos indicadores confirmam mudança de conteúdo, não apenas contagem. Assim, a **V0074 tem efeito demonstrado na regra de vigência**, embora esse vetor específico mantenha os mesmos CBS/IBS finais.

**Modo com alíquotas manuais:** em 30/11, 01/12, 06/12 e 07/12, **ambos os JARs responderam HTTP 200 com `estadoItem=INCONSISTENCIA_ENTRADA` e sem totais CBS/IBS.** Não declarar equivalência numérica ou cálculo válido nesse modo; o extrator registrou apenas código de erro nulo, portanto **a causa detalhada da inconsistência não foi extraída**. O estado efetivamente recebido do motor é a evidência disponível.

As respostas de cálculo não expõem um identificador singular `regraAplicada` neste vetor. O efeito das regras de vigência foi comparado pelos endpoints oficiais de NBS/indicadores, separadamente dos totais tributários.

## Artefatos e limites

O run [48895192983](https://github.com/CMOURASIGA/7Service/actions/runs/48895192983) terminou com **três jobs aprovados**, contendo os arquivos JSON `1.7.2.json`, `1.7.3.json` e `comparison.json` como artefatos do workflow. Eles são outputs de processos Java oficiais, não de SQLite substituindo o binário; SQLite foi **somente o banco Flyway original exigido pelo perfil offline**.

**Decisão:** diferença funcional de vigência observada na listagem de indicadores entre 01 e 06/12; nenhuma diferença de CBS/IBS neste vetor sem alíquotas manuais. Isso **não aprova alteração de pin em produção** nem comprova equivalência de todos os documentos fiscais.

Nenhum commit foi aplicado à PR #33 ou à branch comercial, nenhum pin foi alterado; sem Pix real, e-mail externo, produção, deploy, merge ou reabertura R4.
