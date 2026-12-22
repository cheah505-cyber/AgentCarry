import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./dogfood.mjs', import.meta.url));
const extension = new URL('./dogfood-extension.mjs', import.meta.url).href;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'private-dogfood-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'non git');
  const ac = join(root, 'data');
  mkdirSync(dir);
  const env = {
    ...(process.platform === 'win32'
      ? {
          SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
          WINDIR: process.env.WINDIR ?? 'C:\\Windows',
          PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD',
          USERPROFILE: root,
        }
      : {}),
    HOME: root,
    PATH: `${root}${delimiter}${process.env.PATH ?? ''}`,
    AGENTCARRY_HOME: ac,
    AC_DOGFOOD: '1',
  };
  function run(args, cwd = dir, status = 0) {
    const res = spawnSync(process.execPath, args, { env, cwd, encoding: 'utf8', timeout: 10000 });
    assert.equal(res.status, status, res.stderr);
    return res.stdout;
  }
  const report = () => JSON.parse(run([script, 'report']));
  return { root, dir, ac, env, run, report };
}

test('native sessions survive resume without counting turns, failed attempts or subagents as extra sessions', t => {
  const { run, report, ac } = fixture(t);
  const simulate = `import extension from ${JSON.stringify(extension)};
    const events = {};
    extension({on: (name, handler) => events[name] = handler});
    const start = (id, kind) => {
      const ctx = {cwd: process.cwd(), agent: kind && {kind}, sessionManager: {getSessionId: () => id}};
      events.before_agent_start({}, ctx);
      return (toolName, text, isError = false) => events.tool_result({toolName, isError,
        input: {command: 'ac prime --path private-input'}, content: [{type: 'text', text}]}, ctx);
    };
    start('private-child', 'sub');
    start('private-empty');
    events.session_shutdown();
    start('private-id', 'main')('bash', 'private-output', true);
    start('private-id', 'main')('bash', '# AgentCarry Prime Context');
    start('private-id', 'main')('mcp__agentcarry__carry_handoff_save', JSON.stringify({handoffId:'hoff_private'}));
    events.session_shutdown();`;
  for (let n = 0; n < 2; n++) run(['--input-type=module', '-e', simulate]);
  const { sessions, launches } = report();
  assert.deepEqual(launches, []);
  assert.deepEqual(sessions.map(s => [s.host, s.primed, s.closed, s.failed, s.ended, s.fixups, s.drift]), [
    ['pi', false, 'open', 0, true, null, null], ['omp', true, 'handoff', 2, true, null, null],
  ]);
  assert.doesNotMatch(readFileSync(join(ac, 'dogfood-14d.jsonl'), 'utf8'), /private/);
});

