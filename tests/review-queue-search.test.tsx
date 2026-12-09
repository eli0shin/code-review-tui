import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testRender } from '@opentui/react/test-utils';
import { notifyManager } from '@tanstack/react-query';
import { act } from 'react';
import { ReviewQueuePage } from '../src/app.tsx';
import { loadReviewConfiguration } from '../src/configuration/index.ts';
import { createGitHubCliAdapter } from '../src/github/cli-adapter.ts';
import type { CurrentRepositoryResult } from '../src/github/current-repository.ts';
import type { PullRequestList } from '../src/github/types.ts';
import type { Herdr } from '../src/tools/types.ts';
import { trackIntervals } from './refresh-intervals.ts';

notifyManager.setScheduler(queueMicrotask);
notifyManager.setNotifyFunction(act);

const configuredSearch = 'is:pr review-requested:@me state:open -is:draft';
const editedSearch = 'is:pr state:open is:draft label:"needs review"';
const editedArguments = [
  'is:pr',
  'state:open',
  'is:draft',
  'label:needs review',
];
const unusedHerdr = {
  async openDiff() {
    throw new Error('No diff expected');
  },
  async openReviewCommand() {
    throw new Error('No Review Command expected');
  },
} satisfies Herdr;

let directory: string;
let originalPath: string | undefined;
const views: Awaited<ReturnType<typeof testRender>>[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'review-search-'));
  originalPath = process.env.PATH;
  // One fake serves ghp's searches and gh's other commands.
  const fake = `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { tokenizeSearch } from ${JSON.stringify(join(process.cwd(), 'src/configuration/index.ts'))};
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(directory, 'calls.jsonl'))}, JSON.stringify(argv) + '\\n');
const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const result = (value, error = null) => JSON.stringify({ value, fetchedAt: 1, stale: value === null, error });
const page = (nodes, pageInfo) => result({ nodes: nodes.map((node) => ({ additions: 1, deletions: 0, changedFiles: 1, reviewDecision: '', reviews: [], statusCheckRollup: [], ...node })), pageInfo, stacks: true });
if (argv[0] === 'api' && argv[1] === 'graphql') {
  const text = argv.find((arg) => arg.startsWith('searchQuery=')).slice('searchQuery='.length);
  const after = argv.find((arg) => arg.startsWith('after='));
  appendFileSync(${JSON.stringify(join(directory, 'repository-searches.jsonl'))}, JSON.stringify([text, after ?? null]) + '\\n');
  const names = !text.includes('repos:test') ? ['acme/widgets'] : after ? ['other/service'] : ['acme/widgets', 'acme/api', 'acme/widgets'];
  console.log(JSON.stringify({ data: { search: {
    nodes: names.map((nameWithOwner) => ({ repository: { nameWithOwner } })),
    pageInfo: text.includes('repos:test') && !after ? { hasNextPage: true, endCursor: 'repositories-page-one' } : { hasNextPage: false, endCursor: null },
  } } }));
} else if (argv[0] === 'search') {
  const text = argv[1];
  const end = text.lastIndexOf(' ) type:pr');
  const parsed = tokenizeSearch(text.slice(2, end));
  if (!parsed.ok) throw new Error(parsed.problem);
  const repository = text.slice(end + ' ) type:pr'.length).trim();
  const search = [...parsed.value, ...(repository ? [repository] : [])];
  appendFileSync(${JSON.stringify(join(directory, 'searches.jsonl'))}, JSON.stringify(search) + '\\n');
  if (search.includes('slow:test') && !search.includes('repo:acme/widgets')) await Bun.sleep(30_000);
  if (search.includes('empty:test')) {
    console.log(page([], { hasNextPage: false, endCursor: null }));
    process.exit(0);
  }
  if (search.includes('bad:query')) {
    console.log(result(null, 'Unsupported search qualifier'));
    process.exit(3);
  }
  const after = option('--after');
  const modeFile = ${JSON.stringify(join(directory, 'mode'))};
  const mode = existsSync(modeFile) ? readFileSync(modeFile, 'utf8') : '';
  if (after && mode === 'slow') await Bun.sleep(30_000);
  if (after && mode === 'error') { console.log(result(null, 'Page search failed')); process.exit(3); }
  const paginated = search.includes('page:test');
  const nodes = paginated ? (after && mode === 'empty' ? [] : [1, 2].map((row) => ({
    number: (after ? 20 : 10) + row, title: 'Page ' + (after ? 2 : 1) + ' PR ' + row,
    author: { login: 'octocat' }, isDraft: false, state: 'OPEN',
    createdAt: '2026-08-20T10:00:00Z', updatedAt: '2026-08-21T10:00:00Z',
    url: 'https://github.com/acme/widgets/pull/' + ((after ? 20 : 10) + row), repository: { nameWithOwner: 'acme/widgets' },
    labels: { nodes: [] }, comments: { totalCount: 0 }, stack: null
  }))) : [{
    number: 7, title: (search.includes('repo:acme/widgets') ? 'Scoped ' : '') + (search.includes('author:@me') ? 'Authored PR' : search.includes('is:draft') ? 'Draft PR' : 'Configured PR'),
    author: { login: 'octocat' }, isDraft: search.includes('is:draft'), state: 'open',
    createdAt: '2026-08-20T10:00:00Z', updatedAt: '2026-08-21T10:00:00Z',
    url: 'https://github.com/acme/widgets/pull/7', repository: { nameWithOwner: 'acme/widgets' },
    labels: { nodes: [] }, comments: { totalCount: 0 }, stack: null
  }];
  console.log(page(nodes, { hasNextPage: paginated && !after, endCursor: paginated && !after ? 'page-one-end' : null }));
}
`;
  for (const name of ['gh', 'ghp']) {
    await Bun.write(join(directory, name), fake);
    await chmod(join(directory, name), 0o755);
  }
  process.env.PATH = `${directory}:${originalPath ?? ''}`;
  await Bun.write(
    join(directory, 'review', 'config.json'),
    JSON.stringify({
      github: { search: configuredSearch },
      reviewCommand: 'unused',
      config: { updateBehavior: 'off' },
    })
  );
});

