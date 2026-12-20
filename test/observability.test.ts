import assert from "node:assert/strict";
import test from "node:test";
import {
  IdempotencyConflictError,
  IdempotencyStore,
} from "../src/domain/idempotency.ts";
import { LedgerStore } from "../src/domain/ledger.ts";
import {
  ALERT_CODES,
  evaluateDemoHealth,
  Observability,
  SAFE_LOG_FIELDS,
  type SimulatedAlert,
} from "../src/domain/observability.ts";
import { FICTITIOUS_MARKERS, type PixEvent } from "../src/domain/pix-event.ts";
import { ReconciliationStore } from "../src/domain/reconciliation.ts";
import { loadPixEventsFixture } from "../src/fixtures.ts";

const DEMO_ACCOUNT = FICTITIOUS_MARKERS.demoReferencePixKey;

function rawEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    eventId: "evt_fict_obs_0001",
    idempotencyKey: "idem_fict_obs_0001",
    type: "pix.received",
    occurredAt: "2026-12-20T12:00:00.000Z",
    endToEndId: "E_FICT_OBS0001",
    amountCents: 10000,
    currency: "BRL",
    payer: { name: "Pessoa Fictícia", pixKey: "fict-pessoa@exemplo.invalid" },
    payee: { name: "Conta Demo Fictícia", pixKey: DEMO_ACCOUNT },
    description: "Evento fictício de observabilidade",
    ...overrides,
  };
}

test("correlationId é determinístico, fictício e distingue eventos", () => {
  const observability = new Observability();
  const first = observability.correlationIdFor("evt_fict_0001");
  const again = observability.correlationIdFor("evt_fict_0001");
  const other = observability.correlationIdFor("evt_fict_0002");

  assert.match(first, /^corr_fict_[0-9a-f]{12}$/);
  assert.equal(first, again);
  assert.notEqual(first, other);
  assert.deepEqual(observability.metrics(), {
    eventsReceived: 0,
    eventsDuplicate: 0,
    eventsConflict: 0,
    eventsInProgress: 0,
    ledgerEntriesPosted: 0,
    divergencesDetected: 0,
    divergencesResolved: 0,
    divergencesOpen: 0,
  });
});

test("fluxo completo correlaciona idempotência, ledger e conciliação até o lançamento", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const observability = new Observability({ now });
  const ledger = new LedgerStore({ now, observability });
  const reconciliation = new ReconciliationStore(ledger, {
    now,
    observability,
  });
  const events = loadPixEventsFixture();

  for (const event of events) {
    const posted = await ledger.postFromEvent(event);
    assert.equal(posted.status, "posted");
    const accepted = reconciliation.ingestExpectedEvent(event);
    assert.equal(accepted.status, "accepted");
    if (accepted.status === "accepted") {
      assert.equal(accepted.result.classification, "reconciled");
      assert.ok(accepted.result.entryId?.startsWith("lanc_fict_"));
    }
  }
  reconciliation.reconcile();

  assert.deepEqual(observability.metrics(), {
    eventsReceived: 10,
    eventsDuplicate: 0,
    eventsConflict: 0,
    eventsInProgress: 0,
    ledgerEntriesPosted: 5,
    divergencesDetected: 0,
    divergencesResolved: 0,
    divergencesOpen: 0,
  });
  assert.equal(observability.logs().length, 15);
  assert.deepEqual(observability.alerts(), []);

  const correlationId = observability.correlationIdFor("evt_fict_0001");
  const trace = observability.traceForEvent("evt_fict_0001");
  assert.equal(new Set(trace.map((record) => record.component)).size, 3);
  assert.deepEqual(
    [...new Set(trace.map((record) => record.component))].sort(),
    ["idempotency", "ledger", "reconciliation"],
  );
  assert.ok(trace.every((record) => record.correlationId === correlationId));
  assert.ok(
    trace.some(
      (record) =>
        record.event === "ledger.entry_posted" &&
        record.eventId === "evt_fict_0001" &&
        record.entryId === "lanc_fict_0001",
    ),
  );
  assert.ok(
    trace.some(
      (record) =>
        record.event === "reconciliation.event_accepted" &&
        record.entryId === "lanc_fict_0001" &&
        record.classification === "reconciled",
    ),
  );
  assert.ok(
    trace.some(
      (record) =>
        record.event === "idempotency.processed" && record.status === "processed",
    ),
  );
});

