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

## Como acompanhar

As issues organizam o trabalho por tema, com objetivo, escopo, fora de escopo e critérios de aceite.