afterEach(async () => {
  act(() => {
    for (const view of views.splice(0)) view.renderer.destroy();
  });
  jest.restoreAllMocks();
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
  await rm(directory, { recursive: true, force: true });
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

async function renderQueue(
  loadCurrentRepository?: (
    signal: AbortSignal
  ) => Promise<CurrentRepositoryResult>
) {
  const loaded = await loadReviewConfiguration({ XDG_CONFIG_HOME: directory });
  if (!loaded.ok) throw new Error(loaded.failure.problem);
  const config = loaded.value;
  const adapter = createGitHubCliAdapter(config.githubSearch);
  const loadReviewQueue = jest.fn(adapter.loadReviewQueue);
  const onQuit = jest.fn();
  const view = await testRender(
    <ReviewQueuePage
      github={{ ...adapter, loadReviewQueue }}
      githubSearchText={config.githubSearchText}
      repositorySearchText={config.githubRepositorySearchText}
      pageSize={config.pageSize}
      loadCurrentRepository={loadCurrentRepository}
      herdr={unusedHerdr}
      keyBindings={config.keyBindings}
      refreshIntervalMinutes={config.refreshIntervalMinutes}
      onQuit={onQuit}
    />,
    { width: 100, height: 24, exitOnCtrlC: false }
  );
  // The real child processes need wall-clock time, not just renderer flushes.
  view.waitForFrame = async (predicate) => {
    for (let pass = 0; pass < 200; pass += 1) {
      await act(async () => {
        await Bun.sleep(5);
        await view.renderOnce();
      });
      const frame = view.captureCharFrame();
      if (await predicate(frame)) return frame;
    }
    throw new Error(
      `Timed out waiting for gh and renderer:\n${view.captureCharFrame()}`
    );
  };
  views.push(view);
  return { view, onQuit, loadReviewQueue };
}

// The list a recorded search belongs to. Both lists load, whichever is shown.
function searchList(text: string): PullRequestList {
  return text.includes('author:@me') ? 'authored' : 'reviewQueue';
}

async function searches(list: PullRequestList): Promise<string[][]> {
  return (await allSearches()).filter(
    (search) => searchList(search.join(' ')) === list
  );
}

async function allSearches(): Promise<string[][]> {
  return (await Bun.file(join(directory, 'searches.jsonl')).text())
    .trim()
    .split('\n')
    .map((line) => {
      const search: unknown = JSON.parse(line);
      if (
        !Array.isArray(search) ||
        !search.every((term: unknown) => typeof term === 'string')
      ) {
        throw new Error('Expected recorded search arguments');
      }
      return search;
    });
}

async function replaceQuery(
  view: Awaited<ReturnType<typeof testRender>>,
  query: string
) {
  await act(async () => view.mockInput.pressKey('a', { ctrl: true }));
  await act(async () => view.mockInput.pressKey('k', { ctrl: true }));
  await act(async () => view.mockInput.typeText(query));
}

async function calls(): Promise<string[][]> {
  return (await Bun.file(join(directory, 'calls.jsonl')).text())
    .trim()
    .split('\n')
    .map((line) => {
      const value: unknown = JSON.parse(line);
      if (
        !Array.isArray(value) ||
        !value.every((part: unknown) => typeof part === 'string')
      )
        throw new Error('Expected argv');
      return value;
    });
}

async function pageRequests(list: PullRequestList) {
  return (await calls()).filter(
    (argv) => argv[0] === 'search' && searchList(argv[1] ?? '') === list
  );
}

function optionOf(argv: readonly string[] | undefined, name: string) {
  return argv?.includes(name) ? argv[argv.indexOf(name) + 1] : undefined;
}

async function configurePages(keyBindings?: Record<string, string[]>) {
  await Bun.write(
    join(directory, 'review', 'config.json'),
    JSON.stringify({
      github: { search: 'is:pr page:test state:open', pageSize: 2 },
      reviewCommand: 'unused',
      config: { updateBehavior: 'off' },
      keyBindings,
    })
  );
}

async function finishRefresh(view: Awaited<ReturnType<typeof testRender>>) {
  await view.waitForFrame(
    (frame) => frame.includes('updated') && !frame.includes('refreshing…')
  );
}

test('repo scope is shared by both lists and refreshes, separate from edits, and resets on restart', async () => {
  const file = Bun.file(join(directory, 'review', 'config.json'));
  const originalConfig = await file.text();
  const loadCurrentRepository = jest.fn(async () => ({
    ok: true as const,
    repository: { nameWithOwner: 'acme/widgets', hostname: 'github.com' },
  }));
  const intervals = trackIntervals();
  const { view } = await renderQueue(loadCurrentRepository);
  await view.waitForFrame((frame) => frame.includes('Configured PR'));
  expect(loadCurrentRepository).not.toHaveBeenCalled();
  expect(view.captureCharFrame()).toContain('All repositories');
  await act(async () => view.mockInput.pressKey('l'));
  await view.waitForFrame((frame) => frame.includes('Scoped Configured PR'));
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    'is:pr',
    'review-requested:@me',
    'state:open',
    '-is:draft',
    'repo:acme/widgets',
  ]);
  await act(async () => view.mockInput.pressKey('/'));
  const originalEditor = await view.waitForFrame((frame) =>
    frame.includes('Review Queue query')
  );
  expect(originalEditor).toContain(configuredSearch);
  expect(originalEditor).not.toContain('repo:acme/widgets');
  await replaceQuery(view, editedSearch);
  await act(view.mockInput.pressEnter);
  await view.waitForFrame((frame) => frame.includes('Scoped Draft PR'));
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    ...editedArguments,
    'repo:acme/widgets',
  ]);

  await act(async () => view.mockInput.pressKey('r'));
  await finishRefresh(view);
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    ...editedArguments,
    'repo:acme/widgets',
  ]);
  await intervals.runRefreshes(5 * 60_000);
  await finishRefresh(view);
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    ...editedArguments,
    'repo:acme/widgets',
  ]);

  await act(async () => view.mockInput.pressKey('m'));
  await view.waitForFrame((frame) => frame.includes('Scoped Authored PR'));
  expect((await searches('authored')).at(-1)).toEqual([
    'is:pr',
    'author:@me',
    'state:open',
    'repo:acme/widgets',
  ]);
  await act(async () => view.mockInput.pressKey('l'));
  await finishRefresh(view);
  expect(view.captureCharFrame()).toContain('All repositories');
  expect(view.captureCharFrame()).not.toContain('Scoped Authored PR');
  expect((await searches('authored')).at(-1)).toEqual([
    'is:pr',
    'author:@me',
    'state:open',
  ]);
  await act(async () => view.mockInput.pressKey('m'));
  await finishRefresh(view);
  expect((await searches('reviewQueue')).at(-1)).toEqual(editedArguments);
  await act(async () => view.mockInput.pressKey('/'));
  const editor = await view.waitForFrame((frame) =>
    frame.includes('Review Queue query')
  );
  expect(editor).toContain(editedSearch);
  await act(view.mockInput.pressEscape);
  await act(async () => view.mockInput.pressKey('l'));
  await finishRefresh(view);
  expect(loadCurrentRepository).toHaveBeenCalledTimes(1);
  expect(await file.text()).toBe(originalConfig);

  act(() => {
    view.renderer.destroy();
    views.splice(views.indexOf(view), 1);
  });
  const restarted = await renderQueue(loadCurrentRepository);
  await restarted.view.waitForFrame((frame) => frame.includes('Configured PR'));
  expect(restarted.view.captureCharFrame()).toContain('All repositories');
  expect((await searches('reviewQueue')).at(-1)).not.toContain(
    'repo:acme/widgets'
  );
  expect(await file.text()).toBe(originalConfig);
});

