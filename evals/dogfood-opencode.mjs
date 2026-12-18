// Source of ~/.config/opencode/plugins/agentcarry-dogfood.js, which only re-exports this module.
import { sample, record } from './dogfood.mjs';

// OpenCode 1.x calls server() and uses the returned hooks.
export const AgentCarryDogfood = async ({ directory }) => {
  if (process.env.AC_DOGFOOD === '0') return {};
  const children = new Set();
  const seen = new Set();
  return {
    event: async ({ event }) => {
      const info = event.properties?.info;
      if (event.type === 'session.created' && info?.parentID) children.add(info.id);
      if (event.type === 'session.deleted' && info?.id) {
        children.delete(info.id);
        if (seen.delete(info.id)) record(sample('opencode', info.id, directory), 'end');
      }
    },
    'chat.message': async ({ sessionID }) => {
      if (!sessionID || children.has(sessionID) || seen.has(sessionID)) return;
      record(sample('opencode', sessionID, directory), 'start');
      seen.add(sessionID);
    },
  };
};

// OpenCode 2.x reads only the default export's id and setup(), ignoring server().
// A throwing hook would block prompt admission, so tracing failures are dropped here.
export default {
  id: 'agentcarry.dogfood',
  server: AgentCarryDogfood,
  async setup({ location, session, event, shell }) {
    if (process.env.AC_DOGFOOD === '0') return;
    const { directory } = location;
    const children = new Set();
    const seen = new Set();
    const links = new Map();
    const controller = new AbortController();
    (async () => {
      for await (const { type, data, properties } of event.subscribe({ types: ['session.created', 'session.deleted'], signal: controller.signal })) {
        const { sessionID, parentID } = data ?? properties?.info ?? {};
        if (!sessionID) continue;
        try {
          if (type === 'session.created' && parentID) children.add(sessionID);
          if (type === 'session.deleted') {
            children.delete(sessionID);
            links.delete(sessionID);
            if (seen.delete(sessionID)) record(sample('opencode', sessionID, directory), 'end');
          }
        } catch {}
      }
    })().catch(() => {});
    // OpenCode fills OPENCODE_SESSION_ID into this same env object right after create.before returns, so
    // read it on the next turn. Retry briefly in case the host's effect scheduling delays that write.
    try {
      await shell?.hook?.('create.before', event => {
        const env = event?.env;
        let attempts = 0;
        const capture = () => {
          const sessionID = env?.OPENCODE_SESSION_ID;
          if (sessionID === undefined && ++attempts < 20) {
            const retry = setTimeout(capture, 5);
            retry.unref?.();
            return;
          }
          if (!sessionID || !seen.has(sessionID)) return;
          const run = env.AC_DOGFOOD_RUN;
          if (!run || env.AC_DOGFOOD_HOST !== 'opencode' || links.get(sessionID) === run) return;
          try {
            record(sample('opencode', sessionID, directory, 'session', env), 'link');
            links.set(sessionID, run);
          } catch {}
        };
        const timer = setTimeout(capture, 0);
        timer.unref?.();
      });
    } catch {}
    await session.hook('prompt', async ({ sessionID }) => {
      if (!sessionID || seen.has(sessionID)) return;
      // Reserve before awaiting so concurrent admissions cannot record one session twice.
      seen.add(sessionID);
      let child = children.has(sessionID);
      if (!child) {
        try { child = Boolean((await session.get({ sessionID })).parentID); } catch {}
      }
      if (child) {
        children.add(sessionID);
        seen.delete(sessionID);
        return;
      }
      try { record(sample('opencode', sessionID, directory), 'start'); } catch { seen.delete(sessionID); }
    });
    return () => controller.abort();
  },
};
