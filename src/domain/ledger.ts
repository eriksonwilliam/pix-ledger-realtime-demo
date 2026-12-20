import {
  computePayloadDigest,
  IdempotencyConflictError,
  IdempotencyStore,
  type IdempotencyOutcome,
  type IdempotencyStoreOptions,
} from "./idempotency.ts";
import { assertPositiveCents } from "./money.ts";
import type { Observability } from "./observability.ts";
import {
  FICTITIOUS_MARKERS,
  validatePixEvent,
  type PixEvent,
} from "./pix-event.ts";

export const LEDGER_ERROR_CODES = {
  invalidEvent: "LEDGER_INVALID_EVENT",
  accountMismatch: "LEDGER_ACCOUNT_MISMATCH",
  entryNotFound: "LEDGER_ENTRY_NOT_FOUND",
  alreadyReversed: "LEDGER_ALREADY_REVERSED",
  cannotReverseCompensation: "LEDGER_CANNOT_REVERSE_COMPENSATION",
  invalidReversalReason: "LEDGER_INVALID_REVERSAL_REASON",
} as const;

export type LedgerErrorCode =
  (typeof LEDGER_ERROR_CODES)[keyof typeof LEDGER_ERROR_CODES];

export class LedgerError extends Error {
  readonly code: LedgerErrorCode;

  constructor(code: LedgerErrorCode, message: string) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
  }
}

export type LedgerEntryKind = "credit" | "debit";

export interface LedgerEntry {
  readonly entryId: string;
  readonly sequence: number;
  readonly kind: LedgerEntryKind;
  readonly amountCents: number;
  readonly currency: "BRL";
  readonly accountPixKey: string;
  readonly occurredAt: string;
  readonly postedAt: string;
  readonly sourceEventId?: string;
  readonly sourceIdempotencyKey?: string;
  readonly endToEndId?: string;
  readonly description?: string;
  readonly reversesEntryId?: string;
  readonly reason?: string;
}

export type LedgerPostOutcome =
  | { readonly status: "posted"; readonly entry: LedgerEntry }
  | { readonly status: "replayed"; readonly entry: LedgerEntry }
  | { readonly status: "in_progress" };

export interface LedgerReversalRequest {
  readonly originalEntryId: string;
  readonly reason: string;
}

export type LedgerStoreOptions = IdempotencyStoreOptions;

interface IdempotencyIndexEntry {
  readonly digest: string;
  readonly entry: LedgerEntry;
}

function entryIdForSequence(sequence: number): string {
  return `lanc_fict_${String(sequence).padStart(4, "0")}`;
}

function referenceAccountFor(event: PixEvent): string {
  return event.type === "pix.received" ? event.payee.pixKey : event.payer.pixKey;
}

export class LedgerStore {
  readonly #entries: LedgerEntry[] = [];
  readonly #entriesById = new Map<string, LedgerEntry>();
  readonly #reversalsByOriginalId = new Map<string, LedgerEntry>();
  readonly #byIdempotencyKey = new Map<string, IdempotencyIndexEntry>();
  readonly #idempotency: IdempotencyStore;
  readonly #now: () => number;
  readonly #observability: Observability | undefined;

  constructor(options: LedgerStoreOptions = {}) {
    this.#idempotency = new IdempotencyStore(options);
    this.#now = options.now ?? Date.now;
    this.#observability = options.observability;
  }

  async postFromEvent(input: unknown): Promise<LedgerPostOutcome> {
    const validation = validatePixEvent(input);
    if (!validation.ok) {
      throw new LedgerError(
        LEDGER_ERROR_CODES.invalidEvent,
        `Evento Pix fictício inválido: ${validation.errors.join("; ")}`,
      );
    }

    const event = validation.event;
    const accountPixKey = referenceAccountFor(event);
    if (accountPixKey !== FICTITIOUS_MARKERS.demoReferencePixKey) {
      throw new LedgerError(
        LEDGER_ERROR_CODES.accountMismatch,
        `Evento fictício não pertence à conta de referência da demo: ${accountPixKey}`,
      );
    }

    const digest = computePayloadDigest(event);
    const existing = this.#byIdempotencyKey.get(event.idempotencyKey);
    if (existing !== undefined) {
      if (existing.digest !== digest) {
        this.#observability?.recordLedgerConflict(event.eventId);
        throw new IdempotencyConflictError(
          event.idempotencyKey,
          existing.digest,
          digest,
        );
      }
      this.#observability?.recordLedgerDuplicate(event.eventId, existing.entry.entryId);
      return { status: "replayed", entry: existing.entry };
    }

    let outcome: IdempotencyOutcome<LedgerEntry>;
    try {
      outcome = await this.#idempotency.execute(event, () =>
        this.#appendEventEntry(event),
      );
    } catch (error) {
      if (error instanceof IdempotencyConflictError) {
        this.#observability?.recordLedgerConflict(event.eventId);
      }
      throw error;
    }