test('a configured repository search replaces the query while scoped, and each scope keeps its own session edits', async () => {
  const repositorySearch =
    'is:pr state:open (review-requested:@me OR reviewed-by:@me)';
  const repositoryArguments = [
    'is:pr',
    'state:open',
    '(review-requested:@me',
    'OR',
    'reviewed-by:@me)',
  ];
  await Bun.write(
    join(directory, 'review', 'config.json'),
    JSON.stringify({
      github: { search: configuredSearch, repositorySearch },
      reviewCommand: 'unused',
      config: { updateBehavior: 'off' },
    })
  );
  const resolution = Promise.withResolvers<CurrentRepositoryResult>();
  const loadCurrentRepository = jest.fn(() => resolution.promise);
  const { view } = await renderQueue(loadCurrentRepository);
  await view.waitForFrame((frame) => frame.includes('Configured PR'));
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    'is:pr',
    'review-requested:@me',
    'state:open',
    '-is:draft',
  ]);

  await act(async () => view.mockInput.pressKey('l'));
  await act(async () => view.mockInput.pressKey('/'));
  await view.renderOnce();
  expect(view.captureCharFrame()).not.toContain('Review Queue query');
  resolution.resolve({
    ok: true,
    repository: { nameWithOwner: 'acme/widgets', hostname: 'github.com' },
  });
  await view.waitForFrame((frame) => frame.includes('Scoped Configured PR'));
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    ...repositoryArguments,
    'repo:acme/widgets',
  ]);
  await act(async () => view.mockInput.pressKey('/'));
  const repositoryEditor = await view.waitForFrame((frame) =>
    frame.includes('Repository Review Queue query')
  );
  expect(repositoryEditor).toContain(repositorySearch);
  await replaceQuery(view, editedSearch);
  await act(view.mockInput.pressEnter);
  await view.waitForFrame((frame) => frame.includes('Scoped Draft PR'));
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    ...editedArguments,
    'repo:acme/widgets',
  ]);

  await act(async () => view.mockInput.pressKey('l'));
  await finishRefresh(view);
  expect(view.captureCharFrame()).toContain('All repositories');
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    'is:pr',
    'review-requested:@me',
    'state:open',
    '-is:draft',
  ]);
  await act(async () => view.mockInput.pressKey('/'));
  const globalEditor = await view.waitForFrame((frame) =>
    frame.includes('Review Queue query')
  );
  expect(globalEditor).not.toContain('Repository Review Queue query');
  expect(globalEditor).toContain(configuredSearch);
  await act(view.mockInput.pressEscape);
  await view.waitForFrame((frame) => !frame.includes('Review Queue query'));

  await act(async () => view.mockInput.pressKey('l'));
  await view.waitForFrame((frame) => frame.includes('Scoped Draft PR'));
  await finishRefresh(view);
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    ...editedArguments,
    'repo:acme/widgets',
  ]);
});

