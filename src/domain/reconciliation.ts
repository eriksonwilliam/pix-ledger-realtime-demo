import { computePayloadDigest } from "./idempotency.ts";
import type { LedgerEntry } from "./ledger.ts";
import { formatBRL } from "./money.ts";
import {
  DEFAULT_PENDING_DELAY_THRESHOLD_MS,
  type Observability,
} from "./observability.ts";
import { validatePixEvent, type PixEvent } from "./pix-event.ts";

export const RECONCILIATION_CLASSIFICATIONS = [
  "reconciled",
  "pending",
  "amount_mismatch",
  "account_mismatch",
  "duplicate",
  "missing",
] as const;

export type ReconciliationClassification =
  (typeof RECONCILIATION_CLASSIFICATIONS)[number];

export const CLASSIFICATION_LABELS: Readonly<
  Record<ReconciliationClassification, string>
> = Object.freeze({
  reconciled: "conciliado",
  pending: "pendente",
  amount_mismatch: "divergente por valor",
  account_mismatch: "divergente por conta",
  duplicate: "duplicado",
  missing: "ausente",
});

export const DIVERGENCE_KINDS = [
  "amount_mismatch",
  "account_mismatch",
  "duplicate",
  "missing",
] as const;

export type DivergenceKind = (typeof DIVERGENCE_KINDS)[number];

export const DIVERGENCE_ID_PREFIX = "div_fict_";

export const RECONCILIATION_ERROR_CODES = {
  invalidEvent: "RECONCILIATION_INVALID_EVENT",
  divergenceNotFound: "RECONCILIATION_DIVERGENCE_NOT_FOUND",
  alreadyResolved: "RECONCILIATION_ALREADY_RESOLVED",
  invalidResolutionNote: "RECONCILIATION_INVALID_RESOLUTION_NOTE",
} as const;

export type ReconciliationErrorCode =
  (typeof RECONCILIATION_ERROR_CODES)[keyof typeof RECONCILIATION_ERROR_CODES];

export class ReconciliationError extends Error {
  readonly code: ReconciliationErrorCode;

  constructor(code: ReconciliationErrorCode, message: string) {
    super(message);
    this.name = "ReconciliationError";
    this.code = code;
  }
}

export interface LedgerView {
  entries(): readonly LedgerEntry[];
}

export type DivergenceStatus = "open" | "resolved";

export interface DivergenceResolution {
  readonly note: string;
  readonly resolvedAt: string;
}

export interface Divergence {
  readonly divergenceId: string;
  readonly kind: DivergenceKind;
  readonly status: DivergenceStatus;
  readonly reason: string;
  readonly nextManualStep: string;
  readonly eventId?: string;
  readonly entryId?: string;
  readonly relatedEntryId?: string;
  readonly expectedAmountCents?: number;
  readonly actualAmountCents?: number;
  readonly expectedAccountPixKey?: string;
  readonly actualAccountPixKey?: string;
  readonly detectedAt: string;
  readonly resolution?: DivergenceResolution;
}

export interface EventReconciliation {
  readonly eventId: string;
  readonly endToEndId: string;
  readonly classification: ReconciliationClassification;
  readonly entryId?: string;
  readonly divergenceIds: readonly string[];
  readonly reason: string;
  readonly nextManualStep?: string;
}

export type IngestOutcome =
  | { readonly status: "accepted"; readonly result: EventReconciliation }
  | { readonly status: "duplicate"; readonly result: EventReconciliation }
  | { readonly status: "conflict"; readonly result: EventReconciliation };

export type ReconciliationAuditAction =
  | "divergence_detected"
  | "divergence_resolved";

export interface ReconciliationAuditRecord {
  readonly sequence: number;
  readonly action: ReconciliationAuditAction;
  readonly divergenceId: string;
  readonly kind: DivergenceKind;
  readonly at: string;
  readonly note: string;
}

export interface ReconciliationSummary {
  readonly reconciledEvents: number;
  readonly pendingEvents: number;
  readonly amountMismatchEvents: number;
  readonly accountMismatchEvents: number;
  readonly duplicateEvents: number;
  readonly missingEntries: number;
  readonly openDivergences: number;
  readonly resolvedDivergences: number;
}

export interface ReconciliationStoreOptions {
  readonly now?: () => number;
  readonly observability?: Observability;
  readonly pendingDelayThresholdMs?: number;
}

interface ExpectedEventRecord {
  readonly event: PixEvent;
  readonly digest: string;
  readonly ingestedAt: string;
  readonly result: EventReconciliation;
}