test("duplicados e conflitos aparecem nas métricas, nos logs e nos alertas", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const observability = new Observability({ now });
  const ledger = new LedgerStore({ now, observability });
  const reconciliation = new ReconciliationStore(ledger, {
    now,
    observability,
  });
  const event = rawEvent();

  const posted = await ledger.postFromEvent(event);
  assert.equal(posted.status, "posted");
  const replayed = await ledger.postFromEvent(event);
  assert.equal(replayed.status, "replayed");
  await assert.rejects(
    ledger.postFromEvent(rawEvent({ description: "Payload fictício divergente" })),
    IdempotencyConflictError,
  );

  assert.equal(reconciliation.ingestExpectedEvent(event).status, "accepted");
  assert.equal(reconciliation.ingestExpectedEvent(event).status, "duplicate");
  const conflict = reconciliation.ingestExpectedEvent(
    rawEvent({ description: "Payload fictício divergente" }),
  );
  assert.equal(conflict.status, "conflict");

  assert.deepEqual(observability.metrics(), {
    eventsReceived: 6,
    eventsDuplicate: 2,
    eventsConflict: 2,
    eventsInProgress: 0,
    ledgerEntriesPosted: 1,
    divergencesDetected: 1,
    divergencesResolved: 0,
    divergencesOpen: 1,
  });

  const logs = observability.traceForEvent("evt_fict_obs_0001");
  const eventsLogged = logs.map((record) => record.event);
  assert.ok(eventsLogged.includes("idempotency.processed"));
  assert.ok(eventsLogged.includes("ledger.entry_posted"));
  assert.ok(eventsLogged.includes("ledger.duplicate_ignored"));
  assert.ok(eventsLogged.includes("ledger.conflict"));
  assert.ok(eventsLogged.includes("reconciliation.event_duplicate"));
  assert.ok(eventsLogged.includes("reconciliation.divergence_detected"));
  assert.ok(eventsLogged.includes("reconciliation.event_conflict"));
  assert.ok(logsShareCorrelation(logs));

  const alerts = observability.alerts();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.code, ALERT_CODES.openDivergence);
  assert.equal(alerts[0]?.eventId, "evt_fict_obs_0001");
  assert.equal(alerts[0]?.kind, "duplicate");
  assert.ok(alerts[0]?.divergenceId?.startsWith("div_fict_"));
  assert.equal(reconciliation.divergences().length, 1);
});

function logsShareCorrelation(
  logs: readonly { readonly correlationId: string }[],
): boolean {
  return logs.length > 0 && new Set(logs.map((record) => record.correlationId)).size === 1;
}

test("idempotência registra os quatro desfechos com correlação", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const observability = new Observability({ now });
  const store = new IdempotencyStore({ now, observability });
  const event = rawEvent() as unknown as PixEvent;

  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = store.execute(event, async () => {
    await gate;
    return "fictício";
  });
  await Promise.resolve();
  const inProgress = await store.execute(rawEvent() as unknown as PixEvent, () => "ignorado");
  assert.equal(inProgress.status, "in_progress");
  release?.();
  assert.equal((await first).status, "processed");

  const replayed = await store.execute(event, () => "outro");
  assert.equal(replayed.status, "replayed");
  await assert.rejects(
    store.execute(
      rawEvent({ description: "Payload fictício divergente" }) as unknown as PixEvent,
      () => "ignorado",
    ),
    IdempotencyConflictError,
  );

  const trace = observability.traceForEvent("evt_fict_obs_0001");
  assert.deepEqual(
    trace.map((record) => record.event),
    [
      "idempotency.in_progress",
      "idempotency.processed",
      "idempotency.replayed",
      "idempotency.conflict",
    ],
  );
  assert.ok(logsShareCorrelation(trace));
  assert.equal(observability.metrics().eventsReceived, 0);
});

