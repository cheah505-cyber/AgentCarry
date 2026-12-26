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
  const result = spawnSync('bash', ['-c', 'eval "$(node "$1" shell)"; cd "$2"; codex "private body"', 'bash', script, repo], { cwd: dir, env, encoding: 'utf8' });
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

test('pi and omp shell activation prefers global extensions, keeps subcommands native, and falls back for custom dirs', t => {
  if (process.platform === 'win32') {
    t.skip('[win32-skip] requires POSIX bash/zsh shell functions');
    return;
  }
  const { root, dir, env } = fixture(t);
  const cleanEnv = { ...env };
  delete cleanEnv.AC_DOGFOOD;
  const extPath = fileURLToPath(new URL('./dogfood-extension.mjs', import.meta.url));
  const stub = '#!/bin/sh\nprintf "%s|%s\\n" "${AC_DOGFOOD-<unset>}" "$*"\n';
  writeFileSync(join(root, 'pi'), stub, { mode: 0o700 });
  writeFileSync(join(root, 'omp'), stub, { mode: 0o700 });

  const shells = ['bash'];
  if (spawnSync('zsh', ['--version'], { encoding: 'utf8' }).status === 0) shells.push('zsh');

  for (const sh of shells) {
    const home = join(root, `home-${sh}`);
    const custom = join(root, `custom-${sh}`);
    const customWithExt = join(root, `custom-ext-${sh}`);
    mkdirSync(home, { recursive: true });
    mkdirSync(custom, { recursive: true });
    mkdirSync(join(customWithExt, 'extensions'), { recursive: true });
    writeFileSync(join(customWithExt, 'extensions', 'agentcarry-dogfood.js'), '// custom\n');
    const shEnv = { ...cleanEnv, HOME: home };

    const invoke = cmd => {
      const res = spawnSync(sh, ['-u', '-c', `eval "$(node "$1" shell)"; ${cmd}`, sh, script], {
        cwd: dir, env: shEnv, encoding: 'utf8', timeout: 10000,
      });
      assert.equal(res.status, 0, `${sh} (${cmd}): ${res.stderr}`);
      return res.stdout.trim();
    };

    // Without global extension: sessions fall back to tracked dogfood-extension.mjs, native subcommands/flags do not.
    assert.equal(invoke('pi'), `1|-e ${extPath}`);
    assert.equal(invoke('pi -p list'), `1|-e ${extPath} -p list`);
    assert.equal(invoke('pi -- list'), `1|-e ${extPath} -- list`);
    for (const sub of ['list', 'install pkg', 'remove pkg', 'uninstall pkg', 'update', 'config', 'auth status', 'mcp list', '--help', '-h', '--version', '-v', '--list-models', '--no-extensions', '-ne']) {
      assert.equal(invoke(`pi ${sub}`), `<unset>|${sub}`, `${sh}: pi ${sub}`);
    }
    assert.equal(invoke(`pi --agent-dir "${custom}" list`), `<unset>|--agent-dir ${custom} list`);

    assert.equal(invoke('omp'), `1|-e ${extPath}`);
    assert.equal(invoke('omp -p plugin'), `1|-e ${extPath} -p plugin`);
    for (const sub of ['plugin list', 'config path', 'auth --help', 'models', '--help', '--version', '--no-extensions', '--no-tools']) {
      assert.equal(invoke(`omp ${sub}`), `<unset>|${sub}`, `${sh}: omp ${sub}`);
    }
    assert.equal(invoke('omp --profile work config path'), '<unset>|--profile work config path');

    // With global extensions installed: default sessions invoke native binary without -e.
    mkdirSync(join(home, '.pi', 'agent', 'extensions'), { recursive: true });
    writeFileSync(join(home, '.pi', 'agent', 'extensions', 'agentcarry-dogfood.js'), '// pi\n');
    mkdirSync(join(home, '.omp', 'agent', 'extensions'), { recursive: true });
    writeFileSync(join(home, '.omp', 'agent', 'extensions', 'agentcarry-dogfood.js'), '// omp\n');
    mkdirSync(join(home, '.omp', 'profiles', 'with-ext', 'agent', 'extensions'), { recursive: true });
    writeFileSync(join(home, '.omp', 'profiles', 'with-ext', 'agent', 'extensions', 'agentcarry-dogfood.js'), '// profile\n');

    assert.equal(invoke('pi'), '<unset>|');
    assert.equal(invoke('pi "hello world"'), '<unset>|hello world');
    assert.equal(invoke('pi list'), '<unset>|list');
    assert.equal(invoke('omp'), '<unset>|');
    assert.equal(invoke('omp "hello world"'), '<unset>|hello world');
    assert.equal(invoke('omp plugin list'), '<unset>|plugin list');

    // Custom agent dir / profile without agentcarry-dogfood.js still falls back to -e; with it skips -e.
    assert.equal(invoke(`PI_CODING_AGENT_DIR="${custom}" pi`), `1|-e ${extPath}`);
    assert.equal(invoke(`pi --agent-dir "${custom}"`), `1|-e ${extPath} --agent-dir ${custom}`);
    assert.equal(invoke(`pi --agent-dir "${customWithExt}"`), `<unset>|--agent-dir ${customWithExt}`);
    assert.equal(invoke(`PI_CODING_AGENT_DIR="${custom}" omp`), `1|-e ${extPath}`);
    assert.equal(invoke('PI_CONFIG_DIR=.custom-omp omp'), `1|-e ${extPath}`);
    assert.equal(invoke('OMP_PROFILE=work omp'), `1|-e ${extPath}`);
    assert.equal(invoke('omp --profile work'), `1|-e ${extPath} --profile work`);
    assert.equal(invoke('omp --profile=work'), `1|-e ${extPath} --profile=work`);
    assert.equal(invoke('omp --profile with-ext'), '<unset>|--profile with-ext');
  }
});

