import assert from "node:assert/strict";
import test from "node:test";
import {
  LEDGER_ERROR_CODES,
  LedgerError,
  LedgerStore,
  type LedgerEntry,
} from "../src/domain/ledger.ts";
import { IdempotencyConflictError } from "../src/domain/idempotency.ts";
import { formatBRL } from "../src/domain/money.ts";
import { FICTITIOUS_MARKERS, type PixEvent } from "../src/domain/pix-event.ts";
import { loadPixEventsFixture } from "../src/fixtures.ts";

const DEMO_ACCOUNT = FICTITIOUS_MARKERS.demoReferencePixKey;

function rawEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    eventId: "evt_fict_ledger_0001",
    idempotencyKey: "idem_fict_ledger_0001",
    type: "pix.received",
    occurredAt: "2026-12-18T12:00:00.000Z",
    endToEndId: "E_FICT_LEDGER0001",
    amountCents: 12345,
    currency: "BRL",
    payer: { name: "Pessoa Fictícia", pixKey: "fict-pessoa@exemplo.invalid" },
    payee: { name: "Conta Demo Fictícia", pixKey: DEMO_ACCOUNT },
    description: "Evento fictício de ledger",
    ...overrides,
  };
}

function sentEventRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return rawEvent({
    eventId: "evt_fict_ledger_0002",
    idempotencyKey: "idem_fict_ledger_0002",
    endToEndId: "E_FICT_LEDGER0002",
    type: "pix.sent",
    amountCents: 2000,
    payer: { name: "Conta Demo Fictícia", pixKey: DEMO_ACCOUNT },
    payee: { name: "Fornecedor Fictício", pixKey: "fict-fornecedor@exemplo.invalid" },
    description: "Envio fictício de teste",
    ...overrides,
  });
}

async function postPosted(ledger: LedgerStore, raw: unknown): Promise<LedgerEntry> {
  const outcome = await ledger.postFromEvent(raw);
  assert.ok(outcome.status === "posted", `esperava posted, recebeu ${outcome.status}`);
  return outcome.entry;
}

function expectLedgerError(code: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof LedgerError);
    assert.equal(error.code, code);
    return true;
  };
}

test("evento pix.received gera crédito e pix.sent gera débito na conta fictícia", async () => {
  const ledger = new LedgerStore({ now: () => Date.UTC(2026, 11, 18, 12, 0, 0) });

  const credit = await postPosted(ledger, rawEvent());
  assert.equal(credit.entryId, "lanc_fict_0001");
  assert.equal(credit.sequence, 1);
  assert.equal(credit.kind, "credit");
  assert.equal(credit.amountCents, 12345);
  assert.equal(credit.currency, "BRL");
  assert.equal(credit.accountPixKey, DEMO_ACCOUNT);
  assert.equal(credit.occurredAt, "2026-12-18T12:00:00.000Z");
  assert.equal(credit.sourceEventId, "evt_fict_ledger_0001");
  assert.equal(credit.sourceIdempotencyKey, "idem_fict_ledger_0001");
  assert.equal(credit.endToEndId, "E_FICT_LEDGER0001");
  assert.equal(credit.description, "Evento fictício de ledger");
  assert.equal(ledger.balanceCents(), 12345);

  const debit = await postPosted(ledger, sentEventRaw());
  assert.equal(debit.entryId, "lanc_fict_0002");
  assert.equal(debit.sequence, 2);
  assert.equal(debit.kind, "debit");
  assert.equal(debit.amountCents, 2000);
  assert.equal(debit.accountPixKey, DEMO_ACCOUNT);
  assert.equal(debit.sourceEventId, "evt_fict_ledger_0002");
  assert.equal(ledger.balanceCents(), 10345);
});

test("evento inválido é rejeitado e não gera lançamento", async () => {
  const ledger = new LedgerStore();

  await assert.rejects(
    ledger.postFromEvent(rawEvent({ eventId: "evt_sem_marca" })),
    expectLedgerError(LEDGER_ERROR_CODES.invalidEvent),
  );
  await assert.rejects(
    ledger.postFromEvent(null),
    expectLedgerError(LEDGER_ERROR_CODES.invalidEvent),
  );

  assert.equal(ledger.entries().length, 0);
  assert.equal(ledger.statement().length, 0);
  assert.equal(ledger.balanceCents(), 0);
});

