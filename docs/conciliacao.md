# Conciliação em tempo real e divergências (dados fictícios)

A issue #4 adiciona uma conciliação em memória que compara eventos Pix **fictícios** esperados com os lançamentos do ledger imutável da issue #3. Nenhum dado real, conta real, integração com o arranjo Pix ou movimentação financeira é usado.

A implementação fica em [`src/domain/reconciliation.ts`](../src/domain/reconciliation.ts) e os testes em [`test/reconciliation.test.ts`](../test/reconciliation.test.ts).

## Regras

- A conciliação somente lê o ledger pelo contrato `LedgerView` (`entries()`); ela não cria, edita, apaga nem compensa lançamentos e nunca escreve saldo.
- Cada evento esperado passa pelo contrato [`contracts/pix-event.schema.json`](../contracts/pix-event.schema.json) antes de ser considerado.
- Um evento esperado é confrontado com os lançamentos derivados de eventos (`sourceEventId` presente). Lançamentos compensatórios são ignorados.
- A identidade da transação é reconhecida por qualquer um destes vínculos com o lançamento: `sourceEventId === eventId`, `endToEndId` ou `sourceIdempotencyKey === idempotencyKey`.
- Cada lançamento é usado por no máximo um evento esperado; em empate, vence o menor `sequence`. Lançamentos excedentes com a mesma identidade viram divergência de duplicidade.
- O saldo continua sendo derivado exclusivamente dos lançamentos do ledger. Divergências e resoluções não alteram lançamentos nem forçam saldo.

## Classificações

| Código | Rótulo | Significado |
| --- | --- | --- |
| `reconciled` | conciliado | Evento e lançamento têm identidade, valor, natureza (`credit`/`debit`) e conta conferentes. |
| `pending` | pendente | Evento esperado ainda sem lançamento correspondente no ledger. |
| `amount_mismatch` | divergente por valor | Identidade encontrada, mas valor ou natureza do lançamento divergem do evento esperado. |
| `account_mismatch` | divergente por conta | Identidade encontrada, mas a conta do lançamento diverge da conta esperada do evento (`payee` em `pix.received`, `payer` em `pix.sent`). |
| `duplicate` | duplicado | Reenvio do mesmo evento, conflito de payload com o mesmo `eventId` ou lançamento excedente para a mesma identidade. |
| `missing` | ausente | Lançamento de evento no ledger sem evento esperado correspondente. |

Quando a conta e o valor divergem ao mesmo tempo, a classificação é `account_mismatch` (a conta é conferida primeiro).

## Fluxo em tempo real

`ReconciliationStore(ledger, { now })` recebe uma visão somente leitura do ledger.

- `ingestExpectedEvent(evento)` valida o evento, registra-o como esperado e reavalia imediatamente a conciliação. Retorna `accepted` (novo evento esperado classificado), `duplicate` (reenvio idêntico) ou `conflict` (mesmo `eventId` com payload diferente).
- `reconcile()` reavalia todos os eventos esperados e lançamentos, devolvendo as classificações atuais. É útil depois que novos lançamentos chegam ao ledger.
- Um evento nasce `pending` quando ainda não há lançamento e passa a `reconciled` quando o lançamento correspondente é registrado.
- `classifications()` devolve um snapshot congelado das classificações dos eventos esperados.
- `divergences()` devolve a fila em ordem de detecção; `getDivergence(id)` consulta uma divergência; `summary()` resume contagens; `auditTrail()` devolve a trilha de auditoria.
- Divergências registradas permanecem na fila até a resolução manual; a conciliação não as remove nem fecha sozinha.

## Divergências e resolução manual

Cada divergência registrada na fila tem:

| Campo | Descrição |
| --- | --- |
| `divergenceId` | Identificador fictício `div_fict_<sequência com 4 dígitos>`, por exemplo `div_fict_0001`. |
| `kind` | `amount_mismatch`, `account_mismatch`, `duplicate` ou `missing`. |
| `status` | `open` (aberta) ou `resolved` (resolvida). |
| `reason` | Motivo legível com os valores, contas ou lançamentos envolvidos. |
| `nextManualStep` | Próximo passo manual sugerido; nenhuma correção é automática. |
| `eventId`, `entryId`, `relatedEntryId` | Referências fictícias quando aplicáveis. |
| `expectedAmountCents`, `actualAmountCents` | Valores esperados e registrados em centavos, quando aplicáveis. |
| `expectedAccountPixKey`, `actualAccountPixKey` | Contas esperada e registrada, quando aplicáveis. |
| `detectedAt` | Instante da detecção em ISO 8601 UTC. |
| `resolution` | Presente somente após a resolução: `{ note, resolvedAt }`. |

