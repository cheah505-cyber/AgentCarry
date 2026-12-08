import { PACKAGE_VERSION } from "./version.js";

export const AGENTCARRY_VERSION = PACKAGE_VERSION;

export * as core from "./core/index.js";
export * as security from "./security/index.js";
export * as adapters from "./adapters/index.js";
export * as mcp from "./mcp/index.js";
export { runCli } from "./cli/index.js";