test('AC_DOGFOOD=0 disables shell activation, direct run launcher, and installed extensions; nested launches pass through', t => {
  if (process.platform === 'win32') {
    t.skip('[win32-skip] requires POSIX shell wrappers');
    return;
  }
  const { root, dir, env, report } = fixture(t);
  writeFileSync(join(root, 'ac'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  writeFileSync(join(root, 'pi'), '#!/bin/sh\nprintf "%s|%s\\n" "${AC_DOGFOOD-<unset>}" "$*"\n', { mode: 0o700 });
  writeFileSync(join(root, 'omp'), '#!/bin/sh\nprintf "%s|%s\\n" "${AC_DOGFOOD-<unset>}" "$*"\n', { mode: 0o700 });
  writeFileSync(join(root, 'codex'), '#!/bin/sh\nprintf "%s|%s|%s\\n" "${AC_DOGFOOD-<unset>}" "${AC_DOGFOOD_RUN-<unset>}" "$*"\nac prime --changed\n', { mode: 0o700 });

  const shRun = cmd => {
    const res = spawnSync('bash', ['-u', '-c', `eval "$(node "$1" shell)"; ${cmd}`, 'bash', script], {
      cwd: dir, env: { ...env, AC_DOGFOOD: '1' }, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };

  // AC_DOGFOOD=0 must never be overwritten to 1 or inject -e / wrap launchers.
  assert.equal(shRun('AC_DOGFOOD=0 pi'), '0|');
  assert.equal(shRun('AC_DOGFOOD=0 omp'), '0|');
  assert.equal(shRun('AC_DOGFOOD=0 codex mcp list'), '0|<unset>|mcp list');
  // Direct `dogfood.mjs run` also honors AC_DOGFOOD=0 without recording.
  const direct = spawnSync(process.execPath, [script, 'run', 'codex', 'mcp', 'list'], {
    cwd: dir, env: { ...env, AC_DOGFOOD: '0' }, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(direct.stdout.trim(), '0|<unset>|mcp list');
  // Nested shell wrapper inside an existing launch passes through verbatim instead of throwing.
  assert.equal(shRun('AC_DOGFOOD_RUN=existing codex mcp list'), '1|existing|mcp list');
  // Installed extension honors AC_DOGFOOD=0 too.
  const extDisabled = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import extension from ${JSON.stringify(extension)};
    const events = {};
    extension({ on: (name, handler) => { events[name] = handler; } }, 'pi');
    if (Object.keys(events).length !== 0) throw new Error('expected no listeners when AC_DOGFOOD=0');
  `], { cwd: dir, env: { ...env, AC_DOGFOOD: '0' }, encoding: 'utf8', timeout: 10000 });
  assert.equal(extDisabled.status, 0, extDisabled.stderr);

  assert.deepEqual(report(), { sessions: [], launches: [], herdrPanes: [] });
  // Normal codex subcommand invocation still forwards verbatim args and records a launch.
  assert.match(shRun('codex mcp list'), /^1\|[^|]+\|mcp list$/);
  const { launches } = report();
  assert.deepEqual(launches.map(l => [l.host, l.primed, l.ended]), [['codex', true, true]]);
});

test('dogfood extension deduplicates installed/fallback registrations and honors custom agent dirs and profiles', t => {
  const { root, dir, env, report } = fixture(t);
  mkdirSync(join(root, '.pi', 'agent', 'extensions'), { recursive: true });
  writeFileSync(join(root, '.pi', 'agent', 'extensions', 'agentcarry-dogfood.js'), '// pi\n');
  mkdirSync(join(root, '.omp', 'agent', 'extensions'), { recursive: true });
  writeFileSync(join(root, '.omp', 'agent', 'extensions', 'agentcarry-dogfood.js'), '// omp\n');

  const execExt = (code, extraEnv = {}) => {
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      cwd: dir, env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(res.status, 0, res.stderr);
  };

  // 1) Installed + fallback loaded in the same process (even under custom PI_CODING_AGENT_DIR) -> records once.
  execExt(`
    import extension from ${JSON.stringify(extension)};
    const listeners = [];
    const makePi = () => {
      const h = {};
      listeners.push(h);
      return { on: (name, fn) => { h[name] = fn; } };
    };
    extension(makePi());
    extension(makePi(), 'pi');
    const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'dedup-pi' } };
    for (const h of listeners) h.before_agent_start?.({}, ctx);
    for (const h of listeners) h.tool_result?.({ toolName: 'bash', isError: true, input: { command: 'ac prime' }, content: [{ type: 'text', text: 'err' }] }, ctx);
    for (const h of listeners) h.session_shutdown?.();
  `, { PI_CODING_AGENT_DIR: join(root, 'custom-pi') });

  // 2) Two fallback copies in the same process -> records once.
  execExt(`
    import extension from ${JSON.stringify(extension)};
    const listeners = [];
    const makePi = () => {
      const h = {};
      listeners.push(h);
      return { on: (name, fn) => { h[name] = fn; } };
    };
    extension(makePi());
    extension(makePi());
    const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'dedup-fallback-pi' } };
    for (const h of listeners) h.before_agent_start?.({}, ctx);
    for (const h of listeners) h.tool_result?.({ toolName: 'bash', isError: true, input: { command: 'ac prime' }, content: [{ type: 'text', text: 'err' }] }, ctx);
    for (const h of listeners) h.session_shutdown?.();
  `, { PI_CODING_AGENT_DIR: join(root, 'empty-pi') });

  // 3) Fallback alone with default global ext on disk -> yields to global ext (records nothing).
  execExt(`
    import extension from ${JSON.stringify(extension)};
    const h = {};
    extension({ on: (name, fn) => { h[name] = fn; } });
    const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'yield-pi' } };
    h.before_agent_start({}, ctx);
    h.session_shutdown();
  `);

  // 4) Fallback alone with --agent-dir pointing to custom dir without agentcarry-dogfood.js -> records session.
  execExt(`
    import extension from ${JSON.stringify(extension)};
    process.argv.push('--agent-dir', ${JSON.stringify(join(root, 'empty-pi'))});
    const h = {};
    extension({ on: (name, fn) => { h[name] = fn; } });
    const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'custom-agent-dir-pi' } };
    h.before_agent_start({}, ctx);
    h.session_shutdown();
  `);

  // 5) Fallback alone with OMP_PROFILE / --profile pointing to isolated profile without agentcarry-dogfood.js -> records session.
  execExt(`
    import extension from ${JSON.stringify(extension)};
    const h = {};
    extension({ on: (name, fn) => { h[name] = fn; } });
    const ctx = { cwd: process.cwd(), agent: { kind: 'main' }, sessionManager: { getSessionId: () => 'custom-profile-omp' } };
    h.before_agent_start({}, ctx);
    h.session_shutdown();
  `, { OMP_PROFILE: 'work' });

  const { sessions } = report();
  assert.deepEqual(sessions.map(s => [s.host, s.failed, s.ended]), [
    ['pi', 1, true],
    ['pi', 1, true],
    ['pi', 0, true],
    ['omp', 0, true],
  ]);
});