test("logs estruturados não expõem dados sensíveis nem campos fora da allowlist", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const observability = new Observability({ now });
  const ledger = new LedgerStore({ now, observability });
  const reconciliation = new ReconciliationStore(ledger, {
    now,
    observability,
  });
  const events = loadPixEventsFixture();

  for (const event of events) {
    await ledger.postFromEvent(event);
    reconciliation.ingestExpectedEvent(event);
  }
  await ledger.postFromEvent(events[0]);
  reconciliation.ingestExpectedEvent({
    ...(events[0] as PixEvent),
    description: "Conflito fictício de payload",
  });

  const allowed = new Set<string>(SAFE_LOG_FIELDS);
  for (const record of observability.logs()) {
    for (const key of Object.keys(record)) {
      assert.ok(allowed.has(key), `campo não permitido no log: ${key}`);
    }
  }

  const serialized = JSON.stringify(observability.logs());
  for (const forbiddenKey of [
    "pixKey",
    "payer",
    "payee",
    "description",
    "amountCents",
    "idempotencyKey",
    "endToEndId",
    "name",
  ]) {
    assert.ok(!serialized.includes(`"${forbiddenKey}"`));
  }
  for (const event of events) {
    for (const sensitive of [
      event.payer.name,
      event.payee.name,
      event.payer.pixKey,
      event.payee.pixKey,
      event.description ?? "",
      event.idempotencyKey,
      event.endToEndId,
    ]) {
      if (sensitive.length > 0) {
        assert.ok(!serialized.includes(sensitive), `dado sensível vazou: ${sensitive}`);
      }
    }
    assert.ok(!serialized.includes(String(event.amountCents)));
  }
  assert.ok(observability.logs().length > 0);
});

test("divergência e resolução atualizam métricas, alertas e trilha sem alterar o ledger", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const observability = new Observability({ now });
  const ledger = new LedgerStore({ now, observability });
  const reconciliation = new ReconciliationStore(ledger, {
    now,
    observability,
  });
  const actual = rawEvent();
  const posted = await ledger.postFromEvent(actual);
  assert.equal(posted.status, "posted");

  const expected = rawEvent({ amountCents: 10010 });
  const accepted = reconciliation.ingestExpectedEvent(expected);
  assert.equal(accepted.status, "accepted");
  assert.equal(
    accepted.status === "accepted" ? accepted.result.classification : undefined,
    "amount_mismatch",
  );

  const divergence = reconciliation.divergences()[0];
  assert.ok(divergence !== undefined);
  assert.deepEqual(observability.metrics(), {
    eventsReceived: 2,
    eventsDuplicate: 0,
    eventsConflict: 0,
    eventsInProgress: 0,
    ledgerEntriesPosted: 1,
    divergencesDetected: 1,
    divergencesResolved: 0,
    divergencesOpen: 1,
  });
  const alerts = observability.alerts();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.code, ALERT_CODES.openDivergence);
  assert.equal(alerts[0]?.divergenceId, divergence.divergenceId);
  assert.equal(alerts[0]?.kind, "amount_mismatch");

  const entriesBefore = JSON.stringify(ledger.entries());
  const balanceBefore = ledger.balanceCents();
  reconciliation.resolveDivergence(
    divergence.divergenceId,
    "Conferido manualmente na demo fictícia.",
  );

  assert.equal(observability.metrics().divergencesResolved, 1);
  assert.equal(observability.metrics().divergencesOpen, 0);
  assert.equal(JSON.stringify(ledger.entries()), entriesBefore);
  assert.equal(ledger.balanceCents(), balanceBefore);
  assert.equal(observability.alerts().length, 1);

  const trace = observability.traceForEvent("evt_fict_obs_0001");
  assert.ok(
    trace.some(
      (record) =>
        record.event === "reconciliation.divergence_detected" &&
        record.divergenceId === divergence.divergenceId,
    ),
  );
  assert.ok(
    trace.some(
      (record) =>
        record.event === "reconciliation.divergence_resolved" &&
        record.divergenceId === divergence.divergenceId &&
        record.status === "resolved",
    ),
  );
  assert.ok(trace.some((record) => record.component === "observability"));
  assert.ok(logsShareCorrelation(trace));
});

