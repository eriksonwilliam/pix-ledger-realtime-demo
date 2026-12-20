# Idempotência de eventos Pix simulados

A issue #2 adiciona um store de idempotência em memória para reenvios e retries de eventos Pix **fictícios**. Nenhum dado real, serviço externo ou integração com o arranjo Pix é usado.

A implementação fica em [`src/domain/idempotency.ts`](../src/domain/idempotency.ts) e os testes em [`test/idempotency.test.ts`](../test/idempotency.test.ts).

## Como funciona

Cada chamada a `IdempotencyStore.execute(event, handler)` valida o evento contra o contrato fictício e calcula um digest SHA-256 do payload canônico. O digest e o estado da chave (`in_progress` ou `completed`) ficam registrados no store.

| Situação | Resultado | Handler executa? |
| --- | --- | --- |
| Chave nova | `processed`, com o resultado do handler | Sim, uma vez |
| Mesma chave e mesmo digest, já concluída | `replayed`, com o resultado original | Não |
| Mesma chave e mesmo digest, em andamento | `in_progress` | Não |
| Mesma chave e digest diferente, em qualquer estado | `IdempotencyConflictError` | Não |

O retorno `processed`/`replayed` é um objeto `{ status, result }`. O retorno `in_progress` não indica sucesso: apenas informa que outra chamada está processando a mesma chave. Quando o processamento termina, o reenvio recebe `replayed` com o resultado original.

Se o handler lançar erro, a reserva em andamento é liberada e o erro é propagado, permitindo uma nova tentativa com a mesma chave.

## Digest do payload

`computePayloadDigest` serializa o payload em JSON canônico (chaves de objeto ordenadas recursivamente) e aplica SHA-256. Assim, o mesmo payload com chaves em ordem diferente produz o mesmo digest, enquanto qualquer mudança de campo gera outro digest e, com a mesma chave, conflito explícito.

O erro `IdempotencyConflictError` expõe:

- `code`: `IDEMPOTENCY_PAYLOAD_CONFLICT`
- `idempotencyKey`: chave fictícia `idem_fict_*`
- `storedDigest`: digest guardado no primeiro processamento
- `incomingDigest`: digest do novo payload

## Retenção da chave

A retenção padrão é explícita e vale para chaves concluídas:

- `DEFAULT_IDEMPOTENCY_RETENTION_MS = 86_400_000` (24 horas após a conclusão).
- `new IdempotencyStore({ retentionMs })` aceita apenas inteiro positivo; valores inválidos lançam `RangeError`.
- `new IdempotencyStore({ now })` permite injetar um relógio para testes determinísticos.
- Antes de expirar, reenvios com o mesmo payload fazem replay. A partir do instante de expiração, a chave é removida e o evento volta a ser processado como novo, inclusive com payload diferente.
- Reservas em `in_progress` não expiram enquanto o handler está em execução.

## Exemplo com dados fictícios

```ts
import { IdempotencyStore } from "./src/domain/idempotency.ts";
import { validatePixEvent } from "./src/domain/pix-event.ts";

const result = validatePixEvent({
  schemaVersion: 1,
  eventId: "evt_fict_exemplo_idem",
  idempotencyKey: "idem_fict_exemplo_idem",
  type: "pix.received",
  occurredAt: "2026-12-18T13:05:00.000Z",
  endToEndId: "E_FICT_EXEMPLOIDEM",
  amountCents: 150000,
  currency: "BRL",
  payer: { name: "Pessoa Fictícia", pixKey: "fict-pessoa@exemplo.invalid" },
  payee: {
    name: "Conta Demo Fictícia",
    pixKey: "fict-conta-demo@exemplo.invalid",
  },
  description: "Reenvio fictício de exemplo",
});

if (!result.ok) {
  throw new Error(result.errors.join("; "));
}

const store = new IdempotencyStore();
const first = await store.execute(result.event, () => ({ ledgerEntryId: "lanc_fict_exemplo" }));
const replay = await store.execute(result.event, () => ({ ledgerEntryId: "lanc_fict_duplicado" }));

console.log(first, replay);
```

Saída esperada: `processed` no primeiro envio e `replayed` com `lanc_fict_exemplo` no reenvio, sem executar o segundo handler.

## Cenários de duplicidade documentados

- **Reenvio idêntico:** mesma `idempotencyKey`, mesmo payload e chaves em ordem diferente — um único processamento e resultado original reaproveitado.
- **Conflito de payload:** mesma `idempotencyKey` com valor, descrição ou outro campo alterado — `IdempotencyConflictError`.
- **Duplicata concorrente:** segunda chamada enquanto a primeira está em andamento — retorno `in_progress`, sem segundo processamento e sem sucesso antecipado.
- **Retry após falha:** handler falha, reserva é liberada e a próxima tentativa processa normalmente.
- **Reentrega após retenção:** chave expira após 24 horas (ou `retentionMs` configurado) e o evento pode ser processado novamente.

## Limites atuais

- O store é somente em memória; não há persistência entre execuções.
- O ledger imutável (#3) está descrito em [`docs/ledger.md`](ledger.md) e mantém deduplicação permanente por chave; a conciliação em tempo real (#4) está em [`docs/conciliacao.md`](conciliacao.md); a observabilidade (#5), que registra os desfechos da idempotência com correlação por evento fictício, está em [`docs/observabilidade.md`](observabilidade.md).

Todos os identificadores, chaves, nomes, valores e descrições usados aqui são fictícios e seguem [`docs/convencoes.md`](convencoes.md).