test("evento de conta diferente da conta fictícia de referência é rejeitado", async () => {
  const ledger = new LedgerStore();
  const outraConta = {
    name: "Outra Conta Fictícia",
    pixKey: "fict-outra-conta@exemplo.invalid",
  };

  await assert.rejects(
    ledger.postFromEvent(rawEvent({ payee: outraConta })),
    expectLedgerError(LEDGER_ERROR_CODES.accountMismatch),
  );
  await assert.rejects(
    ledger.postFromEvent(sentEventRaw({ payer: outraConta })),
    expectLedgerError(LEDGER_ERROR_CODES.accountMismatch),
  );

  assert.equal(ledger.entries().length, 0);
  assert.equal(ledger.balanceCents(), 0);
});

test("saldo derivado acompanha a amostra fictícia sem edição direta", async () => {
  const ledger = new LedgerStore();
  const events = loadPixEventsFixture();
  let expectedBalance = 0;

  for (const event of events) {
    const entry = await postPosted(ledger, event);
    expectedBalance += event.type === "pix.received" ? event.amountCents : -event.amountCents;
    assert.equal(ledger.balanceCents(), expectedBalance);
    assert.equal(ledger.getEntry(entry.entryId), entry);
  }

  assert.equal(ledger.entries().length, 5);
  assert.equal(ledger.balanceCents(), 354295);
  assert.equal(formatBRL(ledger.balanceCents()), "R$ 3.542,95");
  assert.equal(
    ledger
      .entries()
      .filter((entry) => entry.kind === "credit")
      .reduce((total, entry) => total + entry.amountCents, 0),
    408990,
  );
  assert.equal(
    ledger
      .entries()
      .filter((entry) => entry.kind === "debit")
      .reduce((total, entry) => total + entry.amountCents, 0),
    54695,
  );
});

test("lançamentos e snapshots são congelados e não há API de edição ou remoção", async () => {
  const ledger = new LedgerStore();
  const entry = await postPosted(ledger, rawEvent());

  assert.ok(Object.isFrozen(entry));
  assert.throws(() => {
    (entry as unknown as { amountCents: number }).amountCents = 1;
  }, TypeError);
  assert.throws(() => {
    (entry as unknown as { description: string }).description = "Alterado";
  }, TypeError);

  const snapshot = ledger.entries();
  assert.ok(Object.isFrozen(snapshot));
  assert.throws(() => {
    (snapshot as unknown as LedgerEntry[]).push(entry);
  }, TypeError);
  assert.throws(() => {
    (snapshot as unknown as LedgerEntry[]).pop();
  }, TypeError);
  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), entry.amountCents);

  const methods = ledger as unknown as Record<string, unknown>;
  for (const name of [
    "updateEntry",
    "editEntry",
    "deleteEntry",
    "removeEntry",
    "setBalance",
  ]) {
    assert.equal(methods[name], undefined);
  }
});

test("reenvio idêntico não gera segundo lançamento", async () => {
  const ledger = new LedgerStore();
  const first = await postPosted(ledger, rawEvent());
  const second = await ledger.postFromEvent(rawEvent());

  assert.ok(second.status === "replayed");
  assert.equal(second.entry, first);
  assert.equal(second.entry.entryId, "lanc_fict_0001");
  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), 12345);
});

test("reenvio com ordem diferente de chaves é reconhecido como duplicata idempotente", async () => {
  const ledger = new LedgerStore();
  const originalRaw = rawEvent({
    payee: { name: "Conta Demo Fictícia", pixKey: DEMO_ACCOUNT },
  });
  const reorderedRaw = Object.fromEntries(
    Object.entries({
      ...originalRaw,
      payer: { pixKey: "fict-pessoa@exemplo.invalid", name: "Pessoa Fictícia" },
      payee: { pixKey: DEMO_ACCOUNT, name: "Conta Demo Fictícia" },
    }).reverse(),
  );

  const first = await postPosted(ledger, originalRaw);
  const second = await ledger.postFromEvent(reorderedRaw);

  assert.ok(second.status === "replayed");
  assert.equal(second.entry, first);
  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), 12345);
});