test("pendência atrasada gera alerta simulado uma única vez", () => {
  let current = Date.UTC(2026, 11, 20, 12, 0, 0);
  const now = () => current;
  const observability = new Observability({ now });
  const ledger = new LedgerStore({ now, observability });
  const reconciliation = new ReconciliationStore(ledger, {
    now,
    observability,
    pendingDelayThresholdMs: 1000,
  });
  const event = rawEvent();

  const accepted = reconciliation.ingestExpectedEvent(event);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.status === "accepted" ? accepted.result.classification : "", "pending");
  assert.deepEqual(observability.alerts(), []);

  current += 999;
  reconciliation.reconcile();
  assert.deepEqual(observability.alerts(), []);

  current += 1;
  reconciliation.reconcile();
  const alerts = observability.alerts();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.code, ALERT_CODES.pendingDelayed);
  assert.equal(alerts[0]?.eventId, "evt_fict_obs_0001");
  assert.equal(alerts[0]?.ageMs, 1000);
  assert.equal(alerts[0]?.thresholdMs, 1000);

  current += 5000;
  reconciliation.reconcile();
  assert.equal(observability.alerts().length, 1);
  assert.equal(
    observability
      .logs()
      .filter((record) => record.event === "reconciliation.pending_delayed").length,
    1,
  );
  assert.equal(
    observability.logs().filter((record) => record.event === "alert.pending_delayed").length,
    1,
  );
  assert.throws(
    () => new ReconciliationStore(ledger, { pendingDelayThresholdMs: 0 }),
    RangeError,
  );
});

test("ledger registra compensação nas métricas e na correlação do evento de origem", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const observability = new Observability({ now });
  const ledger = new LedgerStore({ now, observability });
  const posted = await ledger.postFromEvent(rawEvent());
  assert.equal(posted.status, "posted");
  if (posted.status !== "posted") return;

  const reversal = ledger.postReversal({
    originalEntryId: posted.entry.entryId,
    reason: "Correção fictícia de observabilidade",
  });

  assert.equal(observability.metrics().ledgerEntriesPosted, 2);
  const trace = observability.traceForEvent("evt_fict_obs_0001");
  const reversalLog = trace.find((record) => record.event === "ledger.reversal_posted");
  assert.ok(reversalLog !== undefined);
  assert.equal(reversalLog.entryId, reversal.entryId);
  assert.equal(reversalLog.reversesEntryId, posted.entry.entryId);
  assert.equal(reversalLog.eventId, "evt_fict_obs_0001");
});

test("avaliação de saúde fica ok no fluxo limpo e degraded com alerta simulado", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const observability = new Observability({ now });
  const ledger = new LedgerStore({ now, observability });
  const reconciliation = new ReconciliationStore(ledger, {
    now,
    observability,
  });
  const events = loadPixEventsFixture();
  for (const event of events) {
    await ledger.postFromEvent(event);
    reconciliation.ingestExpectedEvent(event);
  }
  reconciliation.reconcile();

  const metrics = observability.metrics();
  const healthy = evaluateDemoHealth({
    fixtureEvents: events.length,
    ledgerEntries: ledger.entries().length,
    ledgerBalanceMatches: true,
    reconciliationPending: reconciliation.summary().pendingEvents,
    metrics,
    logCount: observability.logs().length,
    alerts: observability.alerts(),
  });
  assert.equal(healthy.status, "ok");
  assert.ok(healthy.checks.every((check) => check.ok));

  const fakeAlert: SimulatedAlert = {
    alertId: "alt_fict_0001",
    code: ALERT_CODES.openDivergence,
    severity: "warning",
    correlationId: observability.correlationIdFor("evt_fict_0001"),
    createdAt: "2026-12-20T12:00:00.000Z",
    eventId: "evt_fict_0001",
  };
  const degraded = evaluateDemoHealth({
    fixtureEvents: events.length,
    ledgerEntries: ledger.entries().length,
    ledgerBalanceMatches: true,
    reconciliationPending: 1,
    metrics: { ...metrics, divergencesOpen: 1 },
    logCount: observability.logs().length,
    alerts: [fakeAlert],
  });
  assert.equal(degraded.status, "degraded");
  assert.ok(degraded.checks.some((check) => !check.ok));
});
