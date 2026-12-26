import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, appendFileSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const hosts = new Set(['omp', 'pi', 'claude', 'codex', 'opencode', 'gemini', 'copilot', 'agy', 'grok', 'cursor-agent']);
const herdrHosts = new Set([...hosts, 'devin', 'cline', 'mastracode', 'kimi', 'kiro', 'droid', 'amp', 'hermes',
  'kilo', 'qodercli', 'qwen', 'letta', 'maki', 'muse']);
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const home = process.env.AGENTCARRY_HOME || join(homedir(), '.agentcarry');
const journal = join(home, 'dogfood-14d.jsonl');

export function enabled() {
  return process.env.AC_DOGFOOD === '1' || (process.env.AC_DOGFOOD !== '0' && existsSync(join(home, 'dogfood-14d.md')));
}

export function sample(host, id, cwd, unit = 'session', env = process.env) {
  const label = herdrHosts.has(host) ? host : 'other';
  const session = digest(`${label}:${id}`);
  if (unit === 'herdr') return { host: label, unit, session };
  const identity = { host: label, unit, session, directory: digest(cwd) };
  if (env.HERDR_ENV === '1') identity.surface = 'herdr';
  if (unit === 'session' && env.AC_DOGFOOD_RUN && env.AC_DOGFOOD_HOST === label) {
    identity.launch = digest(`${label}:${env.AC_DOGFOOD_RUN}`);
  }
  return identity;
}

export function record(identity, action, result = 'ok') {
  if (!isAbsolute(home)) throw new Error('Dogfood requires an absolute AgentCarry home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (lstatSync(home).isSymbolicLink()) throw new Error('Refusing symlinked dogfood directory');
  const entry = { at: new Date().toISOString(), ...identity, action, result };
  appendFileSync(journal, JSON.stringify(entry) + '\n', {
    flag: constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, mode: 0o600,
  });
}

// Telemetry, diagnostic stderr pipe, and temp-cleanup failures must never mask the wrapped host's real exit status.
let stderrErrorGuardInstalled = false;
function warnIsolated(context) {
  if (!stderrErrorGuardInstalled) {
    stderrErrorGuardInstalled = true;
    process.stderr.on('error', () => {});
  }
  try {
    process.stderr.write(`[dogfood] isolated failure: ${context}\n`);
  } catch {
    // Ignore closed/broken diagnostic pipes so the wrapped host exit status is preserved.
  }
}

function safeRecord(identity, action, result = 'ok') {
  try {
    record(identity, action, result);
  } catch {
    warnIsolated(`failed to record "${action}" event`);
  }
}

// Which process, on which boot, holds a launch. report() uses it to settle launches that never wrote an end
// record (SIGKILL, crash, power loss) without writing to the journal. Linux only; elsewhere they stay open.
function processMark() {
  try {
    const stat = readFileSync('/proc/self/stat', 'utf8');
    return { pid: process.pid, boot: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
      ticks: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]) };
  } catch {
    return {};
  }
}

function running({ pid, boot, ticks }) {
  try {
    if (readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() !== boot) return false;
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return !'ZX'.includes(fields[0]) && Number(fields[19]) === ticks;
  } catch {
    return false;
  }
}

function report() {
  const groups = { session: new Map(), launch: new Map(), herdr: new Map() };
  if (existsSync(journal)) {
    if (!lstatSync(journal).isFile()) throw new Error('Expected a regular dogfood journal');
    for (const line of readFileSync(journal, 'utf8').split('\n')) {
      if (!line) continue;
      const { at, session, directory, host, unit, action, result, surface, launch, pid, boot, ticks } = JSON.parse(line);
      const rows = groups[unit];
      if (unit === 'herdr') {
        const presence = rows.get(session) ?? { at, host, key: session };
        presence.lastEvent = at;
        presence.state = action;
        rows.set(session, presence);
        continue;
      }
      const lifecycleOnly = unit === 'session' && host !== 'omp' && host !== 'pi';
      const row = rows.get(session) ?? { at, session, directory, host, ended: false,
        primed: lifecycleOnly ? null : false, verified: lifecycleOnly ? null : false,
        closed: lifecycleOnly ? null : 'open', failed: 0, unconfirmed: 0, fixups: null, drift: null };
      if (surface) row.surface = surface;
      if (launch) row.launch = launch;
      if (pid) Object.assign(row, { pid, boot, ticks });
      if (action === 'start') row.ended = false;
      if (action === 'end') row.ended = true;
      if (result === 'failed' || result === 'unconfirmed') row[result]++;
      if (result === 'ok') {
        if (action === 'prime') row.primed = true;
        if (action === 'verify') row.verified = true;
        if (action === 'task done') row.closed = 'done';
        if (action === 'handoff save' && row.closed !== 'done') row.closed = 'handoff';
      }
      rows.set(session, row);
    }
  }
  // Only the journal says how a launch ended; liveness only says that it is no longer running.
  for (const row of groups.launch.values()) {
    if (!row.ended && row.pid && !running(row)) {
      row.ended = true;
      row.lost = true;
    }
  }
  return { sessions: [...groups.session.values()], launches: [...groups.launch.values()], herdrPanes: [...groups.herdr.values()] };
}

