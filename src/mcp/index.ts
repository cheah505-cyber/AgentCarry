/**
 * Standard stdio MCP server boundary (implemented in AC-008).
 * project_id and scope_id are bound strictly from server startup scope and
 * MUST NEVER be exposed as model-mutable tool arguments (NO-03).
 */

export type McpTransportMode = "stdio";

export interface McpServerBootstrapOptions {
  readonly transport: McpTransportMode;
  readonly boundProjectId: string;
  readonly boundScopeId: string;
}
