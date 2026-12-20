import { readFileSync } from "node:fs";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

export const PIX_EVENT_TYPES = ["pix.received", "pix.sent"] as const;
export type PixEventType = (typeof PIX_EVENT_TYPES)[number];

export const FICTITIOUS_MARKERS = {
  eventId: "evt_fict_",
  idempotencyKey: "idem_fict_",
  endToEndId: "E_FICT_",
  pixKeyDomain: "@exemplo.invalid",
  demoReferencePixKey: "fict-conta-demo@exemplo.invalid",
} as const;

export interface PixParticipant {
  readonly name: string;
  readonly pixKey: string;
}

export interface PixEvent {
  readonly schemaVersion: 1;
  readonly eventId: string;
  readonly idempotencyKey: string;
  readonly type: PixEventType;
  readonly occurredAt: string;
  readonly endToEndId: string;
  readonly amountCents: number;
  readonly currency: "BRL";
  readonly payer: PixParticipant;
  readonly payee: PixParticipant;
  readonly description?: string;
}

export type PixEventValidation =
  | { readonly ok: true; readonly event: PixEvent }
  | { readonly ok: false; readonly errors: readonly string[] };

const schemaUrl = new URL("../../contracts/pix-event.schema.json", import.meta.url);
const schema: object = JSON.parse(readFileSync(schemaUrl, "utf8"));

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validate: ValidateFunction<PixEvent> = ajv.compile<PixEvent>(schema);

export function validatePixEvent(input: unknown): PixEventValidation {
  if (validate(input)) {
    return { ok: true, event: input };
  }

  const errors = (validate.errors ?? []).map((error) => {
    const path = error.instancePath === "" ? "/" : error.instancePath;
    return `${path}: ${error.message ?? "erro de validação"}`;
  });

  return { ok: false, errors };
}
