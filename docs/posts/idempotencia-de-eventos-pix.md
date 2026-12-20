# Idempotência de eventos Pix: o que aprendi simulando reenvios

Quando comecei esta demo, o primeiro problema que quis atacar foi o mais chato e o mais comum: reenvio. Em qualquer fluxo de eventos, a mensagem pode chegar duas vezes — por retry do produtor, por timeout de resposta, por reentrega da fila. Se o consumidor trata cada chegada como um evento novo, o lançamento duplica. Foi por isso que a issue [#2](https://github.com/eriksonwilliam/pix-ledger-realtime-demo/issues/2) veio antes do ledger.

Nesta nota eu conto as decisões que tomei na implementação em [`src/domain/idempotency.ts`](../../src/domain/idempotency.ts), sempre com dados fictícios. Nada aqui usa Pix real, conta real ou integração com banco.

## O ponto de partida: chave + payload, não só o ID

Meu primeiro instinto foi deduplicar pelo `eventId`. Só que isso não resolve tudo. Se o mesmo `eventId` chegar com um payload diferente, o correto não é escolher um dos dois em silêncio: é recusar o segundo e deixar o conflito explícito.

Por isso a demo combina duas coisas:

- `idempotencyKey`, informada pelo produtor fictício;
- digest SHA-256 do payload canônico, calculado pelo consumidor.

O digest é importante porque a ordem das chaves JSON não deveria mudar a identidade do evento. A serialização canônica ordena as chaves recursivamente antes de calcular o hash. Assim, o mesmo conteúdo em ordem diferente produz o mesmo digest; qualquer campo alterado produz outro.

## A máquina de estados que usei

Cada chave fica registrada em um destes estados: `in_progress` ou `completed`. O resultado de `execute(event, handler)` é sempre um dos quatro casos abaixo.

| Situação | Resultado | O handler roda? |
| --- | --- | --- |
| Chave nova | `processed` | Sim, uma vez |
| Mesma chave, mesmo digest, concluída | `replayed` | Não |
| Mesma chave, mesmo digest, em andamento | `in_progress` | Não |
| Mesma chave, digest diferente | conflito explícito | Não |

O detalhe que mais me ajudou a raciocinar foi separar "já processei" de "estou processando". O retorno `in_progress` não é sucesso: é um aviso para quem chamou não assumir que o efeito aconteceu. Quando o processamento termina, o reenvio recebe `replayed` com o resultado original.

Se o handler lançar erro, a reserva em andamento é liberada e a exceção sobe. Isso permite tentar de novo com a mesma chave sem deixar a chave presa para sempre.

## Um exemplo fictício

O exemplo abaixo usa apenas identificadores de ficção: `evt_fict_*`, `idem_fict_*` e o domínio reservado `.invalid`.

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
const first = await store.execute(result.event, () => ({
  ledgerEntryId: "lanc_fict_exemplo",
}));
const replay = await store.execute(result.event, () => ({
  ledgerEntryId: "lanc_fict_duplicado",
}));

console.log(first, replay);
```

O primeiro envio executa o handler e devolve `processed`. O segundo devolve `replayed` com `lanc_fict_exemplo`, sem executar o segundo handler. O valor `lanc_fict_duplicado` nunca aparece.

## Retenção: memória finita, decisão explícita

Chaves concluídas não ficam para sempre. A demo usa 24 horas por padrão (`DEFAULT_IDEMPOTENCY_RETENTION_MS`) e permite configurar `retentionMs` e um relógio injetável nos testes. Antes de expirar, o reenvio faz replay; depois, o evento pode ser processado como novo.

Esse ponto exige atenção em qualquer sistema real: a janela de retenção precisa ser maior do que a janela máxima de retry do produtor. Na demo eu só documento o comportamento e cubro os dois lados com testes. Não estou afirmando nada sobre números de produção — são escolhas da simulação.

## O que o ledger acrescentou

A idempotência sozinha protege o handler, mas eu queria uma segunda barreira no ledger. Na issue [#3](https://github.com/eriksonwilliam/pix-ledger-realtime-demo/issues/3), o ledger mantém um índice permanente por `idempotencyKey`. Mesmo que a retenção do store expire, um reenvio continua sendo reconhecido como replay e nunca cria um segundo lançamento.

A conciliação da issue [#4](https://github.com/eriksonwilliam/pix-ledger-realtime-demo/issues/4) fecha o ciclo: ela também usa o mesmo digest canônico para reconhecer reenvio idêntico e separar conflito de payload.

## Limites da simulação

- Tudo é em memória; não há persistência entre execuções.
- Não há coordenação distribuída nem lock entre processos.
- O objetivo é estudar o fluxo, não servir de biblioteca pronta.
- Todos os nomes, chaves, contas, valores e descrições são fictícios.

## Para reproduzir

```bash
npm test
npm run demo
```

A documentação completa está em [`docs/idempotencia.md`](../idempotencia.md), com os cenários de reenvio, conflito, duplicata concorrente, retry após falha e reentrega após a retenção.
