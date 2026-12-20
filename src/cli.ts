import { LedgerStore, type LedgerEntry } from "./domain/ledger.ts";
import { formatBRL } from "./domain/money.ts";
import type { PixEvent } from "./domain/pix-event.ts";
import {
  CLASSIFICATION_LABELS,
  ReconciliationStore,
  type Divergence,
  type EventReconciliation,
} from "./domain/reconciliation.ts";
import { loadPixEventsFixture } from "./fixtures.ts";

const FIXTURE_LABEL = "data/eventos-pix-ficticios.ndjson";

const HELP = [
  "Uso:",
  "  npm run demo                  Valida e exibe os eventos fictícios da amostra",
  "  npm run validar               Valida a amostra contra o contrato e encerra",
  "  npm run ledger                Registra a amostra no ledger imutável e mostra o saldo derivado",
  "  npm run extrato               Consulta o extrato fictício em ordem cronológica determinística",
  "  npm run correcao              Demonstra uma correção por lançamento compensatório fictício",
  "  npm run conciliacao           Concilia eventos fictícios em tempo real e mostra a fila de divergências",
  "  npm run demo -- --help        Exibe esta ajuda",
].join("\n");

const MODE_FLAGS = new Set([
  "--validar",
  "--ledger",
  "--extrato",
  "--correcao",
  "--conciliacao",
]);

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function formatEvent(event: PixEvent): string {
  const description = event.description ? ` — ${event.description}` : "";
  return [
    `[${formatTimestamp(event.occurredAt)}]`,
    event.type.padEnd(12, " "),
    formatBRL(event.amountCents).padStart(12, " "),
    event.eventId,
    `${event.payer.name} -> ${event.payee.name}${description}`,
  ].join("  ");
}

function formatEntry(entry: LedgerEntry): string {
  const kind = entry.kind === "credit" ? "crédito" : "débito";
  const origin =
    entry.reversesEntryId !== undefined
      ? `compensa ${entry.reversesEntryId} — ${entry.reason ?? ""}`
      : `${entry.sourceEventId ?? ""}${entry.description ? ` — ${entry.description}` : ""}`;
  return [
    `[${String(entry.sequence).padStart(4, "0")}]`,
    formatTimestamp(entry.occurredAt),
    kind.padEnd(7, " "),
    formatBRL(entry.amountCents).padStart(12, " "),
    entry.entryId,
    origin,
  ].join("  ");
}

interface Summary {
  readonly total: number;
  readonly receivedCount: number;
  readonly receivedCents: number;
  readonly sentCount: number;
  readonly sentCents: number;
}

function summarize(events: readonly PixEvent[]): Summary {
  let receivedCount = 0;
  let receivedCents = 0;
  let sentCount = 0;
  let sentCents = 0;

  for (const event of events) {
    if (event.type === "pix.received") {
      receivedCount += 1;
      receivedCents += event.amountCents;
    } else {
      sentCount += 1;
      sentCents += event.amountCents;
    }
  }

  return {
    total: events.length,
    receivedCount,
    receivedCents,
    sentCount,
    sentCents,
  };
}

async function populateLedger(events: readonly PixEvent[]): Promise<LedgerStore> {
  const ledger = new LedgerStore();
  for (const event of events) {
    const outcome = await ledger.postFromEvent(event);
    if (outcome.status !== "posted") {
      throw new Error(
        `Evento fictício repetido na amostra: ${event.eventId} (${outcome.status})`,
      );
    }
  }
  return ledger;
}

async function runLedger(): Promise<number> {
  const events = loadPixEventsFixture();
  const ledger = await populateLedger(events);

  console.log("Ledger fictício — lançamentos imutáveis");
  console.log("========================================");
  console.log(`Fonte: ${FIXTURE_LABEL}`);
  console.log("");
  for (const entry of ledger.entries()) {
    console.log(formatEntry(entry));
  }
  console.log("");
  console.log(`Lançamentos (ordem de postagem): ${ledger.entries().length}`);
  console.log(`Saldo derivado: ${formatBRL(ledger.balanceCents())}`);
  console.log("");
  console.log("Lançamentos apenas fictícios; o saldo é sempre recalculado a partir deles.");
  return 0;
}

async function runExtrato(): Promise<number> {
  const events = loadPixEventsFixture();
  const ledger = await populateLedger(events);

  console.log("Extrato fictício — ordem cronológica determinística");
  console.log("====================================================");
  console.log(`Fonte: ${FIXTURE_LABEL}`);
  console.log("");
  for (const entry of ledger.statement()) {
    console.log(formatEntry(entry));
  }
  console.log("");
  console.log(`Lançamentos no extrato: ${ledger.statement().length}`);
  console.log(`Saldo derivado: ${formatBRL(ledger.balanceCents())}`);
  console.log("");
  console.log("Ordem por occurredAt e, em empate, por sequence; dados 100% fictícios.");
  return 0;
}

