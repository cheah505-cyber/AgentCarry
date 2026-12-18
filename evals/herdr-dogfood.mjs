// Herdr protocol 22: one local subscription, no terminal output, prompt or key events.
import { createConnection } from 'node:net';
import { lstatSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { record, sample } from './dogfood.mjs';

const path = process.env.HERDR_SOCKET_PATH || join(homedir(), '.config/herdr/herdr.sock');
let active;

function connect() {
  if (active) return;
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isSocket() || stat.uid !== process.getuid()) throw new Error('Not a local user Herdr socket');
  const key = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
  const panes = new Map();
  function observe(id, name) {
    if (!id) return;
    const agent = name === 'cursor' ? 'cursor-agent' : name === 'antigravity-cli' ? 'agy' : name;
    const previous = panes.get(id);
    if (previous === agent) return;
    if (previous) {
      record(sample(previous, `${key}:${id}`, null, 'herdr'), 'released');
      panes.delete(id);
    }
    if (agent) {
      record(sample(agent, `${key}:${id}`, null, 'herdr'), 'detected');
      panes.set(id, agent);
    }
  }
  const socket = createConnection(path);
  active = socket;
  const send = (stream, method, params) => stream.write(JSON.stringify({ id: method, method, params }) + '\n');
  const subscriptions = ['pane.agent_detected', 'pane.closed', 'pane.exited'].map(type => ({ type }));
  socket.once('connect', () => send(socket, 'events.subscribe', { subscriptions }));
  function onError(error) {
    if (!['ENOENT', 'ECONNRESET', 'EPIPE'].includes(error.code)) throw error;
  }
  function frames(stream) {
    return createInterface({ input: stream }).on('error', onError);
  }
  function parse(line) {
    let frame;
    try { frame = JSON.parse(line); } catch { throw new Error('Invalid Herdr frame'); }
    if (frame.error) throw new Error('Herdr rejected observation request');
    return frame;
  }
  socket.once('close', () => {
    active = undefined;
    // The server may have replaced the socket before the old connection closed.
    if (lstatSync(path, { throwIfNoEntry: false })?.ino === stat.ino) process.exit(1);
    connect();
  });
  let changed = new Set();
  frames(socket).on('line', line => {
    const frame = parse(line);
    if (frame.result?.type === 'subscription_started') {
      // A subscription owns its connection. Seed existing agents on a separate one-shot socket.
      const seed = createConnection(path);
      seed.once('connect', () => send(seed, 'agent.list', {}));
      seed.setTimeout(3000, () => seed.destroy());
      seed.once('close', () => { changed = null; });
      frames(seed).once('line', data => {
        seed.destroy();
        if (active !== socket) return;
        for (const { pane_id, agent } of parse(data).result.agents) {
          if (!changed.has(pane_id)) observe(pane_id, agent);
        }
        changed = null;
      });
      return;
    }
    changed?.add(frame.data.pane_id);
    // Protocol 22 uses dotted subscription names but snake_case event kinds.
    if (frame.event === 'pane_agent_detected') {
      observe(frame.data.pane_id, frame.data.released ? null : frame.data.agent);
    } else if (frame.event === 'pane_exited' || frame.event === 'pane_closed') {
      observe(frame.data.pane_id, null);
    }
  });
}

watch(dirname(path), (type, file) => {
  if (type === 'rename' && file === basename(path)) connect();
});
connect();
