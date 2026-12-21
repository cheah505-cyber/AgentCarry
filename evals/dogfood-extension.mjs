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

export default function dogfood(pi, installedHost) {
  const installed = installedHost === 'omp' || installedHost === 'pi';
  if (process.env.AC_DOGFOOD === '0' || (!installed && !enabled() && !process.env.AC_DOGFOOD_RUN)) return;
  let run;
  let session;
  let identity;
  pi.on('before_agent_start', (_, ctx) => {
    if (ctx.agent && ctx.agent.kind !== 'main') return;
    const id = ctx.sessionManager.getSessionId();
    if (session === id) return;
    const host = installed ? installedHost : ctx.agent ? 'omp' : 'pi';
    // Global registration owns the default profile, including when the checkout is also discovered.
    if (!installed && !process.env.PI_CODING_AGENT_DIR && !process.env.PI_CONFIG_DIR &&
        existsSync(join(homedir(), `.${host}/agent/extensions/agentcarry-dogfood.js`))) return;
    session = id;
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
    identity = session = undefined;
  });
}
