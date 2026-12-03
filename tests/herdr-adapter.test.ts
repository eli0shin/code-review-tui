import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHerdrCliAdapter } from '../src/tools/herdr-adapter.ts';
import type { PullRequestSummary } from '../src/domain/pull-request.ts';

const pullRequest = {
  url: 'https://github.example/acme/widgets/pull/42',
  repository: 'acme/widgets',
  number: 42,
  title: "Keep the caller's data",
  author: 'octocat',
  isDraft: false,
  state: 'open',
  createdAt: '2026-08-20T10:00:00Z',
  updatedAt: '2026-08-21T11:00:00Z',
  additions: 12,
  deletions: 3,
  changedFiles: 2,
  labels: ['review'],
  commentsCount: 4,
} satisfies PullRequestSummary;

const testOwner = `review-test-${process.pid}`;
let directory: string;

type Layout = {
  readonly [field: string]: unknown;
  readonly spaces: {
    readonly [field: string]: unknown;
    readonly name: string;
    readonly tabs: {
      readonly id: string;
      readonly name: string;
      readonly root: unknown;
    }[];
  }[];
};

// herdr-core's layout document as Horde last wrote it. Fields this code does
// not know must survive its writes.
function initialLayout(): Layout {
  return {
    future: { kept: true },
    spaces: [
      {
        id: 'sp1',
        name: 'repo',
        folder: '/repo',
        future: 'space field',
        tabs: [
          {
            id: 'tb1',
            name: '',
            root: {
              id: 'tb1',
              type: 'row',
              children: [
                {
                  id: 'p1',
                  type: 'block',
                  content: { terminal: 't7' },
                  size: { weight: 1 },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

// `hc connect` answers plain JSON-RPC, one request per line, from a state
// file holding the layout document; `hc run` starts terminal t9.
const fakeCore = `#!/usr/bin/env bun
const statePath = process.env.FAKE_CORE_STATE;
const record = process.env.FAKE_HERDR_RECORD;
const env = process.env;
const load = async () => JSON.parse(await Bun.file(statePath).text());
const save = (state) => Bun.write(statePath, JSON.stringify(state));
const note = async (entry) => Bun.write(record, (await Bun.file(record).exists() ? await Bun.file(record).text() : '') + JSON.stringify(entry) + '\\n');
const args = process.argv.slice(2);
if (args[0] === 'connect') {
  if (env.FAKE_CONNECT_FAIL) {
    await Bun.stderr.write(JSON.stringify({ error: { kind: 'unreachable', message: 'no herdr-core at /tmp/hc.sock', hint: 'start it' } }) + '\\n');
    process.exit(2);
  }
  const reply = (id, body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\\n');
  const error = (id, kind, message) => reply(id, { error: { code: -32000, message, data: { kind } } });
  // An event nobody asked for comes first.
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: {} }) + '\\n');
  for await (const line of console) {
    const { id, method, params } = JSON.parse(line);
    await note(['rpc', method, params]);
    const state = await load();
    if (method === 'doc.get') {
      if (env.FAKE_CORE_GET_FAIL) { error(id, 'unavailable', 'herdr-core is shutting down'); continue; }
      reply(id, { result: { value: state.doc, version: state.version } });
    } else if (method === 'doc.set') {
      if (env.FAKE_CORE_SET_FAIL) { error(id, 'io', 'disk full'); continue; }
      if (state.conflicts > 0) {
        // Another screen wrote first: it renamed the space.
        state.conflicts -= 1;
        state.doc.spaces[0].name = 'renamed elsewhere';
        state.version += 1;
        await save(state);
      }
      if (params.version !== state.version) { error(id, 'conflict', 'document "herdr-app" is at version ' + state.version + ', not ' + params.version); continue; }
      state.doc = params.value;
      state.version += 1;
      await save(state);
      reply(id, { result: { version: state.version } });
    } else if (method === 'terminal.get') {
      if (state.terminal === 'removed') { error(id, 'not_found', 'no terminal'); continue; }
      reply(id, { result: { address: params.terminal, state: state.terminal } });
    } else if (method === 'terminal.kill') {
      state.terminal = 'finished';
      await save(state);
      reply(id, { result: {} });
    } else {
      error(id, 'unknown_method', method);
    }
  }
  process.exit(0);
}
await note(['hc', ...args]);
if (args[0] === 'run') {
  if (env.FAKE_HC_RUN_FAIL) {
    await Bun.stderr.write('herdr-core is not running\\n');
    process.exit(3);
  }
  const state = await load();
  if (env.FAKE_WINDOW_ADOPTS) {
    // The window placed the labeled terminal before review did.
    const tab = args.find((value, index) => args[index - 1] === '--label' && value.startsWith('herdr.tab='))?.slice('herdr.tab='.length);
    state.doc.spaces[0].tabs.push({ id: tab, name: '', root: { id: tab, type: 'row', children: [{ id: 'padopted', type: 'block', content: { terminal: 't9' } }] } });
    state.version += 1;
    await save(state);
  }
  if (env.FAKE_HC_EXECUTE) {
    // herdr-core starts the terminal with its own identity.
    const argv = args.slice(args.indexOf('--') + 1);
    const result = Bun.spawnSync(argv, { cwd: args[args.indexOf('--cwd') + 1], env: { ...env, HC_TERMINAL_ID: 't9' } });
    await Bun.stderr.write(result.stderr);
  }
  await Bun.stdout.write(JSON.stringify({ address: 't9', labels: {} }) + '\\n');
}
`;

// Horde mirrors the layout document; \`horde do\` answers like the real CLI.
const fakeHorde = `#!/usr/bin/env bun
const env = process.env;
const record = env.FAKE_HERDR_RECORD;
const args = process.argv.slice(2);
await Bun.write(record, (await Bun.file(record).exists() ? await Bun.file(record).text() : '') + JSON.stringify(['horde', ...args]) + '\\n');
if (env.FAKE_HORDE_DOWN) {
  await Bun.stderr.write('horde: no Herdr window at /tmp/horde.sock: No such file or directory\\n');
  process.exit(2);
}
const reply = async (value, code = 0) => { await Bun.stdout.write(JSON.stringify(value, null, 2) + '\\n'); process.exit(code); };
if (args[0] === 'ls') {
  const { doc } = JSON.parse(await Bun.file(env.FAKE_CORE_STATE).text());
  const terminals = (node) => node.type === 'block' ? [{ terminal: node.content.terminal }] : (node.children ?? []).flatMap(terminals);
  const spaces = env.FAKE_HORDE_NEVER_SHOWS ? [] : doc.spaces.map((space) => ({ id: space.id, name: space.name, machine: null, tabs: space.tabs.map((tab) => ({ id: tab.id, terminals: terminals(tab.root) })) }));
  await reply({ spaces, recent: [] });
}
if (args[0] === 'do' && env.FAKE_HORDE_FAIL === args[1]) {
  await reply({ error: 'no running terminal "t9"' }, 1);
}
await reply({ ok: true });
`;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'review-herdr-'));
  await mkdir(join(directory, '.git'));
  await writeExecutable('hc', fakeCore);
  await writeExecutable('horde', fakeHorde);
  await writeExecutable(
    'lumen',
    `#!/usr/bin/env bun
await Bun.stdout.write(process.env.FAKE_LUMEN_STDOUT ?? '');
process.exit(Number(process.env.FAKE_LUMEN_EXIT_CODE ?? '0'));
`
  );
  await writeState({});
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
  await rm(join('/tmp/review/lumen', testOwner), {
    recursive: true,
    force: true,
  });
  await rm(join(process.cwd(), `HACKED-${process.pid}`), { force: true });
});

describe('herdr-core and Horde adapter contract', () => {
  test('opens the Review Command in a new tab of the Review Queue space with the pull request environment', async () => {
    const herdr = createAdapter({
      KEEP: 'yes',
      REVIEW_PR_TITLE: 'old',
      HC_TERMINAL_ID: 't7',
      HC_SCOPE: 'review-scope',
    });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({ ok: true });

    const tab = await newTabId();
    expect(await calls()).toEqual([
      ['rpc', 'doc.get', { name: 'herdr-app' }],
      [
        'hc',
        'run',
        '--bg',
        '--keep',
        '--no-parent',
        '--json',
        '--cwd',
        directory,
        '--label',
        'herdr.space=sp1',
        '--label',
        `herdr.tab=${tab}`,
        '--',
        '/usr/bin/env',
        'KEEP=yes',
        `REVIEW_PR_TITLE=${pullRequest.title}`,
        `REVIEW_PR_URL=${pullRequest.url}`,
        `REVIEW_PR_REPOSITORY=${pullRequest.repository}`,
        'REVIEW_PR_NUMBER=42',
        `REVIEW_PR_AUTHOR=${pullRequest.author}`,
        'REVIEW_PR_IS_DRAFT=false',
        `REVIEW_PR_STATE=${pullRequest.state}`,
        `REVIEW_PR_CREATED_AT=${pullRequest.createdAt}`,
        `REVIEW_PR_UPDATED_AT=${pullRequest.updatedAt}`,
        '/bin/sh',
        '-c',
        `/bin/sh -c 'pi --prompt "Review $REVIEW_PR_URL"'; horde do agent.focus '{"terminal":"t7"}'`,
      ],
      ['rpc', 'doc.get', { name: 'herdr-app' }],
      ['rpc', 'doc.set', expect.objectContaining({ version: 5 })],
      ['horde', 'ls'],
      ['horde', 'do', 'agent.focus', '{"terminal":"t9"}'],
    ]);
    const layout = initialLayout();
    const added = (await state()).doc.spaces[0]?.tabs.at(1);
    const pane = JSON.stringify(added?.root).match(/"id":"(p[0-9a-f]{32})"/);
    expect(pane).not.toBeNull();
    layout.spaces[0]?.tabs.push({
      id: tab,
      name: 'Review #42@widgets',
      root: {
        id: tab,
        type: 'row',
        children: [
          { id: pane?.[1], type: 'block', content: { terminal: 't9' } },
        ],
      },
    });
    expect(await state()).toEqual({
      doc: layout,
      version: 6,
      conflicts: 0,
      terminal: 'live',
    });
  });

  test('opens the configured Diff Command instead of Lumen with the pull request environment', async () => {
    await rm(join(directory, '.git'), { recursive: true });
    const herdr = createAdapter(
      { REVIEW_PR_URL: 'old' },
      {},
      `fish -c 'pr "$REVIEW_PR_URL"'`
    );

    expect(await herdr.openDiff(pullRequest)).toEqual({ ok: true });

    const run = (await calls())[1] ?? [];
    expect(run.slice(run.indexOf('--') + 1)).toEqual([
      '/usr/bin/env',
      `REVIEW_PR_URL=${pullRequest.url}`,
      `REVIEW_PR_REPOSITORY=${pullRequest.repository}`,
      'REVIEW_PR_NUMBER=42',
      `REVIEW_PR_TITLE=${pullRequest.title}`,
      `REVIEW_PR_AUTHOR=${pullRequest.author}`,
      'REVIEW_PR_IS_DRAFT=false',
      `REVIEW_PR_STATE=${pullRequest.state}`,
      `REVIEW_PR_CREATED_AT=${pullRequest.createdAt}`,
      `REVIEW_PR_UPDATED_AT=${pullRequest.updatedAt}`,
      '/bin/sh',
      '-c',
      `/bin/sh -c 'fish -c '"'"'pr "$REVIEW_PR_URL"'"'"''; horde do agent.focus '{"terminal":"t7"}'`,
    ]);
    expect(await tabNames()).toEqual(['', 'Diff #42@widgets']);
  });

  test('runs Lumen, saves its comments, and refocuses the Review Queue', async () => {
    const destination = join('/tmp/review/lumen', testOwner, 'lumen', '78.txt');
    const herdr = createAdapter(
      {},
      { FAKE_HC_EXECUTE: '1', FAKE_LUMEN_STDOUT: 'lumen comments' }
    );

    expect(
      await herdr.openDiff({
        ...pullRequest,
        repository: `${testOwner}/lumen`,
        number: 78,
      })
    ).toEqual({ ok: true });

    expect(await readFile(destination, 'utf8')).toBe('lumen comments');
    expect(await tabNames()).toEqual(['', 'Lumen #78@lumen']);
    // The tab's terminal ends with its program, so nothing kills it.
    const recorded = await calls();
    expect(recorded[1]?.slice(0, 2)).toEqual(['hc', 'run']);
    expect(recorded[2]).toEqual([
      'horde',
      'do',
      'agent.focus',
      '{"terminal":"t7"}',
    ]);
  });

  test('replaces the saved comments with exact nonempty Lumen stdout', async () => {
    const destination = join(
      '/tmp/review/lumen',
      testOwner,
      'capture',
      '73.txt'
    );
    const testedPullRequest = {
      ...pullRequest,
      repository: `${testOwner}/capture`,
      number: 73,
    };
    await mkdir(join(destination, '..'), { recursive: true });
    await writeFile(destination, 'old comments');

    const first = createAdapter(
      {},
      {
        FAKE_HC_EXECUTE: '1',
        FAKE_LUMEN_STDOUT: 'first comment\n---\nsecond comment',
      }
    );
    expect(await first.openDiff(testedPullRequest)).toEqual({ ok: true });
    expect(await readFile(destination, 'utf8')).toBe(
      'first comment\n---\nsecond comment'
    );

    // The fake starts every terminal as t9, which the first tab still shows.
    await writeState({});
    const second = createAdapter(
      {},
      {
        FAKE_HC_EXECUTE: '1',
        FAKE_LUMEN_STDOUT: 'replacement without a trailing newline',
      }
    );
    expect(await second.openDiff(testedPullRequest)).toEqual({ ok: true });
    expect(await readFile(destination, 'utf8')).toBe(
      'replacement without a trailing newline'
    );
  });

  test('preserves saved comments when Lumen writes no stdout', async () => {
    const destination = join('/tmp/review/lumen', testOwner, 'empty', '74.txt');
    await mkdir(join(destination, '..'), { recursive: true });
    await writeFile(destination, 'keep these comments');
    const herdr = createAdapter(
      {},
      { FAKE_HC_EXECUTE: '1', FAKE_LUMEN_STDOUT: '' }
    );

    expect(
      await herdr.openDiff({
        ...pullRequest,
        repository: `${testOwner}/empty`,
        number: 74,
      })
    ).toEqual({ ok: true });
    expect(await readFile(destination, 'utf8')).toBe('keep these comments');
  });

  test('preserves saved comments when Lumen exits unsuccessfully', async () => {
    const destination = join(
      '/tmp/review/lumen',
      testOwner,
      'failed',
      '75.txt'
    );
    await mkdir(join(destination, '..'), { recursive: true });
    await writeFile(destination, 'keep these comments');
    const herdr = createAdapter(
      {},
      {
        FAKE_HC_EXECUTE: '1',
        FAKE_LUMEN_STDOUT: 'incomplete comments',
        FAKE_LUMEN_EXIT_CODE: '7',
      }
    );

    expect(
      await herdr.openDiff({
        ...pullRequest,
        repository: `${testOwner}/failed`,
        number: 75,
      })
    ).toEqual({ ok: true });
    expect(await readFile(destination, 'utf8')).toBe('keep these comments');
  });

  test('quotes pull request values in the Lumen command', async () => {
    const hacked = join(process.cwd(), `HACKED-${process.pid}`);
    const testedPullRequest = {
      ...pullRequest,
      url: `https://github.example/acme/widgets/pull/42'; touch HACKED-${process.pid}; echo '`,
      repository: `${testOwner}/repo'; touch HACKED-${process.pid}; echo '`,
    };
    const herdr = createAdapter(
      {},
      { FAKE_HC_EXECUTE: '1', FAKE_LUMEN_STDOUT: 'safe' }
    );

    expect(await herdr.openDiff(testedPullRequest)).toEqual({ ok: true });
    expect(await Bun.file(hacked).exists()).toBe(false);
  });

  test('requires a Git or Jujutsu repository for Lumen before starting anything', async () => {
    await rm(join(directory, '.git'), { recursive: true });
    const herdr = createAdapter({});

    expect(await herdr.openDiff(pullRequest)).toEqual({
      ok: false,
      failure: {
        operation: 'createTab',
        message:
          'lumen diff requires review to start inside a Git or Jujutsu repository.',
      },
    });
    expect(await Bun.file(join(directory, 'calls.jsonl')).exists()).toBe(false);
  });

  test('refuses a terminal the layout does not show', async () => {
    const herdr = createAdapter({}, { HC_TERMINAL_ID: 't8' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({
      ok: false,
      failure: {
        operation: 'createTab',
        message:
          'Horde does not show this terminal. Run review in a Horde tab on this computer.',
      },
    });
    expect(await calls()).toEqual([['rpc', 'doc.get', { name: 'herdr-app' }]]);
  });

  test('returns the herdr-core error when the layout cannot be read', async () => {
    const herdr = createAdapter({}, { FAKE_CORE_GET_FAIL: '1' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({
      ok: false,
      failure: {
        operation: 'createTab',
        message: 'herdr-core failed while trying to create a tab.',
        stderr: 'doc.get: herdr-core is shutting down (unavailable)',
      },
    });
  });

  test('returns why hc connect could not reach herdr-core', async () => {
    const herdr = createAdapter({}, { FAKE_CONNECT_FAIL: '1' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({
      ok: false,
      failure: {
        operation: 'createTab',
        message: 'herdr-core failed while trying to create a tab.',
        stderr:
          'doc.get: hc connect ended: no herdr-core at /tmp/hc.sock (unreachable)',
      },
    });
  });

  test('returns the herdr-core error when the terminal cannot start, and allows a later call', async () => {
    const herdr = createAdapter({}, { FAKE_HC_RUN_FAIL: '1' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({
      ok: false,
      failure: {
        operation: 'createTab',
        message: 'herdr-core CLI failed while trying to create a tab.',
        exitCode: 3,
        stderr: 'herdr-core is not running\n',
      },
    });
    expect((await state()).doc).toEqual(initialLayout());

    const later = createAdapter({});
    expect(await later.openReviewCommand(pullRequest)).toEqual({ ok: true });
  });

  test('replays the placement on the newer layout after a conflict', async () => {
    await writeState({ conflicts: 1 });
    const herdr = createAdapter({});

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({ ok: true });

    const { doc, version } = await state();
    expect(version).toBe(7);
    expect(doc.spaces[0]?.name).toBe('renamed elsewhere');
    expect(await tabNames()).toEqual(['', 'Review #42@widgets']);
    expect(
      (await calls()).filter((call) => call[1] === 'doc.set')
    ).toHaveLength(2);
  });

  test('names the tab the window adopted first instead of placing the terminal twice', async () => {
    const herdr = createAdapter({}, { FAKE_WINDOW_ADOPTS: '1' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({ ok: true });

    const tabs = (await state()).doc.spaces[0]?.tabs ?? [];
    expect(tabs).toHaveLength(2);
    expect(tabs[1]).toEqual({
      id: await newTabId(),
      name: 'Review #42@widgets',
      root: {
        id: await newTabId(),
        type: 'row',
        children: [
          { id: 'padopted', type: 'block', content: { terminal: 't9' } },
        ],
      },
    });
  });

  test('ends the started terminal when it cannot be placed in the layout', async () => {
    const herdr = createAdapter({}, { FAKE_CORE_SET_FAIL: '1' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({
      ok: false,
      failure: {
        operation: 'placeTab',
        message:
          'herdr-core failed while trying to place the tab in the layout.',
        stderr: 'doc.set: disk full (io)',
      },
    });
    expect((await calls()).at(-1)).toEqual([
      'rpc',
      'terminal.kill',
      { terminal: 't9' },
    ]);
    expect((await state()).doc).toEqual(initialLayout());
  });

  test('opens the tab with a notice when Horde is not running', async () => {
    const herdr = createAdapter({}, { FAKE_HORDE_DOWN: '1' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({
      ok: true,
      notice:
        'Opened Review #42@widgets, but Horde could not focus it: horde: no Herdr window at /tmp/horde.sock: No such file or directory',
    });
    // The tab is in the layout for when the window opens.
    expect(await tabNames()).toEqual(['', 'Review #42@widgets']);
  });

  test('opens the tab with a notice when Horde cannot focus it', async () => {
    const herdr = createAdapter({}, { FAKE_HORDE_FAIL: 'agent.focus' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({
      ok: true,
      notice:
        'Opened Review #42@widgets, but Horde could not focus it: no running terminal "t9"',
    });
  });

  test('succeeds without focus when the command ends before Horde shows its tab', async () => {
    await writeState({ terminal: 'finished' });
    const herdr = createAdapter({}, { FAKE_HORDE_NEVER_SHOWS: '1' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({ ok: true });

    expect((await calls()).slice(-2)).toEqual([
      ['horde', 'ls'],
      ['rpc', 'terminal.get', { terminal: 't9' }],
    ]);
  });

  test('succeeds without a notice when the command is gone before focus', async () => {
    await writeState({ terminal: 'removed' });
    const herdr = createAdapter({}, { FAKE_HORDE_FAIL: 'agent.focus' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({ ok: true });
  });

  test('requires a herdr-core terminal', () => {
    expect(() =>
      createHerdrCliAdapter({
        reviewCommand: 'true',
        workingDirectory: directory,
        environment: {},
        herdrEnvironment: { PATH: process.env.PATH },
      })
    ).toThrow('Run review inside a Horde tab.');
  });
});

function createAdapter(
  environment: NodeJS.ProcessEnv,
  extraHerdrEnvironment: NodeJS.ProcessEnv = {},
  diffCommand?: string
) {
  return createHerdrCliAdapter({
    reviewCommand: 'pi --prompt "Review $REVIEW_PR_URL"',
    diffCommand,
    workingDirectory: directory,
    environment,
    herdrEnvironment: {
      PATH: `${directory}:${process.env.PATH ?? ''}`,
      HC_TERMINAL_ID: 't7',
      FAKE_HERDR_RECORD: join(directory, 'calls.jsonl'),
      FAKE_CORE_STATE: join(directory, 'core.json'),
      ...extraHerdrEnvironment,
    },
  });
}

type CoreState = {
  readonly doc: Layout;
  readonly version: number;
  readonly conflicts: number;
  readonly terminal: 'live' | 'finished' | 'removed';
};

async function writeState(overrides: Partial<CoreState>): Promise<void> {
  await writeFile(
    join(directory, 'core.json'),
    JSON.stringify({
      doc: initialLayout(),
      version: 5,
      conflicts: 0,
      terminal: 'live',
      ...overrides,
    })
  );
}

async function state(): Promise<CoreState> {
  const value: unknown = JSON.parse(
    await readFile(join(directory, 'core.json'), 'utf8')
  );
  if (!isCoreState(value)) throw new Error('fake core state is malformed');
  return value;
}

function isCoreState(value: unknown): value is CoreState {
  return (
    typeof value === 'object' &&
    value !== null &&
    'doc' in value &&
    typeof value.doc === 'object' &&
    value.doc !== null &&
    'spaces' in value.doc &&
    Array.isArray(value.doc.spaces)
  );
}

async function tabNames(): Promise<string[]> {
  return ((await state()).doc.spaces[0]?.tabs ?? []).map((tab) => tab.name);
}

async function newTabId(): Promise<string> {
  const run = (await calls()).find((call) => call[1] === 'run') ?? [];
  const tab = String(
    run.find((value) => String(value).startsWith('herdr.tab='))
  );
  const id = tab.replace('herdr.tab=', '');
  expect(id).toMatch(/^tb[0-9a-f]{32}$/);
  return id;
}

async function calls(): Promise<unknown[][]> {
  const lines = (await readFile(join(directory, 'calls.jsonl'), 'utf8'))
    .trim()
    .split('\n');
  return lines.map(parseCall);
}

function parseCall(line: string): unknown[] {
  const value: unknown = JSON.parse(line);
  if (!Array.isArray(value)) throw new Error('fake call is not an array');
  return value;
}

async function writeExecutable(name: string, contents: string): Promise<void> {
  const path = join(directory, name);
  await writeFile(path, contents);
  await chmod(path, 0o755);
}
