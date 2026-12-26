import { enabled, record, sample } from './dogfood.mjs';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const receipts = {
  prime: /^# AgentCarry Prime Context|"staticPrefixSha256"\s*:/m,
  verify: /^Verification PASSED for task |"passed"\s*:\s*true/m,
  'handoff save': /^Saved handoff hoff_|"handoffId"\s*:\s*"hoff_/m,
  'task done': /^Task \S+ -> done \(rev=|"status"\s*:\s*"done"/m,
};

const INSTALLED_HOSTS_KEY = Symbol.for('agentcarry.dogfood.installedHosts');
const ACTIVE_SESSIONS_KEY = Symbol.for('agentcarry.dogfood.activeSessions');

export function activeAgentDir(host, env = process.env, argv = process.argv) {
  if (host !== 'pi' && host !== 'omp') return null;
  let profile = host === 'omp' ? (env.OMP_PROFILE || '') : '';
  let agentDir = '';
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (arg === '--no-extensions' || (host === 'pi' && arg === '-ne') || (host === 'omp' && arg === '--no-tools')) {
      return null;
    }
    if (host === 'pi' && arg === '--agent-dir' && i + 1 < argv.length) {
      agentDir = argv[++i];
    } else if (host === 'pi' && arg.startsWith('--agent-dir=')) {
      agentDir = arg.slice('--agent-dir='.length);
    } else if (host === 'omp' && arg === '--profile' && i + 1 < argv.length) {
      profile = argv[++i];
    } else if (host === 'omp' && arg.startsWith('--profile=')) {
      profile = arg.slice('--profile='.length);
    }
  }
  const baseHome = env.HOME || env.USERPROFILE || homedir();
  if (host === 'pi') {
    return agentDir || env.PI_CODING_AGENT_DIR || join(baseHome, '.pi', 'agent');
  }
  const configDir = (env.PI_CONFIG_DIR || '.omp').replace(/^\/+/, '');
  if (profile) return join(baseHome, configDir, 'profiles', profile, 'agent');
  if (env.PI_CODING_AGENT_DIR) return env.PI_CODING_AGENT_DIR;
  return join(baseHome, configDir, 'agent');
}

function hasInstalledExtension(host, env = process.env, argv = process.argv) {
  const dir = activeAgentDir(host, env, argv);
  return Boolean(dir && existsSync(join(dir, 'extensions', 'agentcarry-dogfood.js')));
}

export default function dogfood(pi, installedHost) {
  const installed = installedHost === 'omp' || installedHost === 'pi';
  if (process.env.AC_DOGFOOD === '0' || (!installed && !enabled() && !process.env.AC_DOGFOOD_RUN)) return;
  const installedHosts = (globalThis[INSTALLED_HOSTS_KEY] ??= new Set());
  const activeSessions = (globalThis[ACTIVE_SESSIONS_KEY] ??= new Map());
  if (installed) installedHosts.add(installedHost);
  const owner = Symbol('dogfood');
  let run;
  let session;
  let sessionKey;
  let identity;
  pi.on('before_agent_start', (_, ctx) => {
    if (ctx.agent && ctx.agent.kind !== 'main') return;
    const id = ctx.sessionManager.getSessionId();
    if (session === id) return;
    const host = installed ? installedHost : ctx.agent ? 'omp' : 'pi';
    // Global registration owns its active profile/config dir, including when checkout/CLI discovery also loads.
    if (!installed && (installedHosts.has(host) || hasInstalledExtension(host))) return;
    const nextKey = `${host}:${id}`;
    const existingOwner = activeSessions.get(nextKey);
    if (existingOwner && existingOwner !== owner) return;
    if (sessionKey && activeSessions.get(sessionKey) === owner) activeSessions.delete(sessionKey);
    activeSessions.set(nextKey, owner);
    session = id;
    sessionKey = nextKey;
    run = process.env.AC_DOGFOOD_HOST === host && process.env.AC_DOGFOOD_RUN;
    identity = run ? sample(host, run, ctx.cwd, 'launch') : sample(host, id, ctx.cwd);
    if (!run) record(identity, 'start');
  });
  pi.on('tool_result', (event, ctx) => {
    if (!identity || ctx.sessionManager.getSessionId() !== session) return;
    const bash = event.toolName === 'bash';
    // The launcher already records CLI exit statuses, including commands embedded in scripts.
    if (run && bash) return;
    const action = bash
      ? /^(?:ac|agentcarry)\s+(prime|(?:task )?verify|handoff save|task done)\b/.exec(event.input.command)?.[1]?.replace('task verify', 'verify')
      : /(?:^|_)carry_(prime|handoff_save|task_done)$/.exec(event.toolName)?.[1]?.replace('_', ' ');
    if (!action) return;
    const confirmed = event.content.some(c => c.type === 'text' && receipts[action].test(c.text));
    record(identity, action, event.isError ? 'failed' : confirmed ? 'ok' : 'unconfirmed');
  });
  pi.on('session_shutdown', () => {
    if (identity && !run) record(identity, 'end');
    if (sessionKey && activeSessions.get(sessionKey) === owner) activeSessions.delete(sessionKey);
    identity = session = sessionKey = undefined;
  });
}