test('the repository filter lists every page of the search, checks repositories, shows only one, keeps a filter per list, and clears on scope', async () => {
  await Bun.write(
    join(directory, 'review', 'config.json'),
    JSON.stringify({
      github: { search: 'is:pr repos:test' },
      reviewCommand: 'unused',
      config: { updateBehavior: 'off' },
    })
  );
  const intervalSpy = jest.spyOn(globalThis, 'setInterval');
  const loadCurrentRepository = jest.fn(async () => ({
    ok: true as const,
    repository: { nameWithOwner: 'acme/widgets', hostname: 'github.com' },
  }));
  const { view } = await renderQueue(loadCurrentRepository);
  const repositorySearches = async (): Promise<(string | null)[][]> =>
    (await Bun.file(join(directory, 'repository-searches.jsonl')).text())
      .trim()
      .split('\n')
      .map((line) => {
        const value: unknown = JSON.parse(line);
        if (
          !Array.isArray(value) ||
          !value.every(
            (part: unknown) => part === null || typeof part === 'string'
          )
        )
          throw new Error('Expected a recorded search');
        return value;
      });
  const waitForSearch = async (expected: readonly string[]) => {
    await view.waitForFrame(
      async (frame) =>
        frame.includes(' open ') &&
        !frame.includes('refreshing…') &&
        JSON.stringify(
          (await searches(searchList(expected.join(' ')))).at(-1)
        ) === JSON.stringify(expected)
    );
  };
  const list = await view.waitForFrame((frame) =>
    frame.includes('Configured PR')
  );
  expect(list).toContain('f filter');
  await view.waitForFrame(
    async () => (await repositorySearches()).length === 2
  );
  expect(await repositorySearches()).toEqual([
    ['( is:pr repos:test ) type:pr', null],
    ['( is:pr repos:test ) type:pr', 'after=repositories-page-one'],
  ]);
  expect(intervalSpy.mock.calls.some(([, delay]) => delay === 60_000)).toBe(
    true
  );

  await act(async () => view.mockInput.pressKey('f'));
  const panel = await view.waitForFrame((frame) =>
    frame.includes('Filter repositories')
  );
  expect(panel).not.toContain('Loading repositories');
  expect(panel).toMatch(/› All repositories/);
  expect(panel).toMatch(/\[ \] acme\/widgets\s+2/);
  expect(panel.indexOf('acme/widgets')).toBeLessThan(panel.indexOf('acme/api'));
  expect(panel.indexOf('acme/api')).toBeLessThan(
    panel.indexOf('other/service')
  );

  await act(async () => view.mockInput.pressKey('j'));
  await act(async () => view.mockInput.pressKey('j'));
  await act(async () => view.mockInput.pressKey(' '));
  await waitForSearch(['is:pr', 'repos:test', 'repo:acme/api']);
  expect(view.captureCharFrame()).toMatch(/› \[x\] acme\/api/);
  await act(async () => view.mockInput.pressKey('j'));
  await act(async () => view.mockInput.pressKey(' '));
  await waitForSearch([
    'is:pr',
    'repos:test',
    '(repo:acme/api OR repo:other/service)',
  ]);
  await act(async () => view.mockInput.pressKey('q'));
  const filtered = await view.waitForFrame(
    (frame) => !frame.includes('Filter repositories')
  );
  expect(filtered).toContain('acme/api +1 1 open');

  await act(async () => view.mockInput.pressKey('f'));
  await view.waitForFrame((frame) => frame.includes('› All repositories'));
  await act(async () => view.mockInput.pressKey('j'));
  await act(async () => view.mockInput.pressKey('j'));
  await act(view.mockInput.pressEnter);
  await waitForSearch(['is:pr', 'repos:test', 'repo:acme/api']);
  expect(view.captureCharFrame()).not.toContain('Filter repositories');
  expect(view.captureCharFrame()).toContain('acme/api 1 open');

  await act(async () => view.mockInput.pressKey('m'));
  await waitForSearch(['is:pr', 'author:@me', 'state:open']);
  expect(view.captureCharFrame()).toContain('All repositories');
  await act(async () => view.mockInput.pressKey('m'));
  await waitForSearch(['is:pr', 'repos:test', 'repo:acme/api']);

  await act(async () => view.mockInput.pressKey('l'));
  await waitForSearch(['is:pr', 'repos:test', 'repo:acme/widgets']);
  await act(async () => view.mockInput.pressKey('m'));
  await waitForSearch([
    'is:pr',
    'author:@me',
    'state:open',
    'repo:acme/widgets',
  ]);
  await act(async () => view.mockInput.pressKey('l'));
  await act(async () => view.mockInput.pressKey('m'));
  await waitForSearch(['is:pr', 'repos:test']);
  expect(view.captureCharFrame()).toContain('All repositories');
});

