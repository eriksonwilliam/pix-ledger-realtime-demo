import { LedgerStore, type LedgerEntry } from "./domain/ledger.ts";
import { formatBRL } from "./domain/money.ts";
import type { PixEvent } from "./domain/pix-event.ts";
import { loadPixEventsFixture } from "./fixtures.ts";

const FIXTURE_LABEL = "data/eventos-pix-ficticios.ndjson";

const HELP = [
  "Uso:",
  "  npm run demo                  Valida e exibe os eventos fictícios da amostra",
  "  npm run validar               Valida a amostra contra o contrato e encerra",
  "  npm run ledger                Registra a amostra no ledger imutável e mostra o saldo derivado",
  "  npm run extrato               Consulta o extrato fictício em ordem cronológica determinística",
  "  npm run correcao              Demonstra uma correção por lançamento compensatório fictício",
  "  npm run demo -- --help        Exibe esta ajuda",
].join("\n");

const MODE_FLAGS = new Set([
  "--validar",
  "--ledger",
  "--extrato",
  "--correcao",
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
    "Idempotência (#2) e ledger imutável (#3) disponíveis; conciliação entra na issue #4.",
  );
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
