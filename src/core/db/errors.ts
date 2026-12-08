import type { TaskStatus } from "./types.js";

export class StoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

export class EntityNotFoundError extends StoreError {
  constructor(entityType: string, entityId: string) {
    super("ENTITY_NOT_FOUND", `${entityType} not found: ${entityId}`);
  }
}

export class ScopeMismatchError extends StoreError {
  constructor(message: string) {
    super("SCOPE_MISMATCH", message);
  }
}

export class RevisionConflictError extends StoreError {
  readonly expectedRevision: number;
  readonly actualRevision: number;

  constructor(entityId: string, expectedRevision: number, actualRevision: number) {
    super(
      "REVISION_CONFLICT",
      `Stale revision for ${entityId}: expected ${expectedRevision}, actual ${actualRevision}`,
    );
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

export class TaskClaimConflictError extends StoreError {
  readonly currentStatus: TaskStatus;
  readonly claimedByActorId: string | null;

  constructor(taskId: string, currentStatus: TaskStatus, claimedByActorId: string | null) {
    super(
      "TASK_CLAIM_CONFLICT",
      `Task ${taskId} cannot be claimed (status=${currentStatus}, claimedBy=${claimedByActorId ?? "none"})`,
    );
    this.currentStatus = currentStatus;
    this.claimedByActorId = claimedByActorId;
  }
}

export class IdempotencyConflictError extends StoreError {
  constructor(idempotencyKey: string) {
    super(
      "IDEMPOTENCY_CONFLICT",
      `Idempotency key "${idempotencyKey}" was already used with a different request payload or actor`,
    );
  }
}
