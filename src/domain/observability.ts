import { createHash } from "node:crypto";

export const CORRELATION_ID_PREFIX = "corr_fict_";
export const ALERT_ID_PREFIX = "alt_fict_";
export const DEFAULT_PENDING_DELAY_THRESHOLD_MS = 5 * 60 * 1000;

export const ALERT_CODES = {
  openDivergence: "OBS_DIVERGENCE_OPEN",
  pendingDelayed: "OBS_PENDING_DELAYED",
} as const;

export type AlertCode = (typeof ALERT_CODES)[keyof typeof ALERT_CODES];

export const LOG_LEVELS = ["info", "warn"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const LOG_COMPONENTS = [
  "idempotency",
  "ledger",
  "reconciliation",
  "observability",
] as const;
export type LogComponent = (typeof LOG_COMPONENTS)[number];

export const LOG_EVENTS = [
  "idempotency.processed",
  "idempotency.replayed",
  "idempotency.in_progress",
  "idempotency.conflict",
  "ledger.entry_posted",
  "ledger.reversal_posted",
  "ledger.duplicate_ignored",
  "ledger.conflict",
  "ledger.in_progress",
  "reconciliation.event_accepted",
  "reconciliation.event_duplicate",
  "reconciliation.event_conflict",
  "reconciliation.divergence_detected",
  "reconciliation.divergence_resolved",
  "reconciliation.pending_delayed",
  "alert.divergence_open",
  "alert.pending_delayed",
] as const;
export type LogEvent = (typeof LOG_EVENTS)[number];

export const SAFE_LOG_FIELDS = [
  "sequence",
  "timestamp",
  "level",
  "component",
  "event",
  "correlationId",
  "eventId",
  "entryId",
  "divergenceId",
  "reversesEntryId",
  "classification",
  "status",
  "kind",
  "ageMs",
  "thresholdMs",
] as const;

export interface StructuredLogRecord {
  readonly sequence: number;
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly component: LogComponent;
  readonly event: LogEvent;
  readonly correlationId: string;
  readonly eventId?: string;
  readonly entryId?: string;
  readonly divergenceId?: string;
  readonly reversesEntryId?: string;
  readonly classification?: string;
  readonly status?: string;
  readonly kind?: string;
  readonly ageMs?: number;
  readonly thresholdMs?: number;
}

export interface SimulatedAlert {
  readonly alertId: string;
  readonly code: AlertCode;
  readonly severity: "warning";
  readonly correlationId: string;
  readonly createdAt: string;
  readonly eventId?: string;
  readonly entryId?: string;
  readonly divergenceId?: string;
  readonly kind?: string;
  readonly ageMs?: number;
  readonly thresholdMs?: number;
}

export interface ObservabilityMetrics {
  readonly eventsReceived: number;
  readonly eventsDuplicate: number;
  readonly eventsConflict: number;
  readonly eventsInProgress: number;
  readonly ledgerEntriesPosted: number;
  readonly divergencesDetected: number;
  readonly divergencesResolved: number;
  readonly divergencesOpen: number;
}

export interface ObservabilityOptions {
  readonly now?: () => number;
}

export type IdempotencyLogStatus =
  | "processed"
  | "replayed"
  | "in_progress"
  | "conflict";

export interface DivergenceObservation {
  readonly divergenceId: string;
  readonly kind: string;
  readonly eventId?: string;
  readonly entryId?: string;
}

export interface ReversalObservation {
  readonly correlationSeed: string;
  readonly eventId?: string;
  readonly originalEntryId: string;
  readonly reversalEntryId: string;
}

export interface PendingDelayObservation {
  readonly eventId: string;
  readonly ageMs: number;
  readonly thresholdMs: number;
}

export interface DemoHealthInput {
  readonly fixtureEvents: number;
  readonly ledgerEntries: number;
  readonly ledgerBalanceMatches: boolean;
  readonly reconciliationPending: number;
  readonly metrics: ObservabilityMetrics;
  readonly logCount: number;
  readonly alerts: readonly SimulatedAlert[];
}

export interface HealthCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface DemoHealthReport {
  readonly status: "ok" | "degraded";
  readonly checks: readonly HealthCheck[];
}

interface LogRefs {
  readonly eventId?: string;
  readonly entryId?: string;
  readonly divergenceId?: string;
  readonly reversesEntryId?: string;
  readonly classification?: string;
  readonly status?: string;
  readonly kind?: string;
  readonly ageMs?: number;
  readonly thresholdMs?: number;
}

interface MutableMetrics {
  eventsReceived: number;
  eventsDuplicate: number;
  eventsConflict: number;
  eventsInProgress: number;
  ledgerEntriesPosted: number;
  divergencesDetected: number;
  divergencesResolved: number;
}

export function correlationIdFor(seed: string): string {
  const digest = createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 12);
  return `${CORRELATION_ID_PREFIX}${digest}`;
}

