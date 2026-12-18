// Session lifecycle only. No transcript access and no tool/prompt hooks.
import { sample, record } from './dogfood.mjs';

const [, , host, action] = process.argv;
if (process.env.AC_DOGFOOD !== '0' && ['start', 'end'].includes(action)) {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    if (text.length + chunk.length > 1024 * 1024) process.exit(0);
    text += chunk;
  }
  let event;
  try { event = JSON.parse(text); } catch { process.exit(0); }
  const id = event?.session_id || event?.sessionId || event?.conversation_id || event?.conversationId
    || (host === 'grok' && process.env.GROK_SESSION_ID);
  if (typeof id === 'string' && id && !event?.parent_agent_id && !event?.parentAgentId) {
    const cwd = typeof event.cwd === 'string' ? event.cwd : process.cwd();
    record(sample(host, id, cwd), action);
  }
}
if (host === 'gemini' || host === 'copilot') process.stdout.write('{}\n');
