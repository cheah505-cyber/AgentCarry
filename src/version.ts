import { readFileSync } from "node:fs";

function readPackageVersion(): string {
  const pkgPath = new URL("../package.json", import.meta.url);
  const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
  if (typeof parsed.version !== "string" || parsed.version.trim().length === 0) {
    throw new Error("package.json is missing a valid version string");
  }
  return parsed.version.trim();
}

/** Single source of truth for CLI, MCP server, and library version reporting. */
export const PACKAGE_VERSION: string = readPackageVersion();
