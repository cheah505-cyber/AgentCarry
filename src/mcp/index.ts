/**
 * Standard stdio MCP server boundary (NO-03 / DEC-04 / DEC-05 / AC-008).
 * project_id and scope_id are bound strictly from server startup scope and
 * MUST NEVER be exposed as model-mutable tool arguments.
 */

export type McpTransportMode = "stdio";

export interface McpServerBootstrapOptions {
  readonly transport: McpTransportMode;
  readonly boundProjectId: string;
  readonly boundScopeId: string;
}

export {
  AGENTCARRY_MCP_TOOLS,
  FORBIDDEN_MCP_ARG_KEYS,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  createAgentCarryMcpServer,
  startStdioMcpServer,
  type AgentCarryMcpServerHandle,
  type CreateMcpServerOptions,
} from "./server.js";
