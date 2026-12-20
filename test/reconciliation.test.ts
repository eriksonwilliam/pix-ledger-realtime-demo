import assert from "node:assert/strict";
import test from "node:test";
import { LedgerStore, type LedgerEntry } from "../src/domain/ledger.ts";
import { formatBRL } from "../src/domain/money.ts";
import { FICTITIOUS_MARKERS, type PixEvent } from "../src/domain/pix-event.ts";
import {
  CLASSIFICATION_LABELS,
  DIVERGENCE_ID_PREFIX,
  RECONCILIATION_ERROR_CODES,
  ReconciliationError,
  ReconciliationStore,
} from "../src/domain/reconciliation.ts";
import { loadPixEventsFixture } from "../src/fixtures.ts";

const DEMO_ACCOUNT = FICTITIOUS_MARKERS.demoReferencePixKey;

function rawEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    eventId: "evt_fict_conc_0001",
    idempotencyKey: "idem_fict_conc_0001",
    type: "pix.received",
    occurredAt: "2026-12-20T12:00:00.000Z",
    endToEndId: "E_FICT_CONC0001",
    amountCents: 10000,
    currency: "BRL",
    payer: { name: "Pessoa Fictícia", pixKey: "fict-pessoa@exemplo.invalid" },
    payee: { name: "Conta Demo Fictícia", pixKey: DEMO_ACCOUNT },
    description: "Evento fictício de conciliação",
    ...overrides,
  };
}

async function postEvent(ledger: LedgerStore, raw: unknown): Promise<LedgerEntry> {
  const outcome = await ledger.postFromEvent(raw);
  assert.ok(outcome.status === "posted", `esperava posted, recebeu ${outcome.status}`);
  return outcome.entry;
}

function ingest(store: ReconciliationStore, raw: unknown) {
  const outcome = store.ingestExpectedEvent(raw);
  assert.equal(outcome.status, "accepted");
  return outcome.result;
}

function ledgerSnapshot(ledger: LedgerStore) {
  return {
    entries: ledger.entries().map((entry) => ({ ...entry })),
    balanceCents: ledger.balanceCents(),
  };
}

function expectReconciliationError(code: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof ReconciliationError);
    assert.equal(error.code, code);
    return true;
  };
}

test("amostra fictícia é conciliada em tempo real e fica sem divergências", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const ledger = new LedgerStore({ now });
  const store = new ReconciliationStore(ledger, { now });
  const events = loadPixEventsFixture();

  for (const event of events) {
    const pending = ingest(store, event);
    assert.equal(pending.classification, "pending");
  }
  assert.equal(store.summary().pendingEvents, events.length);
  assert.deepEqual(store.divergences(), []);

  for (const event of events) {
    await postEvent(ledger, event);
  }
  const before = ledgerSnapshot(ledger);
  const results = store.reconcile();

  assert.equal(results.length, 5);
  assert.ok(results.every((result) => result.classification === "reconciled"));
  assert.deepEqual(
    results.map((result) => result.entryId),
    [
      "lanc_fict_0001",
      "lanc_fict_0002",
      "lanc_fict_0003",
      "lanc_fict_0004",
      "lanc_fict_0005",
    ],
  );
  assert.ok(results.every((result) => result.divergenceIds.length === 0));
  assert.ok(results.every((result) => result.nextManualStep === undefined));
  assert.deepEqual(store.divergences(), []);
  assert.deepEqual(store.auditTrail(), []);
  assert.deepEqual(store.summary(), {
    reconciledEvents: 5,
    pendingEvents: 0,
    amountMismatchEvents: 0,
    accountMismatchEvents: 0,
    duplicateEvents: 0,
    missingEntries: 0,
    openDivergences: 0,
    resolvedDivergences: 0,
  });
  assert.deepEqual(ledgerSnapshot(ledger), before);
  assert.equal(ledger.balanceCents(), 354295);
});

