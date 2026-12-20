# Ledger de lançamentos imutáveis (dados fictícios)

A issue #3 adiciona um ledger em memória para registrar lançamentos **fictícios** derivados dos eventos Pix simulados. Nenhum dado real, conta real ou integração com o arranjo Pix é usado.

A implementação fica em [`src/domain/ledger.ts`](../src/domain/ledger.ts), com aritmética em centavos em [`src/domain/money.ts`](../src/domain/money.ts). Os testes ficam em [`test/ledger.test.ts`](../test/ledger.test.ts).

## Regras do ledger

- Um lançamento só nasce de um evento que passa pelo contrato [`contracts/pix-event.schema.json`](../contracts/pix-event.schema.json) e pertence à conta fictícia de referência `fict-conta-demo@exemplo.invalid`.
- Cada evento gera exatamente um lançamento:
  - `pix.received` gera um `credit` (entrada na conta fictícia).
  - `pix.sent` gera um `debit` (saída da conta fictícia).
- Lançamentos são imutáveis: cada objeto é congelado com `Object.freeze`, não existe método de edição ou remoção e as consultas retornam snapshots congelados.
- O saldo é sempre derivado: `balanceCents()` soma créditos e subtrai débitos de todos os lançamentos. Não existe campo de saldo editável.
- Correções acontecem somente por lançamento compensatório, sem alterar nem apagar o lançamento original.
- Valores são inteiros em centavos (`amountCents`), sem ponto flutuante.

## Modelo do lançamento

| Campo | Descrição |
| --- | --- |
| `entryId` | Identificador fictício `lanc_fict_<sequência com 4 dígitos>`, por exemplo `lanc_fict_0001`. |
| `sequence` | Ordem determinística de postagem, começando em `1`. |
| `kind` | `credit` ou `debit`. |
| `amountCents` | Valor fictício em centavos. |
| `currency` | Sempre `BRL` na demo. |
| `accountPixKey` | Conta fictícia de referência da demo. |
| `occurredAt` | Instante do evento (ou da compensação) em ISO 8601 UTC. |
| `postedAt` | Instante de registro no ledger, em ISO 8601 UTC. |
| `sourceEventId` | `eventId` fictício do evento de origem (somente lançamentos de evento). |
| `sourceIdempotencyKey` | Chave de idempotência fictícia do evento (somente lançamentos de evento). |
| `endToEndId` | Identificador ponta a ponta fictício (somente lançamentos de evento). |
| `description` | Descrição opcional do evento (somente quando presente). |
| `reversesEntryId` | Lançamento original compensado (somente lançamentos compensatórios). |
| `reason` | Motivo obrigatório da compensação, de 1 a 140 caracteres (somente compensatórios). |

## Idempotência e duplicidade

`LedgerStore.postFromEvent(evento)` valida o evento e compõe o [`IdempotencyStore`](../src/domain/idempotency.ts) da issue #2.

| Situação | Resultado | Novo lançamento? |
| --- | --- | --- |
| Evento novo e válido | `posted` com o lançamento criado | Sim |
| Reenvio com mesma `idempotencyKey` e mesmo payload | `replayed` com o lançamento original | Não |
| Mesma chave com payload divergente | `IdempotencyConflictError` (`IDEMPOTENCY_PAYLOAD_CONFLICT`) | Não |
| Duplicata concorrente enquanto a primeira está em andamento | `in_progress` | Não |
| Evento inválido ou de outra conta | `LedgerError` (`LEDGER_INVALID_EVENT` ou `LEDGER_ACCOUNT_MISMATCH`) | Não |

O payload é comparado pelo digest canônico SHA-256 da issue #2, então a ordem das chaves JSON não muda a identidade do reenvio.

O ledger mantém um índice permanente por `idempotencyKey`: mesmo que a retenção do `IdempotencyStore` expire, um reenvio continua sendo `replayed` e nunca cria um segundo lançamento.

## Saldo derivado

