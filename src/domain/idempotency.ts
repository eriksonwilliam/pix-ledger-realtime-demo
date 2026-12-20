import { createHash } from "node:crypto";
import type { Observability } from "./observability.ts";
import { validatePixEvent, type PixEvent } from "./pix-event.ts";

export const DEFAULT_IDEMPOTENCY_RETENTION_MS = 24 * 60 * 60 * 1000;

export const IDEMPOTENCY_CONFLICT_CODE = "IDEMPOTENCY_PAYLOAD_CONFLICT";

export class IdempotencyConflictError extends Error {
  readonly code = IDEMPOTENCY_CONFLICT_CODE;
  readonly idempotencyKey: string;
  readonly storedDigest: string;
  readonly incomingDigest: string;

  constructor(idempotencyKey: string, storedDigest: string, incomingDigest: string) {
    super(
      `Conflito de idempotência para a chave fictícia ${idempotencyKey}: payload diferente do original`,
    );
    this.name = "IdempotencyConflictError";
    this.idempotencyKey = idempotencyKey;
    this.storedDigest = storedDigest;
    this.incomingDigest = incomingDigest;
  }
}

export interface IdempotencyStoreOptions {
  readonly retentionMs?: number;
  readonly now?: () => number;
  readonly observability?: Observability;
}

export type IdempotencyHandler<T> = (event: PixEvent) => T | Promise<T>;

export type IdempotencyOutcome<T> =
  | { readonly status: "processed"; readonly result: T }
  | { readonly status: "replayed"; readonly result: T }
  | { readonly status: "in_progress" };

type IdempotencyRecord =
  | {
      readonly state: "in_progress";
      readonly digest: string;
    }
  | {
      readonly state: "completed";
      readonly digest: string;
      readonly expiresAt: number;
      readonly result: unknown;
    };

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entryValue]) => [key, canonicalize(entryValue)] as const);
    return Object.fromEntries(entries);
  }
  return value;
}

export function computePayloadDigest(payload: unknown): string {
  const serialized = JSON.stringify(canonicalize(payload));
  if (serialized === undefined) {
    throw new TypeError("Payload não serializável para digest");
  }
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

export class IdempotencyStore {
  readonly #records = new Map<string, IdempotencyRecord>();
  readonly #retentionMs: number;
  readonly #now: () => number;
  readonly #observability: Observability | undefined;

  constructor(options: IdempotencyStoreOptions = {}) {
    const retentionMs = options.retentionMs ?? DEFAULT_IDEMPOTENCY_RETENTION_MS;
    if (!Number.isSafeInteger(retentionMs) || retentionMs <= 0) {
      throw new RangeError("retentionMs deve ser um inteiro positivo");
    }
    this.#retentionMs = retentionMs;
    this.#now = options.now ?? Date.now;
    this.#observability = options.observability;
  }

  get retentionMs(): number {
    return this.#retentionMs;
  }

  async execute<T>(
    event: PixEvent,
    handler: IdempotencyHandler<T>,
  ): Promise<IdempotencyOutcome<T>> {
    const validation = validatePixEvent(event);
    if (!validation.ok) {
      throw new Error(`Evento Pix fictício inválido: ${validation.errors.join("; ")}`);
    }

    const validEvent = validation.event;
    const idempotencyKey = validEvent.idempotencyKey;
    const digest = computePayloadDigest(validEvent);
    const existing = this.#activeRecord(idempotencyKey);

    if (existing !== undefined) {
      if (existing.digest !== digest) {
        this.#observability?.recordIdempotencyOutcome(validEvent.eventId, "conflict");
        throw new IdempotencyConflictError(idempotencyKey, existing.digest, digest);
      }
      if (existing.state === "in_progress") {
        this.#observability?.recordIdempotencyOutcome(validEvent.eventId, "in_progress");
        return { status: "in_progress" };
      }
      this.#observability?.recordIdempotencyOutcome(validEvent.eventId, "replayed");
      return { status: "replayed", result: existing.result as T };
    }

    this.#records.set(idempotencyKey, { state: "in_progress", digest });

    try {
      const result = await handler(validEvent);
      this.#records.set(idempotencyKey, {
        state: "completed",
        digest,
        expiresAt: this.#now() + this.#retentionMs,
        result,
      });
      this.#observability?.recordIdempotencyOutcome(validEvent.eventId, "processed");
      return { status: "processed", result };
    } catch (error) {
      this.#records.delete(idempotencyKey);
      throw error;
    }
  }

  #activeRecord(idempotencyKey: string): IdempotencyRecord | undefined {
    const record = this.#records.get(idempotencyKey);
    if (record === undefined) {
      return undefined;
    }
    if (record.state === "completed" && this.#now() >= record.expiresAt) {
      this.#records.delete(idempotencyKey);
      return undefined;
    }
    return record;
  }
}
