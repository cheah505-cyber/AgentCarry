/**
 * Core domain contracts (DEC-02, DEC-03, DEC-05).
 * Concrete node:sqlite DbAdapter and v0.1a schema land in AC-003.
 */

export interface ProjectIdentity {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly slug: string;
  readonly canonicalRootPath: string;
}

/**
 * Separates stable project identity from active worktree/branch execution scope
 * so parallel worktrees never overwrite each other's handoff or task claim.
 */
export interface WorkspaceScope {
  readonly scopeId: string;
  readonly projectId: string;
  readonly cloneRootPath: string;
  readonly worktreePath: string;
  readonly gitRef: string;
}

export type SqlParam = string | number | bigint | Uint8Array | null;

export interface RunResult {
  readonly changes: number;
  readonly lastInsertRowid: number | bigint;
}

/**
 * Thin DB adapter boundary isolating node:sqlite (default on Node 24 LTS)
 * so runtime backends (e.g. bun:sqlite) remain swappable without leaking driver types.
 */
export interface DbAdapter {
  exec(sql: string): void;
  get<T extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): T | undefined;
  all<T extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): T[];
  run(sql: string, params?: readonly SqlParam[]): RunResult;
  /**
   * Synchronous-only transaction boundary; async/Promise/thenable callbacks are rejected.
   * The optional `tx` handle passed to `fn` is permanently revoked once the transaction exits.
   */
  transaction<T>(fn: (tx: DbAdapter) => T extends PromiseLike<unknown> ? never : T): T;
  close(): void;
}