test("evento sem lançamento fica pendente e vira conciliado quando o lançamento chega", async () => {
  let current = Date.UTC(2026, 11, 20, 12, 0, 0);
  const ledger = new LedgerStore({ now: () => current });
  const store = new ReconciliationStore(ledger, { now: () => current });

  const pending = ingest(store, rawEvent());
  assert.equal(pending.eventId, "evt_fict_conc_0001");
  assert.equal(pending.endToEndId, "E_FICT_CONC0001");
  assert.equal(pending.classification, "pending");
  assert.equal(pending.entryId, undefined);
  assert.deepEqual(pending.divergenceIds, []);
  assert.match(pending.reason, /pendente/);
  assert.match(pending.nextManualStep ?? "", /ledger/);
  assert.equal(CLASSIFICATION_LABELS[pending.classification], "pendente");
  assert.deepEqual(store.divergences(), []);
  assert.deepEqual(store.auditTrail(), []);
  assert.equal(ledger.entries().length, 0);

  current += 60_000;
  const entry = await postEvent(ledger, rawEvent());
  const results = store.reconcile();

  assert.equal(results.length, 1);
  assert.equal(results[0]?.classification, "reconciled");
  assert.equal(results[0]?.entryId, entry.entryId);
  assert.equal(results[0]?.nextManualStep, undefined);
  assert.equal(results[0]?.reason.includes(entry.entryId), true);
  assert.deepEqual(store.divergences(), []);
  assert.equal(store.summary().pendingEvents, 0);
  assert.equal(store.summary().reconciledEvents, 1);
  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), 10000);
});

test("evento esperado recebido depois do lançamento concilia sem duplicar", async () => {
  const ledger = new LedgerStore();
  const entry = await postEvent(ledger, rawEvent());
  const store = new ReconciliationStore(ledger);
  const before = ledgerSnapshot(ledger);

  const result = ingest(store, rawEvent());

  assert.equal(result.classification, "reconciled");
  assert.equal(result.entryId, entry.entryId);
  assert.deepEqual(store.divergences(), []);
  assert.equal(store.classifications().length, 1);
  assert.deepEqual(ledgerSnapshot(ledger), before);
  assert.equal(ledger.entries().length, 1);
});

test("lançamento sem evento esperado é ausente e compensação não vira ausente", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const ledger = new LedgerStore({ now });
  const store = new ReconciliationStore(ledger, { now });
  const entry = await postEvent(ledger, rawEvent());
  const reversal = ledger.postReversal({
    originalEntryId: entry.entryId,
    reason: "Compensação fictícia de teste",
  });
  const before = ledgerSnapshot(ledger);

  const results = store.reconcile();

  assert.deepEqual(results, []);
  const divergences = store.divergences();
  assert.equal(divergences.length, 1);
  const divergence = divergences[0];
  assert.ok(divergence);
  assert.equal(divergence.divergenceId, `${DIVERGENCE_ID_PREFIX}0001`);
  assert.equal(divergence.kind, "missing");
  assert.equal(divergence.status, "open");
  assert.equal(divergence.entryId, entry.entryId);
  assert.notEqual(divergence.entryId, reversal.entryId);
  assert.equal(divergence.eventId, "evt_fict_conc_0001");
  assert.equal(divergence.actualAmountCents, 10000);
  assert.match(divergence.reason, /sem evento esperado/);
  assert.ok(divergence.reason.includes(entry.entryId));
  assert.match(divergence.nextManualStep, /revisão manual/);
  assert.equal(divergence.detectedAt, "2026-12-20T12:00:00.000Z");
  assert.equal(CLASSIFICATION_LABELS[divergence.kind], "ausente");
  assert.equal(store.summary().missingEntries, 1);
  assert.equal(store.summary().openDivergences, 1);
  assert.equal(store.auditTrail().length, 1);
  assert.equal(store.auditTrail()[0]?.action, "divergence_detected");
  assert.deepEqual(ledgerSnapshot(ledger), before);

  store.reconcile();
  assert.equal(store.divergences().length, 1);
  assert.equal(store.auditTrail().length, 1);
  assert.deepEqual(ledgerSnapshot(ledger), before);
});