test('scope supports remapping and empty lists, while resolution failure leaves queries unscoped and can be retried', async () => {
  await Bun.write(
    join(directory, 'review', 'config.json'),
    JSON.stringify({
      github: { search: 'is:pr empty:test' },
      reviewCommand: 'unused',
      keyBindings: { toggleRepositoryScope: ['w'] },
    })
  );
  let attempts = 0;
  const loadCurrentRepository = jest.fn(
    async (): Promise<CurrentRepositoryResult> => {
      attempts += 1;
      return attempts === 1
        ? { ok: false, diagnostic: 'No GitHub remote for launch repository' }
        : {
            ok: true,
            repository: {
              nameWithOwner: 'acme/widgets',
              hostname: 'github.com',
            },
          };
    }
  );
  const { view } = await renderQueue(loadCurrentRepository);
  await view.waitForFrame((frame) => frame.includes('No reviews waiting'));
  await act(async () => view.mockInput.pressKey('l'));
  expect(loadCurrentRepository).not.toHaveBeenCalled();
  await act(async () => view.mockInput.pressKey('w'));
  await view.waitForFrame((frame) => frame.includes('No GitHub remote'));
  expect(view.captureCharFrame()).not.toContain('All repositories');
  expect(await searches('reviewQueue')).toHaveLength(1);
  await act(async () => view.mockInput.pressKey('w'));
  await view.waitForFrame(
    async (frame) =>
      frame.includes('No reviews waiting') &&
      (await searches('reviewQueue')).length === 2
  );
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    'is:pr',
    'empty:test',
    'repo:acme/widgets',
  ]);
  await view.waitForFrame((frame) => frame.includes('No reviews waiting'));
  expect(view.captureCharFrame()).not.toContain('No GitHub remote');
  await act(async () => {
    view.resize(200, 30);
    view.mockInput.pressKey('?');
  });
  await view.waitForFrame((frame) =>
    frame.includes('w  toggle launch repository scope')
  );
});

test('scoping aborts an obsolete unscoped fetch and editors own the l key', async () => {
  await Bun.write(
    join(directory, 'review', 'config.json'),
    JSON.stringify({
      github: { search: 'is:pr slow:test' },
      reviewCommand: 'unused',
    })
  );
  const loadCurrentRepository = jest.fn(async () => ({
    ok: true as const,
    repository: { nameWithOwner: 'acme/widgets', hostname: 'github.com' },
  }));
  const { view, loadReviewQueue } = await renderQueue(loadCurrentRepository);
  await view.waitForFrame(
    async () => await Bun.file(join(directory, 'searches.jsonl')).exists()
  );
  const oldSignal = loadReviewQueue.mock.calls[0][0];
  await act(async () => view.mockInput.pressKey('/'));
  await view.waitForFrame((frame) => frame.includes('Review Queue query'));
  await act(async () => view.mockInput.pressKey('l'));
  expect(loadCurrentRepository).not.toHaveBeenCalled();
  await view.waitForFrame((frame) => frame.includes('lis:pr slow:test'));
  await act(view.mockInput.pressEscape);
  await view.waitForFrame((frame) => !frame.includes('Review Queue query'));
  await act(async () => view.mockInput.pressKey('l'));
  await view.waitForFrame((frame) => frame.includes('Scoped Configured PR'));
  expect(oldSignal.aborted).toBe(true);
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    'is:pr',
    'slow:test',
    'repo:acme/widgets',
  ]);
});

test('edits the real gh query for this session, refreshes with it, preserves it across My PRs, and never saves it', async () => {
  const file = Bun.file(join(directory, 'review', 'config.json'));
  const originalConfig = await file.text();
  const intervals = trackIntervals();
  const { view, onQuit } = await renderQueue();
  await view.waitForFrame((frame) => frame.includes('Configured PR'));
  await act(async () => view.mockInput.pressKey('/'));
  const editor = await view.waitForFrame((frame) =>
    frame.includes('Review Queue query')
  );
  expect(editor).toContain(configuredSearch);
  await replaceQuery(view, editedSearch);
  expect(onQuit).not.toHaveBeenCalled();
  expect(await searches('reviewQueue')).toHaveLength(1);
  await act(view.mockInput.pressEnter);
  const edited = await view.waitForFrame((frame) => frame.includes('Draft PR'));
  expect(edited).not.toContain('Review Queue query');
  expect(edited).not.toContain('Configured PR');
  expect((await searches('reviewQueue')).at(-1)).toEqual(editedArguments);

  await act(async () => view.mockInput.pressKey('r'));
  await finishRefresh(view);
  expect(await searches('reviewQueue')).toHaveLength(3);
  expect((await searches('reviewQueue')).at(-1)).toEqual(editedArguments);
  await intervals.runRefreshes(5 * 60_000);
  await finishRefresh(view);
  expect(await searches('reviewQueue')).toHaveLength(4);
  expect((await searches('reviewQueue')).at(-1)).toEqual(editedArguments);

  await act(async () => view.mockInput.pressKey('/'));
  const reopened = await view.waitForFrame((frame) =>
    frame.includes('Review Queue query')
  );
  expect(reopened).toContain(editedSearch);
  await act(view.mockInput.pressEnter);
  await finishRefresh(view);
  expect(await searches('reviewQueue')).toHaveLength(5);

  await act(async () => view.mockInput.pressKey('m'));
  await view.waitForFrame((frame) => frame.includes('Authored PR'));
  expect((await searches('authored')).at(-1)).toEqual([
    'is:pr',
    'author:@me',
    'state:open',
  ]);
  await act(async () => view.mockInput.pressKey('/'));
  expect(view.captureCharFrame()).not.toContain('Review Queue query');
  await act(async () => view.mockInput.pressKey('r'));
  await finishRefresh(view);
  expect((await searches('authored')).at(-1)).toEqual([
    'is:pr',
    'author:@me',
    'state:open',
  ]);
  await act(async () => view.mockInput.pressKey('m'));
  await finishRefresh(view);
  expect((await searches('reviewQueue')).at(-1)).toEqual(editedArguments);
  await act(async () => view.mockInput.pressKey('/'));
  const preserved = await view.waitForFrame((frame) =>
    frame.includes('Review Queue query')
  );
  expect(preserved).toContain(editedSearch);
  await act(view.mockInput.pressEscape);
  expect(onQuit).not.toHaveBeenCalled();
  expect(await file.text()).toBe(originalConfig);

  act(() => {
    view.renderer.destroy();
    views.splice(views.indexOf(view), 1);
  });
  const restarted = await renderQueue();
  await restarted.view.waitForFrame((frame) => frame.includes('Configured PR'));
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    'is:pr',
    'review-requested:@me',
    'state:open',
    '-is:draft',
  ]);
  expect(await file.text()).toBe(originalConfig);
});

