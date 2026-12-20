# Pix Ledger Realtime — Demo

Demo educacional de ledger Pix idempotente com conciliação em tempo real, criada para estudar lançamentos, reenvios seguros e divergências com **dados fictícios**, sem movimentar dinheiro real.

## Objetivo

Demonstrar um fluxo simulado de eventos Pix que registra lançamentos em um ledger, evita duplicidades por idempotência e concilia eventos recebidos com os lançamentos em tempo real.

## Escopo

- Fundação: estrutura inicial, contratos e dados fictícios da demo.
- Idempotência: reenvios e retries não duplicam lançamentos nem efeitos.
- Ledger: lançamentos imutáveis, saldos derivados e trilha de auditoria.
- Conciliação: comparação em tempo real entre eventos Pix simulados e o ledger.
- Divergências: detecção, classificação e tratamento de diferenças.
- Observabilidade: métricas, logs e rastreamento do fluxo.
- Posts: notas técnicas sobre ledger, idempotência e conciliação.

## Fora de escopo

- Transações Pix, contas ou saldos reais.
- Integração com bancos, PSPs ou o arranjo Pix real.
- Chaves Pix, documentos ou dados pessoais reais.

## Dados

Todos os nomes, chaves, valores, contas e eventos usados neste repositório são fictícios e servem apenas para fins educacionais.

O contrato exige marcadores explícitos de ficção: IDs `evt_fict_*`, `idem_fict_*` e `E_FICT_*`, além de chaves `fict-*@exemplo.invalid` no domínio reservado `.invalid`. A conta de referência da demo é `fict-conta-demo@exemplo.invalid`.

## Status

- Issue #1: fundação com estrutura, convenções, contrato de eventos, amostra fictícia validável e comandos de acompanhamento.
- Issue #2: idempotência em memória com replay de reenvios, conflito explícito de payload, proteção contra duplicidade em andamento e retenção de chaves.
- Issue #3: ledger em memória com lançamentos imutáveis, saldo derivado, correção por compensação, extrato determinístico e deduplicação idempotente.
- Issue #4: conciliação em tempo real com classificações, fila de divergências com motivo e próximo passo manual, resolução auditável e reprocessamento idempotente.
- Issue #5: observabilidade em memória com métricas, logs estruturados seguros, correlação por evento fictício, alertas simulados e verificação local de saúde.
- Próximas etapas: posts técnicos (#6).

## Estrutura do repositório

```text
contracts/pix-event.schema.json   Contrato JSON Schema (Draft 2020-12) dos eventos Pix simulados
data/eventos-pix-ficticios.ndjson Amostra oficial de eventos 100% fictícios (um JSON por linha)
docs/convencoes.md                Convenções do projeto e regras de dados fictícios
docs/eventos-pix.md               Documentação dos campos, tipos e exemplos do contrato
docs/idempotencia.md              Fluxos de idempotência, conflitos e retenção de chaves
docs/ledger.md                    Lançamentos imutáveis, saldo derivado, compensação e extrato
docs/conciliacao.md               Conciliação em tempo real, classificações e fila de divergências
docs/observabilidade.md           Métricas, logs seguros, correlação, alertas simulados e saúde da demo
src/domain/pix-event.ts           Tipos TypeScript e validação contra o schema
src/domain/idempotency.ts         Store de idempotência, digest canônico e conflitos
src/domain/money.ts               Aritmética inteira em centavos e formatação BRL
src/domain/ledger.ts              Ledger imutável, saldo derivado, compensação e extrato
src/domain/reconciliation.ts      Conciliação em tempo real, divergências e trilha de resolução
src/domain/observability.ts       Métricas, logs estruturados, correlação e alertas simulados
src/fixtures.ts                   Leitura e validação da amostra NDJSON
src/cli.ts                        Comandos de validação, exibição, ledger, extrato, conciliação e saúde
test/                             Testes com node:test
```

## Pré-requisitos

- Node.js 24 ou superior (executa TypeScript nativamente, sem build)
- npm

## Como executar

```bash
npm install
npm run validar    # valida a amostra contra contracts/pix-event.schema.json
npm run demo       # valida e exibe a linha do tempo e o resumo dos eventos fictícios
npm run ledger     # registra a amostra no ledger imutável e mostra o saldo derivado
npm run extrato    # consulta o extrato fictício em ordem cronológica determinística
npm run correcao   # demonstra uma correção por lançamento compensatório fictício
npm run conciliacao # demonstra a conciliação em tempo real e a fila de divergências
npm run observabilidade # exibe métricas, logs estruturados, correlação e alertas simulados
npm run saude      # verifica localmente a saúde da demo, sem servidor
npm test           # executa os testes
npm run typecheck  # verifica os tipos TypeScript
```

Nenhum dado real, serviço externo ou movimentação financeira é necessário.

## Como acompanhar a demo

1. Leia [`docs/eventos-pix.md`](docs/eventos-pix.md) para entender os campos e os dois tipos de evento (`pix.received` e `pix.sent`).
2. Abra [`data/eventos-pix-ficticios.ndjson`](data/eventos-pix-ficticios.ndjson) e acompanhe os eventos na ordem em que aparecem.
3. Rode `npm run validar` para confirmar que a amostra respeita o contrato.
4. Rode `npm run demo` para ver a linha do tempo e o resumo de entradas e saídas da conta fictícia.
5. Compare a saída com a amostra e as regras de [`docs/convencoes.md`](docs/convencoes.md).
6. Leia [`docs/idempotencia.md`](docs/idempotencia.md) para entender reenvios, conflitos de payload, duplicatas em andamento e retenção de chaves.
7. Leia [`docs/ledger.md`](docs/ledger.md) e rode `npm run ledger`, `npm run extrato` e `npm run correcao` para ver lançamentos imutáveis, saldo derivado e compensação.
8. Leia [`docs/conciliacao.md`](docs/conciliacao.md) e rode `npm run conciliacao` para acompanhar classificações, fila de divergências com motivo e próximo passo manual, resolução auditável e reprocessamento idempotente.
9. Leia [`docs/observabilidade.md`](docs/observabilidade.md) e rode `npm run observabilidade` e `npm run saude` para ver métricas, logs estruturados sem dados sensíveis, correlação por evento fictício, alertas simulados e a saúde local da demo.
10. Siga as issues do repositório para acompanhar a evolução: posts técnicos (#6).

As issues organizam o trabalho por tema, com objetivo, escopo, fora de escopo e critérios de aceite.
