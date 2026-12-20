import assert from "node:assert/strict";
import test from "node:test";
import {
  computePayloadDigest,
  DEFAULT_IDEMPOTENCY_RETENTION_MS,
  IdempotencyConflictError,
  IdempotencyStore,
} from "../src/domain/idempotency.ts";
import { validatePixEvent, type PixEvent } from "../src/domain/pix-event.ts";

function rawEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    eventId: "evt_fict_idem_0001",
    idempotencyKey: "idem_fict_chave_0001",
    type: "pix.received",
    occurredAt: "2026-12-18T12:00:00.000Z",
    endToEndId: "E_FICT_IDEM0001",
    amountCents: 12345,
    currency: "BRL",
    payer: { name: "Pessoa Fictícia", pixKey: "fict-pessoa@exemplo.invalid" },
    payee: {
      name: "Conta Demo Fictícia",
      pixKey: "fict-conta-demo@exemplo.invalid",
    },
    description: "Evento fictício de idempotência",
    ...overrides,
  };
}

function validEvent(overrides: Record<string, unknown> = {}): PixEvent {
  const result = validatePixEvent(rawEvent(overrides));
  assert.ok(result.ok, "evento fictício de teste deveria ser válido");
  return result.event;
}

function createClock(start = 1_700_000_000_000) {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function createGate(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test("reenvio idêntico retorna o resultado original sem processar duas vezes", async () => {
  const store = new IdempotencyStore();
  const event = validEvent();
  let calls = 0;
  const result = { ledgerEntryId: "lanc_fict_0001", amountCents: event.amountCents };

  const first = await store.execute(event, () => {
    calls += 1;
    return result;
  });
  const second = await store.execute(event, () => {
    calls += 1;
    return { ledgerEntryId: "lanc_fict_duplicado", amountCents: 0 };
  });

  assert.ok(first.status === "processed");
  assert.ok(second.status === "replayed");
  assert.equal(second.result, result);
  assert.deepEqual(first.result, result);
  assert.equal(calls, 1);
});

test("payload equivalente com outra ordem de chaves usa o mesmo digest e faz replay", async () => {
  const event = validEvent();
  const reorderedRaw = Object.fromEntries(
    Object.entries(
      rawEvent({
        payer: { pixKey: "fict-pessoa@exemplo.invalid", name: "Pessoa Fictícia" },
        payee: { pixKey: "fict-conta-demo@exemplo.invalid", name: "Conta Demo Fictícia" },
      }),
    ).reverse(),
  );
  const reorderedResult = validatePixEvent(reorderedRaw);
  assert.ok(reorderedResult.ok);
  const reordered = reorderedResult.event;

  assert.equal(computePayloadDigest(reordered), computePayloadDigest(event));

  const store = new IdempotencyStore();
  let calls = 0;
  const handler = () => {
    calls += 1;
    return { ledgerEntryId: "lanc_fict_0002" };
  };

  const first = await store.execute(event, handler);
  const second = await store.execute(reordered, handler);

  assert.ok(first.status === "processed");
  assert.ok(second.status === "replayed");
  assert.deepEqual(second.result, first.result);
  assert.equal(calls, 1);
});

test("mesma chave com payload diferente gera conflito explícito", async () => {
  const store = new IdempotencyStore();
  const event = validEvent();
  const changed = validEvent({ amountCents: 98765 });
  let calls = 0;

  const first = await store.execute(event, () => {
    calls += 1;
    return { ledgerEntryId: "lanc_fict_0003" };
  });
  assert.ok(first.status === "processed");

  await assert.rejects(
    store.execute(changed, () => {
      calls += 1;
      return { ledgerEntryId: "lanc_fict_conflito" };
    }),
    (error: unknown) => {
      assert.ok(error instanceof IdempotencyConflictError);
      assert.equal(error.code, "IDEMPOTENCY_PAYLOAD_CONFLICT");
      assert.equal(error.idempotencyKey, event.idempotencyKey);
      assert.equal(error.storedDigest, computePayloadDigest(event));
      assert.equal(error.incomingDigest, computePayloadDigest(changed));
      assert.notEqual(error.storedDigest, error.incomingDigest);
      return true;
    },
  );
  assert.equal(calls, 1);
});

test("duplicata em andamento não processa duas vezes nem responde sucesso antes da hora", async () => {
  const store = new IdempotencyStore();
  const event = validEvent();
  const gate = createGate();
  const original = { ledgerEntryId: "lanc_fict_0004", amountCents: event.amountCents };
  let calls = 0;
  let firstSettled = false;

  const firstPromise = store.execute(event, async () => {
    calls += 1;
    await gate.promise;
    return original;
  });
  void firstPromise.then(() => {
    firstSettled = true;
  });

  const during = await store.execute(event, () => {
    calls += 1;
    return { ledgerEntryId: "lanc_fict_duplicado" };
  });

  assert.deepEqual(during, { status: "in_progress" });
  assert.equal(calls, 1);
  assert.equal(firstSettled, false);

  gate.release();
  const first = await firstPromise;
  assert.ok(first.status === "processed");
  assert.equal(first.result, original);
  assert.equal(calls, 1);

  const replay = await store.execute(event, () => {
    calls += 1;
    return { ledgerEntryId: "lanc_fict_duplicado" };
  });
  assert.ok(replay.status === "replayed");
  assert.equal(replay.result, original);
  assert.equal(calls, 1);
});

test("conflito durante processamento em andamento não invoca o handler novamente", async () => {
  const store = new IdempotencyStore();
  const event = validEvent();
  const changed = validEvent({ description: "Descrição fictícia divergente" });
  const gate = createGate();
  let calls = 0;

  const firstPromise = store.execute(event, async () => {
    calls += 1;
    await gate.promise;
    return { ledgerEntryId: "lanc_fict_0005" };
  });

  await assert.rejects(
    store.execute(changed, () => {
      calls += 1;
      return { ledgerEntryId: "lanc_fict_conflito" };
    }),
    IdempotencyConflictError,
  );
  assert.equal(calls, 1);

  gate.release();
  const first = await firstPromise;
  assert.ok(first.status === "processed");
  assert.equal(calls, 1);
});

test("falha no handler libera a reserva para uma nova tentativa", async () => {
  const store = new IdempotencyStore();
  const event = validEvent();
  let calls = 0;

  await assert.rejects(
    store.execute(event, () => {
      calls += 1;
      throw new Error("falha fictícia simulada");
    }),
    /falha fictícia simulada/,
  );
  assert.equal(calls, 1);

  const retry = await store.execute(event, () => {
    calls += 1;
    return { ledgerEntryId: "lanc_fict_0006" };
  });
  assert.ok(retry.status === "processed");
  assert.equal(calls, 2);

  const replay = await store.execute(event, () => {
    calls += 1;
    return { ledgerEntryId: "lanc_fict_outro" };
  });
  assert.ok(replay.status === "replayed");
  assert.equal(replay.result.ledgerEntryId, "lanc_fict_0006");
  assert.equal(calls, 2);
});

test("retenção padrão é explícita e opções inválidas são rejeitadas", () => {
  assert.equal(DEFAULT_IDEMPOTENCY_RETENTION_MS, 86_400_000);
  assert.equal(new IdempotencyStore().retentionMs, DEFAULT_IDEMPOTENCY_RETENTION_MS);

  for (const retentionMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => new IdempotencyStore({ retentionMs }), RangeError);
  }
});

test("chave concluída faz replay antes da retenção e reprocessa depois de expirar", async () => {
  const clock = createClock();
  const retentionMs = 1_000;
  const store = new IdempotencyStore({ retentionMs, now: clock.now });
  const event = validEvent();
  let calls = 0;

  const first = await store.execute(event, () => {
    calls += 1;
    return { ledgerEntryId: `lanc_fict_retido_${calls}` };
  });
  assert.ok(first.status === "processed");
  assert.equal(first.result.ledgerEntryId, "lanc_fict_retido_1");

  clock.advance(retentionMs - 1);
  const beforeExpiry = await store.execute(event, () => {
    calls += 1;
    return { ledgerEntryId: "lanc_fict_nao_deveria" };
  });
  assert.ok(beforeExpiry.status === "replayed");
  assert.equal(beforeExpiry.result.ledgerEntryId, "lanc_fict_retido_1");
  assert.equal(calls, 1);

  clock.advance(1);
  const afterExpiry = await store.execute(event, () => {
    calls += 1;
    return { ledgerEntryId: "lanc_fict_retido_2" };
  });
  assert.ok(afterExpiry.status === "processed");
  assert.equal(afterExpiry.result.ledgerEntryId, "lanc_fict_retido_2");
  assert.equal(calls, 2);

  clock.advance(retentionMs);
  const changedPayload = validEvent({ amountCents: 54321 });
  const afterExpiryNewPayload = await store.execute(changedPayload, () => {
    calls += 1;
    return { ledgerEntryId: "lanc_fict_retido_3" };
  });
  assert.ok(afterExpiryNewPayload.status === "processed");
  assert.equal(calls, 3);
});

test("digest canônico é determinístico e muda quando o payload muda", () => {
  const event = validEvent();
  const digest = computePayloadDigest(event);

  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(computePayloadDigest(validEvent()), digest);
  assert.notEqual(computePayloadDigest(validEvent({ amountCents: 12346 })), digest);
  assert.notEqual(
    computePayloadDigest(validEvent({ description: "Outra descrição fictícia" })),
    digest,
  );

  const withoutDescription = rawEvent();
  delete withoutDescription.description;
  const withoutDescriptionResult = validatePixEvent(withoutDescription);
  assert.ok(withoutDescriptionResult.ok);
  assert.notEqual(computePayloadDigest(withoutDescriptionResult.event), digest);
});

test("rejeita evento sem marcadores fictícios antes de processar", async () => {
  const store = new IdempotencyStore();
  const invalidEvent = rawEvent({ eventId: "evt_0001" }) as unknown as PixEvent;
  let calls = 0;

  await assert.rejects(
    store.execute(invalidEvent, () => {
      calls += 1;
      return { ledgerEntryId: "lanc_fict_invalido" };
    }),
    /Evento Pix fictício inválido/,
  );
  assert.equal(calls, 0);
});