function correlationSeedFor(observation: {
  readonly eventId?: string;
  readonly entryId?: string;
  readonly divergenceId?: string;
}): string {
  if (observation.eventId !== undefined) return observation.eventId;
  if (observation.entryId !== undefined) return `entry:${observation.entryId}`;
  if (observation.divergenceId !== undefined) return `divergence:${observation.divergenceId}`;
  return "unlinked";
}

export class Observability {
  readonly #now: () => number;
  readonly #logs: StructuredLogRecord[] = [];
  readonly #alerts: SimulatedAlert[] = [];
  readonly #alertKeys = new Set<string>();
  readonly #metrics: MutableMetrics = {
    eventsReceived: 0,
    eventsDuplicate: 0,
    eventsConflict: 0,
    eventsInProgress: 0,
    ledgerEntriesPosted: 0,
    divergencesDetected: 0,
    divergencesResolved: 0,
  };

  constructor(options: ObservabilityOptions = {}) {
    this.#now = options.now ?? Date.now;
  }

  correlationIdFor(eventId: string): string {
    return correlationIdFor(eventId);
  }

  recordIdempotencyOutcome(eventId: string, status: IdempotencyLogStatus): void {
    const level: LogLevel =
      status === "in_progress" || status === "conflict" ? "warn" : "info";
    this.#append(
      level,
      "idempotency",
      `idempotency.${status}`,
      this.correlationIdFor(eventId),
      { eventId, status },
    );
  }

  recordLedgerPost(eventId: string, entryId: string): void {
    this.#metrics.eventsReceived += 1;
    this.#metrics.ledgerEntriesPosted += 1;
    this.#append("info", "ledger", "ledger.entry_posted", this.correlationIdFor(eventId), {
      eventId,
      entryId,
      status: "posted",
    });
  }

  recordLedgerDuplicate(eventId: string, entryId: string): void {
    this.#metrics.eventsReceived += 1;
    this.#metrics.eventsDuplicate += 1;
    this.#append(
      "info",
      "ledger",
      "ledger.duplicate_ignored",
      this.correlationIdFor(eventId),
      { eventId, entryId, status: "replayed" },
    );
  }

  recordLedgerConflict(eventId: string): void {
    this.#metrics.eventsReceived += 1;
    this.#metrics.eventsConflict += 1;
    this.#append(
      "warn",
      "ledger",
      "ledger.conflict",
      this.correlationIdFor(eventId),
      { eventId, status: "conflict" },
    );
  }

  recordLedgerInProgress(eventId: string): void {
    this.#metrics.eventsReceived += 1;
    this.#metrics.eventsInProgress += 1;
    this.#append(
      "warn",
      "ledger",
      "ledger.in_progress",
      this.correlationIdFor(eventId),
      { eventId, status: "in_progress" },
    );
  }

  recordLedgerReversal(observation: ReversalObservation): void {
    this.#metrics.ledgerEntriesPosted += 1;
    this.#append(
      "info",
      "ledger",
      "ledger.reversal_posted",
      correlationIdFor(observation.correlationSeed),
      {
        ...(observation.eventId !== undefined ? { eventId: observation.eventId } : {}),
        entryId: observation.reversalEntryId,
        reversesEntryId: observation.originalEntryId,
        status: "posted",
      },
    );
  }

  recordReconciliationAccepted(
    eventId: string,
    classification: string,
    entryId?: string,
  ): void {
    this.#metrics.eventsReceived += 1;
    this.#append(
      "info",
      "reconciliation",
      "reconciliation.event_accepted",
      this.correlationIdFor(eventId),
      {
        eventId,
        classification,
        status: "accepted",
        ...(entryId !== undefined ? { entryId } : {}),
      },
    );
  }

  recordReconciliationDuplicate(eventId: string): void {
    this.#metrics.eventsReceived += 1;
    this.#metrics.eventsDuplicate += 1;
    this.#append(
      "info",
      "reconciliation",
      "reconciliation.event_duplicate",
      this.correlationIdFor(eventId),
      { eventId, classification: "duplicate", status: "duplicate" },
    );
  }

  recordReconciliationConflict(eventId: string, divergenceId?: string): void {
    this.#metrics.eventsReceived += 1;
    this.#metrics.eventsConflict += 1;
    this.#append(
      "warn",
      "reconciliation",
      "reconciliation.event_conflict",
      this.correlationIdFor(eventId),
      {
        eventId,
        classification: "duplicate",
        status: "conflict",
        ...(divergenceId !== undefined ? { divergenceId } : {}),
      },
    );
  }

  recordDivergenceDetected(observation: DivergenceObservation): void {
    this.#metrics.divergencesDetected += 1;
    const correlationId = correlationIdFor(correlationSeedFor(observation));
    const refs: LogRefs = {
      divergenceId: observation.divergenceId,
      kind: observation.kind,
      ...(observation.eventId !== undefined ? { eventId: observation.eventId } : {}),
      ...(observation.entryId !== undefined ? { entryId: observation.entryId } : {}),
    };
    this.#append(
      "warn",
      "reconciliation",
      "reconciliation.divergence_detected",
      correlationId,
      refs,
    );
    this.#raiseAlert(`divergence:${observation.divergenceId}`, {
      code: ALERT_CODES.openDivergence,
      correlationId,
      refs,
    });
  }

  recordDivergenceResolved(observation: DivergenceObservation): void {
    this.#metrics.divergencesResolved += 1;
    this.#append(
      "info",
      "reconciliation",
      "reconciliation.divergence_resolved",
      correlationIdFor(correlationSeedFor(observation)),
      {
        divergenceId: observation.divergenceId,
        kind: observation.kind,
        ...(observation.eventId !== undefined ? { eventId: observation.eventId } : {}),
        ...(observation.entryId !== undefined ? { entryId: observation.entryId } : {}),
        status: "resolved",
      },
    );
  }

  recordPendingDelayed(observation: PendingDelayObservation): void {
    const key = `delay:${observation.eventId}`;
    if (this.#alertKeys.has(key)) return;
    const correlationId = this.correlationIdFor(observation.eventId);
    const refs: LogRefs = {
      eventId: observation.eventId,
      ageMs: observation.ageMs,
      thresholdMs: observation.thresholdMs,
      classification: "pending",
    };
    this.#append(
      "warn",
      "reconciliation",
      "reconciliation.pending_delayed",
      correlationId,
      refs,
    );
    this.#raiseAlert(key, {
      code: ALERT_CODES.pendingDelayed,
      correlationId,
      refs,
    });
  }

  logs(): readonly StructuredLogRecord[] {
    return Object.freeze([...this.#logs]);
  }

  logsForCorrelation(correlationId: string): readonly StructuredLogRecord[] {
    return Object.freeze(
      this.#logs.filter((record) => record.correlationId === correlationId),
    );
  }

  traceForEvent(eventId: string): readonly StructuredLogRecord[] {
    return this.logsForCorrelation(this.correlationIdFor(eventId));
  }

  alerts(): readonly SimulatedAlert[] {
    return Object.freeze([...this.#alerts]);
  }

  metrics(): ObservabilityMetrics {
    const { eventsReceived, eventsDuplicate, eventsConflict, eventsInProgress } =
      this.#metrics;
    const { ledgerEntriesPosted, divergencesDetected, divergencesResolved } =
      this.#metrics;
    return Object.freeze({
      eventsReceived,
      eventsDuplicate,
      eventsConflict,
      eventsInProgress,
      ledgerEntriesPosted,
      divergencesDetected,
      divergencesResolved,
      divergencesOpen: divergencesDetected - divergencesResolved,
    });
  }

  #raiseAlert(
    key: string,
    input: {
      readonly code: AlertCode;
      readonly correlationId: string;
      readonly refs: LogRefs;
    },
  ): void {
    if (this.#alertKeys.has(key)) return;
    this.#alertKeys.add(key);
    const alertId = `${ALERT_ID_PREFIX}${String(this.#alerts.length + 1).padStart(4, "0")}`;
    const createdAt = this.#isoNow();
    const { refs } = input;
    const alert: SimulatedAlert = Object.freeze({
      alertId,
      code: input.code,
      severity: "warning",
      correlationId: input.correlationId,
      createdAt,
      ...(refs.eventId !== undefined ? { eventId: refs.eventId } : {}),
      ...(refs.entryId !== undefined ? { entryId: refs.entryId } : {}),
      ...(refs.divergenceId !== undefined ? { divergenceId: refs.divergenceId } : {}),
      ...(refs.kind !== undefined ? { kind: refs.kind } : {}),
      ...(refs.ageMs !== undefined ? { ageMs: refs.ageMs } : {}),
      ...(refs.thresholdMs !== undefined ? { thresholdMs: refs.thresholdMs } : {}),
    });
    this.#alerts.push(alert);
    this.#append(
      "warn",
      "observability",
      input.code === ALERT_CODES.openDivergence
        ? "alert.divergence_open"
        : "alert.pending_delayed",
      input.correlationId,
      {
        ...(refs.eventId !== undefined ? { eventId: refs.eventId } : {}),
        ...(refs.entryId !== undefined ? { entryId: refs.entryId } : {}),
        ...(refs.divergenceId !== undefined ? { divergenceId: refs.divergenceId } : {}),
        ...(refs.kind !== undefined ? { kind: refs.kind } : {}),
        ...(refs.ageMs !== undefined ? { ageMs: refs.ageMs } : {}),
        ...(refs.thresholdMs !== undefined ? { thresholdMs: refs.thresholdMs } : {}),
        status: "simulated",
      },
    );
  }

  #append(
    level: LogLevel,
    component: LogComponent,
    event: LogEvent,
    correlationId: string,
    refs: LogRefs,
  ): void {
    const record: StructuredLogRecord = Object.freeze({
      sequence: this.#logs.length + 1,
      timestamp: this.#isoNow(),
      level,
      component,
      event,
      correlationId,
      ...(refs.eventId !== undefined ? { eventId: refs.eventId } : {}),
      ...(refs.entryId !== undefined ? { entryId: refs.entryId } : {}),
      ...(refs.divergenceId !== undefined ? { divergenceId: refs.divergenceId } : {}),
      ...(refs.reversesEntryId !== undefined
        ? { reversesEntryId: refs.reversesEntryId }
        : {}),
      ...(refs.classification !== undefined
        ? { classification: refs.classification }
        : {}),
      ...(refs.status !== undefined ? { status: refs.status } : {}),
      ...(refs.kind !== undefined ? { kind: refs.kind } : {}),
      ...(refs.ageMs !== undefined ? { ageMs: refs.ageMs } : {}),
      ...(refs.thresholdMs !== undefined ? { thresholdMs: refs.thresholdMs } : {}),
    });
    this.#logs.push(record);
  }

  #isoNow(): string {
    return new Date(this.#now()).toISOString();
  }
}

export function evaluateDemoHealth(input: DemoHealthInput): DemoHealthReport {
  const checks: HealthCheck[] = [
    {
      name: "amostra_ficticia",
      ok: input.fixtureEvents > 0,
      detail: `${input.fixtureEvents} eventos fictícios carregados`,
    },
    {
      name: "ledger_derivado",
      ok:
        input.ledgerBalanceMatches &&
        input.ledgerEntries === input.fixtureEvents &&
        input.metrics.ledgerEntriesPosted === input.ledgerEntries,
      detail: `${input.ledgerEntries} lançamentos para ${input.fixtureEvents} eventos; saldo derivado confere: ${input.ledgerBalanceMatches ? "sim" : "não"}`,
    },
    {
      name: "conciliacao_sem_pendencias",
      ok:
        input.reconciliationPending === 0 && input.metrics.divergencesOpen === 0,
      detail: `${input.reconciliationPending} pendências; ${input.metrics.divergencesOpen} divergências abertas`,
    },
    {
      name: "metricas_e_logs",
      ok:
        input.metrics.eventsReceived >= input.fixtureEvents &&
        input.metrics.ledgerEntriesPosted > 0 &&
        input.logCount > 0,
      detail: `${input.metrics.eventsReceived} observações recebidas; ${input.logCount} logs estruturados`,
    },
    {
      name: "sem_alertas_simulados",
      ok: input.alerts.length === 0,
      detail: `${input.alerts.length} alertas simulados`,
    },
  ];

  const ok = checks.every((check) => check.ok);
  return Object.freeze({
    status: ok ? "ok" : "degraded",
    checks: Object.freeze(checks),
  });
}
