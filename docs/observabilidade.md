# Observabilidade da demo (dados fictícios)

A issue #5 adiciona observabilidade em memória ao fluxo de eventos, lançamentos e conciliação da demo. Tudo funciona localmente, sem servidor, sem integração externa e somente com dados **fictícios**.

A implementação fica em [`src/domain/observability.ts`](../src/domain/observability.ts) e os testes em [`test/observability.test.ts`](../test/observability.test.ts).

## O que observar

### Métricas

As métricas ficam em memória no objeto `Observability` e são expostas por `metrics()`. Elas contam observações válidas do fluxo, agregando o que acontece no ledger e na conciliação — não são eventos únicos deduplicados.

| Métrica | Quando aumenta |
| --- | --- |
| `eventsReceived` | Toda tentativa válida de evento que chega ao ledger ou à conciliação. |
| `eventsDuplicate` | Reenvio idempotente reconhecido no ledger ou reenvio idêntico na conciliação. |
| `eventsConflict` | Mesma chave/identidade com payload divergente no ledger ou na conciliação. |
| `eventsInProgress` | Evento ainda em processamento no ledger. |
| `ledgerEntriesPosted` | Novo lançamento imutável no ledger, incluindo compensação. |
| `divergencesDetected` | Nova divergência registrada na conciliação. |
| `divergencesResolved` | Divergência resolvida manualmente e auditada. |
| `divergencesOpen` | Derivada: `divergencesDetected - divergencesResolved`. |

### Logs estruturados

Cada log é um registro JSON com campos fixos e uma allowlist explícita (`SAFE_LOG_FIELDS`):

| Campo | Uso |
| --- | --- |
| `sequence` | Ordem crescente do log na execução. |
| `timestamp` | Instante ISO 8601 UTC. |
| `level` | `info` ou `warn`. |
| `component` | `idempotency`, `ledger`, `reconciliation` ou `observability`. |
| `event` | Código estável do que aconteceu, como `ledger.entry_posted` ou `reconciliation.divergence_detected`. |
| `correlationId` | Correlação fictícia `corr_fict_<12 hex>` do evento. |
| `eventId`, `entryId`, `divergenceId`, `reversesEntryId` | Referências fictícias quando aplicáveis. |
| `classification`, `status`, `kind` | Classificação, desfecho ou tipo, sempre como código. |
| `ageMs`, `thresholdMs` | Apenas em atraso de pendência, em milissegundos. |

Eventos registrados: `idempotency.processed`, `idempotency.replayed`, `idempotency.in_progress`, `idempotency.conflict`, `ledger.entry_posted`, `ledger.reversal_posted`, `ledger.duplicate_ignored`, `ledger.conflict`, `ledger.in_progress`, `reconciliation.event_accepted`, `reconciliation.event_duplicate`, `reconciliation.event_conflict`, `reconciliation.divergence_detected`, `reconciliation.divergence_resolved`, `reconciliation.pending_delayed`, `alert.divergence_open` e `alert.pending_delayed`.

### Correlação por evento

O identificador de correlação é determinístico: `corr_fict_<12 primeiros hex do SHA-256 do eventId>`. O mesmo `eventId` gera o mesmo `correlationId` em todas as camadas, inclusive em reenvios e conflitos:

- idempotência registra o desfecho da chave (`processed`, `replayed`, `in_progress`, `conflict`);
- ledger registra o lançamento `lanc_fict_*` ou o motivo de não lançar;
- conciliação registra a classificação, a divergência `div_fict_*` e a resolução;
- alertas simulados usam a mesma correlação.

`traceForEvent(eventId)` e `logsForCorrelation(correlationId)` devolvem a trilha ordenada. Assim cada evento fictício pode ser rastreado até seu lançamento e sua classificação de conciliação.

### Alertas simulados

Não há envio de alerta nem integração externa. O objeto `Observability` mantém uma lista local de alertas simulados (`alerts()`):

