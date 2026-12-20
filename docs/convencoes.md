# Convenções do projeto

## Princípio: apenas dados fictícios

Este repositório é uma demo educacional. Nunca inclua dados reais de pessoas, contas, chaves Pix, transações, documentos, telefones, e-mails ou valores financeiros — nem em código, fixtures, testes, documentação, logs ou exemplos de saída.

Os contratos e fixtures usam marcadores explícitos de ficção:

| Elemento | Marcador |
| --- | --- |
| `eventId` | prefixo `evt_fict_` |
| `idempotencyKey` | prefixo `idem_fict_` |
| `endToEndId` | prefixo `E_FICT_` (inexistente no arranjo real) |
| `pixKey` | `fict-<slug>@exemplo.invalid` (domínio reservado `.invalid`) |
| Nomes | contêm `Fictício`, `Fictícia` ou `Exemplo` |
| Conta de referência da demo | `fict-conta-demo@exemplo.invalid` |

Ferramentas externas (bancos, PSPs, rede) não fazem parte do escopo. A demo deve rodar sem nenhum dado real e sem acesso à internet em tempo de execução.

## Contrato e dados

- O contrato canônico é [`contracts/pix-event.schema.json`](../contracts/pix-event.schema.json), em JSON Schema Draft 2020-12.
- Tipos e validação ficam em [`src/domain/pix-event.ts`](../src/domain/pix-event.ts); não altere um sem o outro.
- Toda alteração de contrato atualiza, na mesma mudança: schema, tipos, documentação em [`docs/eventos-pix.md`](eventos-pix.md) e testes.
- Valores monetários são inteiros em centavos (`amountCents`), nunca ponto flutuante.
- Datas são ISO 8601 com fuso, preferencialmente UTC.
- A amostra oficial é [`data/eventos-pix-ficticios.ndjson`](../data/eventos-pix-ficticios.ndjson), um JSON por linha.

## Código

- Node.js 24 ou superior, TypeScript ESM executado nativamente (sem etapa de build).
- Imports relativos usam extensão `.ts`; imports de tipo usam `import type`.
- O `tsconfig.json` é estrito: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `erasableSyntaxOnly`.
- Sem comentários explicativos no código: nomes, tipos e testes devem deixar a intenção clara.
- Documentação, mensagens da CLI e README em português; identificadores de código em inglês.
- Evite dependências novas. Hoje só existem Ajv/Ajv Formats para validar JSON Schema e TypeScript/`@types/node` para verificação de tipos.

### Estrutura

```text
contracts/                Schema dos eventos Pix simulados
data/                     Amostra NDJSON de eventos fictícios
docs/                     Convenções, contrato de eventos, idempotência e ledger
src/domain/               Tipos, validação, idempotência, dinheiro e ledger imutável
src/fixtures.ts           Leitura e validação da amostra
src/cli.ts                Validação, visualização, ledger, extrato e correção
test/                     Testes com node:test
```

## Verificação

Antes de considerar uma alteração pronta, rode:

```bash
npm run typecheck
npm test
npm run validar
npm run demo
```

## Commits

Use Conventional Commits em português, por exemplo:

```text
feat: adicionar deduplicação por chave de idempotência
docs: documentar cenário de reenvio fictício
test: cobrir divergência de valor na conciliação
```

## Limites atuais

- A CLI valida a amostra, exibe a linha do tempo e consulta o ledger e o extrato; nada é persistido entre execuções.
- A idempotência (#2) e o ledger (#3) existem em memória, sem persistência entre execuções; conciliação (#4) e observabilidade (#5) ainda não existem.
- Os testes garantem que a amostra é válida, única e integralmente fictícia, além de cobrir reenvios, conflitos, concorrência, retenção da idempotência, imutabilidade dos lançamentos, saldo derivado, compensações e ordem determinística do extrato.