test('shell activation works across directories, preserving arguments, stdout, exit and missed AC calls', t => {
  if (process.platform === 'win32') {
    t.skip('[win32-skip] requires POSIX bash + shebang launcher scripts');
    return;
  }
  const { root, dir, env, ac, report, run } = fixture(t);
  const repo = join(root, 'unbound');
  mkdirSync(repo);
  assert.equal(spawnSync('git', ['init', '-qb', 'topic'], { cwd: repo, env }).status, 0);
  writeFileSync(join(root, 'ac'), '#!/bin/sh\ncase "$1" in verify) exit 3;; *) exit 0;; esac\n', { mode: 0o700 });
  writeFileSync(join(root, 'codex'), '#!/bin/sh\nprintf "%s" "$1"\nac prime --changed && ac handoff save --done private-value && ac verify private-task\n', { mode: 0o700 });
  const result = spawnSync('bash', ['-c', 'source <(node "$1" shell); cd "$2"; codex "private body"', 'bash', script, repo], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(result.status, 3, result.stderr);
  assert.equal(result.stdout, 'private body');
  run([script, 'run', process.execPath, '-e', 'process.exit(0)']);
  run([script, 'run', 'private-missing-agent'], dir, 1);
  const { launches, sessions } = report();
  assert.deepEqual(sessions, []);
  assert.deepEqual(launches.map(s => [s.host, s.primed, s.closed, s.verified, s.failed, s.ended]), [
    ['codex', true, 'handoff', false, 2, true], ['other', false, 'open', false, 0, true], ['other', false, 'open', false, 1, true],
  ]);
  assert.notEqual(launches[0].directory, launches[1].directory);
  assert.doesNotMatch(readFileSync(join(ac, 'dogfood-14d.jsonl'), 'utf8'), /private|unbound/);
  assert.deepEqual(readdirSync(dir), []);
  assert.deepEqual(readdirSync(repo), ['.git']);
});

test('IDE hook deduplicates conversation resumes, keeps missing evidence unknown and never copies payloads', t => {
  const { env, dir, report, ac } = fixture(t);
  const hook = fileURLToPath(new URL('./dogfood-hook.mjs', import.meta.url));
  for (const [action, event] of [
    ['start', { conversation_id: 'private-id', prompt: 'private-input' }],
    ['start', { conversationId: 'private-id' }],
    ['start', { session_id: 'private-child', parent_agent_id: 'parent' }],
    ['start', { cwd: 'private-only' }],
    ['end', { sessionId: 'private-id' }],
  ]) {
    const result = spawnSync(process.execPath, [hook, 'cursor-agent', action], {
      env, cwd: dir, input: JSON.stringify(event), encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
  }
  const { sessions, herdrPanes, launches } = report();
  assert.deepEqual(sessions.map(s => [s.host, s.ended, s.primed, s.closed]), [['cursor-agent', true, null, null]]);
  assert.deepEqual([herdrPanes, launches], [[], []]);
  assert.doesNotMatch(readFileSync(join(ac, 'dogfood-14d.jsonl'), 'utf8'), /private/);
});

test('wrapped OpenCode AC calls link the session to the launch id from the same shell environment', t => {
  if (process.platform === 'win32') {
    t.skip('[win32-skip] requires POSIX shebang wrapper scripts');
    return;
  }
  const { root, dir, env, report, run } = fixture(t);
  writeFileSync(join(root, 'ac'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  writeFileSync(join(root, 'opencode'), '#!/bin/sh\nOPENCODE_SESSION_ID=private-session ac prime --changed\n', { mode: 0o700 });
  run([script, 'run', 'opencode'], dir);
  const { sessions, launches } = report();
  assert.deepEqual(sessions.map(s => [s.host, s.launch]), [['opencode', launches[0].session]]);
  assert.deepEqual(launches.map(l => [l.host, l.primed]), [['opencode', true]]);
  assert.doesNotMatch(readFileSync(join(env.AGENTCARRY_HOME, 'dogfood-14d.jsonl'), 'utf8'), /private/);
});

test('refuses a symlink journal before writing to its target', t => {
  if (process.platform === 'win32') {
    t.skip('[win32-skip] requires non-admin POSIX symlink creation semantics');
    return;
  }
  const { env, dir, root, ac } = fixture(t);
  mkdirSync(ac);
  const target = join(root, 'untouched');
  writeFileSync(target, 'original');
  symlinkSync(target, join(ac, 'dogfood-14d.jsonl'));
  const res = spawnSync(process.execPath, [script, 'run', process.execPath, '-e', 'process.exit(0)'], {
    env, cwd: dir, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /\[dogfood\] isolated failure/);
  assert.equal(readFileSync(target, 'utf8'), 'original');
});

test('wrapper preserves the wrapped host exit code when telemetry recording fails', t => {
  if (process.platform === 'win32') {
    t.skip('[win32-skip] requires non-admin POSIX symlink creation semantics');
    return;
  }
  const { env, dir, root, ac } = fixture(t);
  mkdirSync(ac);
  const target = join(root, 'untouched');
  writeFileSync(target, 'original');
  symlinkSync(target, join(ac, 'dogfood-14d.jsonl'));
  for (const exitCode of [0, 42]) {
    const res = spawnSync(
      process.execPath,
      [script, 'run', process.execPath, '-e', `process.exit(${exitCode})`],
      { env, cwd: dir, encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(res.status, exitCode, res.stderr);
    assert.match(res.stderr, /\[dogfood\] isolated failure/);
    assert.doesNotMatch(res.stderr, /private|untouched/);
  }
  assert.equal(readFileSync(target, 'utf8'), 'original');
});

test('wrapper preserves wrapped host exit code even when stderr pipe is closed (B3-R2 L2)', async t => {
  if (process.platform === 'win32') {
    t.skip('[win32-skip] requires non-admin POSIX symlink creation semantics');
    return;
  }
  const { env, dir, root, ac } = fixture(t);
  mkdirSync(ac);
  const target = join(root, 'untouched');
  writeFileSync(target, 'original');
  symlinkSync(target, join(ac, 'dogfood-14d.jsonl'));
  const child = spawn(
    process.execPath,
    [script, 'run', process.execPath, '-e', 'process.exit(42)'],
    { env, cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stderr.destroy();
  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
  assert.equal(exitCode, 42);
  assert.equal(readFileSync(target, 'utf8'), 'original');
});

test('OpenCode plugin is a V2 definition recording each root session once without breaking the host', async t => {
  const { root, ac, run, report } = fixture(t);
  if (process.platform === 'win32') {
    t.diagnostic('[win32-skip] symlink journal refusal sub-check requires non-admin symlink creation; rest of plugin test still runs');
  }
  const plugin = new URL('./dogfood-opencode.mjs', import.meta.url).href;
  const paths = JSON.stringify({ journal: join(ac, 'dogfood-14d.jsonl'), target: join(root, 'untouched') });
  const skipSymlink = process.platform === 'win32';
  const simulate = `import plugin from ${JSON.stringify(plugin)};
    import { readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
    const { journal, target } = ${paths};
    if (!plugin || typeof plugin.id !== 'string' || typeof plugin.setup !== 'function') throw new Error('OpenCode V2 loads only export default { id, setup }');
    const hooks = {};
    const shellHooks = {};
    const queue = [];
    let wake = () => {};
    let subscribed;
    const ctx = { location: { directory: process.cwd() },
      shell: { hook: async (name, handler) => { shellHooks[name] = handler; } },
      session: { hook: async (name, handler) => { hooks[name] = handler; },
        get: async ({ sessionID }) => {
          if (sessionID === 'private-unknown') throw new Error('private-lookup');
          return { parentID: sessionID === 'private-child' ? 'private-root' : undefined };
        } },
      event: { subscribe: ({ signal }) => {
        subscribed = signal;
        return (async function* () {
          for (;;) {
            while (queue.length) yield queue.shift();
            if (signal.aborted) return;
            await new Promise(resolve => { wake = resolve; signal.addEventListener('abort', wake, { once: true }); });
          }
        })();
      } } };
    const cleanup = await plugin.setup(ctx);
    const prompt = sessionID => hooks.prompt({ sessionID });
    const settle = () => new Promise(resolve => setTimeout(resolve));
    for (const id of ['private-root', 'private-root', 'private-child', 'private-unknown']) await prompt(id);
    const shell = shellHooks['create.before'];
    const rootEnv = { AC_DOGFOOD_RUN: 'private-run', AC_DOGFOOD_HOST: 'opencode', HERDR_ENV: '1' };
    shell({ env: rootEnv });
    rootEnv.OPENCODE_SESSION_ID = 'private-root';
    const again = { ...rootEnv };
    shell({ env: again });
    const childEnv = { AC_DOGFOOD_RUN: 'private-run', AC_DOGFOOD_HOST: 'opencode' };
    shell({ env: childEnv });
    childEnv.OPENCODE_SESSION_ID = 'private-child';
    await new Promise(resolve => setTimeout(resolve, 40));
    queue.push({ type: 'session.created', data: { sessionID: 'private-race', parentID: 'private-root' } });
    wake();
    await settle();
    await prompt('private-race');
    for (const sessionID of ['private-race', 'private-child', 'private-root']) queue.push({ type: 'session.deleted', data: { sessionID } });
    wake();
    await settle();
    const before = readFileSync(journal, 'utf8');
    writeFileSync(target, 'original');
    if (!${JSON.stringify(skipSymlink)}) {
      unlinkSync(journal);
      symlinkSync(target, journal);
      await prompt('private-late');
      unlinkSync(journal);
      writeFileSync(journal, before);
    }
    await prompt('private-late');
    const v1 = await plugin.server({ directory: process.cwd() });
    await v1['chat.message']({ sessionID: 'private-v1' });
    cleanup();
    process.env.AC_DOGFOOD = '0';
    await plugin.setup(ctx);
    console.log(JSON.stringify({ hooks: Object.keys(hooks), aborted: subscribed?.aborted }));`;
  assert.deepEqual(JSON.parse(run(['--input-type=module', '-e', simulate])), { hooks: ['prompt'], aborted: true });
  const { sessions } = report();
  assert.deepEqual(sessions.map(s => [s.host, s.ended]), [['opencode', true], ['opencode', false], ['opencode', false], ['opencode', false]]);
  const linked = sessions.find(s => s.ended);
  assert.equal(linked.launch, createHash('sha256').update('opencode:private-run').digest('hex').slice(0, 24));
  assert.equal(linked.surface, 'herdr');
  assert.equal(sessions.find(s => !s.ended).launch, undefined);
  const journal = readFileSync(join(ac, 'dogfood-14d.jsonl'), 'utf8');
  assert.equal(journal.split('\n').filter(line => line.includes('"action":"link"')).length, 1);
  assert.equal(readFileSync(join(root, 'untouched'), 'utf8'), 'original');
  assert.doesNotMatch(journal, /private/);
});

test('shell launch survives hangup, targeted signals and Ctrl+C, recording end only after the agent exits', async t => {
  if (process.platform === 'win32') {
    t.skip('[win32-skip] requires POSIX process groups and signals (process.kill(-pid))');
    return;
  }
  const { root, env, ac, report } = fixture(t);
  const tmp = join(root, 'tmp');
  mkdirSync(tmp);
  const journal = join(ac, 'dogfood-14d.jsonl');
  const entries = () => existsSync(journal)
    ? readFileSync(journal, 'utf8').split('\n').filter(Boolean).map(line => { const { action, result } = JSON.parse(line); return [action, result]; })
    : [];
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function launch(args) {
    // detached: the wrapper leads its own process group, like a job in a terminal that hangs up.
    const child = spawn(process.execPath, [script, 'run', ...args], { env: { ...env, TMPDIR: tmp }, detached: true, stdio: 'ignore' });
    t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
    const exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
    const before = entries().length;
    for (let i = 0; entries().length === before && i < 100; i++) await pause(50);
    await pause(300);
    assert.deepEqual(entries().slice(before), [['start', 'ok']]);
    return { child, exited, entries: () => entries().slice(before), group: signal => process.kill(-child.pid, signal) };
  }
  const stubborn = 'let n = 0; process.on("SIGINT", () => { if (++n > 1) process.exit(3); }); setInterval(() => {}, 1000)';

  const hungUp = await launch(['sleep', '60']);
  hungUp.group('SIGHUP');
  assert.deepEqual(await hungUp.exited, { code: null, signal: 'SIGHUP' });
  assert.deepEqual(hungUp.entries(), [['start', 'ok'], ['end', 'signaled']]);

  const targeted = await launch(['sleep', '60']);
  targeted.child.kill('SIGTERM');
  await pause(400);
  assert.equal(targeted.child.exitCode, null, 'a signal aimed at the wrapper must not end the launch while the agent runs');
  assert.equal(targeted.child.signalCode, null, 'a signal aimed at the wrapper must not end the launch while the agent runs');
  targeted.group('SIGTERM');
  assert.deepEqual(await targeted.exited, { code: null, signal: 'SIGTERM' });
  assert.deepEqual(targeted.entries(), [['start', 'ok'], ['end', 'signaled']]);

  const interrupted = await launch([process.execPath, '-e', stubborn]);
  interrupted.group('SIGINT');
  await pause(400);
  // The agent exits on a second Ctrl+C, so a forwarded copy would wrongly end the launch.
  assert.equal(interrupted.child.exitCode, null, 'Ctrl+C belongs to the agent');
  assert.equal(interrupted.child.signalCode, null, 'Ctrl+C belongs to the agent');
  interrupted.group('SIGTERM');
  assert.deepEqual(await interrupted.exited, { code: null, signal: 'SIGTERM' });
  assert.deepEqual(interrupted.entries(), [['start', 'ok'], ['end', 'signaled']]);

  assert.deepEqual(report().launches.map(l => [l.host, l.ended, l.failed]), [['other', true, 0], ['other', true, 0], ['other', true, 0]]);
  assert.deepEqual(readdirSync(tmp), []);
});

test('report settles launches the journal alone cannot: killed, crashed or pre-reboot wrappers are ended and lost', async t => {
  if (process.platform !== 'linux') {
    t.skip(process.platform === 'win32'
      ? '[win32-skip] requires Linux /proc process markers and POSIX process groups'
      : '[platform-skip] requires Linux /proc process markers and POSIX process groups');
    return;
  }
  const { root, env, ac, report } = fixture(t);
  mkdirSync(ac, { recursive: true });
  const tmp = join(root, 'tmp');
  mkdirSync(tmp);
  const journal = join(ac, 'dogfood-14d.jsonl');
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const lines = () => readFileSync(journal, 'utf8').trim().split('\n');
  const stat = readFileSync('/proc/self/stat', 'utf8');
  const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
  const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const mark = (session, extra) => JSON.stringify({ at: new Date().toISOString(), host: 'other', unit: 'launch', session,
    directory: 'd'.repeat(24), action: 'start', result: 'ok', ...extra });
  // Unmarked (older format), this live process, a reused pid and another boot.
  appendFileSync(journal, [mark('a'.repeat(24)), mark('b'.repeat(24), { pid: process.pid, boot, ticks }),
    mark('c'.repeat(24), { pid: process.pid, boot, ticks: ticks + 1 }), mark('e'.repeat(24), { pid: process.pid, boot: 'another-boot', ticks })].join('\n') + '\n');

  // SIGKILL cannot be held: the wrapper dies before it can write end.
  const child = spawn(process.execPath, [script, 'run', 'sleep', '60'], { env: { ...env, TMPDIR: tmp }, detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
  const exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 100 && lines().length < 5; i++) await pause(50);
  await pause(300);
  child.kill('SIGKILL');
  assert.deepEqual(await exited, { code: null, signal: 'SIGKILL' });

  const rows = report().launches;
  assert.deepEqual(rows.map(l => [l.ended, l.lost ?? false]), [[false, false], [false, false], [true, true], [true, true], [true, true]]);
  // The journal stays an observation log: report never writes an end on its behalf.
  assert.equal(lines().length, 5);
});