test("valor divergente gera divergência rastreável sem alterar o ledger", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const ledger = new LedgerStore({ now });
  const store = new ReconciliationStore(ledger, { now });
  ingest(store, rawEvent({
    eventId: "evt_fict_conc_esperado_valor",
    idempotencyKey: "idem_fict_conc_esperado_valor",
    amountCents: 12000,
  }));
  const entry = await postEvent(ledger, rawEvent());
  const before = ledgerSnapshot(ledger);

  const results = store.reconcile();
  const result = results[0];
  assert.ok(result);
  assert.equal(result.classification, "amount_mismatch");
  assert.equal(result.entryId, entry.entryId);
  assert.equal(result.divergenceIds.length, 1);
  assert.match(result.reason, /Valor divergente/);
  assert.equal(CLASSIFICATION_LABELS[result.classification], "divergente por valor");

  const divergences = store.divergences();
  assert.equal(divergences.length, 1);
  const divergence = divergences[0];
  assert.ok(divergence);
  assert.equal(divergence.divergenceId, result.divergenceIds[0]);
  assert.equal(divergence.kind, "amount_mismatch");
  assert.equal(divergence.status, "open");
  assert.equal(divergence.eventId, "evt_fict_conc_esperado_valor");
  assert.equal(divergence.entryId, entry.entryId);
  assert.equal(divergence.expectedAmountCents, 12000);
  assert.equal(divergence.actualAmountCents, 10000);
  assert.ok(divergence.reason.includes(formatBRL(12000)));
  assert.ok(divergence.reason.includes(formatBRL(10000)));
  assert.match(divergence.nextManualStep, /compensatório/);
  assert.equal(store.summary().amountMismatchEvents, 1);
  assert.equal(store.summary().openDivergences, 1);
  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), 10000);
  assert.deepEqual(ledgerSnapshot(ledger), before);

  const divergenceId = divergence.divergenceId;
  store.reconcile();
  assert.equal(store.divergences().length, 1);
  assert.equal(store.divergences()[0]?.divergenceId, divergenceId);
  assert.equal(store.auditTrail().length, 1);
  assert.deepEqual(ledgerSnapshot(ledger), before);
});

test("conta divergente gera divergência rastreável sem alterar o ledger", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const ledger = new LedgerStore({ now });
  const store = new ReconciliationStore(ledger, { now });
  const expectedAccount = "fict-outra-conta@exemplo.invalid";
  ingest(store, rawEvent({
    eventId: "evt_fict_conc_esperado_conta",
    idempotencyKey: "idem_fict_conc_esperado_conta",
    payee: { name: "Outra Conta Fictícia", pixKey: expectedAccount },
  }));
  const entry = await postEvent(ledger, rawEvent());
  const before = ledgerSnapshot(ledger);

  const result = store.reconcile()[0];
  assert.ok(result);
  assert.equal(result.classification, "account_mismatch");
  assert.equal(result.entryId, entry.entryId);
  assert.equal(result.divergenceIds.length, 1);
  assert.match(result.reason, /Conta divergente/);
  assert.equal(CLASSIFICATION_LABELS[result.classification], "divergente por conta");

  const divergences = store.divergences();
  assert.equal(divergences.length, 1);
  const divergence = divergences[0];
  assert.ok(divergence);
  assert.equal(divergence.kind, "account_mismatch");
  assert.equal(divergence.eventId, "evt_fict_conc_esperado_conta");
  assert.equal(divergence.entryId, entry.entryId);
  assert.equal(divergence.expectedAccountPixKey, expectedAccount);
  assert.equal(divergence.actualAccountPixKey, DEMO_ACCOUNT);
  assert.ok(divergence.reason.includes(expectedAccount));
  assert.ok(divergence.reason.includes(DEMO_ACCOUNT));
  assert.match(divergence.nextManualStep, /conta fictícia de referência/);
  assert.ok(Object.isFrozen(divergence));
  assert.equal(store.summary().accountMismatchEvents, 1);
  assert.deepEqual(ledgerSnapshot(ledger), before);
  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), 10000);
});

