# Contrato de eventos Pix simulados

Todos os eventos deste repositório são **fictícios**. Nenhum campo representa uma transação, conta, chave ou valor real do arranjo Pix.

O contrato é definido em [`contracts/pix-event.schema.json`](../contracts/pix-event.schema.json) (JSON Schema Draft 2020-12) e tipado em [`src/domain/pix-event.ts`](../src/domain/pix-event.ts).

## Envelope do evento

| Campo | Obrigatório | Regra | Descrição |
| --- | --- | --- | --- |
| `schemaVersion` | sim | inteiro `1` | Versão do contrato. |
| `eventId` | sim | `^evt_fict_[a-z0-9_]+$` | Identificador único de cada ocorrência de evento. |
| `idempotencyKey` | sim | `^idem_fict_[a-z0-9_]+$` | Chave usada para deduplicar reenvios (issue #2). |
| `type` | sim | `pix.received` ou `pix.sent` | Tipo do evento em relação à conta de referência da demo. |
| `occurredAt` | sim | data/hora ISO 8601 (`date-time`) | Instante do evento, preferencialmente em UTC. |
| `endToEndId` | sim | `^E_FICT_[A-Za-z0-9]+$` | Identificador ponta a ponta fictício; o prefixo `E_FICT_` não existe no arranjo real. |
| `amountCents` | sim | inteiro entre `1` e `999999999` | Valor fictício em centavos; nunca use ponto decimal. |
| `currency` | sim | `"BRL"` | Moeda da demo; os valores continuam fictícios. |
| `payer` | sim | objeto `participant` | Participante pagador fictício. |
| `payee` | sim | objeto `participant` | Participante recebedor fictício. |
| `description` | não | texto de até 140 caracteres | Descrição livre, sempre fictícia. |

### Participante (`participant`)

| Campo | Obrigatório | Regra | Descrição |
| --- | --- | --- | --- |
| `name` | sim | texto de 1 a 80 caracteres | Nome fictício; use `Fictício`, `Fictícia` ou `Exemplo`. |
| `pixKey` | sim | `^fict-[a-z0-9][a-z0-9._-]*@exemplo\.invalid$` | Chave Pix fictícia no domínio reservado `.invalid`. |

## Tipos de evento

A demo usa uma conta de referência fictícia, identificada pela chave `fict-conta-demo@exemplo.invalid`.

| Tipo | Conta de referência | Semântica |
| --- | --- | --- |
| `pix.received` | `payee` | Evento de entrada na conta fictícia da demo. |
| `pix.sent` | `payer` | Evento de saída da conta fictícia da demo. |

## Exemplo de evento

```json
{
  "schemaVersion": 1,
  "eventId": "evt_fict_0001",
  "idempotencyKey": "idem_fict_0001",
  "type": "pix.received",
  "occurredAt": "2026-12-18T13:05:00.000Z",
  "endToEndId": "E_FICT_0001",
  "amountCents": 150000,
  "currency": "BRL",
  "payer": {
    "name": "Transportadora Fictícia Ltda",
    "pixKey": "fict-transportadora@exemplo.invalid"
  },
  "payee": {
    "name": "Conta Demo Fictícia",
    "pixKey": "fict-conta-demo@exemplo.invalid"
  },
  "description": "Recebimento fictício de frete"
}
```

## Amostra de dados

A amostra fica em [`data/eventos-pix-ficticios.ndjson`](../data/eventos-pix-ficticios.ndjson), um evento JSON por linha; linhas em branco são ignoradas.

```bash
npm run validar
```

O comando valida cada linha contra o schema e informa o número da linha em caso de erro de JSON ou de contrato.

## Regras que o schema não expressa

- Todos os eventos da amostra têm `eventId`, `idempotencyKey` e `endToEndId` únicos. Reenvios de propósito são tratados pelo store de idempotência descrito em [`docs/idempotencia.md`](idempotencia.md).
- Para `pix.received`, `payee.pixKey` é a conta de referência da demo; para `pix.sent`, é `payer.pixKey`. Essa convenção é verificada nos testes dos dados de exemplo.
- Valores são sempre fictícios e não devem ser copiados de documentos, extratos ou sistemas reais.

## Evolução do contrato

- Mudanças compatíveis (por exemplo, novo campo opcional) atualizam schema, tipos, documentação e testes na mesma alteração.
- Mudanças incompatíveis exigem nova `schemaVersion`.
- Idempotência (issue #2), ledger (issue #3) e conciliação (issue #4) consomem este contrato sem alterar o significado dos campos atuais; a observabilidade (#5) também o consumirá.
