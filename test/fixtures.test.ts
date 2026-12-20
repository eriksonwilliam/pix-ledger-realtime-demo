import assert from "node:assert/strict";
import test from "node:test";
import { FICTITIOUS_MARKERS } from "../src/domain/pix-event.ts";
import { loadPixEventsFixture, parsePixEventsNdjson } from "../src/fixtures.ts";

const validLine = JSON.stringify({
  schemaVersion: 1,
  eventId: "evt_fict_linha",
  idempotencyKey: "idem_fict_linha",
  type: "pix.sent",
  occurredAt: "2026-12-18T12:00:00.000Z",
  endToEndId: "E_FICT_LINHA",
  amountCents: 100,
  currency: "BRL",
  payer: {
    name: "Conta Demo Fictícia",
    pixKey: FICTITIOUS_MARKERS.demoReferencePixKey,
  },
  payee: { name: "Pessoa Fictícia", pixKey: "fict-pessoa@exemplo.invalid" },
});

test("amostra NDJSON é válida e usa apenas dados fictícios", () => {
  const events = loadPixEventsFixture();
  assert.ok(events.length >= 2);

  const eventIds = new Set<string>();
  const idempotencyKeys = new Set<string>();
  const endToEndIds = new Set<string>();

  for (const event of events) {
    assert.ok(event.eventId.startsWith(FICTITIOUS_MARKERS.eventId));
    assert.ok(event.idempotencyKey.startsWith(FICTITIOUS_MARKERS.idempotencyKey));
    assert.ok(event.endToEndId.startsWith(FICTITIOUS_MARKERS.endToEndId));
    assert.ok(event.payer.pixKey.endsWith(FICTITIOUS_MARKERS.pixKeyDomain));
    assert.ok(event.payee.pixKey.endsWith(FICTITIOUS_MARKERS.pixKeyDomain));

    assert.ok(!eventIds.has(event.eventId), `eventId repetido: ${event.eventId}`);
    assert.ok(
      !idempotencyKeys.has(event.idempotencyKey),
      `idempotencyKey repetida: ${event.idempotencyKey}`,
    );
    assert.ok(!endToEndIds.has(event.endToEndId), `endToEndId repetido: ${event.endToEndId}`);

    eventIds.add(event.eventId);
    idempotencyKeys.add(event.idempotencyKey);
    endToEndIds.add(event.endToEndId);

    if (event.type === "pix.received") {
      assert.equal(event.payee.pixKey, FICTITIOUS_MARKERS.demoReferencePixKey);
    } else {
      assert.equal(event.payer.pixKey, FICTITIOUS_MARKERS.demoReferencePixKey);
    }
  }

  assert.ok(events.some((event) => event.type === "pix.received"));
  assert.ok(events.some((event) => event.type === "pix.sent"));
});

test("leitura NDJSON ignora linhas vazias e aponta a linha inválida", () => {
  const events = parsePixEventsNdjson(`\n${validLine}\n\n`, "teste");
  assert.equal(events.length, 1);

  assert.throws(
    () => parsePixEventsNdjson(`${validLine}\n{quebrado}`, "teste"),
    /teste:2: JSON inválido/,
  );

  const invalidLine = validLine.replace("evt_fict_linha", "evt_linha");
  assert.throws(
    () => parsePixEventsNdjson(`${validLine}\n${invalidLine}`, "teste"),
    /teste:2: evento inválido/,
  );
});