| Código | Quando é criado |
| --- | --- |
| `OBS_DIVERGENCE_OPEN` | Ao detectar uma nova divergência. |
| `OBS_PENDING_DELAYED` | Quando um evento esperado continua pendente por tempo maior ou igual a `pendingDelayThresholdMs` (padrão: 5 minutos), contado a partir de `ingestedAt`. |

O alerta de atraso é emitido uma única vez por evento. Alertas de divergência permanecem no histórico mesmo depois da resolução manual; a divergência em si muda para `resolved` e a métrica `divergencesOpen` diminui.

## O que nunca registrar

Os logs usam allowlist de campos; nada fora dela é copiado. Nunca registre, inclusive em exemplos, testes ou saída de CLI:

- nomes de pessoas ou empresas, mesmo fictícios, fora dos dados de fixture;
- chaves Pix (`payer.pixKey`, `payee.pixKey`, conta de referência);
- descrições livres (`description`), documentos, telefones ou e-mails;
- valores monetários, saldos ou qualquer dado financeiro desnecessário;
- payload bruto do evento, `idempotencyKey`, `endToEndId` ou o evento completo;
- credenciais, tokens, segredos ou dados reais de qualquer natureza.

`SAFE_LOG_FIELDS` em `src/domain/observability.ts` é a lista fechada de campos permitidos, e os testes garantem que nenhum log contenha chaves, nomes, descrições, valores ou campos fora da allowlist.

## Saúde da demo

`npm run saude` executa localmente um fluxo completo com a amostra fictícia — ledger, conciliação e observabilidade em memória — e imprime verificações com `[OK]` ou `[FALHA]`:

- `amostra_ficticia`: amostra carregada com eventos;
- `ledger_derivado`: um lançamento por evento e saldo recalculado conferindo;
- `conciliacao_sem_pendencias`: nenhuma pendência nem divergência aberta;
- `metricas_e_logs`: observações recebidas e logs estruturados presentes;
- `sem_alertas_simulados`: nenhum alerta simulado no fluxo limpo.

O comando termina com `Status: ok` e código de saída `0` quando tudo confere, ou `Status: degraded` e código `1` caso contrário. Não abre porta, servidor, banco ou conexão externa.

## Comandos

```bash
npm run observabilidade   # métricas, logs JSONL, trilha de correlação e alertas simulados
npm run saude             # verificações locais de saúde da demo
npm run typecheck         # verifica os tipos TypeScript
npm test                  # executa todos os testes, incluindo os de observabilidade
```

O cenário de `npm run observabilidade` usa a amostra fictícia e variações derivadas para demonstrar: eventos recebidos, reenvios duplicados, conflitos de payload no ledger e na conciliação, lançamento de compensação, divergência de valor resolvida e pendência atrasada. A saída mostra 17 observações recebidas, 2 duplicados, 2 conflitos, 6 lançamentos, 2 divergências detectadas (1 resolvida, 1 aberta) e alertas simulados de divergência e atraso.

## Como habilitar nos stores

Os stores aceitam `observability` nas opções, sem mudar o comportamento quando o parâmetro é omitido:

```ts
import { LedgerStore } from "./src/domain/ledger.ts";
import { Observability } from "./src/domain/observability.ts";
import { ReconciliationStore } from "./src/domain/reconciliation.ts";

const observability = new Observability();
const ledger = new LedgerStore({ observability });
const reconciliation = new ReconciliationStore(ledger, {
  observability,
  pendingDelayThresholdMs: 60_000,
});
```

`IdempotencyStore` também aceita `observability` para registrar os quatro desfechos da chave com correlação. A conciliação continua somente lendo o ledger; observabilidade não cria, edita, apaga nem compensa lançamentos e não altera saldo.

## Limites atuais

- Métricas, logs, trilha e alertas são somente em memória; nada é persistido entre execuções.
- Não há exportador, servidor de métricas, endpoint de saúde HTTP ou integração com ferramentas externas.
- Logs e alerts são registros simulados da demo, não um sistema de monitoramento de produção.

Todos os identificadores, chaves, nomes, contas, valores e descrições usados aqui são fictícios e seguem [`docs/convencoes.md`](convencoes.md).