test("reenvio do mesmo evento não duplica lançamento nem divergência", async () => {
  const ledger = new LedgerStore();
  const store = new ReconciliationStore(ledger);
  ingest(store, rawEvent());
  await postEvent(ledger, rawEvent());
  const reconciled = store.reconcile();
  assert.equal(reconciled[0]?.classification, "reconciled");
  const before = ledgerSnapshot(ledger);
  const auditBefore = store.auditTrail();

  const replay = store.ingestExpectedEvent(rawEvent());
  assert.equal(replay.status, "duplicate");
  assert.equal(replay.result.classification, "duplicate");
  assert.match(replay.result.reason, /Reenvio idêntico/);
  assert.deepEqual(replay.result.divergenceIds, []);
  assert.equal(CLASSIFICATION_LABELS[replay.result.classification], "duplicado");

  const replayAgain = store.ingestExpectedEvent(rawEvent());
  assert.equal(replayAgain.status, "duplicate");
  assert.equal(replayAgain.result.classification, "duplicate");

  assert.equal(store.classifications().length, 1);
  assert.equal(store.classifications()[0]?.classification, "reconciled");
  assert.deepEqual(store.divergences(), []);
  assert.deepEqual(store.auditTrail(), auditBefore);
  assert.deepEqual(ledgerSnapshot(ledger), before);
  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), 10000);

  const emptyLedger = new LedgerStore();
  const pendingStore = new ReconciliationStore(emptyLedger);
  assert.equal(ingest(pendingStore, rawEvent()).classification, "pending");
  const pendingReplay = pendingStore.ingestExpectedEvent(rawEvent());
  assert.equal(pendingReplay.status, "duplicate");
  assert.equal(pendingStore.classifications()[0]?.classification, "pending");
  assert.deepEqual(pendingStore.divergences(), []);
  assert.equal(emptyLedger.entries().length, 0);
});

test("mesmo eventId com payload divergente gera duplicado rastreável sem novo lançamento", async () => {
  const ledger = new LedgerStore();
  const store = new ReconciliationStore(ledger);
  ingest(store, rawEvent());
  await postEvent(ledger, rawEvent());
  store.reconcile();
  const before = ledgerSnapshot(ledger);

  const conflict = store.ingestExpectedEvent(rawEvent({ amountCents: 99999 }));
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.result.classification, "duplicate");
  assert.equal(conflict.result.divergenceIds.length, 1);
  assert.match(conflict.result.reason, /Conflito de reenvio/);

  const divergences = store.divergences();
  assert.equal(divergences.length, 1);
  const divergence = divergences[0];
  assert.ok(divergence);
  assert.equal(divergence.divergenceId, conflict.result.divergenceIds[0]);
  assert.equal(divergence.kind, "duplicate");
  assert.equal(divergence.status, "open");
  assert.equal(divergence.eventId, "evt_fict_conc_0001");
  assert.match(divergence.reason, /payload divergente/);
  assert.ok(divergence.nextManualStep.length > 0);
  assert.equal(store.classifications().length, 1);
  assert.equal(store.classifications()[0]?.classification, "reconciled");
  assert.equal(store.summary().reconciledEvents, 1);
  assert.equal(store.summary().duplicateEvents, 0);
  assert.equal(store.summary().openDivergences, 1);
  assert.equal(store.auditTrail().length, 1);
  assert.deepEqual(ledgerSnapshot(ledger), before);
  assert.equal(ledger.entries().length, 1);

  const otherConflict = store.ingestExpectedEvent(rawEvent({ amountCents: 88888 }));
  assert.equal(otherConflict.status, "conflict");
  assert.equal(
    otherConflict.result.divergenceIds[0],
    conflict.result.divergenceIds[0],
  );
  assert.equal(store.divergences().length, 1);
  assert.equal(store.auditTrail().length, 1);
  assert.deepEqual(ledgerSnapshot(ledger), before);
});

