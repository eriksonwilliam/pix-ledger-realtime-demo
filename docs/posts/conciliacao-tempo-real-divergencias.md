# Conciliação em tempo real: divergência não é saldo forçado

Com idempotência ([#2](https://github.com/eriksonwilliam/pix-ledger-realtime-demo/issues/2)) e ledger imutável ([#3](https://github.com/eriksonwilliam/pix-ledger-realtime-demo/issues/3)) no lugar, faltava responder a uma pergunta: como saber se o que o ledger registrou bate com o que era esperado, sem que a conciliação vire uma segunda fonte de verdade? Foi o tema da issue [#4](https://github.com/eriksonwilliam/pix-ledger-realtime-demo/issues/4), implementado em [`src/domain/reconciliation.ts`](../../src/domain/reconciliation.ts).

Nesta nota eu explico as decisões que tomei, sempre com eventos fictícios e sem integração com Pix real.

## A conciliação só lê

A primeira decisão foi dar à conciliação uma visão somente leitura do ledger (`LedgerView`). Ela enxerga `entries()`, mas não consegue postar, editar, apagar, compensar nem escrever saldo.

Isso parece burocrático, mas define a responsabilidade: o ledger é a fonte de verdade dos lançamentos; a conciliação é uma lente que compara. Se a conciliação encontrasse uma diferença, ela registra a divergência — e para por aí.

Consequência prática: uma divergência não muda o saldo. O saldo continua sendo derivado apenas dos lançamentos do ledger. Se a conciliação pudesse "corrigir" valores, eu teria dois lugares decidindo o saldo e nenhuma forma simples de auditar quem mandou em quê.

## Como cada evento esperado é confrontado

`ingestExpectedEvent(evento)` valida o evento contra o contrato, registra-o como esperado e reavalia a conciliação na hora. O confronto usa qualquer um destes vínculos com um lançamento:

- `sourceEventId === eventId`;
- `endToEndId`;
- `sourceIdempotencyKey === idempotencyKey`.

Cada lançamento é usado por no máximo um evento esperado; em empate, vence o menor `sequence`. Lançamentos de evento que sobram com a mesma identidade viram divergência de duplicidade. Lançamentos compensatórios são ignorados no confronto — eles não são derivados de eventos.

## As seis classificações

| Classificação | O que significa na demo |
| --- | --- |
| `reconciled` | Identidade, valor, natureza e conta conferem. |
| `pending` | Evento esperado ainda sem lançamento correspondente. |
| `amount_mismatch` | Identidade encontrada, mas valor ou natureza divergem. |
| `account_mismatch` | Identidade encontrada, mas a conta divergente. |
| `duplicate` | Reenvio idêntico, conflito de payload ou lançamento excedente. |
| `missing` | Lançamento de evento sem evento esperado correspondente. |

Quando conta e valor divergem ao mesmo tempo, a classificação é `account_mismatch`, porque a conta é conferida primeiro. Deixei essa prioridade explícita para o resultado não depender da ordem em que as verificações foram escritas.

## Divergência vira item de fila, não ajuste automático

Toda divergência detectada entra em uma fila com:

- identificador fictício `div_fict_*`;
- tipo, motivo legível e referências envolvidas;
- próximo passo manual sugerido;
- instante de detecção.

A fila tem ordem de detecção. Reavaliar sem mudança de condição não cria uma nova divergência nem duplica a trilha de auditoria.

A resolução é manual: `resolveDivergence(id, note)` exige uma nota de 1 a 140 caracteres, preserva os dados originais, marca `resolved` e registra a entrada na trilha de auditoria. Divergência já resolvida é rejeitada sem novo registro. E, de novo: nada disso altera lançamentos ou saldo.

## Reprocessar não multiplica

A conciliação reaproveita o digest canônico da issue #2:

- reenvio idêntico devolve `duplicate` sem nova divergência;
- mesmo `eventId` com payload diferente devolve conflito e registra uma única divergência de duplicidade por `eventId`;
- reprocessar o mesmo cenário não multiplica registros.

Isso foi importante para mim porque conciliação em tempo real tende a rodar muitas vezes. Se cada rodada pudesse gerar uma divergência nova para o mesmo fato, a fila encheria de ruído e a trilha de auditoria perderia valor.

## Exemplo fictício

```ts
import { LedgerStore } from "./src/domain/ledger.ts";
import { ReconciliationStore } from "./src/domain/reconciliation.ts";
import { loadPixEventsFixture } from "./src/fixtures.ts";

const ledger = new LedgerStore();
const reconciliation = new ReconciliationStore(ledger);
const [evento] = loadPixEventsFixture();

if (evento === undefined) {
  throw new Error("Amostra fictícia vazia");
}

const esperado = reconciliation.ingestExpectedEvent(evento);
console.log(esperado.status, esperado.result.classification);

await ledger.postFromEvent(evento);
const [classificacao] = reconciliation.reconcile();
console.log(classificacao?.classification);

const reenvio = reconciliation.ingestExpectedEvent(evento);
console.log(reenvio.status, reconciliation.divergences().length);
```

A saída esperada é `accepted pending`, depois `reconciled`, e no reenvio `duplicate 0` — sem segundo lançamento, sem divergência e com o ledger inalterado.

## Observabilidade como apoio

Na issue [#5](https://github.com/eriksonwilliam/pix-ledger-realtime-demo/issues/5), acrescentei métricas, logs estruturados e alertas simulados ao fluxo. A conciliação se beneficia de correlação por evento fictício: o mesmo `eventId` gera o mesmo `correlationId` na idempotência, no ledger e na conciliação, então consigo seguir um evento até o lançamento e a classificação sem expor chaves, nomes, descrições ou valores nos logs.

Os alertas são simulados e ficam em memória. Não há envio real de alerta nem integração externa.

## Limites da demo

- Tudo é em memória e não persiste entre execuções.
- Não há conexão com bancos, PSPs ou o arranjo Pix real.
- A fila e a trilha de auditoria existem só no processo da demo.
- Todos os eventos, contas, valores e motivos são fictícios e usam os marcadores `evt_fict_*`, `idem_fict_*`, `E_FICT_*`, `div_fict_*` e o domínio `.invalid`.

## Para reproduzir

```bash
npm run conciliacao
npm run observabilidade
npm test
```

O detalhamento das classificações, da fila e da resolução está em [`docs/conciliacao.md`](../conciliacao.md); a observabilidade está em [`docs/observabilidade.md`](../observabilidade.md).

Com isso, fechei o ciclo que eu queria estudar: reenvio seguro, histórico imutável, saldo derivado e divergência tratada como informação — não como permissão para mexer no saldo.
