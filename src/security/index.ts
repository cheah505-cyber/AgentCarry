/**
 * Deterministic security boundary contracts (DEC-04).
 * Governance guardrails enforce controlled entrypoints (CLI/MCP/Hooks);
 * OS sandboxing and protected CI enforce same-UID shell isolation.
 */

export type TrustLevel =
  | "L4_HUMAN_VERIFIED"
  | "L3_VERIFIED_TOOL"
  | "L2_AGENT_DERIVED"
  | "L1_UNTRUSTED_EXTERNAL";

export const SECURITY_BOUNDARY_NOTICE =
  "AgentCarry enforces deterministic guardrails on controlled entrypoints (CLI/MCP/Hooks); it is not an OS-level process sandbox.";

/**
 * Guarantees low-trust external sources can never promote directly into L1 or active policy.
 */
export function canDirectPromoteToL1(trustLevel: TrustLevel): boolean {
  return trustLevel === "L4_HUMAN_VERIFIED";
}