async function runCorrecao(): Promise<number> {
  const events = loadPixEventsFixture();
  const ledger = await populateLedger(events);
  const last = ledger.entries().at(-1);
  if (last === undefined) {
    throw new Error("Amostra fictícia vazia: nada para compensar");
  }

  const reversal = ledger.postReversal({
    originalEntryId: last.entryId,
    reason: "Correção fictícia de exemplo",
  });

  console.log("Correção fictícia por lançamento compensatório");
  console.log("===============================================");
  console.log("");
  for (const entry of ledger.statement()) {
    console.log(formatEntry(entry));
  }
  console.log("");
  console.log(
    `${reversal.entryId} compensa ${reversal.reversesEntryId} sem alterar nem apagar o lançamento original.`,
  );
  console.log(`Lançamentos no extrato: ${ledger.statement().length}`);
  console.log(`Saldo derivado: ${formatBRL(ledger.balanceCents())}`);
  console.log("");
  console.log("Correção e saldo calculados somente com dados fictícios.");
  return 0;
}

function formatReconciliation(result: EventReconciliation): string {
  const label = CLASSIFICATION_LABELS[result.classification];
  const target = result.entryId ?? "sem lançamento";
  return `[${label}] ${result.eventId} -> ${target} — ${result.reason}`;
}

function formatDivergence(divergence: Divergence): string {
  const label = CLASSIFICATION_LABELS[divergence.kind];
  const status = divergence.status === "open" ? "aberta" : "resolvida";
  const lines = [`[${divergence.divergenceId}] ${label} — ${status}`];
  if (divergence.eventId !== undefined) {
    lines.push(`  Evento: ${divergence.eventId}`);
  }
  if (divergence.entryId !== undefined) {
    lines.push(`  Lançamento: ${divergence.entryId}`);
  }
  if (divergence.relatedEntryId !== undefined) {
    lines.push(`  Lançamento relacionado: ${divergence.relatedEntryId}`);
  }
  lines.push(`  Motivo: ${divergence.reason}`);
  lines.push(`  Próximo passo manual: ${divergence.nextManualStep}`);
  if (divergence.resolution !== undefined) {
    lines.push(
      `  Resolução: ${divergence.resolution.note} (${divergence.resolution.resolvedAt})`,
    );
  }
  lines.push(`  Detectada em: ${divergence.detectedAt}`);
  return lines.join("\n");
}

