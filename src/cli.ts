import type { PixEvent } from "./domain/pix-event.ts";
import { loadPixEventsFixture } from "./fixtures.ts";

const FIXTURE_LABEL = "data/eventos-pix-ficticios.ndjson";

const HELP = [
  "Uso:",
  "  npm run demo                  Valida e exibe os eventos fictícios da amostra",
  "  npm run validar               Valida a amostra contra o contrato e encerra",
  "  npm run demo -- --help        Exibe esta ajuda",
].join("\n");

function formatBRL(cents: number): string {
  const reais = Math.trunc(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const centavos = String(cents % 100).padStart(2, "0");
  return `R$ ${reais},${centavos}`;
}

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

function main(args: readonly string[]): number {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return 0;
  }

  const unknownArgs = args.filter((arg) => arg !== "--validar");
  if (unknownArgs.length > 0) {
    console.error(`Argumento desconhecido: ${unknownArgs.join(" ")}\n\n${HELP}`);
    return 1;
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
  console.log("Idempotência, ledger e conciliação entram nas issues #2, #3 e #4.");
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