test("mesma chave com payload divergente gera conflito sem lançamento", async () => {
  const ledger = new LedgerStore();
  const first = await postPosted(ledger, rawEvent());

  await assert.rejects(
    ledger.postFromEvent(rawEvent({ amountCents: 99999 })),
    (error: unknown) => {
      assert.ok(error instanceof IdempotencyConflictError);
      assert.equal(error.code, "IDEMPOTENCY_PAYLOAD_CONFLICT");
      assert.equal(error.idempotencyKey, "idem_fict_ledger_0001");
      return true;
    },
  );

  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), first.amountCents);
});

test("duplicata concorrente em andamento não gera lançamento extra", async () => {
  const ledger = new LedgerStore();
  const firstPromise = ledger.postFromEvent(rawEvent());
  const during = await ledger.postFromEvent(rawEvent());

  assert.deepEqual(during, { status: "in_progress" });

  const first = await firstPromise;
  assert.ok(first.status === "posted");
  assert.equal(ledger.entries().length, 1);

  const after = await ledger.postFromEvent(rawEvent());
  assert.ok(after.status === "replayed");
  assert.equal(after.entry.entryId, first.entry.entryId);
  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), first.entry.amountCents);
});

test("correção cria lançamento compensatório rastreável e preserva o original", async () => {
  const ledger = new LedgerStore({ now: () => Date.UTC(2026, 11, 19, 12, 0, 0) });
  const original = await postPosted(ledger, rawEvent());
  assert.equal(ledger.balanceCents(), 12345);

  const reversal = ledger.postReversal({
    originalEntryId: original.entryId,
    reason: "  Correção fictícia de teste  ",
  });

  assert.equal(reversal.entryId, "lanc_fict_0002");
  assert.equal(reversal.sequence, 2);
  assert.equal(reversal.kind, "debit");
  assert.equal(reversal.amountCents, original.amountCents);
  assert.equal(reversal.currency, original.currency);
  assert.equal(reversal.accountPixKey, original.accountPixKey);
  assert.equal(reversal.reversesEntryId, original.entryId);
  assert.equal(reversal.reason, "Correção fictícia de teste");
  assert.equal(reversal.occurredAt, "2026-12-19T12:00:00.000Z");
  assert.equal(reversal.postedAt, "2026-12-19T12:00:00.000Z");
  assert.ok(Object.isFrozen(reversal));

  assert.equal(ledger.getEntry(original.entryId), original);
  assert.equal(original.kind, "credit");
  assert.equal(original.amountCents, 12345);
  assert.equal(ledger.reversalOf(original.entryId), reversal);
  assert.equal(ledger.entries().length, 2);
  assert.equal(ledger.balanceCents(), 0);
  assert.deepEqual(
    ledger.statement().map((entry) => entry.entryId),
    ["lanc_fict_0001", "lanc_fict_0002"],
  );
});

test("segundo estorno do mesmo lançamento é rejeitado sem novo lançamento", async () => {
  const ledger = new LedgerStore({ now: () => Date.UTC(2026, 11, 19, 12, 0, 0) });
  const original = await postPosted(ledger, rawEvent());
  ledger.postReversal({
    originalEntryId: original.entryId,
    reason: "Primeira correção fictícia",
  });

  assert.throws(
    () =>
      ledger.postReversal({
        originalEntryId: original.entryId,
        reason: "Segunda correção fictícia",
      }),
    expectLedgerError(LEDGER_ERROR_CODES.alreadyReversed),
  );

  assert.equal(ledger.entries().length, 2);
  assert.equal(ledger.balanceCents(), 0);
});