test("lançamentos duplicados no ledger para o mesmo evento geram divergência duplicado", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const ledger = new LedgerStore({ now });
  const store = new ReconciliationStore(ledger, { now });
  ingest(store, rawEvent());
  const first = await postEvent(ledger, rawEvent());
  const second = await postEvent(
    ledger,
    rawEvent({
      idempotencyKey: "idem_fict_conc_0001_dup",
      description: "Cópia fictícia duplicada",
    }),
  );
  assert.notEqual(second.entryId, first.entryId);
  const before = ledgerSnapshot(ledger);

  const result = store.reconcile()[0];
  assert.ok(result);
  assert.equal(result.classification, "duplicate");
  assert.equal(result.entryId, first.entryId);
  assert.equal(result.divergenceIds.length, 1);

  const divergences = store.divergences();
  assert.equal(divergences.length, 1);
  const divergence = divergences[0];
  assert.ok(divergence);
  assert.equal(divergence.kind, "duplicate");
  assert.equal(divergence.entryId, second.entryId);
  assert.equal(divergence.relatedEntryId, first.entryId);
  assert.match(divergence.reason, /Lançamento duplicado/);
  assert.ok(divergence.reason.includes(second.entryId));
  assert.ok(divergence.reason.includes(first.entryId));
  assert.match(divergence.nextManualStep, /compensação/);
  assert.equal(store.summary().duplicateEvents, 1);
  assert.equal(store.summary().missingEntries, 0);
  assert.equal(store.divergences().filter((item) => item.kind === "missing").length, 0);
  assert.deepEqual(ledgerSnapshot(ledger), before);
  assert.equal(ledger.entries().length, 2);
  assert.equal(ledger.balanceCents(), 20000);

  store.reconcile();
  assert.equal(store.divergences().length, 1);
  assert.equal(store.auditTrail().length, 1);
  assert.deepEqual(ledgerSnapshot(ledger), before);
});

test("resolução manual é registrada e auditável sem alterar ledger nem saldo", async () => {
  let current = Date.UTC(2026, 11, 20, 12, 0, 0);
  const ledger = new LedgerStore({ now: () => current });
  const store = new ReconciliationStore(ledger, { now: () => current });
  ingest(store, rawEvent({
    eventId: "evt_fict_conc_valor_resolucao",
    idempotencyKey: "idem_fict_conc_valor_resolucao",
    amountCents: 12000,
  }));
  await postEvent(ledger, rawEvent());
  store.reconcile();
  const divergence = store.divergences()[0];
  assert.ok(divergence);
  assert.equal(divergence.kind, "amount_mismatch");
  const before = ledgerSnapshot(ledger);

  current += 5 * 60_000;
  const resolved = store.resolveDivergence(
    divergence.divergenceId,
    "  Revisado manualmente com dados fictícios  ",
  );

  assert.equal(resolved.divergenceId, divergence.divergenceId);
  assert.equal(resolved.kind, divergence.kind);
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.reason, divergence.reason);
  assert.equal(resolved.nextManualStep, divergence.nextManualStep);
  assert.deepEqual(resolved.resolution, {
    note: "Revisado manualmente com dados fictícios",
    resolvedAt: "2026-12-20T12:05:00.000Z",
  });
  assert.ok(Object.isFrozen(resolved));
  assert.ok(Object.isFrozen(resolved.resolution));
  assert.equal(store.getDivergence(divergence.divergenceId), resolved);
  assert.equal(store.divergences().length, 1);
  assert.equal(store.divergences()[0]?.status, "resolved");

  const trail = store.auditTrail();
  assert.equal(trail.length, 2);
  assert.equal(trail[0]?.action, "divergence_detected");
  assert.equal(trail[0]?.divergenceId, divergence.divergenceId);
  assert.equal(trail[1]?.action, "divergence_resolved");
  assert.equal(trail[1]?.divergenceId, divergence.divergenceId);
  assert.equal(trail[1]?.kind, "amount_mismatch");
  assert.equal(trail[1]?.note, "Revisado manualmente com dados fictícios");
  assert.equal(trail[1]?.at, "2026-12-20T12:05:00.000Z");
  assert.equal(trail[1]?.sequence, 2);
  assert.deepEqual(store.summary(), {
    reconciledEvents: 0,
    pendingEvents: 0,
    amountMismatchEvents: 1,
    accountMismatchEvents: 0,
    duplicateEvents: 0,
    missingEntries: 0,
    openDivergences: 0,
    resolvedDivergences: 1,
  });
  assert.deepEqual(ledgerSnapshot(ledger), before);
  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), 10000);

  assert.throws(
    () => store.resolveDivergence(divergence.divergenceId, "Nova nota fictícia"),
    expectReconciliationError(RECONCILIATION_ERROR_CODES.alreadyResolved),
  );
  assert.equal(store.auditTrail().length, 2);
  assert.equal(
    store.getDivergence(divergence.divergenceId)?.resolution?.note,
    "Revisado manualmente com dados fictícios",
  );
  assert.deepEqual(ledgerSnapshot(ledger), before);
});