    if (outcome.status === "in_progress") {
      this.#observability?.recordLedgerInProgress(event.eventId);
      return { status: "in_progress" };
    }

    this.#byIdempotencyKey.set(event.idempotencyKey, {
      digest,
      entry: outcome.result,
    });

    if (outcome.status === "processed") {
      this.#observability?.recordLedgerPost(event.eventId, outcome.result.entryId);
      return { status: "posted", entry: outcome.result };
    }

    this.#observability?.recordLedgerDuplicate(event.eventId, outcome.result.entryId);
    return { status: "replayed", entry: outcome.result };
  }

  postReversal(request: LedgerReversalRequest): LedgerEntry {
    const original = this.#entriesById.get(request.originalEntryId);
    if (original === undefined) {
      throw new LedgerError(
        LEDGER_ERROR_CODES.entryNotFound,
        `Lançamento fictício não encontrado: ${request.originalEntryId}`,
      );
    }
    if (original.reversesEntryId !== undefined) {
      throw new LedgerError(
        LEDGER_ERROR_CODES.cannotReverseCompensation,
        `Lançamento compensatório não pode ser compensado novamente: ${request.originalEntryId}`,
      );
    }
    if (this.#reversalsByOriginalId.has(request.originalEntryId)) {
      throw new LedgerError(
        LEDGER_ERROR_CODES.alreadyReversed,
        `Lançamento fictício já compensado: ${request.originalEntryId}`,
      );
    }

    const reason = request.reason.trim();
    if (reason.length === 0 || reason.length > 140) {
      throw new LedgerError(
        LEDGER_ERROR_CODES.invalidReversalReason,
        "Motivo da compensação fictícia deve ter de 1 a 140 caracteres",
      );
    }

    const postedAtMs = this.#now();
    const occurredAtMs = Math.max(postedAtMs, Date.parse(original.occurredAt));
    const postedAt = new Date(postedAtMs).toISOString();
    const occurredAt = new Date(occurredAtMs).toISOString();
    const sequence = this.#entries.length + 1;

    const reversal: LedgerEntry = Object.freeze({
      entryId: entryIdForSequence(sequence),
      sequence,
      kind: original.kind === "credit" ? "debit" : "credit",
      amountCents: original.amountCents,
      currency: original.currency,
      accountPixKey: original.accountPixKey,
      occurredAt,
      postedAt,
      reversesEntryId: original.entryId,
      reason,
    });

    this.#entries.push(reversal);
    this.#entriesById.set(reversal.entryId, reversal);
    this.#reversalsByOriginalId.set(original.entryId, reversal);
    this.#observability?.recordLedgerReversal({
      correlationSeed: original.sourceEventId ?? original.entryId,
      ...(original.sourceEventId !== undefined
        ? { eventId: original.sourceEventId }
        : {}),
      originalEntryId: original.entryId,
      reversalEntryId: reversal.entryId,
    });

    return reversal;
  }

  entries(): readonly LedgerEntry[] {
    return Object.freeze([...this.#entries]);
  }

  statement(): readonly LedgerEntry[] {
    const ordered = [...this.#entries].sort((left, right) => {
      const byOccurredAt =
        Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
      return byOccurredAt !== 0 ? byOccurredAt : left.sequence - right.sequence;
    });
    return Object.freeze(ordered);
  }

  getEntry(entryId: string): LedgerEntry | undefined {
    return this.#entriesById.get(entryId);
  }

  reversalOf(originalEntryId: string): LedgerEntry | undefined {
    return this.#reversalsByOriginalId.get(originalEntryId);
  }

  balanceCents(): number {
    let total = 0;
    for (const entry of this.#entries) {
      total += entry.kind === "credit" ? entry.amountCents : -entry.amountCents;
    }
    return total;
  }

  #appendEventEntry(event: PixEvent): LedgerEntry {
    assertPositiveCents(event.amountCents, "amountCents");
    const sequence = this.#entries.length + 1;
    const occurredAt = new Date(Date.parse(event.occurredAt)).toISOString();
    const postedAt = new Date(this.#now()).toISOString();

    const entry: LedgerEntry = Object.freeze({
      entryId: entryIdForSequence(sequence),
      sequence,
      kind: event.type === "pix.received" ? "credit" : "debit",
      amountCents: event.amountCents,
      currency: event.currency,
      accountPixKey: FICTITIOUS_MARKERS.demoReferencePixKey,
      occurredAt,
      postedAt,
      sourceEventId: event.eventId,
      sourceIdempotencyKey: event.idempotencyKey,
      endToEndId: event.endToEndId,
      ...(event.description !== undefined
        ? { description: event.description }
        : {}),
    });

    this.#entries.push(entry);
    this.#entriesById.set(entry.entryId, entry);
    return entry;
  }
}