test('Escape discards edits and invalid tokenization keeps the modal open without fetching', async () => {
  const { view, onQuit } = await renderQueue();
  await view.waitForFrame((frame) => frame.includes('Configured PR'));
  await act(async () => view.mockInput.pressKey('/'));
  await view.waitForFrame((frame) => frame.includes('Review Queue query'));
  await replaceQuery(view, '');
  await act(view.mockInput.pressEnter);
  await view.waitForFrame((frame) =>
    frame.includes('Search must produce a nonempty argument')
  );
  await replaceQuery(view, 'label:"unfinished');
  await act(view.mockInput.pressEnter);
  await view.waitForFrame((frame) =>
    frame.includes('Search has an unclosed double quote')
  );
  await replaceQuery(view, editedSearch);
  await act(view.mockInput.pressEscape);
  await view.waitForFrame((frame) => !frame.includes('Review Queue query'));
  expect(await searches('reviewQueue')).toHaveLength(1);
  expect(onQuit).not.toHaveBeenCalled();
  await act(async () => view.mockInput.pressKey('/'));
  const reopened = await view.waitForFrame((frame) =>
    frame.includes('Review Queue query')
  );
  expect(reopened).toContain(configuredSearch);
});

test('supports a remapped editor key, multiline queries, and an empty Review Queue', async () => {
  const search = 'is:pr\nstate:open empty:test';
  await Bun.write(
    join(directory, 'review', 'config.json'),
    JSON.stringify({
      github: { search },
      reviewCommand: 'unused',
      keyBindings: { editReviewQueueSearch: ['w'] },
    })
  );
  const { view } = await renderQueue();
  await view.waitForFrame((frame) => frame.includes('No reviews waiting'));
  await act(async () => view.mockInput.pressKey('/'));
  await view.renderOnce();
  expect(view.captureCharFrame()).not.toContain('Review Queue query');
  await act(async () => view.mockInput.pressKey('w'));
  const editor = await view.waitForFrame((frame) =>
    frame.includes('Review Queue query')
  );
  expect(editor).toContain('state:open empty:test');
  await act(view.mockInput.pressEnter);
  await view.waitForFrame(
    (frame) =>
      !frame.includes('Review Queue query') &&
      frame.includes('No reviews waiting')
  );
  await view.waitForFrame(
    async () => (await searches('reviewQueue')).length === 2
  );
  expect((await searches('reviewQueue')).at(-1)).toEqual([
    'is:pr',
    'state:open',
    'empty:test',
  ]);
});

test('changing the query aborts an obsolete fetch and cannot display its results', async () => {
  await Bun.write(
    join(directory, 'review', 'config.json'),
    JSON.stringify({
      github: { search: 'is:pr slow:test' },
      reviewCommand: 'unused',
    })
  );
  const { view, loadReviewQueue } = await renderQueue();
  await view.waitForFrame(
    async (frame) =>
      frame.includes('Fetching PRs to review') &&
      (await Bun.file(join(directory, 'searches.jsonl')).exists())
  );
  const oldSignal = loadReviewQueue.mock.calls[0][0];
  expect(oldSignal.aborted).toBe(false);
  await act(async () => view.mockInput.pressKey('/'));
  await view.waitForFrame((frame) => frame.includes('Review Queue query'));
  await replaceQuery(view, editedSearch);
  await act(view.mockInput.pressEnter);
  expect(oldSignal.aborted).toBe(true);
  const updated = await view.waitForFrame((frame) =>
    frame.includes('Draft PR')
  );
  expect(updated).not.toContain('Configured PR');
  expect((await searches('reviewQueue')).at(-1)).toEqual(editedArguments);
});