interface DivergenceInput {
  readonly key: string;
  readonly kind: DivergenceKind;
  readonly reason: string;
  readonly nextManualStep: string;
  readonly eventId?: string;
  readonly entryId?: string;
  readonly relatedEntryId?: string;
  readonly expectedAmountCents?: number;
  readonly actualAmountCents?: number;
  readonly expectedAccountPixKey?: string;
  readonly actualAccountPixKey?: string;
}

function expectedKindFor(event: PixEvent): LedgerEntry["kind"] {
  return event.type === "pix.received" ? "credit" : "debit";
}

function expectedAccountFor(event: PixEvent): string {
  return event.type === "pix.received" ? event.payee.pixKey : event.payer.pixKey;
}

function matchesExpected(entry: LedgerEntry, event: PixEvent): boolean {
  return (
    entry.sourceEventId === event.eventId ||
    entry.endToEndId === event.endToEndId ||
    entry.sourceIdempotencyKey === event.idempotencyKey
  );
}

export class ReconciliationStore {
  readonly #ledger: LedgerView;
  readonly #now: () => number;
  readonly #eventsById = new Map<string, ExpectedEventRecord>();
  readonly #eventOrder: string[] = [];
  readonly #divergencesById = new Map<string, Divergence>();
  readonly #divergenceIdByKey = new Map<string, string>();
  readonly #divergenceOrder: string[] = [];
  readonly #audit: ReconciliationAuditRecord[] = [];
  readonly #observability: Observability | undefined;
  readonly #pendingDelayThresholdMs: number;
  #nextDivergenceSequence = 1;

  constructor(ledger: LedgerView, options: ReconciliationStoreOptions = {}) {
    const pendingDelayThresholdMs =
      options.pendingDelayThresholdMs ?? DEFAULT_PENDING_DELAY_THRESHOLD_MS;
    if (!Number.isSafeInteger(pendingDelayThresholdMs) || pendingDelayThresholdMs <= 0) {
      throw new RangeError("pendingDelayThresholdMs deve ser um inteiro positivo");
    }
    this.#ledger = ledger;
    this.#now = options.now ?? Date.now;
    this.#observability = options.observability;
    this.#pendingDelayThresholdMs = pendingDelayThresholdMs;
  }