test("resolução inexistente ou com nota inválida é rejeitada sem efeitos", async () => {
  const now = () => Date.UTC(2026, 11, 20, 12, 0, 0);
  const ledger = new LedgerStore({ now });
  const store = new ReconciliationStore(ledger, { now });
  ingest(store, rawEvent({
    eventId: "evt_fict_conc_nota_invalida",
    idempotencyKey: "idem_fict_conc_nota_invalida",
    amountCents: 12000,
  }));
  await postEvent(ledger, rawEvent());
  store.reconcile();
  const divergence = store.divergences()[0];
  assert.ok(divergence);
  const before = ledgerSnapshot(ledger);
  const auditBefore = store.auditTrail();

  assert.throws(
    () => store.resolveDivergence("div_fict_inexistente", "Nota fictícia"),
    expectReconciliationError(RECONCILIATION_ERROR_CODES.divergenceNotFound),
  );
  for (const note of ["   ", "x".repeat(141)]) {
    assert.throws(
      () => store.resolveDivergence(divergence.divergenceId, note),
      expectReconciliationError(RECONCILIATION_ERROR_CODES.invalidResolutionNote),
    );
  }

  assert.equal(store.getDivergence(divergence.divergenceId)?.status, "open");
  assert.equal(store.getDivergence(divergence.divergenceId)?.resolution, undefined);
  assert.deepEqual(store.auditTrail(), auditBefore);
  assert.deepEqual(ledgerSnapshot(ledger), before);
});

test("evento inválido é rejeitado pela conciliação sem gerar estado", () => {
  const ledger = new LedgerStore();
  const store = new ReconciliationStore(ledger);

  assert.throws(
    () => store.ingestExpectedEvent(rawEvent({ eventId: "evt_sem_marca" })),
    expectReconciliationError(RECONCILIATION_ERROR_CODES.invalidEvent),
  );
  assert.throws(
    () => store.ingestExpectedEvent(null),
    expectReconciliationError(RECONCILIATION_ERROR_CODES.invalidEvent),
  );

  assert.deepEqual(store.classifications(), []);
  assert.deepEqual(store.divergences(), []);
  assert.deepEqual(store.auditTrail(), []);
  assert.equal(ledger.entries().length, 0);
});