`resolveDivergence(divergenceId, note)`:

- exige divergência existente (`RECONCILIATION_DIVERGENCE_NOT_FOUND`);
- rejeita divergência já resolvida (`RECONCILIATION_ALREADY_RESOLVED`) sem novo registro;
- exige nota de 1 a 140 caracteres após `trim` (`RECONCILIATION_INVALID_RESOLUTION_NOTE`);
- cria um novo registro congelado com `status: "resolved"` e `resolution`, preservando motivo, próximo passo e demais dados originais;
- acrescenta uma entrada `divergence_resolved` na trilha de auditoria com nota, instante e divergência.

Cada detecção também gera uma entrada `divergence_detected` na trilha. Reavaliar sem mudança de condição não cria nova divergência nem nova entrada de auditoria.

## Idempotência e duplicidade

| Situação | Resultado | Novo lançamento? | Nova divergência? |
| --- | --- | --- | --- |
| Primeiro evento esperado, sem lançamento | `accepted`, `pending` | Não (o ledger é quem posta) | Não |
| Primeiro evento esperado, com lançamento conferente | `accepted`, `reconciled` | Não | Não |
| Reenvio idêntico (mesmo `eventId` e mesmo digest canônico) | `duplicate`, classificação `duplicate` no retorno | Não | Não |
| Mesmo `eventId` com payload diferente | `conflict`, divergência `duplicate` para o conflito | Não | Sim, uma única vez por `eventId` |
| Vários lançamentos no ledger para a mesma identidade de evento | `accepted`, classificação `duplicate` | Não (o ledger não é alterado) | Sim, uma por lançamento excedente |
| Evento inválido | `ReconciliationError` (`RECONCILIATION_INVALID_EVENT`) | Não | Não |

O digest usa o mesmo `computePayloadDigest` canônico da issue #2, então a ordem das chaves não muda a identidade do reenvio. Divergências são deduplicadas por chave interna de condição (identidade + lançamento ou `eventId` do conflito), portanto reprocessar o mesmo cenário não multiplica registros.

## Exemplo com dados fictícios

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

Saída esperada: `accepted pending`, depois `reconciled`, e no reenvio `duplicate 0` — sem segundo lançamento, sem divergência e com o ledger inalterado.

## Cenário da CLI

`npm run conciliacao` usa a amostra fictícia e variações fictícias derivadas dela para demonstrar, em um único cenário:

- evento conciliado;
- evento pendente sem lançamento;
- divergência por valor (`R$ 90,00` esperados x `R$ 89,90` registrados);
- divergência por conta (conta fictícia divergente x conta demo);
- duplicado por lançamento excedente no ledger e reenvio idêntico reconhecido sem duplicar;
- ausente (lançamento sem evento esperado);
- resolução manual de uma divergência com nota e trilha de auditoria;
- ledger e saldo derivado idênticos antes e depois.

O comando imprime classificações, fila com motivo e próximo passo manual, trilha de auditoria, resumo e confirmação de que nenhum lançamento foi criado, editado, removido ou compensado pela conciliação.

## Comandos

```bash
npm run conciliacao   # demonstra a conciliação em tempo real e a fila de divergências
npm run typecheck     # verifica os tipos TypeScript
npm test              # executa todos os testes, incluindo os de conciliação
```

## Limites atuais

- A conciliação é somente em memória e não persiste entre execuções.
- Não há integração com Pix real, bancos, PSPs ou extratos reais.
- A observabilidade (#5), com métricas, logs estruturados, correlação e alertas simulados de divergência e atraso, está documentada em [`docs/observabilidade.md`](observabilidade.md).

Todos os identificadores, chaves, nomes, contas, valores e descrições usados aqui são fictícios e seguem [`docs/convencoes.md`](convencoes.md).