  ingestExpectedEvent(input: unknown): IngestOutcome {
    const validation = validatePixEvent(input);
    if (!validation.ok) {
      throw new ReconciliationError(
        RECONCILIATION_ERROR_CODES.invalidEvent,
        `Evento Pix fictício inválido: ${validation.errors.join("; ")}`,
      );
    }

    const event = validation.event;
    const digest = computePayloadDigest(event);
    const existing = this.#eventsById.get(event.eventId);

    if (existing !== undefined) {
      if (existing.digest === digest) {
        this.#observability?.recordReconciliationDuplicate(event.eventId);
        return {
          status: "duplicate",
          result: Object.freeze({
            eventId: event.eventId,
            endToEndId: event.endToEndId,
            classification: "duplicate",
            divergenceIds: Object.freeze([]),
            reason: `Reenvio idêntico do evento fictício ${event.eventId} ignorado: já registrado, sem novo lançamento nem nova divergência.`,
            nextManualStep: "Nenhuma ação manual necessária para o reenvio idêntico.",
          }),
        };
      }

      const divergence = this.#ensureDivergence({
        key: `conflict:${event.eventId}`,
        kind: "duplicate",
        reason: `Conflito de reenvio para o evento fictício ${event.eventId}: mesmo eventId com payload divergente do original; nenhum novo lançamento foi criado.`,
        nextManualStep:
          "Investigar a origem do payload divergente e manter o processamento original; registrar a decisão manualmente se necessário.",
        eventId: event.eventId,
      });
      this.#observability?.recordReconciliationConflict(
        event.eventId,
        divergence.divergenceId,
      );

      return {
        status: "conflict",
        result: Object.freeze({
          eventId: event.eventId,
          endToEndId: event.endToEndId,
          classification: "duplicate",
          divergenceIds: Object.freeze([divergence.divergenceId]),
          reason: divergence.reason,
          nextManualStep: divergence.nextManualStep,
        }),
      };
    }

    const record: ExpectedEventRecord = Object.freeze({
      event,
      digest,
      ingestedAt: this.#isoNow(),
      result: this.#pendingResult(event),
    });
    this.#eventsById.set(event.eventId, record);
    this.#eventOrder.push(event.eventId);

    this.#reconcileAll();

    const result = this.#resultFor(event.eventId);
    this.#observability?.recordReconciliationAccepted(
      event.eventId,
      result.classification,
      result.entryId,
    );
    return { status: "accepted", result };
  }

  reconcile(): readonly EventReconciliation[] {
    this.#reconcileAll();
    return this.classifications();
  }

  classifications(): readonly EventReconciliation[] {
    const results = this.#eventOrder.map((eventId) => this.#resultFor(eventId));
    return Object.freeze(results);
  }

  divergences(): readonly Divergence[] {
    const divergences: Divergence[] = [];
    for (const divergenceId of this.#divergenceOrder) {
      const divergence = this.#divergencesById.get(divergenceId);
      if (divergence !== undefined) {
        divergences.push(divergence);
      }
    }
    return Object.freeze(divergences);
  }

  getDivergence(divergenceId: string): Divergence | undefined {
    return this.#divergencesById.get(divergenceId);
  }

  resolveDivergence(divergenceId: string, note: string): Divergence {
    const existing = this.#divergencesById.get(divergenceId);
    if (existing === undefined) {
      throw new ReconciliationError(
        RECONCILIATION_ERROR_CODES.divergenceNotFound,
        `Divergência fictícia não encontrada: ${divergenceId}`,
      );
    }
    if (existing.status === "resolved") {
      throw new ReconciliationError(
        RECONCILIATION_ERROR_CODES.alreadyResolved,
        `Divergência fictícia já resolvida: ${divergenceId}`,
      );
    }

    const trimmedNote = note.trim();
    if (trimmedNote.length === 0 || trimmedNote.length > 140) {
      throw new ReconciliationError(
        RECONCILIATION_ERROR_CODES.invalidResolutionNote,
        "Nota de resolução fictícia deve ter de 1 a 140 caracteres",
      );
    }

    const resolvedAt = this.#isoNow();
    const resolved: Divergence = Object.freeze({
      ...existing,
      status: "resolved",
      resolution: Object.freeze({ note: trimmedNote, resolvedAt }),
    });

    this.#divergencesById.set(divergenceId, resolved);
    this.#appendAudit("divergence_resolved", resolved, trimmedNote, resolvedAt);
    this.#observability?.recordDivergenceResolved({
      divergenceId: resolved.divergenceId,
      kind: resolved.kind,
      ...(resolved.eventId !== undefined ? { eventId: resolved.eventId } : {}),
      ...(resolved.entryId !== undefined ? { entryId: resolved.entryId } : {}),
    });
    return resolved;
  }

  auditTrail(): readonly ReconciliationAuditRecord[] {
    return Object.freeze([...this.#audit]);
  }

  summary(): ReconciliationSummary {
    let reconciledEvents = 0;
    let pendingEvents = 0;
    let amountMismatchEvents = 0;
    let accountMismatchEvents = 0;
    let duplicateEvents = 0;

    for (const eventId of this.#eventOrder) {
      switch (this.#resultFor(eventId).classification) {
        case "reconciled":
          reconciledEvents += 1;
          break;
        case "pending":
          pendingEvents += 1;
          break;
        case "amount_mismatch":
          amountMismatchEvents += 1;
          break;
        case "account_mismatch":
          accountMismatchEvents += 1;
          break;
        case "duplicate":
          duplicateEvents += 1;
          break;
        case "missing":
          break;
      }
    }

    let missingEntries = 0;
    let openDivergences = 0;
    let resolvedDivergences = 0;

    for (const divergenceId of this.#divergenceOrder) {
      const divergence = this.#divergencesById.get(divergenceId);
      if (divergence === undefined) continue;
      if (divergence.kind === "missing") {
        missingEntries += 1;
      }
      if (divergence.status === "open") {
        openDivergences += 1;
      } else {
        resolvedDivergences += 1;
      }
    }

    return Object.freeze({
      reconciledEvents,
      pendingEvents,
      amountMismatchEvents,
      accountMismatchEvents,
      duplicateEvents,
      missingEntries,
      openDivergences,
      resolvedDivergences,
    });
  }

  #reconcileAll(): void {
    const ledgerEntries = this.#ledger
      .entries()
      .filter((entry) => entry.sourceEventId !== undefined)
      .slice()
      .sort((left, right) => left.sequence - right.sequence);
    const claimedEntryIds = new Set<string>();

    for (const eventId of this.#eventOrder) {
      const record = this.#eventsById.get(eventId);
      if (record === undefined) continue;

      const event = record.event;
      const matches = ledgerEntries.filter(
        (entry) => !claimedEntryIds.has(entry.entryId) && matchesExpected(entry, event),
      );
      const primary = matches[0];
      if (primary === undefined) {
        this.#storeResult(record, this.#pendingResult(event));
        this.#observePendingDelay(record);
        continue;
      }

      const extras = matches.slice(1);
      claimedEntryIds.add(primary.entryId);
      for (const extra of extras) {
        claimedEntryIds.add(extra.entryId);
      }

      const expectedAccount = expectedAccountFor(event);
      const expectedCents = event.amountCents;
      const expectedKind = expectedKindFor(event);
      const divergenceIds: string[] = [];
      let primaryClassification: ReconciliationClassification = "reconciled";
      let primaryDivergence: Divergence | undefined;

      if (primary.accountPixKey !== expectedAccount) {
        primaryClassification = "account_mismatch";
        primaryDivergence = this.#ensureDivergence({
          key: `mismatch:${event.eventId}:${primary.entryId}`,
          kind: "account_mismatch",
          reason: `Conta divergente no lançamento ${primary.entryId} para o evento ${event.eventId}: esperada ${expectedAccount} (evento) x registrada ${primary.accountPixKey} (ledger).`,
          nextManualStep:
            "Conferir a conta fictícia de referência e registrar a decisão manual antes de qualquer correção compensatória.",
          eventId: event.eventId,
          entryId: primary.entryId,
          expectedAccountPixKey: expectedAccount,
          actualAccountPixKey: primary.accountPixKey,
        });
      } else if (primary.amountCents !== expectedCents || primary.kind !== expectedKind) {
        primaryClassification = "amount_mismatch";
        const amountDetail =
          primary.amountCents !== expectedCents
            ? `valor esperado ${formatBRL(expectedCents)} (evento) x registrado ${formatBRL(primary.amountCents)} (ledger)`
            : "valores iguais, mas natureza divergente";
        const natureDetail =
          primary.kind !== expectedKind
            ? `; natureza registrada ${primary.kind} x esperada ${expectedKind}`
            : "";
        primaryDivergence = this.#ensureDivergence({
          key: `mismatch:${event.eventId}:${primary.entryId}`,
          kind: "amount_mismatch",
          reason: `Valor divergente no lançamento ${primary.entryId} para o evento ${event.eventId}: ${amountDetail}${natureDetail}.`,
          nextManualStep:
            "Revisar o evento e o lançamento fictícios; se necessário, tratar manualmente por lançamento compensatório no ledger.",
          eventId: event.eventId,
          entryId: primary.entryId,
          expectedAmountCents: expectedCents,
          actualAmountCents: primary.amountCents,
        });
      }

      if (primaryDivergence !== undefined) {
        divergenceIds.push(primaryDivergence.divergenceId);
      }

      const duplicateDivergences: Divergence[] = [];
      for (const extra of extras) {
        const duplicate = this.#ensureDivergence({
          key: `duplicate-entry:${extra.entryId}`,
          kind: "duplicate",
          reason: `Lançamento duplicado ${extra.entryId} para o evento ${event.eventId}: a identidade já foi conciliada no lançamento ${primary.entryId}.`,
          nextManualStep:
            "Conferir o lançamento excedente e, se confirmado, tratar manualmente por compensação, sem editar nem apagar lançamentos.",
          eventId: event.eventId,
          entryId: extra.entryId,
          relatedEntryId: primary.entryId,
        });
        duplicateDivergences.push(duplicate);
        divergenceIds.push(duplicate.divergenceId);
      }

      const firstDuplicate = duplicateDivergences[0];
      let classification: ReconciliationClassification;
      let reason: string;
      let nextManualStep: string | undefined;

      if (firstDuplicate !== undefined) {
        classification = "duplicate";
        reason = firstDuplicate.reason;
        nextManualStep = firstDuplicate.nextManualStep;
      } else if (primaryDivergence !== undefined) {
        classification = primaryClassification;
        reason = primaryDivergence.reason;
        nextManualStep = primaryDivergence.nextManualStep;
      } else {
        classification = "reconciled";
        reason = `Evento fictício ${event.eventId} conciliado com o lançamento ${primary.entryId}: valor, conta e natureza conferem.`;
      }

      this.#storeResult(
        record,
        Object.freeze({
          eventId: event.eventId,
          endToEndId: event.endToEndId,
          classification,
          entryId: primary.entryId,
          divergenceIds: Object.freeze(divergenceIds),
          reason,
          ...(nextManualStep !== undefined ? { nextManualStep } : {}),
        }),
      );
    }

    for (const entry of ledgerEntries) {
      if (claimedEntryIds.has(entry.entryId)) continue;

      this.#ensureDivergence({
        key: `missing:${entry.entryId}`,
        kind: "missing",
        reason: `Lançamento ${entry.entryId} sem evento esperado correspondente (evento de origem ${entry.sourceEventId ?? "ausente"}).`,
        nextManualStep:
          "Localizar o evento fictício de origem ou encaminhar o lançamento para revisão manual, sem alterar o ledger.",
        ...(entry.sourceEventId !== undefined ? { eventId: entry.sourceEventId } : {}),
        entryId: entry.entryId,
        actualAmountCents: entry.amountCents,
      });
    }
  }

  #pendingResult(event: PixEvent): EventReconciliation {
    return Object.freeze({
      eventId: event.eventId,
      endToEndId: event.endToEndId,
      classification: "pending",
      divergenceIds: Object.freeze([]),
      reason: `Evento fictício ${event.eventId} pendente: ainda não há lançamento correspondente no ledger.`,
      nextManualStep:
        "Registrar o lançamento correspondente no ledger ou verificar o processamento; a conciliação reavalia em tempo real.",
    });
  }

  #ensureDivergence(input: DivergenceInput): Divergence {
    const existingId = this.#divergenceIdByKey.get(input.key);
    if (existingId !== undefined) {
      const existing = this.#divergencesById.get(existingId);
      if (existing !== undefined) {
        return existing;
      }
    }

    const sequence = this.#nextDivergenceSequence;
    this.#nextDivergenceSequence += 1;
    const divergenceId = `${DIVERGENCE_ID_PREFIX}${String(sequence).padStart(4, "0")}`;
    const detectedAt = this.#isoNow();

    const divergence: Divergence = Object.freeze({
      divergenceId,
      kind: input.kind,
      status: "open",
      reason: input.reason,
      nextManualStep: input.nextManualStep,
      detectedAt,
      ...(input.eventId !== undefined ? { eventId: input.eventId } : {}),
      ...(input.entryId !== undefined ? { entryId: input.entryId } : {}),
      ...(input.relatedEntryId !== undefined
        ? { relatedEntryId: input.relatedEntryId }
        : {}),
      ...(input.expectedAmountCents !== undefined
        ? { expectedAmountCents: input.expectedAmountCents }
        : {}),
      ...(input.actualAmountCents !== undefined
        ? { actualAmountCents: input.actualAmountCents }
        : {}),
      ...(input.expectedAccountPixKey !== undefined
        ? { expectedAccountPixKey: input.expectedAccountPixKey }
        : {}),
      ...(input.actualAccountPixKey !== undefined
        ? { actualAccountPixKey: input.actualAccountPixKey }
        : {}),
    });

    this.#divergencesById.set(divergenceId, divergence);
    this.#divergenceIdByKey.set(input.key, divergenceId);
    this.#divergenceOrder.push(divergenceId);
    this.#appendAudit("divergence_detected", divergence, input.reason, detectedAt);
    this.#observability?.recordDivergenceDetected({
      divergenceId,
      kind: input.kind,
      ...(input.eventId !== undefined ? { eventId: input.eventId } : {}),
      ...(input.entryId !== undefined ? { entryId: input.entryId } : {}),
    });
    return divergence;
  }

  #observePendingDelay(record: ExpectedEventRecord): void {
    const ageMs = this.#now() - Date.parse(record.ingestedAt);
    if (ageMs >= this.#pendingDelayThresholdMs) {
      this.#observability?.recordPendingDelayed({
        eventId: record.event.eventId,
        ageMs,
        thresholdMs: this.#pendingDelayThresholdMs,
      });
    }
  }

  #storeResult(record: ExpectedEventRecord, result: EventReconciliation): void {
    this.#eventsById.set(
      record.event.eventId,
      Object.freeze({ ...record, result }),
    );
  }

  #resultFor(eventId: string): EventReconciliation {
    const record = this.#eventsById.get(eventId);
    if (record === undefined) {
      throw new Error(`Evento esperado ausente do estado interno: ${eventId}`);
    }
    return record.result;
  }

  #appendAudit(
    action: ReconciliationAuditAction,
    divergence: Divergence,
    note: string,
    at: string,
  ): void {
    this.#audit.push(
      Object.freeze({
        sequence: this.#audit.length + 1,
        action,
        divergenceId: divergence.divergenceId,
        kind: divergence.kind,
        at,
        note,
      }),
    );
  }

  #isoNow(): string {
    return new Date(this.#now()).toISOString();
  }
}