test("fila de divergências é ordenada, imutável e usa apenas marcadores fictícios", async () => {
  let current = Date.UTC(2026, 11, 20, 12, 0, 0);
  const ledger = new LedgerStore({ now: () => current });
  const store = new ReconciliationStore(ledger, { now: () => current });

  ingest(store, rawEvent({
    eventId: "evt_fict_conc_fila_ok",
    idempotencyKey: "idem_fict_conc_fila_ok",
    endToEndId: "E_FICT_FILA0001",
    amountCents: 1000,
  }));
  ingest(store, rawEvent({
    eventId: "evt_fict_conc_fila_valor",
    idempotencyKey: "idem_fict_conc_fila_valor",
    endToEndId: "E_FICT_FILA0002",
    amountCents: 12000,
  }));
  ingest(store, rawEvent({
    eventId: "evt_fict_conc_fila_conta",
    idempotencyKey: "idem_fict_conc_fila_conta",
    endToEndId: "E_FICT_FILA0003",
    amountCents: 5000,
    payee: { name: "Outra Conta Fictícia", pixKey: "fict-outra-conta@exemplo.invalid" },
  }));
  ingest(store, rawEvent({
    eventId: "evt_fict_conc_fila_pendente",
    idempotencyKey: "idem_fict_conc_fila_pendente",
    endToEndId: "E_FICT_FILA0009",
    amountCents: 9000,
  }));

  await postEvent(ledger, rawEvent({
    eventId: "evt_fict_conc_fila_ok",
    idempotencyKey: "idem_fict_conc_fila_ok",
    endToEndId: "E_FICT_FILA0001",
    amountCents: 1000,
  }));
  current += 1_000;
  await postEvent(ledger, rawEvent({
    eventId: "evt_fict_conc_fila_lanc_valor",
    idempotencyKey: "idem_fict_conc_fila_lanc_valor",
    endToEndId: "E_FICT_FILA0002",
    amountCents: 10000,
  }));
  await postEvent(ledger, rawEvent({
    eventId: "evt_fict_conc_fila_lanc_conta",
    idempotencyKey: "idem_fict_conc_fila_lanc_conta",
    endToEndId: "E_FICT_FILA0003",
    amountCents: 5000,
  }));
  current += 1_000;
  await postEvent(ledger, rawEvent({
    eventId: "evt_fict_conc_fila_lanc_ausente",
    idempotencyKey: "idem_fict_conc_fila_lanc_ausente",
    endToEndId: "E_FICT_FILA0004",
    amountCents: 7000,
  }));

  const results = store.reconcile();
  assert.deepEqual(
    results.map((result) => result.classification),
    ["reconciled", "amount_mismatch", "account_mismatch", "pending"],
  );
  assert.deepEqual(
    results.map((result) => CLASSIFICATION_LABELS[result.classification]),
    ["conciliado", "divergente por valor", "divergente por conta", "pendente"],
  );

  const divergences = store.divergences();
  assert.equal(divergences.length, 3);
  assert.deepEqual(
    divergences.map((divergence) => divergence.kind),
    ["amount_mismatch", "account_mismatch", "missing"],
  );
  assert.deepEqual(
    divergences.map((divergence) => divergence.divergenceId),
    ["div_fict_0001", "div_fict_0002", "div_fict_0003"],
  );
  assert.deepEqual(
    divergences.map((divergence) => divergence.detectedAt),
    [
      "2026-12-20T12:00:02.000Z",
      "2026-12-20T12:00:02.000Z",
      "2026-12-20T12:00:02.000Z",
    ],
  );
  for (const divergence of divergences) {
    assert.ok(divergence.divergenceId.startsWith(DIVERGENCE_ID_PREFIX));
    assert.ok(divergence.reason.length > 0);
    assert.ok(divergence.nextManualStep.length > 0);
    assert.equal(divergence.status, "open");
    assert.ok(Object.isFrozen(divergence));
  }
  assert.ok(Object.isFrozen(divergences));
  assert.throws(() => {
    (divergences as unknown as unknown[]).push({});
  }, TypeError);
  assert.equal(store.summary().openDivergences, 3);
  assert.equal(store.summary().missingEntries, 1);
});

test("fila de divergências usa duplicado como classificação pública", async () => {
  const ledger = new LedgerStore();
  const store = new ReconciliationStore(ledger);
  ingest(store, rawEvent());
  await postEvent(ledger, rawEvent());
  await postEvent(
    ledger,
    rawEvent({
      idempotencyKey: "idem_fict_conc_0001_dup",
      description: "Cópia fictícia duplicada",
    }),
  );

  const result = store.reconcile()[0];
  assert.ok(result);
  assert.equal(result.classification, "duplicate");
  assert.equal(CLASSIFICATION_LABELS[result.classification], "duplicado");
  assert.equal(store.divergences()[0]?.kind, "duplicate");
  assert.equal(CLASSIFICATION_LABELS[store.divergences()[0]?.kind ?? "missing"], "duplicado");
});