test("estorno de compensação, original inexistente e motivo inválido são rejeitados", async () => {
  const ledger = new LedgerStore({ now: () => Date.UTC(2026, 11, 19, 12, 0, 0) });

  assert.throws(
    () =>
      ledger.postReversal({
        originalEntryId: "lanc_fict_inexistente",
        reason: "Correção fictícia inválida",
      }),
    expectLedgerError(LEDGER_ERROR_CODES.entryNotFound),
  );

  const original = await postPosted(ledger, rawEvent());

  for (const reason of ["   ", "x".repeat(141)]) {
    assert.throws(
      () => ledger.postReversal({ originalEntryId: original.entryId, reason }),
      expectLedgerError(LEDGER_ERROR_CODES.invalidReversalReason),
    );
  }
  assert.equal(ledger.entries().length, 1);

  const reversal = ledger.postReversal({
    originalEntryId: original.entryId,
    reason: "Correção fictícia válida",
  });
  assert.throws(
    () =>
      ledger.postReversal({
        originalEntryId: reversal.entryId,
        reason: "Tentativa fictícia de estornar compensação",
      }),
    expectLedgerError(LEDGER_ERROR_CODES.cannotReverseCompensation),
  );
  assert.equal(ledger.entries().length, 2);
  assert.equal(ledger.balanceCents(), 0);
});

test("extrato tem ordem determinística por occurredAt e sequence", async () => {
  const ledger = new LedgerStore({ now: () => Date.UTC(2026, 11, 19, 13, 0, 0) });
  const eventA = rawEvent({
    eventId: "evt_fict_ordem_a",
    idempotencyKey: "idem_fict_ordem_a",
    endToEndId: "E_FICT_ORDEMA",
    occurredAt: "2026-12-19T12:00:00.000Z",
    amountCents: 100,
  });
  const eventB = rawEvent({
    eventId: "evt_fict_ordem_b",
    idempotencyKey: "idem_fict_ordem_b",
    endToEndId: "E_FICT_ORDEMB",
    occurredAt: "2026-12-19T12:00:00.000Z",
    amountCents: 200,
  });
  const eventC = rawEvent({
    eventId: "evt_fict_ordem_c",
    idempotencyKey: "idem_fict_ordem_c",
    endToEndId: "E_FICT_ORDEMC",
    occurredAt: "2026-12-19T08:00:00.000-03:00",
    amountCents: 300,
  });

  const entryA = await postPosted(ledger, eventA);
  const entryB = await postPosted(ledger, eventB);
  const entryC = await postPosted(ledger, eventC);

  assert.equal(entryC.occurredAt, "2026-12-19T11:00:00.000Z");
  assert.deepEqual(
    ledger.entries().map((entry) => entry.entryId),
    [entryA.entryId, entryB.entryId, entryC.entryId],
  );
  assert.deepEqual(
    ledger.statement().map((entry) => entry.entryId),
    [entryC.entryId, entryA.entryId, entryB.entryId],
  );

  const firstRead = ledger.statement().map((entry) => entry.entryId);
  const secondRead = ledger.statement().map((entry) => entry.entryId);
  assert.deepEqual(secondRead, firstRead);
  assert.ok(Object.isFrozen(ledger.statement()));
  assert.equal(ledger.balanceCents(), 600);
});

test("deduplicação do ledger permanece mesmo após expirar a retenção da idempotência", async () => {
  let current = Date.UTC(2026, 11, 19, 12, 0, 0);
  const ledger = new LedgerStore({ retentionMs: 1_000, now: () => current });
  const first = await postPosted(ledger, rawEvent());

  current += 60_000;
  const replay = await ledger.postFromEvent(rawEvent());
  assert.ok(replay.status === "replayed");
  assert.equal(replay.entry.entryId, first.entryId);
  assert.equal(ledger.entries().length, 1);

  await assert.rejects(
    ledger.postFromEvent(rawEvent({ description: "Payload divergente fictício" })),
    IdempotencyConflictError,
  );
  assert.equal(ledger.entries().length, 1);
  assert.equal(ledger.balanceCents(), 12345);
});

test("saldo derivado pode ficar negativo e é formatado sem ponto flutuante", async () => {
  const ledger = new LedgerStore();
  await postPosted(ledger, rawEvent({ amountCents: 500 }));
  await postPosted(ledger, sentEventRaw({ amountCents: 1234 }));

  assert.equal(ledger.balanceCents(), -734);
  assert.equal(formatBRL(ledger.balanceCents()), "-R$ 7,34");
});