async function runConciliacao(): Promise<number> {
  const events = loadPixEventsFixture();
  const [first, second, third, fourth, fifth] = events;
  if (
    first === undefined ||
    second === undefined ||
    third === undefined ||
    fourth === undefined ||
    fifth === undefined
  ) {
    throw new Error("Amostra fictícia insuficiente para demonstrar a conciliação");
  }

  let current = Date.UTC(2026, 11, 20, 12, 0, 0);
  const now = () => current;
  const ledger = new LedgerStore({ now });
  const reconciliation = new ReconciliationStore(ledger, { now });

  const expectedValue: PixEvent = {
    ...second,
    eventId: "evt_fict_conc_valor",
    idempotencyKey: "idem_fict_conc_valor",
    amountCents: second.amountCents + 10,
    description: "Evento fictício esperado com valor divergente",
  };
  const expectedAccount: PixEvent = {
    ...third,
    eventId: "evt_fict_conc_conta",
    idempotencyKey: "idem_fict_conc_conta",
    payer: {
      name: "Conta Fictícia Divergente",
      pixKey: "fict-conta-divergente@exemplo.invalid",
    },
  };
  const expectedPending: PixEvent = {
    ...first,
    eventId: "evt_fict_conc_pendente",
    idempotencyKey: "idem_fict_conc_pendente",
    endToEndId: "E_FICT_CONCPENDENTE",
    amountCents: 5000,
    occurredAt: "2026-12-20T12:00:00.000Z",
    description: "Recebimento fictício pendente de lançamento",
  };

  for (const event of [
    first,
    expectedValue,
    expectedAccount,
    fourth,
    expectedPending,
  ]) {
    reconciliation.ingestExpectedEvent(event);
  }

  const duplicateFourth: PixEvent = {
    ...fourth,
    idempotencyKey: "idem_fict_0004_duplicado",
    description: "Cópia fictícia duplicada do repasse semanal",
  };
  for (const event of [first, second, third, fourth, fifth, duplicateFourth]) {
    const outcome = await ledger.postFromEvent(event);
    if (outcome.status !== "posted") {
      throw new Error(
        `Evento fictício repetido no cenário de conciliação: ${event.eventId} (${outcome.status})`,
      );
    }
  }

  reconciliation.reconcile();
  const replay = reconciliation.ingestExpectedEvent(fourth);
  if (replay.status !== "duplicate") {
    throw new Error("Esperava reconhecer o reenvio do evento fictício como duplicado");
  }

  const entriesBefore = JSON.stringify(ledger.entries());
  const balanceBefore = ledger.balanceCents();
  const firstDivergence = reconciliation.divergences()[0];
  if (firstDivergence === undefined) {
    throw new Error("Esperava ao menos uma divergência fictícia no cenário");
  }

  current += 60_000;
  const resolved = reconciliation.resolveDivergence(
    firstDivergence.divergenceId,
    "Conferido manualmente na demo fictícia; manter lançamento original.",
  );

  console.log("Conciliação em tempo real — dados fictícios");
  console.log("===========================================");
  console.log(`Fonte: ${FIXTURE_LABEL}`);
  console.log(
    "Cenário fictício: eventos recebidos antes do ledger, com pendência e divergências controladas.",
  );
  console.log("");
  console.log("Classificações dos eventos esperados");
  console.log("------------------------------------");
  for (const result of reconciliation.classifications()) {
    console.log(formatReconciliation(result));
  }
  console.log("");
  console.log("Fila de divergências (motivo e próximo passo manual)");
  console.log("----------------------------------------------------");
  for (const divergence of reconciliation.divergences()) {
    console.log(formatDivergence(divergence));
    console.log("");
  }
  console.log("Resolução manual registrada");
  console.log("---------------------------");
  console.log(
    `${resolved.divergenceId}: ${resolved.resolution?.note} (${resolved.resolution?.resolvedAt}).`,
  );
  console.log(
    "O lançamento original permanece preservado; o saldo derivado não foi forçado.",
  );
  console.log("");
  console.log("Trilha de auditoria");
  console.log("-------------------");
  for (const record of reconciliation.auditTrail()) {
    const action =
      record.action === "divergence_detected"
        ? "divergência detectada"
        : "divergência resolvida";
    console.log(
      `[${String(record.sequence).padStart(2, "0")}] ${action} ${record.divergenceId} (${CLASSIFICATION_LABELS[record.kind]}) em ${record.at}: ${record.note}`,
    );
  }
  console.log("");
  const summary = reconciliation.summary();
  console.log("Resumo da conciliação");
  console.log("---------------------");
  console.log(`- Eventos esperados: ${reconciliation.classifications().length}`);
  console.log(`- conciliado: ${summary.reconciledEvents}`);
  console.log(`- pendente: ${summary.pendingEvents}`);
  console.log(`- divergente por valor: ${summary.amountMismatchEvents}`);
  console.log(`- divergente por conta: ${summary.accountMismatchEvents}`);
  console.log(`- duplicado: ${summary.duplicateEvents}`);
  console.log(`- ausente: ${summary.missingEntries}`);
  console.log(`- Divergências abertas: ${summary.openDivergences}`);
  console.log(`- Divergências resolvidas: ${summary.resolvedDivergences}`);
  console.log("");
  console.log("Ledger preservado");
  console.log("-----------------");
  console.log(`Lançamentos no ledger: ${ledger.entries().length}`);
  console.log(`Saldo derivado: ${formatBRL(ledger.balanceCents())}`);
  console.log(
    "Nenhum lançamento foi criado, editado, removido ou compensado pela conciliação.",
  );
  console.log(
    `Reenvio de ${fourth.eventId}: ${replay.result.classification === "duplicate" ? "duplicado reconhecido sem novo lançamento nem nova divergência" : replay.status}.`,
  );
  const preserved =
    JSON.stringify(ledger.entries()) === entriesBefore &&
    ledger.balanceCents() === balanceBefore;
  console.log(
    `Ledger e saldo idênticos antes e depois da resolução: ${preserved ? "sim" : "não"}.`,
  );
  console.log("");
  console.log("Todos os dados, chaves, contas e valores são 100% fictícios.");
  return 0;
}

async function main(args: readonly string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return 0;
  }

  const unknownArgs = args.filter((arg) => !MODE_FLAGS.has(arg));
  if (unknownArgs.length > 0) {
    console.error(`Argumento desconhecido: ${unknownArgs.join(" ")}\n\n${HELP}`);
    return 1;
  }

  const modes = [...new Set(args)];
  if (modes.length > 1) {
    console.error(`Escolha apenas um modo: ${modes.join(" ")}\n\n${HELP}`);
    return 1;
  }

  if (args.includes("--ledger")) {
    return runLedger();
  }
  if (args.includes("--extrato")) {
    return runExtrato();
  }
  if (args.includes("--correcao")) {
    return runCorrecao();
  }
  if (args.includes("--conciliacao")) {
    return runConciliacao();
  }

  const events = loadPixEventsFixture();

  if (args.includes("--validar")) {
    console.log(`OK: ${events.length} eventos fictícios validados em ${FIXTURE_LABEL}`);
    return 0;
  }

  console.log("Pix Ledger Realtime — Demo (dados fictícios)");
  console.log("=============================================");
  console.log(`Fonte: ${FIXTURE_LABEL}`);
  console.log("");

  for (const event of events) {
    console.log(formatEvent(event));
  }

  const summary = summarize(events);
  console.log("");
  console.log("Resumo da amostra (fictícia)");
  console.log(`- Eventos válidos: ${summary.total}`);
  console.log(`- pix.received: ${summary.receivedCount} (${formatBRL(summary.receivedCents)})`);
  console.log(`- pix.sent: ${summary.sentCount} (${formatBRL(summary.sentCents)})`);
  console.log("");
  console.log("Todos os nomes, chaves, identificadores e valores são fictícios.");
  console.log(
    "Idempotência (#2), ledger imutável (#3) e conciliação em tempo real (#4) disponíveis.",
  );
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