test('pages fetch only their own rows, with their stats, reset the Cursor, and manual refresh restarts fresh', async () => {
  await configurePages();
  const { view, loadReviewQueue } = await renderQueue();
  await view.waitForFrame((frame) => frame.includes('Page 1 PR 2'));
  expect(view.captureCharFrame()).toContain('Page 1 · p previous · n next');
  expect(await pageRequests('reviewQueue')).toHaveLength(1);
  expect(optionOf((await pageRequests('reviewQueue'))[0], '--size')).toBe('2');
  // Rows arrive with their stats: no read per row.
  expect((await calls()).filter((argv) => argv[0] === 'pr')).toHaveLength(0);
  await act(async () => view.mockInput.pressKey('p'));
  expect(await pageRequests('reviewQueue')).toHaveLength(1);
  await act(async () => view.mockInput.pressKey('j'));
  await act(async () => view.mockInput.pressKey('n'));
  await view.waitForFrame((frame) => frame.includes('Page 2 PR 2'));
  expect(view.captureCharFrame()).toContain('Page 2 · p previous · last page');
  expect(await pageRequests('reviewQueue')).toHaveLength(2);
  expect(optionOf((await pageRequests('reviewQueue'))[1], '--after')).toBe(
    'page-one-end'
  );
  // Stack layers pulled onto page 1 must not repeat on page 2.
  expect(loadReviewQueue.mock.calls.at(-1)?.[4]).toEqual({
    size: 2,
    after: 'page-one-end',
    excludeUrls: [
      'https://github.com/acme/widgets/pull/11',
      'https://github.com/acme/widgets/pull/12',
    ],
  });
  expect((await calls()).filter((argv) => argv[0] === 'pr')).toHaveLength(0);
  await act(async () => view.mockInput.pressKey('b'));
  await view.waitForFrame(async () =>
    (await calls()).some((argv) => argv.includes('--web'))
  );
  expect((await calls()).at(-1)).toEqual([
    'pr',
    'view',
    'https://github.com/acme/widgets/pull/21',
    '--web',
  ]);
  await act(async () => view.mockInput.pressKey('n'));
  expect(await pageRequests('reviewQueue')).toHaveLength(2);
  await act(async () => view.mockInput.pressKey('p'));
  await view.waitForFrame(
    (frame) => frame.includes('Page 1 PR 1') && !frame.includes('refreshing…')
  );
  expect((await pageRequests('reviewQueue')).at(-1)?.includes('--after')).toBe(
    false
  );
  await act(async () => view.mockInput.pressKey('n'));
  await view.waitForFrame(
    (frame) => frame.includes('Page 2 PR 1') && !frame.includes('refreshing…')
  );
  expect(
    optionOf((await pageRequests('reviewQueue')).at(-1), '--max-age')
  ).toBeUndefined();
  await act(async () => view.mockInput.pressKey('r'));
  await view.waitForFrame(
    (frame) => frame.includes('Page 1 PR 1') && !frame.includes('refreshing…')
  );
  expect((await pageRequests('reviewQueue')).at(-1)?.includes('--after')).toBe(
    false
  );
  // An explicit refresh reads past the shared cache.
  expect(
    optionOf((await pageRequests('reviewQueue')).at(-1), '--max-age')
  ).toBe('0');
});

test('automatic refresh reuses the page start, retains failures, and returns empty pages to page 1', async () => {
  await configurePages();
  const intervals = trackIntervals();
  const { view } = await renderQueue();
  await view.waitForFrame((frame) => frame.includes('Page 1 PR 1'));
  await act(async () => view.mockInput.pressKey('n'));
  await view.waitForFrame((frame) => frame.includes('Page 2 PR 1'));
  const poll = () => intervals.runRefreshes(5 * 60_000);
  await poll();
  await finishRefresh(view);
  expect(optionOf((await pageRequests('reviewQueue')).at(-1), '--after')).toBe(
    'page-one-end'
  );
  await Bun.write(join(directory, 'mode'), 'error');
  await poll();
  await view.waitForFrame((frame) => frame.includes('Page search failed'));
  expect(view.captureCharFrame()).toContain('Page 2 PR 1');
  await Bun.write(join(directory, 'mode'), 'empty');
  await poll();
  await view.waitForFrame(
    (frame) => frame.includes('Page 1 PR 1') && !frame.includes('refreshing…')
  );
  const requests = await pageRequests('reviewQueue');
  expect(optionOf(requests.at(-2), '--after')).toBe('page-one-end');
  expect(requests.at(-1)?.includes('--after')).toBe(false);
  await poll();
  await finishRefresh(view);
  expect((await pageRequests('reviewQueue')).at(-1)?.includes('--after')).toBe(
    false
  );
  // An empty page is cached. It must be re-fetched if rows later return.
  await Bun.write(join(directory, 'mode'), '');
  const beforeRevisit = (await pageRequests('reviewQueue')).length;
  await act(async () => view.mockInput.pressKey('n'));
  await view.waitForFrame(
    (frame) => frame.includes('Page 2 PR 1') && !frame.includes('refreshing…')
  );
  expect(await pageRequests('reviewQueue')).toHaveLength(beforeRevisit + 1);
  expect(optionOf((await pageRequests('reviewQueue')).at(-1), '--after')).toBe(
    'page-one-end'
  );
});

