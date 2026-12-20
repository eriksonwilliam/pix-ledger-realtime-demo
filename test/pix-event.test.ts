import assert from "node:assert/strict";
import test from "node:test";
import { FICTITIOUS_MARKERS, validatePixEvent } from "../src/domain/pix-event.ts";

function validEvent(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    eventId: "evt_fict_teste",
    idempotencyKey: "idem_fict_teste",
    type: "pix.received",
    occurredAt: "2026-12-18T12:00:00.000Z",
    endToEndId: "E_FICT_TESTE",
    amountCents: 12345,
    currency: "BRL",
    payer: { name: "Pessoa Fictícia", pixKey: "fict-pessoa@exemplo.invalid" },
    payee: {
      name: "Conta Demo Fictícia",
      pixKey: FICTITIOUS_MARKERS.demoReferencePixKey,
    },
    description: "Evento de teste fictício",
  };
}

function expectInvalid(event: unknown): readonly string[] {
  const result = validatePixEvent(event);
  assert.ok(!result.ok, "evento deveria ser inválido");
  return result.errors;
}

test("aceita evento Pix fictício válido", () => {
  const result = validatePixEvent(validEvent());
  assert.ok(result.ok);
  assert.equal(result.event.eventId, "evt_fict_teste");
  assert.equal(result.event.type, "pix.received");
  assert.equal(result.event.amountCents, 12345);
});

test("rejeita identificadores sem marcação de dado fictício", () => {
  const cases: Record<string, unknown>[] = [
    { ...validEvent(), eventId: "evt_0001" },
    { ...validEvent(), idempotencyKey: "idem_0001" },
    { ...validEvent(), endToEndId: "E0000000020261218120000000000001" },
    {
      ...validEvent(),
      payer: { name: "Pessoa Fictícia", pixKey: "pessoa@banco.com" },
    },
  ];

  for (const event of cases) {
    assert.ok(expectInvalid(event).length > 0);
  }
});

test("rejeita valores, tipos e formatos inválidos", () => {
  const cases: unknown[] = [
    { ...validEvent(), amountCents: 0 },
    { ...validEvent(), amountCents: 12.34 },
    { ...validEvent(), amountCents: "12345" },
    { ...validEvent(), currency: "USD" },
    { ...validEvent(), type: "pix.refunded" },
    { ...validEvent(), occurredAt: "2026-12-18 12:00:00" },
    { ...validEvent(), schemaVersion: 2 },
    { ...validEvent(), description: "x".repeat(141) },
    null,
    undefined,
    "evento",
    123,
    [],
  ];

  for (const event of cases) {
    expectInvalid(event);
  }
});

test("rejeita campos ausentes e propriedades desconhecidas", () => {
  const missingIdempotencyKey = validEvent();
  delete missingIdempotencyKey.idempotencyKey;
  expectInvalid(missingIdempotencyKey);

  expectInvalid({ ...validEvent(), campoExtra: true });

  expectInvalid({
    ...validEvent(),
    payee: {
      name: "Conta Demo Fictícia",
      pixKey: FICTITIOUS_MARKERS.demoReferencePixKey,
      extra: 1,
    },
  });
});
