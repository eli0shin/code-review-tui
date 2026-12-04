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

// `hc get` answers with the Review Queue terminal's labels; `hc run` starts
// terminal t9.
const fakeHc = `#!/usr/bin/env bun
const env = process.env;
const record = env.FAKE_HERDR_RECORD;
const args = process.argv.slice(2);
await Bun.write(record, (await Bun.file(record).exists() ? await Bun.file(record).text() : '') + JSON.stringify(['hc', ...args]) + '\\n');
if (args[0] === 'get') {
  if (env.FAKE_HC_GET_FAIL) {
    await Bun.stderr.write(JSON.stringify({ error: { kind: 'not_found', message: 'no terminal "' + args.at(-1) + '"' } }) + '\\n');
    process.exit(1);
  }
  if (env.FAKE_HC_GET_MALFORMED) {
    await Bun.stdout.write('not json');
    process.exit(0);
  }
  const labels = env.FAKE_HC_NO_SPACE ? { 'dotfiles.review': '1' } : { 'herdr.space': 'sp1', 'herdr.tab': 'tb1' };
  await Bun.stdout.write(JSON.stringify({ address: args.at(-1), state: 'live', labels }) + '\\n');
}
if (args[0] === 'run') {
  if (env.FAKE_HC_RUN_FAIL) {
    await Bun.stderr.write('herdr-core is not running\\n');
    process.exit(3);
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

// \`review\` never talks to a Horde window; this records any call that does.
const fakeHorde = `#!/usr/bin/env bun
const record = process.env.FAKE_HERDR_RECORD;
await Bun.write(record, (await Bun.file(record).exists() ? await Bun.file(record).text() : '') + JSON.stringify(['horde', ...process.argv.slice(2)]) + '\\n');
`;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'review-herdr-'));
  await mkdir(join(directory, '.git'));
  await writeExecutable('hc', fakeHc);
  await writeExecutable('horde', fakeHorde);
  await writeExecutable(
    'lumen',
    `#!/usr/bin/env bun
await Bun.stdout.write(process.env.FAKE_LUMEN_STDOUT ?? '');
process.exit(Number(process.env.FAKE_LUMEN_EXIT_CODE ?? '0'));
`
  );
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

    expect(await calls()).toEqual([
      ['hc', 'get', '--json', 't7'],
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
        `herdr.tab=${await newTabId()}`,
        '--label',
        'herdr.tab_name=Review #42@widgets',
        '--label',
        'herdr.focus_from=t7',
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
        'pi --prompt "Review $REVIEW_PR_URL"',
      ],
    ]);
  });

  test('opens each action in a tab of its own', async () => {
    const herdr = createAdapter({});

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({ ok: true });
    expect(await herdr.openReviewCommand(pullRequest)).toEqual({ ok: true });

    const tabs = (await calls())
      .flat()
      .filter((value) => String(value).startsWith('herdr.tab='));
    expect(tabs).toHaveLength(2);
    expect(new Set(tabs).size).toBe(2);
  });

  test('opens the configured Diff Command instead of Lumen with the pull request environment', async () => {
    await rm(join(directory, '.git'), { recursive: true });
    const herdr = createAdapter(
      { REVIEW_PR_URL: 'old' },
      {},
      `fish -c 'pr "$REVIEW_PR_URL"'`
    );

    expect(await herdr.openDiff(pullRequest)).toEqual({ ok: true });

    const run = await runCall();
    expect(run).toContain('herdr.tab_name=Diff #42@widgets');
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
      `fish -c 'pr "$REVIEW_PR_URL"'`,
    ]);
  });

  test('runs Lumen and saves its comments without touching any window', async () => {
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
    expect(await runCall()).toContain('herdr.tab_name=Lumen #78@lumen');
    // Horde goes back to the Review Queue Tab when the tab's terminal ends.
    expect((await calls()).map((call) => call.slice(0, 2))).toEqual([
      ['hc', 'get'],
      ['hc', 'run'],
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

  test('refuses a terminal no Horde space holds', async () => {
    const herdr = createAdapter({}, { FAKE_HC_NO_SPACE: '1' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({
      ok: false,
      failure: {
        operation: 'createTab',
        message:
          'This terminal is not in a Horde space. Run review in a Horde tab.',
      },
    });
    expect(await calls()).toEqual([['hc', 'get', '--json', 't7']]);
  });

  test('returns the herdr-core error when the Review Queue terminal cannot be read', async () => {
    const herdr = createAdapter({}, { FAKE_HC_GET_FAIL: '1' });

    expect(await herdr.openReviewCommand(pullRequest)).toEqual({
      ok: false,
      failure: {
        operation: 'createTab',
        message: 'herdr-core CLI failed while trying to create a tab.',
        exitCode: 1,
        stderr:
          '{"error":{"kind":"not_found","message":"no terminal \\"t7\\""}}\n',
      },
    });
    expect(await calls()).toHaveLength(1);
  });

  test('returns malformed terminal data from herdr-core', async () => {
    const herdr = createAdapter({}, { FAKE_HC_GET_MALFORMED: '1' });

    const result = await herdr.openReviewCommand(pullRequest);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.failure.message).toStartWith(
      'herdr-core CLI returned malformed JSON:'
    );
    expect(await calls()).toHaveLength(1);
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

    const later = createAdapter({});
    expect(await later.openReviewCommand(pullRequest)).toEqual({ ok: true });
  });

  test('returns why the herdr-core CLI could not start', async () => {
    const empty = join(directory, 'empty');
    await mkdir(empty);
    const herdr = createAdapter({}, { PATH: empty });

    const result = await herdr.openReviewCommand(pullRequest);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.failure.message).toStartWith(
      'herdr-core CLI could not start:'
    );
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
      ...extraHerdrEnvironment,
    },
  });
}

async function runCall(): Promise<unknown[]> {
  const run = (await calls()).find((call) => call[1] === 'run');
  if (run === undefined) throw new Error('hc run was not called');
  return run;
}

async function newTabId(): Promise<string> {
  const tab = String(
    (await runCall()).find((value) => String(value).startsWith('herdr.tab='))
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