test('query, scope, and list changes reset pagination, including applying an unchanged query', async () => {
  await configurePages();
  const { view } = await renderQueue(async () => ({
    ok: true,
    repository: { nameWithOwner: 'acme/widgets', hostname: 'github.com' },
  }));
  await view.waitForFrame((frame) => frame.includes('Page 1 PR 1'));
  const next = async () => {
    await act(async () => view.mockInput.pressKey('n'));
    await view.waitForFrame(
      (frame) => frame.includes('Page 2 PR 1') && !frame.includes('refreshing…')
    );
  };
  const first = async () => {
    await view.waitForFrame(
      (frame) => frame.includes('Page 1 PR 1') && !frame.includes('refreshing…')
    );
    expect(
      (await pageRequests('reviewQueue')).at(-1)?.includes('--after')
    ).toBe(false);
  };
  await next();
  await act(async () => view.mockInput.pressKey('/'));
  await view.waitForFrame((frame) => frame.includes('Review Queue query'));
  await act(view.mockInput.pressEnter);
  await first();
  await next();
  await act(async () => view.mockInput.pressKey('l'));
  await first();
  expect((await searches('reviewQueue')).at(-1)).toContain('repo:acme/widgets');
  await next();
  await act(async () => view.mockInput.pressKey('m'));
  await view.waitForFrame((frame) => frame.includes('Authored PR'));
  expect((await pageRequests('authored')).at(-1)?.includes('--after')).toBe(
    false
  );
  await act(async () => view.mockInput.pressKey('m'));
  await first();
  await next();
  await act(async () => view.mockInput.pressKey('/'));
  await view.waitForFrame((frame) => frame.includes('Review Queue query'));
  await replaceQuery(view, editedSearch);
  await act(view.mockInput.pressEnter);
  await view.waitForFrame((frame) => frame.includes('Draft PR'));
  expect((await pageRequests('reviewQueue')).at(-1)?.includes('--after')).toBe(
    false
  );
});

test('scope changes fetch only page 1, including toggles with a cached launch repository', async () => {
  await configurePages();
  const loadCurrentRepository = jest.fn(async () => ({
    ok: true as const,
    repository: { nameWithOwner: 'acme/widgets', hostname: 'github.com' },
  }));
  const { view, loadReviewQueue } = await renderQueue(loadCurrentRepository);
  await view.waitForFrame((frame) => frame.includes('Page 1 PR 1'));

  for (const scoped of [true, false, true]) {
    await act(async () => view.mockInput.pressKey('n'));
    await view.waitForFrame(
      (frame) => frame.includes('Page 2 PR 1') && !frame.includes('refreshing…')
    );
    const beforeToggle = loadReviewQueue.mock.calls.length;
    await act(async () => view.mockInput.pressKey('l'));
    await view.waitForFrame(
      (frame) => frame.includes('Page 1 PR 1') && !frame.includes('refreshing…')
    );
    const requests = loadReviewQueue.mock.calls
      .slice(beforeToggle)
      .filter(([, list]) => list === 'reviewQueue');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.[3]).toEqual(
      scoped
        ? { nameWithOwner: 'acme/widgets', hostname: 'github.com' }
        : undefined
    );
    expect(requests[0]?.[4]).toEqual({ size: 2 });
  }
  expect(loadCurrentRepository).toHaveBeenCalledTimes(1);
});

test('remapped page keys work and manual refresh cancels an obsolete page fetch', async () => {
  await configurePages({
    nextPullRequestPage: [']'],
    previousPullRequestPage: ['['],
  });
  const { view, loadReviewQueue } = await renderQueue();
  await view.waitForFrame((frame) => frame.includes('Page 1 PR 1'));
  await act(async () => view.mockInput.pressKey('n'));
  expect(await pageRequests('reviewQueue')).toHaveLength(1);
  await Bun.write(join(directory, 'mode'), 'slow');
  await act(async () => view.mockInput.pressKey(']'));
  await view.waitForFrame((frame) => frame.includes('Fetching PRs'));
  const oldSignal = loadReviewQueue.mock.calls.at(-1)?.[0];
  await act(async () => view.mockInput.pressKey('r'));
  await view.waitForFrame(
    (frame) => frame.includes('Page 1 PR 1') && !frame.includes('refreshing…')
  );
  expect(oldSignal?.aborted).toBe(true);
  expect((await pageRequests('reviewQueue')).at(-1)?.includes('--after')).toBe(
    false
  );
  await Bun.write(join(directory, 'mode'), '');
  await act(async () => view.mockInput.pressKey(']'));
  await view.waitForFrame((frame) => frame.includes('Page 2 PR 1'));
  await act(async () => view.mockInput.pressKey('['));
  await view.waitForFrame(
    (frame) => frame.includes('Page 1 PR 1') && !frame.includes('refreshing…')
  );
});

test('a GitHub query error stays active for retry and can be repaired in the editor', async () => {
  const { view } = await renderQueue();
  await view.waitForFrame((frame) => frame.includes('Configured PR'));
  await act(async () => view.mockInput.pressKey('/'));
  await view.waitForFrame((frame) => frame.includes('Review Queue query'));
  await replaceQuery(view, 'bad:query');
  await act(view.mockInput.pressEnter);
  await view.waitForFrame((frame) =>
    frame.includes('Unsupported search qualifier')
  );
  await act(async () => view.mockInput.pressKey('r'));
  await view.waitForFrame((frame) =>
    frame.includes('Unsupported search qualifier')
  );
  // Opening the editor also verifies it works when the queue has no rows.
  await act(async () => view.mockInput.pressKey('/'));
  const editor = await view.waitForFrame((frame) =>
    frame.includes('Review Queue query')
  );
  expect(editor).toContain('bad:query');
  await replaceQuery(view, editedSearch);
  await act(view.mockInput.pressEnter);
  await view.waitForFrame((frame) => frame.includes('Draft PR'));
  expect((await searches('reviewQueue')).at(-1)).toEqual(editedArguments);
});