// Only wrap AC in the launched process tree. Never replace a user's executable or edit a shell profile.
function makeWrappers(bin) {
  for (const name of ['ac', 'agentcarry']) {
    for (const dir of process.env.PATH.split(delimiter)) {
      const file = join(dir, name);
      try {
        accessSync(file, constants.X_OK);
        if (!statSync(file).isFile()) continue;
      } catch (error) {
        if (['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) continue;
        throw error;
      }
      if (!isAbsolute(file)) break;
      const source = `#!/usr/bin/env node\nimport(${JSON.stringify(import.meta.url)}).then(m => m.forward(${JSON.stringify(file)}));\n`;
      writeFileSync(join(bin, name), source, { flag: 'wx', mode: 0o700 });
      break;
    }
  }
}

function finish(child) {
  if (child.error) throw new Error(`Agent process failed to start (${child.error.code})`);
  if (child.signal) process.kill(process.pid, child.signal);
  else process.exitCode = child.status;
}

// A closing pane or terminal delivers these to the whole process group. Node dies at once by default, before the
// agent exits, which lost the launch's end record and its temp directory. Holding them keeps the wrapper alive
// until spawnSync returns. Nothing is forwarded: the agent already received its own copy.
const SIGNALS = ['SIGHUP', 'SIGTERM', 'SIGINT'];
const hold = () => {};

export function forward(file) {
  const args = process.argv.slice(2);
  const pair = args.slice(0, 2).join(' ');
  const action = pair === 'task verify' ? 'verify' : ['task done', 'handoff save'].includes(pair) ? pair : args[0];
  const child = spawnSync(file, args, { stdio: 'inherit' });
  if (['prime', 'verify', 'task done', 'handoff save'].includes(action) && !args.some(a => ['--help', '-h', '--version'].includes(a))) {
    const { AC_DOGFOOD_HOST, AC_DOGFOOD_RUN, OPENCODE_SESSION_ID } = process.env;
    safeRecord(sample(AC_DOGFOOD_HOST, AC_DOGFOOD_RUN, process.cwd(), 'launch'), action, child.status === 0 ? 'ok' : 'failed');
    // OpenCode exposes both values in its shell environment, so a wrapped AC call can link the session even
    // when the plugin is stale or the session ran no shell hook that carried the launch id.
    if (AC_DOGFOOD_HOST === 'opencode' && AC_DOGFOOD_RUN && OPENCODE_SESSION_ID) {
      const identity = sample('opencode', OPENCODE_SESSION_ID, process.cwd());
      if (identity.launch) safeRecord(identity, 'link');
    }
  }
  finish(child);
}

function run(command, args) {
  if (process.env.AC_DOGFOOD === '0') {
    finish(spawnSync(command, args, { stdio: 'inherit' }));
    return;
  }
  if (process.platform === 'win32') throw new Error('The PATH launcher requires POSIX; use a native extension on Windows');
  if (process.env.AC_DOGFOOD_RUN) throw new Error('Already inside a dogfood launch');
  const id = randomUUID();
  const identity = sample(basename(command), id, process.cwd(), 'launch');
  const temp = resolve(tmpdir());
  if (temp.includes(delimiter)) throw new Error('Unsafe PATH separator in temporary directory');
  const bin = mkdtempSync(join(temp, 'ac-dogfood-'));
  let child;
  try {
    makeWrappers(bin);
    safeRecord({ ...identity, ...processMark() }, 'start');
    for (const signal of SIGNALS) process.on(signal, hold);
    child = spawnSync(command, args, { stdio: 'inherit', env: {
      ...process.env, PATH: bin + delimiter + process.env.PATH, AC_DOGFOOD_HOST: identity.host, AC_DOGFOOD_RUN: id,
    } });
    // Ctrl+C or a closed pane is how agents normally go away; only exit codes count as failures.
    safeRecord(identity, 'end', child.signal ? 'signaled' : child.status === 0 ? 'ok' : 'failed');
  } finally {
    for (const signal of SIGNALS) process.removeListener(signal, hold);
    try {
      rmSync(bin, { recursive: true, force: true });
    } catch {
      warnIsolated('failed to clean up temporary launcher directory');
    }
  }
  finish(child);
}

// Print shell-local functions only. No rc file or host settings are changed.
function shell() {
  const script = fileURLToPath(import.meta.url);
  const extension = resolve(dirname(script), 'dogfood-extension.mjs');
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const extArg = quote(extension);
  const nodeBin = quote(process.execPath);
  const scriptArg = quote(script);
  for (const name of hosts) {
    if (name === 'pi') {
      console.log([
        'pi() {',
        '  if [ "${AC_DOGFOOD-}" = 0 ]; then command pi "$@"; return; fi',
        '  local _ac_dir="${PI_CODING_AGENT_DIR:-${HOME-}/.pi/agent}" _ac_inject=1 _ac_cmd=1 _ac_next=0 _ac_arg=""',
        '  for _ac_arg in "$@"; do',
        '    if [ "$_ac_next" = 1 ]; then _ac_dir="$_ac_arg"; _ac_next=0; continue; fi',
        '    case "$_ac_arg" in',
        '      --) break ;;',
        '      --agent-dir) _ac_next=1 ;;',
        '      --agent-dir=*) _ac_dir="${_ac_arg#--agent-dir=}" ;;',
        '      -h|--help|-v|--version|--list-models|--export|--no-extensions|-ne) _ac_inject=0; break ;;',
        '      -*) _ac_cmd=0 ;;',
        '      install|remove|uninstall|update|list|config|auth|mcp) if [ "$_ac_cmd" = 1 ]; then _ac_inject=0; break; fi; _ac_cmd=0 ;;',
        '      *) _ac_cmd=0 ;;',
        '    esac',
        '  done',
        '  if [ "$_ac_inject" = 1 ] && [ ! -f "$_ac_dir/extensions/agentcarry-dogfood.js" ]; then',
        `    AC_DOGFOOD=1 command pi -e ${extArg} "$@"`,
        '  else',
        '    command pi "$@"',
        '  fi',
        '}',
      ].join('\n'));
    } else if (name === 'omp') {
      console.log([
        'omp() {',
        '  if [ "${AC_DOGFOOD-}" = 0 ]; then command omp "$@"; return; fi',
        '  local _ac_prof="${OMP_PROFILE-}" _ac_cfg="${PI_CONFIG_DIR:-.omp}" _ac_dir="" _ac_inject=1 _ac_cmd=1 _ac_next=0 _ac_arg=""',
        '  for _ac_arg in "$@"; do',
        '    if [ "$_ac_next" = 1 ]; then _ac_prof="$_ac_arg"; _ac_next=0; continue; fi',
        '    case "$_ac_arg" in',
        '      --) break ;;',
        '      --profile) _ac_next=1 ;;',
        '      --profile=*) _ac_prof="${_ac_arg#--profile=}" ;;',
        '      -h|--help|-v|--version|--no-extensions|--no-tools|--export|--export=*|--alias|--alias=*) _ac_inject=0; break ;;',
        '      -*) _ac_cmd=0 ;;',
        '      plugin|install|config|auth|auth-broker|auth-gateway|login|token|secrets|models|update|setup|agents|session|skill|ssh|stats|usage|completions|gc|ps|worktree|acp|bash|sh|zsh) if [ "$_ac_cmd" = 1 ]; then _ac_inject=0; break; fi; _ac_cmd=0 ;;',
        '      *) _ac_cmd=0 ;;',
        '    esac',
        '  done',
        '  if [ -n "$_ac_prof" ]; then _ac_dir="${HOME-}/${_ac_cfg#/}/profiles/$_ac_prof/agent"',
        '  elif [ -n "${PI_CODING_AGENT_DIR-}" ]; then _ac_dir="$PI_CODING_AGENT_DIR"',
        '  else _ac_dir="${HOME-}/${_ac_cfg#/}/agent"; fi',
        '  if [ "$_ac_inject" = 1 ] && [ ! -f "$_ac_dir/extensions/agentcarry-dogfood.js" ]; then',
        `    AC_DOGFOOD=1 command omp -e ${extArg} "$@"`,
        '  else',
        '    command omp "$@"',
        '  fi',
        '}',
      ].join('\n'));
    } else {
      console.log(`${name}() { if [ "\${AC_DOGFOOD-}" = 0 ] || [ -n "\${AC_DOGFOOD_RUN-}" ]; then command ${name} "$@"; else command ${nodeBin} ${scriptArg} run ${name} "$@"; fi; }`);
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , mode, command, ...args] = process.argv;
  if (mode === 'run' && command) run(command, args);
  else if (mode === 'report' && !command) console.log(JSON.stringify(report(), null, 2));
  else if (mode === 'shell' && !command) shell();
  else throw new Error('Usage: node evals/dogfood.mjs shell | report | run <agent> [args...]');
}
