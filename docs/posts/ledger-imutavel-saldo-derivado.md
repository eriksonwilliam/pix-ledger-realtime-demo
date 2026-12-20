# Ledger imutável com saldo derivado: por que eu não guardo o saldo

Depois de resolver reenvios na issue [#2](https://github.com/eriksonwilliam/pix-ledger-realtime-demo/issues/2), o próximo passo natural era registrar os efeitos. Só que eu não queria um objeto "conta" com um campo `saldo` que qualquer correção pudesse sobrescrever. Preferi um ledger append-only com saldo derivado. Foi o que implementei na issue [#3](https://github.com/eriksonwilliam/pix-ledger-realtime-demo/issues/3), em [`src/domain/ledger.ts`](../../src/domain/ledger.ts).

Tudo nesta nota é simulação com dados fictícios. Não há conta real, chave real nem integração com o arranjo Pix.

## A regra central: lançamento não muda

Cada evento válido gera exatamente um lançamento:

- `pix.received` gera um `credit` na conta fictícia de referência;
- `pix.sent` gera um `debit`.

O lançamento nasce congelado com `Object.freeze`. Não existe método de edição, de remoção ou de "ajuste". As consultas também devolvem snapshots congelados. Se eu precisar corrigir algo, não toco no original: crio outro lançamento.

Essa escolha tem um custo: o histórico cresce e toda leitura precisa lidar com mais registros. Em troca, ganho uma trilha que posso auditar e uma regra simples de explicar. Para uma demo educacional, a clareza vale mais do que a economia de espaço.

## Saldo é consulta, não estado

O saldo é sempre calculado:

```text
saldo = soma(amountCents dos créditos) - soma(amountCents dos débitos)
```

Não existe campo de saldo editável. `balanceCents()` recalcula a partir dos lançamentos. Isso elimina uma classe inteira de bug: saldo que diverge do histórico porque alguém atualizou um sem o outro.

Também não uso ponto flutuante. Todos os valores são inteiros em centavos (`amountCents`), o que evita arredondamentos acumulados. A formatação para BRL fica separada da aritmética.

## Correção por compensação

Quando um lançamento precisa ser corrigido, o ledger cria um lançamento compensatório:

- sinal oposto ao original;
- mesmo valor, moeda e conta;
- `reversesEntryId` apontando para o original;
- motivo obrigatório, de 1 a 140 caracteres.

O original permanece no histórico. Cada lançamento de evento pode ser compensado no máximo uma vez; uma segunda tentativa é rejeitada sem criar nada. Um lançamento compensatório também não pode ser compensado de novo. Erros de compensação não alteram o ledger.

Na prática, isso me obrigou a pensar em "corrigir" como um fato novo, não como uma edição. É mais trabalhoso, mas o histórico continua contando a verdade do que aconteceu.

## Ordem determinística e extrato

`entries()` devolve os lançamentos na ordem de postagem (`sequence`). `statement()` devolve o extrato ordenado por `occurredAt` e, em empate, por `sequence`. Datas com fuso são normalizadas para UTC antes da comparação.

Ordem determinística parece detalhe, mas é o que permite comparar duas execuções e escrever testes estáveis. Sem isso, o mesmo conjunto de eventos poderia produzir extratos diferentes e qualquer verificação viraria ruído.

## Duplicidade continua protegida

O ledger compõe o store de idempotência da issue #2. Um reenvio com a mesma chave e o mesmo payload devolve `replayed` com o lançamento original. Mesma chave com payload diferente gera conflito explícito. Duplicata concorrente devolve `in_progress`.

Além disso, o ledger mantém um índice permanente por `idempotencyKey`. Mesmo que a retenção do store expire, o reenvio continua sem criar um segundo lançamento. A ideia é simples: a idempotência protege a execução; o ledger protege o histórico.

## Um exemplo fictício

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

Com o primeiro evento da amostra fictícia (um crédito de R$ 1.500,00), o reenvio reaproveita `lanc_fict_0001`. A compensação cria `lanc_fict_0002`, com débito de mesmo valor, e o saldo derivado volta a zero.

## O que ficou de fora

- O ledger é em memória e não persiste entre execuções.
- Não há banco de dados, fila, conciliação bancária ou integração externa.
- Não há controle de concorrência entre processos.
- Todos os identificadores, contas, valores e descrições são fictícios e usam os marcadores `evt_fict_*`, `idem_fict_*`, `E_FICT_*`, `lanc_fict_*` e o domínio `.invalid`.

## Para reproduzir

```bash
npm run ledger
npm run extrato
npm run correcao
npm test
```

A documentação completa, incluindo o modelo do lançamento e as regras de compensação, está em [`docs/ledger.md`](../ledger.md). A conciliação que lê esse ledger sem alterá-lo está em [`docs/conciliacao.md`](../conciliacao.md).