O saldo nunca é armazenado como estado editável. Ele é recalculado a cada consulta:

```text
saldo = soma(amountCents dos créditos) - soma(amountCents dos débitos)
```

Com a amostra fictícia de [`data/eventos-pix-ficticios.ndjson`](../data/eventos-pix-ficticios.ndjson):

- Créditos (`pix.received`): R$ 4.089,90.
- Débitos (`pix.sent`): R$ 546,95.
- Saldo derivado: R$ 3.542,95.

## Ordem determinística e extrato

- `entries()` retorna os lançamentos na ordem de postagem (`sequence`).
- `statement()` retorna o extrato ordenado por `occurredAt` crescente e, em empate, por `sequence` crescente. Datas com fuso são normalizadas para UTC.
- `getEntry(entryId)` e `reversalOf(originalEntryId)` consultam o histórico sem alterá-lo.

## Correção por lançamento compensatório

`LedgerStore.postReversal({ originalEntryId, reason })` cria um novo lançamento com:

- sinal oposto ao original (`credit` vira `debit` e vice-versa);
- mesmo valor, moeda e conta;
- `reversesEntryId` apontando para o lançamento original;
- `reason` preenchido.

Regras de proteção:

- O lançamento original permanece intacto no histórico.
- Cada lançamento de evento pode ser compensado no máximo uma vez; uma segunda tentativa gera `LEDGER_ALREADY_REVERSED` e nenhum lançamento.
- Um lançamento compensatório não pode ser compensado novamente (`LEDGER_CANNOT_REVERSE_COMPENSATION`).
- Original inexistente gera `LEDGER_ENTRY_NOT_FOUND`; motivo vazio ou com mais de 140 caracteres gera `LEDGER_INVALID_REVERSAL_REASON`.
- Erros de compensação não alteram o ledger.

## Exemplo com dados fictícios

```ts
import { LedgerStore } from "./src/domain/ledger.ts";
import { loadPixEventsFixture } from "./src/fixtures.ts";

const ledger = new LedgerStore();
const [evento] = loadPixEventsFixture();

if (evento === undefined) {
  throw new Error("Amostra fictícia vazia");
}

const primeiro = await ledger.postFromEvent(evento);
const reenvio = await ledger.postFromEvent(evento);

if (primeiro.status !== "posted" || reenvio.status !== "replayed") {
  throw new Error("Fluxo idempotente inesperado");
}

console.log(reenvio.entry.entryId === primeiro.entry.entryId);

const compensacao = ledger.postReversal({
  originalEntryId: primeiro.entry.entryId,
  reason: "Correção fictícia de exemplo",
});

console.log(compensacao.reversesEntryId, ledger.balanceCents());
```

Com o primeiro evento da amostra (crédito de R$ 1.500,00), o reenvio reaproveita `lanc_fict_0001`, a compensação cria `lanc_fict_0002` com débito de mesmo valor e o saldo derivado volta a zero.

## Comandos da demo

```bash
npm run ledger      # registra os eventos fictícios e mostra lançamentos e saldo derivado
npm run extrato     # consulta o extrato em ordem cronológica determinística
npm run correcao    # demonstra uma compensação fictícia do último lançamento
```

## Limites atuais

- O ledger é somente em memória; não há persistência entre execuções.
- Nenhum dado real de conta, chave, pessoa ou transação é aceito ou usado.
- A conciliação em tempo real (#4) está documentada em [`docs/conciliacao.md`](conciliacao.md) e apenas lê o ledger, sem alterar lançamentos nem saldo.
- A observabilidade (#5) está documentada em [`docs/observabilidade.md`](observabilidade.md): `LedgerStore` aceita `observability` opcional para registrar lançamentos, duplicados, conflitos e compensações com correlação por evento fictício, sem alterar o comportamento do ledger.

Todos os identificadores, chaves, nomes, valores e descrições usados aqui são fictícios e seguem [`docs/convencoes.md`](convencoes.md).
