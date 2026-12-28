# Changelog

All notable changes to `@agentcarry/cli` are documented in this file.

## [1.5.0] - 2026-12-22

- Added first-edit path-scoped L2 rule delivery priority (`ac prime --changed` / `--path` / `--rules-page`) and conditional 1-line L2 existence hint (`--no-l2-hint`).
- Added event-based memory anti-rot commands (`ac memory lint` / `revise` / `confirm` / `retire` / `history`) and `ac handoff save --lesson`.
- Added read-only sanitized history inspection (`ac handoff list --all`, `ac task log`, `ac scope list`, `ac events --jsonl`) and MCP Standby mode for uninitialized repositories.
- Added 1-command safe multi-host onboarding (`ac setup --apply [--global]`) across 7 audited hosts plus verified local SQLite backups (`ac backup` / `ac backup verify`).
- Added Schema v8 baseline anchor and committed protected-path verification (`PROTECTED_PATH_COMMITTED`).

## [1.3.1] - 2026-12-14

- Added read-only governance stats (`ac stats` and `ac ui` dashboard stats), semantic path-scoped L2 ordering, and interactive human-approved task policy updates (`ac task set-policy`).

## [1.3.0] - 2026-12-11

- Added offline SQLite memory search (`ac memory search`), task update/cancel lifecycle hardening, and `PROJECT_SUMMARY.md` hygiene checks.

## [1.2.0] - 2026-12-10

- Added `ac setup` onboarding wizard, 60-second isolated sandbox demo (`npm run demo`), and live cross-host signoff for Pi Coding Agent and OpenClaw.

## [1.1.0] - 2026-12-09

- Added path-scoped L2 rules (`--path-glob`) and Git commit provenance trailers (`ac provenance trailer` / `ac provenance log`).

## [1.0.1] - 2026-12-09

- Initial public open-source release with local SQLite WAL state, `ac prime`, `ac handoff`, version-bound `ac verify`, 7-tool stdio MCP server, `ac doctor`, `ac hibernate` / `ac wake`, and read-only `ac ui`.