export {
  NodeSqliteAdapter,
  openNodeSqliteAdapter,
  type OpenSqliteOptions,
} from "./db/node-sqlite-adapter.js";
export {
  CORE_MIGRATIONS,
  SCHEMA_VERSION,
  runMigrations,
  type Migration,
  type MigrationRunResult,
} from "./db/migrations.js";
export {
  AgentCarryStore,
  APPROVAL_ACTIONS,
  DEFAULT_APPROVAL_TTL_MS,
  MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT,
  MAX_APPROVAL_TTL_MS,
  DEFAULT_MAX_L1_MEMORY_SLOTS,
  DEFAULT_MAX_L1_MEMORY_TOKENS,
  DEFAULT_PRIME_BASE_OVERHEAD_TOKENS,
  EntityNotFoundError,
  IdempotencyConflictError,
  MAX_CAPSULE_SUMMARY_BYTES,
  MAX_CAPSULE_SUMMARY_TOKENS,
  MAX_HANDOFF_BYTES,
  MAX_HANDOFF_LESSONS,
  MAX_HANDOFF_LESSONS_TOTAL_TOKENS,
  MAX_HANDOFF_TOKENS,
  MAX_MEMORY_BYTES,
  MAX_SINGLE_L1_MEMORY_TOKENS,
  HOOK_CHECKPOINT_TRIGGER_SOURCES,
  RevisionConflictError,
  ScopeMismatchError,
  StoreError,
  TaskClaimConflictError,
  estimateBilingualTokens,
  estimateProjectedL1RenderedTokens,
  sha256Hex,
  type ActorContext,
  type ActorType,
  type ApprovalAction,
  type ApprovalExecutionResult,
  type ApprovalRequestRecord,
  type ApprovalResolutionResult,
  type ApprovalState,
  type CreateApprovalRequestInput,
  type ResolveApprovalRequestInput,
  type AuditEventRecord,
  type CapsuleRecord,
  type CapsuleState,
  type CheckpointSkipReason,
  type CheckpointTriggerSource,
  type CheckpointVerifySummary,
  type ClaimTaskInput,
  type CancelTaskInput,
  type CompleteTaskInput,
  type CreateMemoryEntryInput,
  type CreateTaskInput,
  type HandoffLessonCaptureResult,
  type HandoffRecord,
  type HandoffState,
  type HibernateProjectInput,
  type ListMemoryEntriesFilter,
  type SearchMemoryEntriesFilter,
  type MemoryCategory,
  type MemoryEntryRecord,
  type MemoryMutationResult,
  type MemoryState,
  type MemoryTier,
  type MutationResult,
  type ProjectRecord,
  type ProjectState,
  type PromoteMemoryEntryInput,
  type QuarantineMemoryEntryInput,
  type RecordTaskVerificationInput,
  type RecoveryCheckpointRecord,
  type RegisterProjectInput,
  type RegisterScopeInput,
  type SaveHandoffInput,
  type SaveHandoffWithLessonsInput,
  type SaveRecoveryCheckpointInput,
  type SaveRecoveryCheckpointResult,
  type ScopeRecord,
  type SetTaskAcceptancePolicyInput,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
  type UpdateTaskInput,
  type WakeProjectInput,
  type WakeProjectRecord,
} from "./db/state-store.js";
export { CheckpointRepository } from "./db/checkpoint-repo.js";
export {
  approvalRecordContainsSecret,
  buildCanonicalApprovalDetails,
  computeApprovalActionHash,
  escapeVisibleControlChars,
  isApprovalAction,
  isShortApprovalCode,
  redactApprovalRecordForRead,
  scanRawPayloadForSecrets,
  stripControlAndBidiChars,
  validateApprovalPayloadForAction,
  type ApprovalPayloadLookup,
} from "./db/approval-repo.js";
export {
  PathEscapeError,
  UnsafeFileError,
  assertNoSymlinkSegments,
  assertPathWithinRoot,
  hashRegularFileUnderRoot,
  isPathInsideRoot,
  publishFileExclusiveUnderRoot,
  publishFileExclusiveUnderRootWithIdentity,
  readSmallRegularBytesUnderRoot,
  readSmallRegularFileNoFollow,
  readSmallRegularFileUnderRoot,
  removeExistingFileUnderRoot,
  replaceExistingFileUnderRoot,
  resolveCanonicalPath,
  type PublishedFileIdentity,
  type RegularFileHashResult,
  type RegularFileReadResult,
} from "./scope/path-safety.js";
export {
  NotAGitRepositoryError,
  buildSanitizedGitEnv,
  collectChangedWorktreePaths,
  deriveScopeId,
  ensureLocalInstanceIdentity,
  readLocalInstanceIdentity,
  resolveGitContext,
  selectChangedWorktreePathsFromStatus,
  type ChangedWorktreePathsResult,
  type LocalInstanceIdentity,
  type ResolvedGitContext,
} from "./scope/git-scope.js";
export {
  AGENTCARRY_DIR_NAME,
  ALLOWED_VERIFY_RUNTIME_PROBES,
  DEFAULT_TOKEN_BUDGET,
  MANIFEST_SCHEMA_VERSION,
  MAX_MANIFEST_BYTES,
  MAX_TOKEN_BUDGET,
  MAX_VERIFY_INPUT_PATHS,
  MAX_VERIFY_INPUT_PATH_LENGTH,
  MAX_VERIFY_RUNTIME_PROBES,
  MIN_TOKEN_BUDGET,
  ManifestError,
  NestedManifestAmbiguityError,
  PROJECT_MANIFEST_NAME,
  assertNoNestedManifestAmbiguity,
  computeManifestClosurePolicyDigest,
  createManifestExclusive,
  generateProjectId,
  getManifestRelativePath,
  parseProjectManifest,
  readExistingManifest,
  sanitizeSlug,
  serializeProjectManifest,
  validateProjectId,
  validateTokenBudget,
  validateVerifyInputPaths,
  validateVerifyRuntimeProbes,
  type ProjectManifest,
} from "./scope/manifest.js";
export {
  ScopeNotInitializedError,
  assertValidAgentCarryHomeForInit,
  initProject,
  resolveAgentCarryHome,
  resolveBoundScope,
  resolveProjectDbPath,
  type BoundScopeResolution,
  type InitProjectOptions,
  type InitProjectResult,
} from "./scope/init.js";
export {
  LEGACY_BUNDLED_SKILL_SHA256S,
  normalizeSkillTextForDigest,
  sha256NormalizedSkillText,
} from "./scope/skill-digests.js";
export {
  LOCAL_ONLY_EXCLUDE_END_MARKER,
  LOCAL_ONLY_EXCLUDE_PATTERN,
  LOCAL_ONLY_EXCLUDE_START_MARKER,
  LocalOnlyExcludeError,
  MAX_GIT_EXCLUDE_BYTES,
  arePathsIgnoredByGit,
  inspectLocalOnlyGitState,
  isPathIgnoredByGit,
  validateCommonGitExcludeFile,
  withCommonGitDirLocalOnlyLock,
  type CommonGitDirLockHandle,
  type EnsureLocalOnlyExcludeResult,
  type LocalOnlyExcludeErrorCode,
  type LocalOnlyGitState,
  type LocalOnlyIgnoreSource,
} from "./scope/local-exclude.js";
export {
  DEFAULT_GOVERNANCE_REDLINES,
  DYNAMIC_BOUNDARY_MARKER,
  PrimeBudgetExceededError,
  ScopedL2RulesPageError,
  TRUST_BOUNDARY_NOTICE,
  compilePrimeContext,
  compileScopedL2RulesPage,
  compareScopedL2Candidates,
  discoverStaticRoutePointers,
  estimatePrimeBaseOverheadTokens,
  primeScope,
  primeScopedL2RulesPage,
  sortL1MemoriesDeterministically,
  sortTasksDeterministically,
  type CompilePrimeInput,
  type CompileScopedL2RulesPageInput,
  type DynamicSectionKind,
  type PrimeCompileResult,
  type PrimeScopeOptions,
  type PrimeScopedL2RulesPageOptions,
  type PrunedPrimeItem,
  type ScopedL2RulesPageErrorCode,
  type ScopedL2RulesPageResult,
  type SelectedPrimeItem,
} from "./prime/compiler.js";
export {
  EXPORT_FORMAT_VERSION,
  ExportManualEditConflictError,
  MAX_PROJECT_INDEX_BYTES,
  PROJECT_INDEX_FILE_NAME,
  exportProjectIndex,
  getProjectIndexRelativePath,
  inspectStaleProjectIndexExports,
  renderProjectIndex,
  type ExportConflictReason,
  type ExportProjectIndexOptions,
  type ExportProjectIndexResult,
  type ProjectIndexStalenessItem,
  type ProjectIndexStalenessReport,
  type ProjectIndexStalenessStatus,
  type RenderProjectIndexInput,
  type RenderedProjectIndex,
} from "./prime/export-index.js";
export {
  RECOVERY_PROBE_DEFAULT_TIMEOUT_MS,
  RECOVERY_PROBE_REFLOG_BUDGET_MS,
  RECOVERY_PROBE_REFLOG_MAX_BUFFER,
  RECOVERY_HOOK_TIMEOUT_MS,
  UNBORN_HEAD,
  evaluateRecoverySnapshot,
  probeWorktreeRecoveryFingerprint,
  isValidFullGitSha,
  type DirtyStatusRawSample,
  type LiveWorktreeProbe,
  type PrimeRecoverySnapshot,
  type RecoveryFreshness,
  type RecoveryProbeOptions,
  type RecoveryStaleReason,
} from "./prime/recovery.js";
export {
  RECOVERY_HOOK_THROTTLE_MS,
  RECOVERY_WORKFLOW_GIT_TIMEOUT_MS,
  RECOVERY_WORKFLOW_THROTTLE_MS,
  recordScopedRecoveryCheckpoint,
  type RecordScopedRecoveryCheckpointOptions,
  type RecordScopedRecoveryCheckpointResult,
} from "./capsule/checkpoint.js";
export {
  WakeDriftBlockedError,
  hibernateScopedProject,
  wakeScopedProject,
  type HibernateScopedProjectOptions,
  type HibernateScopedProjectResult,
  type WakeDriftSummary,
  type WakeScopedProjectOptions,
  type WakeScopedProjectResult,
} from "./capsule/workflow.js";
export {
  runDoctor,
  type DoctorFinding,
  type DoctorReport,
  type DoctorSeverity,
  type InstructionSourceEntry,
  type InstructionSourceLoadMode,
  type InstructionSourceScope,
  type RuleSourcesSummary,
  type RunDoctorOptions,
  type WorkspaceRepoStatus,
} from "./doctor/doctor.js";
export {
  AGENTS_MEMORY_BOUNDARY_RULE,
  DOC07_MEMORY_BOUNDARY_MARKER,
  InvalidClaudeMemoryDirError,
  MEMORY_BOUNDARY_RULE_MARKER,
  hasActiveMemoryBoundaryRule,
  validateClaudeMemoryProjectDir,
  type ClaudeMemoryAnalysis,
  type ExternalMemoryCategory,
} from "./doctor/memory-coexistence.js";
export {
  distillScopedMemory,
  importRulesToMemory,
  type CandidateMemoryProposal,
  type DistillMemoryOptions,
  type DistillMemoryResult,
  type ImportRulesOptions,
  type ImportRulesResult,
  type RejectedProposalItem,
} from "./memory/distill-import.js";
export {
  MAX_PATH_GLOBS_PER_ENTRY,
  MAX_PATH_GLOB_LENGTH,
  MAX_TARGET_PATHS_CLI,
  MAX_TARGET_PATHS_MCP,
  MAX_TARGET_PATH_LENGTH,
  MAX_WILDCARDS_PER_GLOB,
  PathGlobValidationError,
  compilePathGlob,
  computeBestGlobMatchSpecificity,
  matchCompiledPathGlob,
  matchPathGlob,
  normalizePathGlob,
  normalizePathGlobs,
  normalizeTargetRelPath,
  type CompiledPathGlob,
} from "./memory/path-glob.js";
export {
  PROVENANCE_DISCLAIMER,
  PROVENANCE_TASK_TRAILER_KEY,
  PROVENANCE_VERIFY_TRAILER_KEY,
  RECOMMENDED_COMMIT_WORKFLOW,
  generateProvenanceTrailer,
  inspectProvenanceLog,
  type ProvenanceCommitEntry,
  type ProvenanceEntryStatus,
  type ProvenanceLogOptions,
  type ProvenanceLogResult,
  type ProvenanceTrailerGroupResult,
  type ProvenanceTrailerOptions,
  type ProvenanceTrailerResult,
} from "./provenance/provenance.js";
export {
  MAX_ACCEPTANCE_COMMAND_LENGTH,
  LOCKFILE_BASENAMES,
  MAX_ALLOWED_PROTECTED_PATHS,
  MAX_ALLOWED_PROTECTED_PATH_LENGTH,
  MAX_FUTURE_CLOCK_SKEW_MS,
  MAX_VERIFY_ATTEMPTS_LIMIT,
  MAX_VERIFY_SEED_LENGTH,
  VERIFICATION_GATE_ERROR_CODES,
  VerificationGateError,
  assertCanonicalSnapshotRelPath,
  extractControlledAuditDetails,
  findUnexpectedDirtyProtectedPaths,
  isNeverAllowlistableProtectedPath,
  isProtectedTestOrConfigPath,
  normalizePosixRelPath,
  parseVerificationEvidenceStrict,
  validateAcceptanceCommand,
  validateAllowedProtectedPaths,
  validateBaselineGitHeadSha,
  validateEntityId,
  validateMaxVerifyAttempts,
  validateVerificationTimestamp,
  validateVerifySeed,
  type AuditFailureReason,
  type VerificationEvidence,
  type VerificationGateErrorCode,
} from "./verify/policy.js";
export {
  buildVerifyFailureDisplaySnippet,
  computeCommandVersionDigest,
  computeWorktreeContentSnapshot,
  executeAcceptanceVerification,
  findUnexpectedCommittedProtectedPaths,
  parseLsFilesVerboseStageZ,
  readLiveGitHeadSha,
  type DirtyFileFingerprint,
  type ExecuteAcceptanceVerificationInput,
  type ExecuteAcceptanceVerificationResult,
  type InputClosureEntry,
  type ParsedGitIndexInspection,
  type SubmoduleSnapshotEntry,
  type WorktreeContentSnapshot,
} from "./verify/verifier.js";
export {
  addScopedTask,
  claimScopedTask,
  cancelScopedTask,
  completeScopedTask,
  listProjectTasksAcrossRefs,
  listScopedTasks,
  resumeScopedTask,
  saveScopedHandoff,
  saveScopedHandoffWithLessons,
  setScopedTaskPolicy,
  showScopedHandoff,
  showScopedTask,
  suspendScopedTask,
  updateScopedTask,
  validateAdrRefUnderWorktree,
  verifyScopedTask,
  type AddScopedTaskOptions,
  type ClaimScopedTaskOptions,
  type CancelScopedTaskOptions,
  type CompleteScopedTaskOptions,
  type ProjectTaskRefGroup,
  type ProjectTasksAcrossRefsResult,
  type ResumeScopedTaskOptions,
  type SaveScopedHandoffOptions,
  type SaveScopedHandoffWithLessonsOptions,
  type ScopedCommandBaseOptions,
  type SetScopedTaskPolicyOptions,
  type SuspendScopedTaskOptions,
  type UpdateScopedTaskOptions,
  type VerifyScopedTaskOptions,
  type VerifyScopedTaskResult,
} from "./verify/workflow.js";
export {
  buildHandoffLessonFields,
  validateHandoffLessons,
  type HandoffLessonFields,
  type HandoffLessonValidationResult,
} from "./handoff/lessons.js";
export {
  lintScopedMemories,
  type LintScopedMemoriesOptions,
  type LintScopedMemoriesResult,
  type MemoryLintFinding,
  type MemoryLintFindingCode,
  type MemoryLintSeverity,
} from "./memory/anti-rot.js";
export {
  addScopedMemory,
  confirmScopedMemory,
  estimateReservedPrimeBaseTokens,
  listScopedMemories,
  searchScopedMemories,
  promoteScopedMemory,
  quarantineScopedMemory,
  retireScopedMemory,
  reviseScopedMemory,
  showScopedMemory,
  type AddScopedMemoryOptions,
  type ConfirmScopedMemoryOptions,
  type ListScopedMemoriesOptions,
  type SearchScopedMemoriesOptions,
  type PromoteScopedMemoryOptions,
  type QuarantineScopedMemoryOptions,
  type QuarantineScopedMemoryResult,
  type RetireScopedMemoryOptions,
  type RetireScopedMemoryResult,
  type ReviseScopedMemoryOptions,
  type ScopedMemoryBaseOptions,
  type ShowScopedMemoryOptions,
} from "./memory/workflow.js";
export type {
  ConfirmMemoryEntryInput,
  RetireMemoryEntryInput,
  ReviseMemoryEntryInput,
  ReviseMemoryEntryResult,
} from "./db/types.js";
export {
  getScopedMemoryHistory,
  getScopedTaskLog,
  listScopedAuditEvents,
  listScopedHandoffs,
  listScopedScopes,
  projectAuditEvent,
  sanitizeHistoryRecord,
  type HistoryAuditEvent,
  type HistoryReadOptions,
  type ListScopedAuditEventsOptions,
  type ListScopedHandoffsOptions,
  type ListScopedScopesOptions,
  type ScopedScopeListResult,
} from "./history/read-only.js";
export {
  computeScopedStatsInReadTx,
  getScopedStats,
  type ApprovalInterventionStats,
  type GetScopedStatsOptions,
  type ScopedPrimeBudgetStats,
  type ScopedStatsSummary,
  type VerificationDurationStats,
} from "./stats/stats.js";
export {
  BACKUP_FORMAT_VERSION,
  BackupError,
  assertNoSymlinkPathPrefix,
  createProjectBackup,
  ensureSafeOutOfGitBackupDir,
  isPathInsideAnyGitRepository,
  verifyProjectBackup,
  type BackupErrorCode,
  type BackupManifest,
  type BackupScopeSummary,
  type CreateProjectBackupOptions,
  type CreateProjectBackupResult,
  type VerifyProjectBackupOptions,
  type VerifyProjectBackupResult,
} from "./backup/backup.js";
export {
  restoreProjectBackup,
  type RestoreExpectedTarget,
  type RestorePreBackupKind,
  type RestoreProjectBackupOptions,
  type RestoreProjectBackupResult,
} from "./backup/restore.js";
