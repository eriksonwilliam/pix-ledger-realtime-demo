import { IdempotencyConflictError } from "./domain/idempotency.ts";
import { LedgerStore, type LedgerEntry } from "./domain/ledger.ts";
import { formatBRL } from "./domain/money.ts";
import {
  ALERT_CODES,
  evaluateDemoHealth,
  Observability,
  type SimulatedAlert,
} from "./domain/observability.ts";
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
  "  npm run observabilidade       Exibe métricas, logs estruturados, correlação e alertas simulados",
  "  npm run saude                 Verifica localmente a saúde da demo, sem servidor",
  "  npm run demo -- --help        Exibe esta ajuda",
].join("\n");

const MODE_FLAGS = new Set([
  "--validar",
  "--ledger",
  "--extrato",
  "--correcao",
  "--conciliacao",
  "--observabilidade",
  "--saude",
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

function formatAlert(alert: SimulatedAlert): string {
  const label =
    alert.code === ALERT_CODES.openDivergence
      ? "divergência aberta"
      : "pendência atrasada";
  const refs = [
    alert.eventId ? `evento=${alert.eventId}` : "",
    alert.divergenceId ? `divergência=${alert.divergenceId}` : "",
    alert.entryId ? `lançamento=${alert.entryId}` : "",
    alert.ageMs !== undefined && alert.thresholdMs !== undefined
      ? `atraso=${alert.ageMs}ms limite=${alert.thresholdMs}ms`
      : "",
  ]
    .filter((part) => part.length > 0)
    .join("; ");
  return `[${alert.alertId}] ${label} — ${alert.code}${refs.length > 0 ? ` — ${refs}` : ""} (${alert.createdAt})`;
}

function metricsLines(metrics: ReturnType<Observability["metrics"]>): readonly string[] {
  return [
    `- Eventos recebidos: ${metrics.eventsReceived}`,
    `- Duplicados: ${metrics.eventsDuplicate}`,
    `- Conflitos: ${metrics.eventsConflict}`,
    `- Em andamento: ${metrics.eventsInProgress}`,
    `- Lançamentos: ${metrics.ledgerEntriesPosted}`,
    `- Divergências detectadas: ${metrics.divergencesDetected}`,
    `- Divergências resolvidas: ${metrics.divergencesResolved}`,
    `- Divergências abertas: ${metrics.divergencesOpen}`,
  ];
}

async function runObservabilidade(): Promise<number> {
  const events = loadPixEventsFixture();
  const [first, second] = events;
  if (first === undefined || second === undefined) {
    throw new Error("Amostra fictícia insuficiente para demonstrar a observabilidade");
  }

  let current = Date.UTC(2026, 11, 20, 12, 0, 0);
  const now = () => current;
  const observability = new Observability({ now });
  const ledger = new LedgerStore({ now, observability });
  const reconciliation = new ReconciliationStore(ledger, {
    now,
    observability,
    pendingDelayThresholdMs: 60_000,
  });

  for (const event of events) {
    const posted = await ledger.postFromEvent(event);
    if (posted.status !== "posted") {
      throw new Error(
        `Evento fictício repetido no cenário de observabilidade: ${event.eventId} (${posted.status})`,
      );
    }
    const accepted = reconciliation.ingestExpectedEvent(event);
    if (accepted.status !== "accepted") {
      throw new Error(
        `Evento fictício esperado repetido na observabilidade: ${event.eventId} (${accepted.status})`,
      );
    }
  }
  reconciliation.reconcile();

  const duplicateLedger = await ledger.postFromEvent(first);
  if (duplicateLedger.status !== "replayed") {
    throw new Error("Esperava reconhecer o reenvio fictício no ledger como duplicado");
  }
  const duplicateReconciliation = reconciliation.ingestExpectedEvent(first);
  if (duplicateReconciliation.status !== "duplicate") {
    throw new Error("Esperava reconhecer o reenvio fictício na conciliação como duplicado");
  }

  const conflictingEvent: PixEvent = {
    ...first,
    description: "Conflito fictício de payload no mesmo evento",
  };
  try {
    await ledger.postFromEvent(conflictingEvent);
    throw new Error("Esperava conflito de payload no ledger fictício");
  } catch (error) {
    if (!(error instanceof IdempotencyConflictError)) throw error;
  }
  const conflictReconciliation =
    reconciliation.ingestExpectedEvent(conflictingEvent);
  if (conflictReconciliation.status !== "conflict") {
    throw new Error("Esperava conflito de payload na conciliação fictícia");
  }

  const divergenceActual: PixEvent = {
    ...second,
    eventId: "evt_fict_obs_div",
    idempotencyKey: "idem_fict_obs_div",
    endToEndId: "E_FICT_OBSDIV",
    amountCents: 9000,
    description: "Evento fictício base para divergência de valor",
  };
  const divergencePosted = await ledger.postFromEvent(divergenceActual);
  if (divergencePosted.status !== "posted") {
    throw new Error("Esperava lançar o evento fictício base da divergência");
  }
  const divergenceExpected: PixEvent = {
    ...divergenceActual,
    amountCents: 9010,
    description: "Evento fictício esperado com valor divergente",
  };
  const divergenceAccepted =
    reconciliation.ingestExpectedEvent(divergenceExpected);
  if (
    divergenceAccepted.status !== "accepted" ||
    divergenceAccepted.result.classification !== "amount_mismatch"
  ) {
    throw new Error("Esperava divergência de valor no cenário de observabilidade");
  }

  const pendingEvent: PixEvent = {
    ...first,
    eventId: "evt_fict_obs_pend",
    idempotencyKey: "idem_fict_obs_pend",
    endToEndId: "E_FICT_OBSPEND",
    occurredAt: new Date(current).toISOString(),
    description: "Evento fictício pendente para alerta de atraso",
  };
  const pendingAccepted = reconciliation.ingestExpectedEvent(pendingEvent);
  if (
    pendingAccepted.status !== "accepted" ||
    pendingAccepted.result.classification !== "pending"
  ) {
    throw new Error("Esperava evento fictício pendente no cenário de observabilidade");
  }

  current += 120_000;
  reconciliation.reconcile();

  const amountDivergence = reconciliation
    .divergences()
    .find((divergence) => divergence.kind === "amount_mismatch");
  if (amountDivergence === undefined) {
    throw new Error("Esperava divergência fictícia de valor para resolução");
  }
  current += 60_000;
  reconciliation.resolveDivergence(
    amountDivergence.divergenceId,
    "Resolução fictícia registrada na observabilidade.",
  );

  const metrics = observability.metrics();
  console.log("Observabilidade da demo — dados fictícios");
  console.log("=========================================");
  console.log(`Fonte: ${FIXTURE_LABEL}`);
  console.log("");
  console.log("Métricas");
  console.log("--------");
  for (const line of metricsLines(metrics)) {
    console.log(line);
  }
  console.log("");
  console.log("Logs estruturados (JSONL seguro, somente campos permitidos)");
  console.log("------------------------------------------------------------");
  for (const record of observability.logs()) {
    console.log(JSON.stringify(record));
  }
  console.log("");
  console.log("Trilha de correlação por evento fictício");
  console.log("----------------------------------------");
  for (const eventId of ["evt_fict_0001", "evt_fict_obs_div", "evt_fict_obs_pend"]) {
    console.log(`${eventId} -> ${observability.correlationIdFor(eventId)}`);
    for (const record of observability.traceForEvent(eventId)) {
      const refs = [
        record.entryId ? `lançamento=${record.entryId}` : "",
        record.divergenceId ? `divergência=${record.divergenceId}` : "",
        record.classification ? `classificação=${record.classification}` : "",
        record.status ? `status=${record.status}` : "",
      ]
        .filter((part) => part.length > 0)
        .join("; ");
      console.log(
        `  [${String(record.sequence).padStart(3, "0")}] ${record.component}/${record.event}${refs.length > 0 ? ` — ${refs}` : ""}`,
      );
    }
  }
  console.log("");
  console.log("Alertas simulados (sem integração externa)");
  console.log("-----------------------------------------");
  const alerts = observability.alerts();
  if (alerts.length === 0) {
    console.log("Nenhum alerta simulado.");
  } else {
    for (const alert of alerts) {
      console.log(formatAlert(alert));
    }
  }
  console.log("");
  console.log("Logs sem nomes, chaves Pix, descrições ou valores; dados 100% fictícios.");
  return 0;
}

async function runSaude(): Promise<number> {
  const events = loadPixEventsFixture();
  const current = Date.UTC(2026, 11, 20, 12, 0, 0);
  const now = () => current;
  const observability = new Observability({ now });
  const ledger = new LedgerStore({ now, observability });
  const reconciliation = new ReconciliationStore(ledger, { now, observability });

  for (const event of events) {
    const posted = await ledger.postFromEvent(event);
    if (posted.status !== "posted") {
      throw new Error(
        `Evento fictício repetido na verificação de saúde: ${event.eventId} (${posted.status})`,
      );
    }
    const accepted = reconciliation.ingestExpectedEvent(event);
    if (accepted.status !== "accepted") {
      throw new Error(
        `Evento fictício esperado repetido na verificação de saúde: ${event.eventId} (${accepted.status})`,
      );
    }
  }
  reconciliation.reconcile();

  const recomputedBalance = ledger
    .entries()
    .reduce(
      (total, entry) =>
        total + (entry.kind === "credit" ? entry.amountCents : -entry.amountCents),
      0,
    );
  const metrics = observability.metrics();
  const report = evaluateDemoHealth({
    fixtureEvents: events.length,
    ledgerEntries: ledger.entries().length,
    ledgerBalanceMatches: recomputedBalance === ledger.balanceCents(),
    reconciliationPending: reconciliation.summary().pendingEvents,
    metrics,
    logCount: observability.logs().length,
    alerts: observability.alerts(),
  });

  console.log("Saúde da demo — dados fictícios");
  console.log("================================");
  console.log(`Fonte: ${FIXTURE_LABEL}`);
  console.log("");
  console.log("Verificações locais (sem servidor e sem integração externa)");
  console.log("-----------------------------------------------------------");
  for (const check of report.checks) {
    console.log(`[${check.ok ? "OK" : "FALHA"}] ${check.name}: ${check.detail}`);
  }
  console.log("");
  console.log("Métricas observadas");
  console.log("-------------------");
  for (const line of metricsLines(metrics)) {
    console.log(line);
  }
  console.log("");
  console.log(`Status: ${report.status}`);
  console.log("Todos os dados são 100% fictícios.");
  return report.status === "ok" ? 0 : 1;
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
  if (args.includes("--observabilidade")) {
    return runObservabilidade();
  }
  if (args.includes("--saude")) {
    return runSaude();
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
    "Idempotência (#2), ledger imutável (#3), conciliação em tempo real (#4) e observabilidade (#5) disponíveis.",
  );
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
