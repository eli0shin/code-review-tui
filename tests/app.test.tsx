import { afterEach, describe, expect, jest, test } from 'bun:test';
import {
  RGBA,
  CodeRenderable,
  type Renderable,
  type CapturedFrame,
  type CapturedSpan,
  type TerminalColors,
} from '@opentui/core';
import { createTestRenderer } from '@opentui/core/testing';
import { createRoot } from '@opentui/react';
import { testRender as renderForTest } from '@opentui/react/test-utils';
import { notifyManager } from '@tanstack/react-query';
import { act } from 'react';
import { App, ReviewQueuePage } from '../src/app.tsx';
import type { EffectiveKeyBindings } from '../src/configuration/index.ts';
import type {
  PullRequestDetails,
  PullRequestInlineComment,
  PullRequestSummary,
  ReviewQueue,
} from '../src/domain/pull-request.ts';
import type {
  GitHub as ProductionGitHub,
  GitHubResult,
  GitHubRepository,
  PullRequestDetailSources,
  PullRequestList,
  PullRequestPageRequest,
} from '../src/github/types.ts';
import type { Herdr, HerdrResult } from '../src/tools/types.ts';
import { trackIntervals } from './refresh-intervals.ts';

notifyManager.setScheduler(queueMicrotask);
notifyManager.setNotifyFunction(act);

function testRender(
  node: Parameters<typeof renderForTest>[0],
  options: Parameters<typeof renderForTest>[1]
) {
  return renderForTest(node, { ...options, exitOnCtrlC: false });
}

const pullRequest = {
  url: 'https://github.com/acme/widgets/pull/7',
  repository: 'acme/widgets',
  number: 7,
  title: 'Improve widgets',
  author: 'octocat',
  isDraft: false,
  state: 'open',
  createdAt: '2026-08-20T10:00:00Z',
  updatedAt: '2026-08-21T10:00:00Z',
  additions: 10,
  deletions: 2,
  changedFiles: 1,
  labels: ['review'],
  commentsCount: 3,
} satisfies PullRequestSummary;

const secondPullRequest = {
  ...pullRequest,
  url: 'https://github.com/acme/widgets/pull/8',
  number: 8,
  title: 'Add more widgets',
} satisfies PullRequestSummary;

function pullRequestDetails(
  title: string,
  request: PullRequestSummary = pullRequest
): PullRequestDetails {
  return {
    url: request.url,
    number: request.number,
    title,
    body: 'Pull request body',
    author: request.author,
    state: request.state,
    isDraft: request.isDraft,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
    baseRefName: 'main',
    headRefName: 'widgets',
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    labels: [],
    reviewDecision: '',
    reviewRequests: [],
  };
}

// A 160×80 pixel red PNG.
const redPng = Uint8Array.fromBase64(
  'iVBORw0KGgoAAAANSUhEUgAAAKAAAABQCAYAAACeXX40AAAAqUlEQVR42u3SMQ0AAAjAsPk3DSZIeHrUwLKmBr4kAgbEgGBADAgGxIBgQAwIBsSAYEAMCAbEgGBADAgGxIBgQAwIBsSAYEAMCAbEgGBADAgGxIBgQAyIAYXAgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAyIATEgGBADggExIBgQA4IBMSAYEAOCATEg3FjaF6HORKolVwAAAABJRU5ErkJggg=='
);

function success<Value>(value: Value): GitHubResult<Value> {
  return { ok: true, value };
}

// Existing row/detail tests model a single terminal page. Pagination itself is
// exercised through the production adapter in review-queue-search.test.tsx.
type GitHub = Omit<
  ProductionGitHub,
  | 'openPullRequestInBrowser'
  | 'loadReviewQueue'
  | 'loadReviewQueueRepositories'
  | 'loadImages'
> &
  Partial<
    Pick<
      ProductionGitHub,
      'openPullRequestInBrowser' | 'loadReviewQueueRepositories' | 'loadImages'
    >
  > & {
    loadReviewQueue(
      ...args: Parameters<ProductionGitHub['loadReviewQueue']>
    ): Promise<GitHubResult<ReviewQueue>>;
  };

function withPages(github: GitHub): ProductionGitHub {
  return {
    ...github,
    openPullRequestInBrowser:
      github.openPullRequestInBrowser ?? unusedOpenPullRequestInBrowser,
    loadReviewQueueRepositories:
      github.loadReviewQueueRepositories ?? (async () => success([])),
    loadImages: github.loadImages ?? unusedLoadImages,
    async loadReviewQueue(...args) {
      const result = await github.loadReviewQueue(...args);
      return result.ok
        ? success({ queue: result.value, nextCursor: null })
        : result;
    },
  };
}

/** The loads of one list. The hidden list loads alongside the shown one. */
function listLoads<Call extends readonly unknown[]>(
  load: { readonly mock: { readonly calls: readonly Call[] } },
  list: PullRequestList
): Call[] {
  return load.mock.calls.filter((call) => (call[1] ?? 'reviewQueue') === list);
}

const unusedLoadImages = async (): Promise<
  GitHubResult<readonly (Uint8Array | undefined)[]>
> => {
  throw new Error('Images are not part of this page test');
};

const unusedOpenPullRequestInBrowser = async (): Promise<
  GitHubResult<void>
> => {
  throw new Error('Browser launch is not part of this page test');
};

const unusedHerdr = {
  async openDiff() {
    throw new Error('The diff is not part of this page test');
  },
  async openReviewCommand() {
    throw new Error('The Review Command is not part of this page test');
  },
} satisfies Herdr;

const defaultKeyBindings = {
  selectPrevious: ['k', 'up'],
  selectNext: ['j', 'down'],
  openDetails: ['enter'],
  openInBrowser: ['b'],
  openDiff: ['d'],
  runReviewCommand: ['c'],
  composeReviewSubmission: ['s'],
  togglePullRequestList: ['m'],
  toggleRepositoryScope: ['l'],
  editReviewQueueSearch: ['/'],
  filterRepositories: ['f'],
  refresh: ['r'],
  previousPullRequestPage: ['p'],
  nextPullRequestPage: ['n'],
  pagePrevious: ['ctrl+u'],
  pageNext: ['ctrl+d'],
  scrollStart: ['g', 'home'],
  scrollEnd: ['shift+g', 'end'],
  showErrors: ['e'],
  showHelp: ['?'],
  quit: ['q', 'escape'],
} satisfies EffectiveKeyBindings;

function reviewQueuePage(
  github: GitHub,
  herdr: Herdr = unusedHerdr,
  keyBindings: EffectiveKeyBindings = defaultKeyBindings,
  onQuit: () => void = () => undefined,
  refreshIntervalMinutes = 5
) {
  return (
    <ReviewQueuePage
      github={withPages(github)}
      herdr={herdr}
      keyBindings={keyBindings}
      refreshIntervalMinutes={refreshIntervalMinutes}
      githubSearchText="is:pr review-requested:@me state:open"
      onQuit={onQuit}
    />
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

afterEach(() => {
  jest.useRealTimers();
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

describe('application shell', () => {
  test('identifies the Review Queue', () => {
    const view: unknown = App();
    expect(isRecord(view)).toBe(true);
    if (!isRecord(view)) return;

    const props = view['props'];
    expect(isRecord(props) ? props['children'] : undefined).toBe(
      'Review Queue'
    );
  });
});

function detailSources(metadata: PullRequestDetails): PullRequestDetailSources {
  return {
    metadata: success(metadata),
    reviews: success([]),
    checks: success([]),
    issueComments: success([]),
    inlineComments: success([]),
  };
}

function pendingDetails(): Promise<PullRequestDetailSources> {
  return new Promise(() => undefined);
}

const terminalPalettes: {
  name: string;
  colors: TerminalColors;
  highlightedBackground: string;
  muted: string;
}[] = [
  {
    name: 'dark',
    colors: terminalColors('#e8eef2', '#101820'),
    highlightedBackground: '#2e363d',
    muted: '#a6a6a6',
  },
  {
    name: 'light',
    colors: terminalColors('#1c252c', '#f5f1e8'),
    highlightedBackground: '#dfddd5',
    muted: '#616161',
  },
];

function terminalColors(
  foreground: string,
  background: string
): TerminalColors {
  return {
    palette: [
      '#111111',
      '#a51010',
      '#168216',
      '#8a6900',
      '#1e5aa8',
      '#8a328a',
      '#087f8c',
      '#d0d0d0',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ],
    defaultForeground: foreground,
    defaultBackground: background,
    cursorColor: null,
    mouseForeground: null,
    mouseBackground: null,
    tekForeground: null,
    tekBackground: null,
    highlightBackground: null,
    highlightForeground: null,
  };
}

function allSpans(frame: CapturedFrame): readonly CapturedSpan[] {
  return frame.lines.flatMap((line) => line.spans);
}

function spanContaining(frame: CapturedFrame, text: string): CapturedSpan {
  const span = allSpans(frame).find((candidate) =>
    candidate.text.includes(text)
  );
  if (span === undefined) throw new Error(`No rendered span contains ${text}`);
  return span;
}

function expectColor(actual: RGBA, expected: string): void {
  expect(actual.toInts()).toEqual(RGBA.fromHex(expected).toInts());
}

async function renderWithPalette(
  github: GitHub,
  colors: TerminalColors,
  herdr: Herdr = unusedHerdr
) {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    value: true,
  });
  const view = await createTestRenderer({
    width: 100,
    height: 30,
    kittyKeyboard: true,
    exitOnCtrlC: false,
  });
  jest.spyOn(view.renderer, 'getPalette').mockResolvedValue(colors);
  const root = createRoot(view.renderer);
  act(() => {
    root.render(reviewQueuePage(github, herdr));
  });
  return view;
}

function firstDescriptionLine(frame: string): number {
  const match = /description line (\d+)/.exec(frame);
  if (match?.[1] === undefined) {
    throw new Error('A visible description line is required');
  }
  return Number(match[1]);
}

describe('Review Queue list switching', () => {
  test('puts one highlighted padding line above adjacent title, metadata, and status lines', async () => {
    const request = {
      ...pullRequest,
      reviewDecision: 'REVIEW_REQUIRED',
      checks: [{ name: 'build', state: 'SUCCESS' }],
    };
    const github = {
      async loadReviewQueue() {
        return success([request]);
      },
      async loadPullRequestDetails() {
        return detailSources(pullRequestDetails('Details'));
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 24,
    });
    const frame = await view.waitForFrame((output) =>
      output.includes('review required · 1 passed')
    );
    const lines = frame.split('\n');
    const title = lines.findIndex((line) => line.includes('Improve widgets'));
    const status = lines.findIndex((line) => line.includes('review required'));
    const metadata = lines.findIndex((line) =>
      line.includes('acme/widgets #7')
    );
    expect(lines[0]).toContain('Review requests All repositories 1 open');
    expect(title).toBe(3);
    expect(lines[0]?.indexOf('Review requests')).toBe(1);
    expect(lines[1]?.trim()).toBe('');
    expect(lines[title]?.indexOf('●')).toBe(1);
    expect(metadata).toBe(title + 1);
    expect(status).toBe(metadata + 1);
    const spans = view.captureSpans();
    const highlighted = spanContaining(spans, 'Improve widgets').bg;
    expect(
      spans.lines[title - 1]?.spans.every((span) => span.bg.equals(highlighted))
    ).toBe(true);
    expect(spans.lines[title]?.spans[0]?.bg.equals(highlighted)).toBe(true);
    expect(spans.lines[title]?.spans.at(-1)?.bg.equals(highlighted)).toBe(true);
    await act(async () => {
      view.resize(200, 60);
      view.mockInput.pressKey('?');
    });
    const help = await view.waitForFrame((output) =>
      output.includes('Review Queue keys')
    );
    const helpLines = help.split('\n');
    const helpTitle = helpLines.findIndex((line) =>
      line.includes('Review Queue keys')
    );
    const helpClose = helpLines.findIndex((line) => line.includes('Esc close'));
    expect(helpLines[helpTitle - 1]).toContain('┌');
    expect(helpLines[helpTitle + 1]?.slice(77, 123).trim()).toBe('');
    expect(helpLines[helpClose - 1]?.slice(77, 123).trim()).toBe('');
    expect(helpLines[helpClose + 1]).toContain('└');
    const border = helpLines[helpTitle - 1];
    expect(border.indexOf('┐') - border.indexOf('┌') + 1).toBe(50);
    view.renderer.destroy();
  });
  test('switches between independent search results, resets the Cursor, and refreshes both lists', async () => {
    const loadReviewQueue = jest.fn(
      async (_signal: AbortSignal, list = 'reviewQueue') =>
        success(
          list === 'authored'
            ? [
                {
                  ...secondPullRequest,
                  isDraft: true,
                  reviewDecision: 'CHANGES_REQUESTED',
                  checks: [{ name: 'build', state: 'FAILURE' }],
                },
              ]
            : [
                {
                  ...pullRequest,
                  reviewDecision: 'REVIEW_REQUIRED',
                  checks: [{ name: 'build', state: 'SUCCESS' }],
                },
                {
                  ...secondPullRequest,
                  title: 'Review another PR',
                  reviewDecision: 'APPROVED',
                },
              ]
        )
    );
    const openPullRequestInBrowser = jest.fn(async () => success(undefined));
    const github = {
      loadReviewQueue,
      openPullRequestInBrowser,
      async loadPullRequestDetails() {
        return detailSources(pullRequestDetails('Details'));
      },
      async submitReview() {
        throw new Error('No Review Submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 24,
    });
    await view.waitForFrame((frame) => frame.includes('Review another PR'));
    await act(async () => view.mockInput.pressKey('j'));
    await act(async () => view.mockInput.pressKey('m'));
    const authoredFrame = await view.waitForFrame((frame) =>
      frame.includes('My PRs All repositories 1 open')
    );
    expect(authoredFrame).toContain('Add more widgets · draft');
    expect(authoredFrame).toContain(
      'changes requested · 1 failed · 3 comments · review'
    );
    expect(authoredFrame.indexOf('acme/widgets #8')).toBeLessThan(
      authoredFrame.indexOf('changes requested')
    );
    expect(authoredFrame).not.toContain('Review another PR');
    expect(authoredFrame).not.toContain('Improve widgets');
    await act(async () => view.mockInput.pressKey('b'));
    expect(openPullRequestInBrowser).toHaveBeenCalledWith(
      secondPullRequest.url,
      expect.any(AbortSignal)
    );
    const reviewQueueLoads = listLoads(loadReviewQueue, 'reviewQueue').length;
    const authoredLoads = listLoads(loadReviewQueue, 'authored').length;
    await act(async () => view.mockInput.pressKey('r'));
    expect(listLoads(loadReviewQueue, 'reviewQueue')).toHaveLength(
      reviewQueueLoads + 1
    );
    expect(listLoads(loadReviewQueue, 'authored')).toHaveLength(
      authoredLoads + 1
    );
    await act(async () => view.mockInput.pressKey('m'));
    const queueFrame = await view.waitForFrame((frame) =>
      frame.includes('Review requests All repositories 2 open')
    );
    expect(queueFrame).toContain(
      'review required · 1 passed · 3 comments · review'
    );
    expect(queueFrame.indexOf('acme/widgets #7')).toBeLessThan(
      queueFrame.indexOf('review required')
    );
    await act(async () => view.mockInput.pressKey('b'));
    expect(openPullRequestInBrowser).toHaveBeenLastCalledWith(
      pullRequest.url,
      expect.any(AbortSignal)
    );
    view.renderer.destroy();
  });

  test('keeps all wrapped metadata visible in a narrow pane', async () => {
    const github = {
      async loadReviewQueue() {
        return success([
          { ...pullRequest, reviewDecision: 'REVIEW_REQUIRED', checks: [] },
        ]);
      },
      async loadPullRequestDetails() {
        return detailSources(pullRequestDetails('Details'));
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 30,
      height: 40,
    });
    const frame = await view.waitForFrame((output) =>
      output.includes('review required')
    );
    expect(frame).toContain('Improve widgets');
    expect(frame).toContain('+10');
    expect(frame).toContain('-2');
    view.renderer.destroy();
  });

  test('labels a Stack layer in the metadata line and keeps wrapped metadata visible', async () => {
    const github = {
      async loadReviewQueue() {
        return success([
          {
            ...pullRequest,
            reviewDecision: 'REVIEW_REQUIRED',
            checks: [],
            stack: { number: 722, position: 3, size: 4 },
          },
          { ...pullRequest, number: 8, url: `${pullRequest.url}8` },
        ]);
      },
      async loadPullRequestDetails() {
        return detailSources(pullRequestDetails('Details'));
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 24,
    });
    const frame = await view.waitForFrame((output) =>
      output.includes('acme/widgets #8')
    );
    expect(frame).toContain(
      'acme/widgets #7 \u00b7 stack 3/4 \u00b7 opened by octocat'
    );
    expect(frame).toContain('acme/widgets #8 opened by octocat');
    await act(async () => view.resize(30, 40));
    const narrow = await view.waitForFrame((output) =>
      output.replace(/\s/g, '').includes('#7\u00b7stack3/4\u00b7openedby')
    );
    expect(narrow).toContain('-2');
    view.renderer.destroy();
  });

  test('keeps a double-width label visible at the wrap boundary', async () => {
    const label = `xx界${'z'.repeat(23)}`;
    const github = {
      async loadReviewQueue() {
        return success([
          {
            ...pullRequest,
            reviewDecision: 'REVIEW_REQUIRED',
            checks: [],
            labels: [label],
          },
        ]);
      },
      async loadPullRequestDetails() {
        return detailSources(pullRequestDetails('Details'));
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 30,
      height: 40,
    });
    const frame = await view.waitForFrame((output) =>
      output.includes('review required')
    );
    expect(frame).toContain('界');
    expect((frame.match(/z/g) ?? []).length).toBe(23);
    view.renderer.destroy();
  });

  test('keeps a wrapped title and status readable in a narrow authored row', async () => {
    const github = {
      async loadReviewQueue(_signal: AbortSignal, list = 'reviewQueue') {
        return success(
          list === 'authored'
            ? [
                {
                  ...pullRequest,
                  title:
                    'A title that wraps across two visible lines in this pane',
                  reviewDecision: 'CHANGES_REQUESTED',
                  checks: [{ name: 'build', state: 'FAILURE' }],
                },
              ]
            : []
        );
      },
      async loadPullRequestDetails() {
        return detailSources(pullRequestDetails('Details'));
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 50,
      height: 15,
    });
    await view.waitForFrame((frame) => frame.includes('No reviews waiting'));
    await act(async () => view.mockInput.pressKey('m'));
    const frame = await view.waitForFrame((output) =>
      output.includes('My PRs All repositories 1 open')
    );
    expect(frame).toContain('A title that wraps across two visible lines');
    expect(frame).toMatch(/\n  this pane\s/);
    expect(frame.indexOf('this pane')).toBeLessThan(
      frame.indexOf('acme/widgets')
    );
    expect(frame).toContain('3 comments');
    expect(frame).toContain('review');
    expect(frame).toContain('changes requested');
    expect(frame).toContain('failed');
    view.renderer.destroy();
  });

  test('keeps long labels visible and the Cursor title in short panes', async () => {
    const request = {
      ...pullRequest,
      reviewDecision: 'REVIEW_REQUIRED',
      labels: ['needs-design-review'],
    };
    const github = {
      async loadReviewQueue() {
        return success([request]);
      },
      async loadPullRequestDetails() {
        return detailSources(pullRequestDetails('Details'));
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const wide = await testRender(reviewQueuePage(github), {
      width: 80,
      height: 24,
    });
    const wideFrame = await wide.waitForFrame((frame) =>
      frame.includes('review required')
    );
    expect(wideFrame).toContain('needs-design-review');
    wide.renderer.destroy();

    const short = await testRender(reviewQueuePage(github), {
      width: 80,
      height: 9,
    });
    const shortFrame = await short.waitForFrame((frame) =>
      frame.includes('Review requests All repositories 1 open')
    );
    expect(shortFrame).toContain('Improve widgets');
    short.renderer.destroy();
  });

  test('switches from an empty list and an unavailable list without showing stale rows', async () => {
    const github = {
      async loadReviewQueue(_signal: AbortSignal, list = 'reviewQueue') {
        return list === 'reviewQueue'
          ? success([])
          : {
              ok: false as const,
              failure: {
                kind: 'exit' as const,
                operation: 'reviewQueue' as const,
                exitCode: 1,
                stderr: 'Search failed',
              },
            };
      },
      async loadPullRequestDetails() {
        return detailSources(pullRequestDetails('Details'));
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 80,
      height: 24,
    });
    await view.waitForFrame((frame) => frame.includes('No reviews waiting'));
    await act(async () => view.mockInput.pressKey('m'));
    await view.waitForFrame((frame) => frame.includes('My PRs unavailable'));
    await act(async () => view.mockInput.pressKey('m'));
    await view.waitForFrame((frame) => frame.includes('No reviews waiting'));
    view.renderer.destroy();
  });
});

describe('Review Queue page loading', () => {
  test('centers each line of a wrapped error detail', async () => {
    const github = {
      async loadReviewQueue() {
        return {
          ok: false as const,
          failure: {
            kind: 'exit' as const,
            operation: 'reviewQueue' as const,
            exitCode: 1,
            stderr:
              'A long GitHub search error that must wrap across several lines',
          },
        };
      },
      loadPullRequestDetails: pendingDetails,
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 40,
      height: 24,
    });
    await view.waitForFrame((frame) =>
      frame.includes('Review Queue unavailable')
    );
    const lines = view
      .captureCharFrame()
      .split('\n')
      .filter((line) => line.trim());
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) {
      expect(line.indexOf(line.trim())).toBe(
        Math.floor((40 - Bun.stringWidth(line.trim())) / 2)
      );
    }
    view.renderer.destroy();
  });

  test('shows only the centered My PRs title while that list loads', async () => {
    const authoredLoad = Promise.withResolvers<GitHubResult<ReviewQueue>>();
    const github = {
      async loadReviewQueue(_signal: AbortSignal, list = 'reviewQueue') {
        return list === 'reviewQueue' ? success([]) : authoredLoad.promise;
      },
      loadPullRequestDetails: pendingDetails,
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 80,
      height: 24,
    });
    await view.waitForFrame((frame) => frame.includes('No reviews waiting'));
    await act(async () => view.mockInput.pressKey('m'));
    await view.waitForFrame((frame) => frame.includes('Fetching my PRs…'));
    const lines = view.captureCharFrame().split('\n');
    const title = 'Fetching my PRs…';
    expect(view.captureCharFrame()).not.toContain('All repositories');
    expect(view.captureCharFrame()).not.toContain('repo scope');
    expect(lines.filter((line) => line.trim() !== '')).toHaveLength(1);
    expect(lines.find((line) => line.includes(title))?.indexOf(title)).toBe(
      Math.floor((80 - title.length) / 2)
    );
    await act(async () => authoredLoad.resolve(success([])));
    view.renderer.destroy();
  });

  test('switches at once to My PRs refreshed while hidden', async () => {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
      configurable: true,
      value: true,
    });
    const switchLoad = Promise.withResolvers<GitHubResult<ReviewQueue>>();
    const authoredLoads = [
      Promise.resolve(success([{ ...secondPullRequest, title: 'Old title' }])),
      Promise.resolve(success([{ ...secondPullRequest, title: 'New title' }])),
      switchLoad.promise,
    ];
    let authoredLoadCount = 0;
    const loadReviewQueue = jest.fn<GitHub['loadReviewQueue']>(
      (_signal, list = 'reviewQueue') => {
        if (list === 'reviewQueue') return Promise.resolve(success([]));
        authoredLoadCount += 1;
        return authoredLoads[authoredLoadCount - 1] ?? switchLoad.promise;
      }
    );
    const intervals = trackIntervals();
    const view = await createTestRenderer({ width: 80, height: 24 });
    const root = createRoot(view.renderer);
    act(() => {
      root.render(
        reviewQueuePage({
          loadReviewQueue,
          loadPullRequestDetails: pendingDetails,
          async submitReview() {
            throw new Error('No submission expected');
          },
        })
      );
    });
    await view.waitForFrame((frame) => frame.includes('No reviews waiting'));
    expect(listLoads(loadReviewQueue, 'authored')).toHaveLength(1);
    await intervals.runRefreshes(5 * 60_000);
    expect(listLoads(loadReviewQueue, 'authored')).toHaveLength(2);
    await act(async () => view.mockInput.pressKey('m'));
    await view.renderOnce();
    const switched = view.captureCharFrame();
    expect(switched).toContain('New title');
    expect(switched).not.toContain('Fetching my PRs');
    intervals.restore();
    act(() => {
      root.unmount();
    });
    view.renderer.destroy();
  });

  test('loads both lists on mount, r, and the configured interval and cancels on unmount', async () => {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
      configurable: true,
      value: true,
    });
    const loads: {
      readonly list: PullRequestList;
      readonly signal: AbortSignal;
      readonly resolve: (result: GitHubResult<ReviewQueue>) => void;
    }[] = [];
    const loadReviewQueue = jest.fn(
      (signal: AbortSignal, list: PullRequestList = 'reviewQueue') => {
        const load = Promise.withResolvers<GitHubResult<ReviewQueue>>();
        loads.push({ list, signal, resolve: load.resolve });
        return load.promise;
      }
    );
    const listsLoadedSince = (start: number) =>
      loads
        .slice(start)
        .map(({ list }) => list)
        .sort();
    const resolveLoads = () =>
      act(async () => {
        for (const load of loads) load.resolve(success([]));
      });
    const intervals = trackIntervals();
    const github = {
      loadReviewQueue,
      async loadPullRequestDetails() {
        throw new Error('No pull request is highlighted');
      },
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;

    const view = await createTestRenderer({ width: 80, height: 24 });
    const root = createRoot(view.renderer);
    act(() => {
      root.render(
        reviewQueuePage(
          github,
          unusedHerdr,
          defaultKeyBindings,
          () => undefined,
          7
        )
      );
    });
    await view.renderOnce();
    const loadingLines = view.captureCharFrame().split('\n');
    const reviewTitle = 'Fetching PRs to review…';
    expect(view.captureCharFrame()).not.toContain('All repositories');
    expect(loadingLines.filter((line) => line.trim() !== '')).toHaveLength(1);
    expect(loadingLines.some((line) => line.trim() === reviewTitle)).toBe(true);
    expect(
      loadingLines
        .find((line) => line.includes(reviewTitle))
        ?.indexOf(reviewTitle)
    ).toBe(Math.floor((80 - reviewTitle.length) / 2));
    expect(listsLoadedSince(0)).toEqual(['authored', 'reviewQueue']);

    await resolveLoads();
    await view.waitForFrame((frame) => frame.includes('No reviews waiting'));
    await act(async () => view.mockInput.pressKey('r'));
    expect(listsLoadedSince(2)).toEqual(['authored', 'reviewQueue']);
    await resolveLoads();

    await intervals.runRefreshes(7 * 60_000);
    expect(listsLoadedSince(4)).toEqual(['authored', 'reviewQueue']);
    await resolveLoads();

    await act(async () => view.mockInput.pressKey('r'));
    expect(listsLoadedSince(6)).toEqual(['authored', 'reviewQueue']);
    const activeSignals = loads.slice(6).map(({ signal }) => signal);
    expect(activeSignals.some((signal) => signal.aborted)).toBe(false);
    act(() => {
      root.unmount();
    });
    expect(activeSignals.every((signal) => signal.aborted)).toBe(true);
    intervals.restore();
    view.renderer.destroy();
  });

  test('uses all queue rows until Enter opens captured full-screen details', async () => {
    const loadPullRequestDetails = jest.fn(async (url: string) =>
      detailSources(
        pullRequestDetails(
          'Captured details',
          url === pullRequest.url ? pullRequest : secondPullRequest
        )
      )
    );
    const thirdPullRequest = {
      ...pullRequest,
      url: 'https://github.com/acme/widgets/pull/9',
      number: 9,
      title: 'Repair old widgets',
    } satisfies PullRequestSummary;
    const github = {
      async loadReviewQueue() {
        return success([pullRequest, secondPullRequest, thirdPullRequest]);
      },
      loadPullRequestDetails,
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 90,
      height: 26,
    });

    const queueFrame = await view.waitForFrame((frame) =>
      frame.includes('Repair old widgets')
    );
    expect(queueFrame).not.toContain('Pull request details ·');
    expect(loadPullRequestDetails).not.toHaveBeenCalled();

    act(() => {
      view.mockInput.pressEnter();
    });
    const modal = await view.waitForFrame((frame) =>
      frame.includes('Pull request details · acme/widgets #7')
    );
    expect(modal).not.toContain('Review requests All repositories 3 open');
    expect(loadPullRequestDetails).toHaveBeenCalledWith(
      pullRequest.url,
      expect.any(AbortSignal)
    );

    await act(async () => view.mockInput.pressKey('q'));
    const returned = await view.waitForFrame((frame) =>
      frame.includes('Review requests All repositories 3 open')
    );
    expect(returned).toContain('Improve widgets');
    view.renderer.destroy();
  });

  test('shows each reviewer’s latest submission while retaining older reviews in conversation', async () => {
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return {
          ...detailSources(pullRequestDetails('Improve widgets')),
          reviews: success([
            {
              author: 'reviewer',
              state: 'CHANGES_REQUESTED',
              submittedAt: '2026-08-21T10:00:00Z',
              body: 'Please fix the widget',
            },
            {
              author: 'reviewer',
              state: 'APPROVED',
              submittedAt: '2026-08-21T11:00:00Z',
              body: 'The widget is fixed',
            },
            {
              author: 'other-reviewer',
              state: 'CHANGES_REQUESTED',
              submittedAt: '2026-08-21T11:30:00Z',
              body: 'Another issue remains',
            },
          ]),
        };
      },
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 65,
    });
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    act(() => {
      view.mockInput.pressEnter();
    });
    const frame = await view.waitForFrame((frame) =>
      frame.includes('The widget is fixed')
    );
    expect(frame).toContain('Submitted: reviewer · APPROVED');
    expect(frame).not.toContain('Submitted: reviewer · CHANGES_REQUESTED');
    expect(frame).toContain('Submitted: other-reviewer · CHANGES_REQUESTED');
    expect(frame).toContain('Please fix the widget');
    expect(frame).toContain('Another issue remains');
    view.renderer.destroy();
  });

  test('copies a completed mouse selection from pull request details', async () => {
    const details = {
      ...pullRequestDetails('Copy details'),
      body: `Selectable details

| Kind | Value |
| --- | --- |
| Table | Table details |`,
    };
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return detailSources(details);
      },
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 90,
      height: 24,
    });
    const copy = jest
      .spyOn(view.renderer, 'copyToClipboardOSC52')
      .mockReturnValue(true);

    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    await act(view.mockInput.pressEnter);
    const frame = await view.waitForFrame((output) =>
      output.includes('Selectable details')
    );
    const normalBackground = spanContaining(
      view.captureSpans(),
      'Selectable details'
    ).bg.toInts();
    const lines = frame.split('\n');
    const row = lines.findIndex((line) => line.includes('Selectable details'));
    const column = lines[row]?.indexOf('Selectable details') ?? -1;
    expect(row).toBeGreaterThanOrEqual(0);
    expect(column).toBeGreaterThanOrEqual(0);

    await act(() =>
      view.mockMouse.drag(
        column,
        row,
        column + 'Selectable details'.length,
        row
      )
    );

    const selectedText = view.renderer.getSelection()?.getSelectedText();
    expect(selectedText).toContain('Selectable details');
    await view.waitFor(() =>
      allSpans(view.captureSpans()).some(
        (span) => span.text.includes('Selectable') && span.bg.intent === 'rgb'
      )
    );
    const selectedSpan = allSpans(view.captureSpans()).find(
      (span) => span.text.includes('Selectable') && span.bg.intent === 'rgb'
    );
    expect(selectedSpan).toBeDefined();
    if (selectedSpan === undefined) throw new Error('Selection is not visible');
    expect(selectedSpan.bg.toInts()).not.toEqual(normalBackground);
    expect(selectedSpan.bg.intent).toBe('rgb');
    expect(copy).toHaveBeenCalledWith(selectedText);

    const tableFrame = view.captureCharFrame().split('\n');
    const tableRow = tableFrame.findIndex((line) =>
      line.includes('Table details')
    );
    const tableColumn = tableFrame[tableRow]?.indexOf('Table details') ?? -1;
    expect(tableRow).toBeGreaterThanOrEqual(0);
    expect(tableColumn).toBeGreaterThanOrEqual(0);
    await act(() =>
      view.mockMouse.drag(
        tableColumn,
        tableRow,
        tableColumn + 'Table details'.length,
        tableRow
      )
    );
    await view.waitFor(() =>
      allSpans(view.captureSpans()).some(
        (span) => span.text.includes('detail') && span.bg.intent === 'rgb'
      )
    );
    expect(copy).toHaveBeenCalledTimes(2);
    view.renderer.destroy();
  });

  test('groups each review thread behind one header, keeps replies with it, dims resolved threads, and hides empty comment-only reviews', async () => {
    const comment = {
      path: 'src/a.ts',
      line: 3,
      startLine: null,
      inReplyToId: null,
      resolved: false,
      outdated: false,
    } satisfies Partial<PullRequestInlineComment>;
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return {
          ...detailSources(pullRequestDetails('Details')),
          reviews: success([
            {
              author: 'alice',
              submittedAt: '2026-08-21T10:00:01Z',
              state: 'COMMENTED',
              body: '',
            },
            {
              author: 'erin',
              submittedAt: '2026-08-21T10:40:00Z',
              state: 'COMMENTED',
              body: 'Summary finding',
            },
            {
              author: 'frank',
              submittedAt: '2026-08-21T10:50:00Z',
              state: 'APPROVED',
              body: '',
            },
          ]),
          issueComments: success([
            {
              id: 'issue',
              author: 'carol',
              createdAt: '2026-08-21T10:10:00Z',
              body: 'Unrelated issue comment',
            },
          ]),
          inlineComments: success([
            {
              ...comment,
              id: '1',
              threadId: 'open',
              author: 'alice',
              createdAt: '2026-08-21T10:00:00Z',
              body: 'Root finding',
            },
            {
              ...comment,
              id: '2',
              threadId: 'open',
              author: 'bob',
              createdAt: '2026-08-21T10:30:00Z',
              inReplyToId: '1',
              body: 'Reply finding',
            },
            {
              ...comment,
              id: '3',
              threadId: 'done',
              author: 'dave',
              createdAt: '2026-08-21T10:20:00Z',
              path: 'src/b.ts',
              resolved: true,
              source: {
                diffHunk:
                  '@@ -1,2 +1,3 @@\n const context = 1;\n const kept = 2;\n+const resolvedCode = 3;',
                side: 'RIGHT',
                startSide: null,
                line: 3,
                startLine: null,
              },
              body: 'Resolved finding',
            },
          ]),
        };
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await renderWithPalette(github, terminalPalettes[0].colors);
    view.resize(100, 80);
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    await act(async () => {
      view.mockInput.pressEnter();
      await Bun.sleep(0);
    });
    const frame = await view.waitForFrame((frame) =>
      frame.includes('Resolved finding')
    );
    let previous = -1;
    for (const text of [
      'Root finding',
      'Reply finding',
      'Unrelated issue comment',
      'Resolved finding',
    ]) {
      expect(frame.indexOf(text)).toBeGreaterThan(previous);
      previous = frame.indexOf(text);
    }
    expect(frame.match(/Review thread/g)).toHaveLength(2);
    expect(frame).not.toContain('Submitted review · alice');
    expect(frame).toContain('Submitted review · erin');
    expect(frame).toContain('Summary finding');
    expect(frame).toContain('Submitted review · frank');
    expect(frame.match(/src\/a\.ts:3/g)).toHaveLength(1);
    expect(frame).toContain('src/a.ts:3 · unresolved · current');
    expect(frame).toContain('src/b.ts:3 · resolved · current');
    expect(frame).not.toContain('thread start');
    expect(frame).not.toContain('reply to');
    expect(frame).toMatch(/│ bob · 2026-08-21T10:30:00Z/);
    expect(frame).toMatch(/│ Reply finding/);
    const spans = view.captureSpans();
    expect(spanContaining(spans, 'Resolved finding').fg.toInts()).not.toEqual(
      spanContaining(spans, 'Root finding').fg.toInts()
    );
    expect(spanContaining(spans, 'dave').fg.toInts()).not.toEqual(
      spanContaining(spans, 'alice').fg.toInts()
    );
    // Dimming a resolved thread keeps its gutter and bodies on the terminal background.
    for (const text of ['const context = 1;', 'Resolved finding']) {
      const line = spans.lines.find((candidate) =>
        candidate.spans.some((span) => span.text.includes(text))
      );
      const textIndex =
        line?.spans.findIndex((span) => span.text.includes(text)) ?? -1;
      expect(
        line?.spans.slice(0, textIndex + 1).map((span) => span.bg.intent)
      ).toEqual(Array.from({ length: textIndex + 1 }, () => 'default'));
    }
    view.renderer.destroy();
  });

  test('shows saved source separately from suggestions, marks ranges, and does not repeat context for replies', async () => {
    const inline = {
      threadId: 'ts-thread',
      author: 'Copilot',
      createdAt: '2026-08-21T10:00:00Z',
      path: 'frontend/src/actions/update-group-action.ts',
      line: 50,
      startLine: null,
      inReplyToId: null,
      resolved: false,
      outdated: true,
      source: {
        diffHunk:
          '@@ -0,0 +44,4 @@\n+  }\n+\n+  try {\n+    await api.update_group(cleanUpdateData, {',
        side: 'RIGHT',
        startSide: null,
        line: 47,
        startLine: null,
      },
    } satisfies Omit<PullRequestInlineComment, 'id' | 'body'>;
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return {
          ...detailSources(pullRequestDetails('Details')),
          inlineComments: success([
            {
              ...inline,
              id: 'ts',
              body: 'Use the camelCase client.\n```suggestion\nawait api.updateGroup(cleanUpdateData, {\n```',
            },
            {
              ...inline,
              id: 'reply',
              createdAt: '2026-08-21T10:01:00Z',
              inReplyToId: 'ts',
              body: 'Reply without repeated source.',
            },
            {
              ...inline,
              id: 'go',
              threadId: 'go-thread',
              createdAt: '2026-08-21T10:02:00Z',
              path: 'backend/api/update-group.go',
              line: 16,
              startLine: 15,
              source: {
                diffHunk:
                  '@@ -15,2 +15,2 @@\n types.Authorization\n-Id string `path:"id"`\n+Id string `uri:"id"`',
                side: 'LEFT',
                startSide: 'LEFT',
                line: 16,
                startLine: 15,
              },
              body: 'Use the uri tag.',
            },
            {
              ...inline,
              id: 'missing',
              threadId: 'missing-thread',
              createdAt: '2026-08-21T10:03:00Z',
              source: { ...inline.source, line: 99 },
              body: 'Body remains visible with missing source.',
            },
            {
              ...inline,
              id: 'file',
              threadId: 'file-thread',
              createdAt: '2026-08-21T10:04:00Z',
              line: null,
              source: { ...inline.source, line: null },
              body: 'File-level comment has no anchored snippet.',
            },
          ]),
        };
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await renderWithPalette(github, terminalPalettes[0].colors);
    view.resize(120, 100);
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    await act(async () => {
      view.mockInput.pressEnter();
      await Bun.sleep(0);
    });
    const frame = await view.waitForFrame((frame) =>
      frame.includes('File-level comment has no anchored snippet.')
    );
    expect(frame).not.toContain('Source context · saved diff');
    expect(frame.match(/api\.update_group/g)).toHaveLength(1);
    expect(frame).toMatch(/>\s+47 \+\s+await api\.update_group/);
    expect(frame.indexOf('api.update_group')).toBeLessThan(
      frame.indexOf('Use the camelCase client.')
    );
    expect(frame).toContain('api.updateGroup');
    expect(frame).toMatch(/>\s+15\s+types.Authorization/);
    expect(frame).toMatch(/>\s+16\s+- Id string `path:"id"`/);
    expect(frame).toContain('Source context unavailable:');
    expect(frame).toContain('Body remains visible with missing source.');
    const codeBlocks: CodeRenderable[] = [];
    const collect = (node: Renderable) => {
      if (node instanceof CodeRenderable) codeBlocks.push(node);
      for (const child of node.getChildren()) collect(child);
    };
    collect(view.renderer.root);
    await act(async () => {
      await Promise.all(codeBlocks.map((code) => code.highlightingDone));
    });
    await view.renderOnce();
    const spans = view.captureSpans();
    expectColor(spanContaining(spans, 'try').fg, '#8a328a');
    expect(spanContaining(spans, 'update_group').fg.intent).toBe('default');
    expectColor(
      spanContaining(spans, 'update_group').bg,
      terminalPalettes[0].highlightedBackground
    );
    const addedLine = spans.lines.find((line) =>
      line.spans.some((span) => span.text.includes('update_group'))
    );
    const addedSign = addedLine?.spans.find((span) => span.text.includes('+'));
    expect(addedSign).toBeDefined();
    if (addedSign === undefined) throw new Error('Expected added-line gutter');
    expectColor(addedSign.fg, '#168216');
    expect(spanContaining(spans, 'path:"id"').fg.intent).toBe('default');
    view.renderer.destroy();
  });

  test('highlights tagged code and infers inline code and suggestions from the file extension across refreshes', async () => {
    let inferredBody =
      'Replace the client call.\n```suggestion\n    await api.updateGroup(cleanUpdateData, {\n```\n\nIndented alternative:\n\n    const indented = <span />;';
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return {
          ...detailSources({
            ...pullRequestDetails('Details'),
            body: '```ts\nconst tagged = "hello";\n```',
          }),
          inlineComments: success([
            {
              id: 'inferred',
              threadId: 'inferred-thread',
              author: 'copilot',
              createdAt: '2026-08-21T10:00:00Z',
              body: inferredBody,
              path: 'src/widget.tsx',
              line: 1,
              startLine: null,
              inReplyToId: null,
              resolved: false,
              outdated: false,
            },
            {
              id: 'explicit',
              threadId: 'explicit-thread',
              author: 'copilot',
              createdAt: '2026-08-21T11:00:00Z',
              body: '```js\nconst explicit = 42;\n```',
              path: 'src/widget.py',
              line: 1,
              startLine: null,
              inReplyToId: null,
              resolved: false,
              outdated: false,
            },
          ]),
        };
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await renderWithPalette(github, terminalPalettes[0].colors);
    view.resize(100, 80);
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    await act(async () => {
      view.mockInput.pressEnter();
      await Bun.sleep(0);
    });
    await view.waitForFrame((frame) => frame.includes('const explicit'));
    const codeBlocks: CodeRenderable[] = [];
    const collect = (node: Renderable) => {
      if (node instanceof CodeRenderable && node.filetype !== 'markdown')
        codeBlocks.push(node);
      for (const child of node.getChildren()) collect(child);
    };
    collect(view.renderer.root);
    expect(codeBlocks.map((code) => code.filetype)).toEqual([
      'typescript',
      'typescriptreact',
      'typescriptreact',
      'javascript',
    ]);
    await act(async () => {
      await Promise.all(codeBlocks.map((code) => code.highlightingDone));
    });
    await view.renderOnce();
    const frame = view.captureSpans();
    expectColor(spanContaining(frame, 'const').fg, '#8a328a');
    expectColor(
      spanContaining(frame, 'const').bg,
      terminalPalettes[0].highlightedBackground
    );
    const taggedLine = frame.lines.findIndex((line) =>
      line.spans.some((span) => span.text.includes('tagged'))
    );
    for (const index of [taggedLine - 1, taggedLine, taggedLine + 1]) {
      const coloredWidth = frame.lines[index].spans
        .filter((span) =>
          span.bg.equals(
            RGBA.fromHex(terminalPalettes[0].highlightedBackground)
          )
        )
        .reduce((width, span) => width + Bun.stringWidth(span.text), 0);
      expect(coloredWidth).toBe(96);
    }
    expect(
      frame.lines[taggedLine - 3].spans.map((span) => span.text).join('')
    ).toContain('Description');
    const suggestionLine = frame.lines.findIndex((line) =>
      line.spans.some((span) => span.text.includes('updateGroup'))
    );
    expect(
      frame.lines[suggestionLine - 3].spans.map((span) => span.text).join('')
    ).toContain('Replace the client call.');
    for (const index of [
      taggedLine - 2,
      taggedLine + 2,
      suggestionLine - 2,
      suggestionLine + 2,
    ]) {
      // Inline comment bodies sit behind the review thread gutter.
      expect(
        frame.lines[index].spans
          .map((span) => span.text)
          .join('')
          .replace('│', '')
          .trim()
      ).toBe('');
      expect(
        frame.lines[index].spans.some((span) =>
          span.bg.equals(
            RGBA.fromHex(terminalPalettes[0].highlightedBackground)
          )
        )
      ).toBe(false);
    }
    expect(
      frame.lines[suggestionLine + 3].spans.map((span) => span.text).join('')
    ).toContain('Indented alternative:');
    expectColor(spanContaining(frame, 'hello').fg, '#168216');
    expectColor(spanContaining(frame, '42').fg, '#8a6900');
    inferredBody = '```\nconst refreshed = <div />;\n```';
    await act(async () => view.mockInput.pressKey('r'));
    await view.waitForFrame((frame) => frame.includes('const refreshed'));
    codeBlocks.length = 0;
    collect(view.renderer.root);
    expect(codeBlocks.map((code) => code.filetype)).toEqual([
      'typescript',
      'typescriptreact',
      'javascript',
    ]);
    await act(async () => {
      await Promise.all(codeBlocks.map((code) => code.highlightingDone));
    });
    await view.renderOnce();
    expectColor(spanContaining(view.captureSpans(), 'refreshed').fg, '#8a6900');
    expectColor(
      spanContaining(view.captureSpans(), 'refreshed').bg,
      terminalPalettes[0].highlightedBackground
    );
    view.renderer.destroy();
  });

  test('keeps symmetric unshaded and shaded spacing around multiple Copilot snippets', async () => {
    const body = [
      '<details>',
      '<summary>Comments suppressed due to low confidence (3)</summary>',
      '',
      '**frontend/src/api/ts-client/index.ts:1**',
      '* Reintroduce authentication handling.',
      '```',
      'import { initClient } from "@ts-rest/core";',
      '```',
      '**backend/api/update-group.go:32**',
      '* Return a 403 error for unauthorized requests.',
      '```',
      '\t}',
      '```',
      '**frontend/src/app/dashboard/[group_id]/settings/page.tsx:12**',
      '* Update the params type.',
      '```',
      '  params: Promise<{',
      '```',
      '</details>',
    ].join('\n');
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return {
          ...detailSources(pullRequestDetails('Details')),
          reviews: success([
            {
              author: 'copilot-pull-request-reviewer',
              submittedAt: '2026-08-21T10:00:00Z',
              state: 'COMMENTED',
              body,
            },
          ]),
        };
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await renderWithPalette(github, terminalPalettes[0].colors);
    view.resize(160, 100);
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    await act(async () => {
      view.mockInput.pressEnter();
      await Bun.sleep(0);
    });
    await view.waitForFrame((frame) => frame.includes('params: Promise<{'));
    const findBlocks = (node: Renderable): Renderable[] =>
      node
        .getChildren()
        .flatMap((child) =>
          child.id.endsWith('-background') ? [child] : findBlocks(child)
        );
    const blocks = findBlocks(view.renderer.root);
    expect(blocks).toHaveLength(3);
    const frame = view.captureSpans();
    const chars = view.captureCharFrame().split('\n');
    const background = RGBA.fromHex(terminalPalettes[0].highlightedBackground);
    for (const block of blocks) {
      for (const index of [block.y - 1, block.y + block.height]) {
        expect(chars[index].slice(0, -1).trim()).toBe('');
        expect(
          frame.lines[index].spans.some((span) => span.bg.equals(background))
        ).toBe(false);
      }
      for (const index of [block.y, block.y + block.height - 1]) {
        expect(
          frame.lines[index].spans
            .filter((span) => span.bg.equals(background))
            .reduce((width, span) => width + Bun.stringWidth(span.text), 0)
        ).toBe(block.width);
        expect(chars[index].slice(0, -1).trim()).toBe('');
      }
    }
    view.renderer.destroy();
  });

  test('does not double the trailing gap when a comment ends in code', async () => {
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return {
          ...detailSources(pullRequestDetails('Details')),
          issueComments: success([
            {
              id: 'first',
              author: 'first-author',
              createdAt: '2026-08-21T10:00:00Z',
              body: '```\nfirst snippet\n```',
            },
            {
              id: 'last',
              author: 'last-author',
              createdAt: '2026-08-21T11:00:00Z',
              body: '```\nlast snippet\n```',
            },
          ]),
        };
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await renderWithPalette(github, terminalPalettes[0].colors);
    view.resize(100, 80);
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    await act(async () => {
      view.mockInput.pressEnter();
      await Bun.sleep(0);
    });
    const frame = await view.waitForFrame((frame) =>
      frame.includes('last snippet')
    );
    const lines = frame.split('\n');
    const first = lines.findIndex((line) => line.includes('first snippet'));
    const last = lines.findIndex((line) => line.includes('last snippet'));
    // Code line, shaded padding, one unshaded gap, then the next divider/footer.
    expect(lines[first + 2].slice(0, -1).trim()).toBe('');
    expect(lines[first + 3]).toContain('─');
    expect(lines[last + 2].slice(0, -1).trim()).toBe('');
    expect(lines[last + 3]).toContain('k/up/j/down line');
    view.renderer.destroy();
  });

  test('hides Markdown reference metadata and separates conversation comments', async () => {
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return {
          ...detailSources(pullRequestDetails('Details')),
          issueComments: success([
            {
              id: 'bot',
              author: 'vercel',
              createdAt: '2026-08-21T10:00:00Z',
              body: '[vc]: #HQUbrs6BjHgtz1RmoebhtLxO2z1FOJLFnbYAbpvO4zg=:\neyJwcm9qZWN0cyI6W119\n\nDeployment ready.',
            },
            {
              id: 'human',
              author: 'octocat',
              createdAt: '2026-08-21T11:00:00Z',
              body: 'Looks good.',
            },
          ]),
        };
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 80,
    });
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    await act(async () => {
      view.mockInput.pressEnter();
      await Bun.sleep(0);
    });
    const frame = await view.waitForFrame((frame) =>
      frame.includes('Looks good.')
    );
    expect(frame).toContain('Deployment ready.');
    expect(frame).not.toContain('[vc]:');
    expect(frame).not.toContain('eyJwcm9qZWN0cyI6W119');
    const lines = frame.split('\n');
    for (const author of ['vercel', 'octocat']) {
      const header = lines.findIndex((line) =>
        line.includes(`Issue comment · ${author}`)
      );
      expect(lines[header - 1]).toContain('─');
      expect(lines[header + 1]?.slice(0, -1).trim()).toBe('');
    }
    view.renderer.destroy();
  });

  test('strips HTML from GitHub-authored bodies and keeps their text and table image labels', async () => {
    const icon = (alt: string) =>
      `<a><picture><source media="(prefers-color-scheme: dark)" srcset="https://assets.wiz.io/dark.svg"><img align="top" alt="${alt}" title="${alt}" src="https://assets.wiz.io/light.svg"></picture></a>`;
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return {
          ...detailSources({
            ...pullRequestDetails('Details'),
            body: `<details><summary>Release notes</summary>\n\nShip <b>it</b>. ${icon('Screenshot')}\n</details>`,
          }),
          issueComments: success([
            {
              id: 'wiz',
              author: 'wiz-488af8faf4',
              createdAt: '2026-08-21T10:00:00Z',
              body: [
                '#### Wiz Scan Summary',
                '| Scanner | Findings |',
                '|:--|:--|',
                `| ${icon('Secret Finding')}&ensp;Secrets | 1 ${icon('High')}&emsp;3 ${icon('Info')} |`,
                '',
                '<a href="https://app.wiz.io/findings" target="_blank">View scan details in Wiz</a>',
                '<!-- WizScan-0e16b247-ScanResult -->',
              ].join('\n'),
            },
          ]),
        };
      },
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 80,
    });
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    await act(async () => {
      view.mockInput.pressEnter();
      await Bun.sleep(0);
    });
    const frame = await view.waitForFrame((frame) =>
      frame.includes('View scan details in Wiz')
    );
    expect(frame).toContain('Release notes');
    expect(frame).toContain('Ship it.');
    expect(frame).toMatch(/Scanner +Findings/);
    expect(frame).toMatch(/  Secret Finding Secrets +1 High 3 Info /);
    for (const hidden of [
      '<',
      '&ensp;',
      '&emsp;',
      'Screenshot',
      'assets.wiz.io',
      'app.wiz.io',
      'WizScan',
    ]) {
      expect(frame).not.toContain(hidden);
    }
    view.renderer.destroy();
  });

  test('shows images on their own lines as pictures, loaded together through GitHub, and names images it cannot show', async () => {
    const loadImages = jest.fn(
      async (
        _pullRequestUrl: string,
        urls: readonly string[],
        _signal: AbortSignal
      ): Promise<GitHubResult<readonly (Uint8Array | undefined)[]>> =>
        success(
          urls.map((url) => (url.endsWith('red.png') ? redPng : undefined))
        )
    );
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return {
          ...detailSources({
            ...pullRequestDetails('Details'),
            body: [
              'Before the change:',
              '<p align="center"><img alt="Red square" src="https://github.com/user-attachments/assets/red.png"></p>',
              'Inline <img alt="Hidden icon" src="https://x/icon.png"> text.',
            ].join('\n'),
          }),
          issueComments: success([
            {
              id: 'screenshot',
              author: 'octocat',
              createdAt: '2026-08-21T10:00:00Z',
              body: [
                'After the change:',
                '[![Missing shot](https://x/missing.png)](https://x/full.png)',
                '<img alt="Gone &amp; lost (v2)" src="https://x/gone.png">',
              ].join('\n'),
            },
          ]),
        };
      },
      loadImages,
      async submitReview() {
        throw new Error('No submission expected');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 60,
    });
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    await act(async () => {
      view.mockInput.pressEnter();
      await Bun.sleep(0);
    });
    const frame = await view.waitForFrame(
      (frame) =>
        frame.includes('█'.repeat(20)) &&
        frame.includes('Image unavailable: Missing shot') &&
        frame.includes('Image unavailable: Gone & lost (v2)')
    );
    const lines = frame.split('\n');
    const before = lines.findIndex((line) =>
      line.includes('Before the change:')
    );
    // 160×80 pixels at the assumed 8-pixel cells, which are twice as tall as wide.
    for (const row of [2, 3, 4, 5, 6]) {
      expect(lines[before + row]).toMatch(/^ {2}█{20} /);
    }
    expect(lines[before + 7]?.trim()).toBe('');
    expect(lines[before + 8]?.trim()).toBe('Inline  text.');
    expect(frame).not.toContain('Red square');
    expect(frame).not.toContain('Hidden icon');
    expect(loadImages.mock.calls).toEqual([
      [
        pullRequest.url,
        [
          'https://github.com/user-attachments/assets/red.png',
          'https://x/missing.png',
          'https://x/gone.png',
        ],
        expect.any(AbortSignal),
      ],
    ]);
    view.renderer.destroy();
  });

  test('renders all GitHub-authored bodies as Markdown and keeps context as text while scrolling', async () => {
    const details = {
      ...pullRequestDetails('**Literal metadata title**'),
      body: [
        '# Rendered heading',
        '',
        '**Emphasized description**',
        '',
        'This description line is intentionally long enough to wrap across the details viewport while keeping every GitHub-authored word visible to the reviewer.',
      ].join('\n'),
    };
    const sources = {
      metadata: success(details),
      reviews: success([
        {
          author: 'reviewer',
          state: 'CHANGES_REQUESTED',
          submittedAt: '2026-08-21T11:00:00Z',
          body: '[Review link](https://example.com/review)',
        },
      ]),
      checks: success([{ name: '`literal check name`', state: 'SUCCESS' }]),
      issueComments: success([
        {
          id: 'issue-1',
          author: 'commenter',
          createdAt: '2026-08-21T10:00:00Z',
          body: '- first issue item\n- second issue item\n\n> quoted issue',
        },
      ]),
      inlineComments: success([
        {
          id: '99',
          threadId: 'thread-88',
          author: 'inline-reviewer',
          createdAt: '2026-08-21T12:00:00Z',
          body: '```ts\nconst rendered = true;\n```',
          path: 'src/**literal-context**.ts',
          startLine: 4,
          line: 7,
          inReplyToId: '88',
          resolved: true,
          outdated: true,
        },
      ]),
    };
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return sources;
      },
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const bindings = {
      ...defaultKeyBindings,
      selectPrevious: ['i'],
      selectNext: ['m'],
      pagePrevious: ['u'],
      pageNext: ['v'],
      scrollStart: ['a'],
      scrollEnd: ['b'],
      openInBrowser: ['w'],
    } satisfies EffectiveKeyBindings;
    const view = await testRender(
      reviewQueuePage(github, unusedHerdr, bindings),
      {
        width: 100,
        height: 24,
      }
    );

    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    act(() => {
      view.mockInput.pressEnter();
    });
    const startFrame = await view.waitForFrame(
      (frame) =>
        frame.includes('Rendered heading') &&
        frame.includes('Emphasized description')
    );
    expect(startFrame).toContain('**Literal metadata title**');
    expect(startFrame).toContain('`literal check name` · SUCCESS');
    expect(startFrame).not.toContain('# Rendered heading');
    expect(startFrame).not.toContain('**Emphasized description**');
    expect(startFrame).toContain('details viewport while');
    expect(startFrame).toContain(
      'keeping every GitHub-authored word visible to the reviewer.'
    );

    await act(async () => view.mockInput.pressKey('v'));
    await act(async () => view.mockInput.pressKey('m'));
    await act(async () => view.mockInput.pressKey('b'));
    const endFrame = await view.waitForFrame(
      (frame) =>
        frame.includes('const rendered = true;') && frame.includes('i/m line')
    );
    expect(endFrame).toContain('- first issue item');
    expect(endFrame).toContain('- second issue item');
    expect(endFrame).toContain('quoted issue');
    expect(endFrame).not.toContain('> quoted issue');
    expect(endFrame).toContain('Review link (https://example.com/review)');
    expect(endFrame).not.toContain('[Review link]');
    expect(endFrame).not.toContain('```');
    expect(endFrame).toContain(
      'src/**literal-context**.ts:4-7 · resolved · outdated'
    );
    expect(endFrame).toContain('Submitted review · reviewer');

    await act(async () => view.mockInput.pressKey('a'));
    await view.waitForFrame((frame) =>
      frame.includes('Pull request details · acme/widgets #7')
    );
    await act(async () => view.mockInput.pressKey('u'));
    view.renderer.destroy();
  });

  test('moves details page actions by the current half viewport and clamps at both ends', async () => {
    const details = {
      ...pullRequestDetails('Half-page details'),
      body: Array.from(
        { length: 60 },
        (_, index) => `description line ${index}`
      ).join('\n'),
    };
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      async loadPullRequestDetails() {
        return detailSources(details);
      },
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 9,
    });

    const press = async (
      key: string,
      modifiers?: { readonly ctrl?: boolean }
    ) => {
      await act(async () => {
        view.mockInput.pressKey(key, modifiers);
        await view.renderOnce();
      });
    };

    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    act(() => {
      view.mockInput.pressEnter();
    });
    const startFrame = await view.waitForFrame((frame) =>
      frame.includes('Half-page details')
    );

    await press('d', { ctrl: true });
    const firstDownFrame = view.captureCharFrame();
    expect(firstDownFrame.split('\n')[0]?.trimStart()).toStartWith(
      'octocat · open'
    );

    await press('d', { ctrl: true });
    expect(view.captureCharFrame().split('\n')[0]?.trimStart()).toStartWith(
      'Reviewers'
    );

    await press('u', { ctrl: true });
    expect(view.captureCharFrame()).toBe(firstDownFrame);
    await press('u', { ctrl: true });
    expect(view.captureCharFrame()).toBe(startFrame);
    await press('u', { ctrl: true });
    expect(view.captureCharFrame()).toBe(startFrame);

    await press('END');
    const endFrame = view.captureCharFrame();
    const endDescriptionLine = firstDescriptionLine(endFrame);
    await press('d', { ctrl: true });
    expect(view.captureCharFrame()).toBe(endFrame);
    await press('u', { ctrl: true });
    expect(firstDescriptionLine(view.captureCharFrame())).toBe(
      endDescriptionLine - 4
    );

    for (let index = 0; index < 30; index += 1) {
      await press('u', { ctrl: true });
    }
    expect(view.captureCharFrame()).toBe(startFrame);

    await act(async () => {
      view.resize(100, 1);
      await view.renderOnce();
    });
    expect(view.captureCharFrame()).toContain('Pull request details');
    await press('d', { ctrl: true });
    expect(view.captureCharFrame()).not.toContain('Pull request details');
    await press('d', { ctrl: true });
    expect(view.captureCharFrame()).toContain('Pull request');
    await press('u', { ctrl: true });
    expect(view.captureCharFrame()).not.toContain('Pull request');
    await press('u', { ctrl: true });
    expect(view.captureCharFrame()).toContain('Pull request details');
    act(() => {
      view.renderer.destroy();
    });
  });

  test('keeps successful sources visible and exposes unchanged failed-source diagnostics', async () => {
    const diagnostic = 'exact gh diagnostic\nsecond line';
    const issueFailure = {
      kind: 'exit',
      operation: 'pullRequestIssueComments',
      url: pullRequest.url,
      exitCode: 1,
      stderr: diagnostic,
    } as const;
    const loadPullRequestDetails = jest.fn(async () => ({
      metadata: success(pullRequestDetails('Available metadata')),
      reviews: success([]),
      checks: success([{ name: 'unit', state: 'FAILURE' }]),
      issueComments: { ok: false, failure: issueFailure } as const,
      inlineComments: success([]),
    }));
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      loadPullRequestDetails,
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 90,
      height: 28,
    });
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    act(() => {
      view.mockInput.pressEnter();
    });
    const modal = await view.waitForFrame((frame) =>
      frame.includes('Issue comments unavailable')
    );
    expect(modal).toContain('unit · FAILURE');
    expect(modal).not.toContain(diagnostic);

    await act(async () => view.mockInput.pressKey('e'));
    const errors = await view.waitForFrame((frame) =>
      frame.includes('exact gh diagnostic')
    );
    expect(errors).toContain('second line');
    act(() => {
      view.mockInput.pressEscape();
    });
    await view.waitForFrame((frame) => !frame.includes('exact gh diagnostic'));
    await act(async () => {
      view.mockInput.pressKey('r');
      await Bun.sleep(20);
    });
    expect(loadPullRequestDetails).toHaveBeenCalledTimes(2);
    view.renderer.destroy();
  });

  test('the modal captures its target, owns input, and refetches on every opening', async () => {
    const loadPullRequestDetails = jest.fn(async (url: string) =>
      detailSources(
        pullRequestDetails(
          url === pullRequest.url ? 'First target' : 'Second target'
        )
      )
    );
    const openDiff = jest.fn(async () => ({ ok: true }) as const);
    const openReviewCommand = jest.fn(async () => ({ ok: true }) as const);
    const herdr = { openDiff, openReviewCommand } satisfies Herdr;
    const github = {
      async loadReviewQueue() {
        return success([pullRequest, secondPullRequest]);
      },
      loadPullRequestDetails,
      async submitReview() {
        throw new Error('Review Submission must stay closed');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github, herdr), {
      width: 90,
      height: 24,
      kittyKeyboard: true,
    });
    await view.waitForFrame((frame) => frame.includes('Improve widgets'));
    await act(async () => {
      view.mockInput.pressKey('e');
      view.mockInput.pressKey('d', { ctrl: true });
    });
    await act(async () => {
      view.mockInput.pressEnter();
    });
    const firstTargetFrame = await view.waitForFrame((frame) =>
      frame.includes('First target')
    );
    expect(firstTargetFrame).not.toContain(
      'Review requests All repositories 2 open'
    );
    await act(async () => {
      await view.mockInput.pressKey('j');
      await view.mockInput.pressKey('d');
      await view.mockInput.pressKey('c');
    });
    expect(openDiff).toHaveBeenCalledWith(pullRequest);
    expect(openReviewCommand).toHaveBeenCalledWith(pullRequest);
    expect(view.captureCharFrame()).toContain('First target');

    await act(async () => {
      view.mockInput.pressEscape();
    });
    await view.waitForFrame((frame) =>
      frame.includes('Review requests All repositories 2 open')
    );
    await act(async () => {
      view.mockInput.pressEnter();
      await Bun.sleep(20);
    });
    await view.waitForFrame((frame) => frame.includes('First target'));
    expect(loadPullRequestDetails).toHaveBeenCalledTimes(2);
    expect(loadPullRequestDetails).toHaveBeenLastCalledWith(
      pullRequest.url,
      expect.any(AbortSignal)
    );

    await act(async () => {
      view.mockInput.pressEscape();
    });
    await view.waitForFrame((frame) =>
      frame.includes('Review requests All repositories 2 open')
    );
    await act(async () => view.mockInput.pressKey('j'));
    await act(async () => {
      view.mockInput.pressEnter();
    });
    await view.waitForFrame((frame) => frame.includes('Second target'));
    expect(loadPullRequestDetails).toHaveBeenLastCalledWith(
      secondPullRequest.url,
      expect.any(AbortSignal)
    );
    await act(async () => {
      view.renderer.destroy();
      await Promise.resolve();
    });
  });
});

describe('Pull request detail actions', () => {
  for (const [name, bindings] of [
    ['default', defaultKeyBindings],
    [
      'remapped',
      {
        ...defaultKeyBindings,
        openInBrowser: ['x'],
        openDiff: ['w'],
        runReviewCommand: ['v'],
        composeReviewSubmission: ['a'],
      },
    ],
  ] as const) {
    test(`${name} actions use the captured detail target after the queue changes`, async () => {
      const intervals = trackIntervals();
      let reviewQueueLoads = 0;
      const loadReviewQueue = jest.fn<GitHub['loadReviewQueue']>(
        async (_signal, list = 'reviewQueue') => {
          if (list !== 'reviewQueue') return success([]);
          reviewQueueLoads += 1;
          return success(
            reviewQueueLoads === 1
              ? [pullRequest, secondPullRequest]
              : [secondPullRequest]
          );
        }
      );
      const loadPullRequestDetails = jest.fn(async () =>
        detailSources(pullRequestDetails('Captured action target'))
      );
      const openPullRequestInBrowser = jest.fn(async () => success(undefined));
      const submitReview = jest.fn(async () => success(undefined));
      const openDiff = jest.fn(async () => ({ ok: true }) as const);
      const openReviewCommand = jest.fn(async () => ({ ok: true }) as const);
      const view = await testRender(
        reviewQueuePage(
          {
            loadReviewQueue,
            loadPullRequestDetails,
            openPullRequestInBrowser,
            submitReview,
          },
          { openDiff, openReviewCommand },
          bindings
        ),
        { width: 100, height: 32, kittyKeyboard: true }
      );
      await view.waitForFrame((frame) => frame.includes(pullRequest.title));
      await act(view.mockInput.pressEnter);
      await view.waitForFrame((frame) =>
        frame.includes('Captured action target')
      );
      await intervals.runRefreshes(5 * 60_000);
      expect(listLoads(loadReviewQueue, 'reviewQueue')).toHaveLength(2);
      intervals.restore();

      for (const action of [
        'openInBrowser',
        'openDiff',
        'runReviewCommand',
      ] as const) {
        await act(async () => view.mockInput.pressKey(bindings[action][0]));
      }
      expect(openPullRequestInBrowser).toHaveBeenCalledWith(
        pullRequest.url,
        expect.any(AbortSignal)
      );
      expect(openDiff).toHaveBeenCalledWith(pullRequest);
      expect(openReviewCommand).toHaveBeenCalledWith(pullRequest);
      expect(view.captureCharFrame()).toContain('Captured action target');
      await act(async () => view.mockInput.pressKey('END'));
      // The footer wraps, so its hints are read as one line of words.
      const footer = (
        await view.waitForFrame((frame) => frame.includes('submit'))
      ).replace(/\s+/g, ' ');
      expect(footer).toContain(`${bindings.openInBrowser[0]} browser`);
      expect(footer).toContain(`${bindings.openDiff[0]} diff`);
      expect(footer).toContain(`${bindings.runReviewCommand[0]} review`);
      expect(footer).toContain(`${bindings.composeReviewSubmission[0]} submit`);

      await act(async () =>
        view.mockInput.pressKey(bindings.composeReviewSubmission[0])
      );
      await view.waitForFrame((frame) => frame.includes('Ctrl+A Approve'));
      await act(view.mockInput.pressEscape);
      await view.waitForFrame((frame) => !frame.includes('Ctrl+A Approve'));
      expect(submitReview).not.toHaveBeenCalled();
      expect(view.captureCharFrame()).toContain('submit');
      await act(async () =>
        view.mockInput.pressKey(bindings.composeReviewSubmission[0])
      );
      await view.waitForFrame((frame) => frame.includes('Ctrl+A Approve'));
      await act(async () => view.mockInput.typeText('Reviewed from details'));
      await act(async () => view.mockInput.pressKey('c', { ctrl: true }));
      await view.waitForFrame((frame) => !frame.includes('Ctrl+A Approve'));
      expect(submitReview).toHaveBeenCalledWith(
        {
          url: pullRequest.url,
          message: 'Reviewed from details',
          decision: 'comment',
        },
        expect.any(AbortSignal)
      );
      expect(loadPullRequestDetails).toHaveBeenCalledTimes(2);
      expect(listLoads(loadReviewQueue, 'reviewQueue')).toHaveLength(3);
      expect(openPullRequestInBrowser).toHaveBeenCalledTimes(1);
      expect(openDiff).toHaveBeenCalledTimes(1);
      expect(openReviewCommand).toHaveBeenCalledTimes(1);
      await act(async () => view.mockInput.pressKey('HOME'));
      await view.waitForFrame((frame) =>
        frame.includes('Captured action target')
      );
      await act(view.mockInput.pressEscape);
      const queue = await view.waitForFrame((frame) =>
        frame.includes('Review requests')
      );
      expect(queue).toContain(secondPullRequest.title);
      expect(queue).not.toContain(pullRequest.title);
      await act(async () => {
        view.renderer.destroy();
        await Promise.resolve();
      });
    });
  }
});

describe('Pull request detail action failures', () => {
  for (const [key, label] of [
    ['b', 'in the browser'],
    ['d', 'diff'],
    ['c', 'Review Command'],
  ] as const) {
    test(`shows ${label} failures above scrolled details and permits retry`, async () => {
      const openPullRequestInBrowser = jest
        .fn<ProductionGitHub['openPullRequestInBrowser']>()
        .mockResolvedValueOnce({
          ok: false,
          failure: {
            kind: 'exit',
            operation: 'openPullRequestInBrowser',
            url: pullRequest.url,
            exitCode: 1,
            stderr: 'browser unavailable',
          },
        })
        .mockResolvedValue(success(undefined));
      const openHerdr = jest
        .fn<Herdr['openDiff']>()
        .mockResolvedValueOnce({
          ok: false,
          failure: {
            operation: 'createTab',
            message: 'Tab unavailable',
            exitCode: 17,
            stderr: 'workspace unavailable',
          },
        })
        .mockResolvedValue({ ok: true });
      const github = {
        async loadReviewQueue() {
          return success([pullRequest]);
        },
        async loadPullRequestDetails() {
          return detailSources({
            ...pullRequestDetails('Action failure target'),
            body: Array.from(
              { length: 60 },
              (_, i) => `description line ${i}`
            ).join('\n'),
          });
        },
        openPullRequestInBrowser,
        async submitReview() {
          throw new Error('No submission expected');
        },
      } satisfies GitHub;
      const view = await testRender(
        reviewQueuePage(github, {
          openDiff: openHerdr,
          openReviewCommand: openHerdr,
        }),
        { width: 100, height: 24, kittyKeyboard: true }
      );
      await view.waitForFrame((frame) => frame.includes(pullRequest.title));
      await act(view.mockInput.pressEnter);
      await view.waitForFrame((frame) =>
        frame.includes('Action failure target')
      );
      await act(async () => view.mockInput.pressKey('END'));
      await view.waitForFrame((frame) => frame.includes('description line 59'));
      await act(async () => view.mockInput.pressKey(key));
      const failure = await view.waitForFrame((frame) =>
        frame.includes('unavailable')
      );
      expect(failure).toContain('Pull request details · acme/widgets #7');
      expect(failure).toContain(
        `Could not open ${key === 'b' ? 'acme/widgets #7 in the browser' : label}`
      );
      expect(failure).toContain(
        key === 'b' ? 'browser unavailable' : 'exit code 17'
      );
      expect(failure).toContain(
        key === 'b' ? 'browser unavailable' : 'workspace unavailable'
      );
      await act(async () => view.mockInput.pressKey(key));
      const retried = await view.waitForFrame(
        (frame) => !frame.includes('unavailable')
      );
      expect(retried).toContain('Action failure target');
      expect(
        key === 'b' ? openPullRequestInBrowser : openHerdr
      ).toHaveBeenCalledTimes(2);
      await act(async () => {
        view.renderer.destroy();
        await Promise.resolve();
      });
    });
  }
});

describe('Review Queue browser action', () => {
  test('opens the pull request under the Cursor in the default browser', async () => {
    const openPullRequestInBrowser = jest.fn(async () => success(undefined));
    const github = {
      async loadReviewQueue() {
        return success([pullRequest, secondPullRequest]);
      },
      loadPullRequestDetails: pendingDetails,
      openPullRequestInBrowser,
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 30,
    });
    await view.waitForFrame((frame) => frame.includes(secondPullRequest.title));
    await act(async () => view.mockInput.pressArrow('down'));

    await act(async () => view.mockInput.pressKey('b'));

    expect(openPullRequestInBrowser).toHaveBeenCalledWith(
      secondPullRequest.url,
      expect.any(AbortSignal)
    );
    expect(view.captureCharFrame()).toContain(secondPullRequest.title);
    await act(async () => {
      view.renderer.destroy();
      await Promise.resolve();
    });
  });

  test('shows a GitHub CLI browser-launch failure', async () => {
    const browserLaunch = Promise.withResolvers<GitHubResult<void>>();
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      loadPullRequestDetails: pendingDetails,
      openPullRequestInBrowser() {
        return browserLaunch.promise;
      },
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 30,
    });
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));

    await act(async () => view.mockInput.pressKey('b'));
    await act(async () =>
      browserLaunch.resolve({
        ok: false,
        failure: {
          kind: 'exit',
          operation: 'openPullRequestInBrowser',
          url: pullRequest.url,
          exitCode: 1,
          stderr: 'browser unavailable',
        },
      })
    );

    const failure = await view.waitForFrame((frame) =>
      frame.includes('browser unavailable')
    );
    expect(failure).toContain(
      `Could not open ${pullRequest.repository} #${pullRequest.number} in the browser`
    );
    expectColor(
      spanContaining(view.captureSpans(), 'Could not open').fg,
      '#800000'
    );
    await act(async () => {
      view.renderer.destroy();
      await Promise.resolve();
    });
  });
});

describe('Review Queue Herdr actions', () => {
  test('opens the diff and the Review Command for the pull request under the Cursor', async () => {
    const github = {
      async loadReviewQueue() {
        return success([pullRequest, secondPullRequest]);
      },
      loadPullRequestDetails: pendingDetails,
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const openDiff = jest.fn(async () => ({ ok: true }) as const);
    const openReviewCommand = jest.fn(async () => ({ ok: true }) as const);
    const herdr = { openDiff, openReviewCommand } satisfies Herdr;
    const view = await testRender(reviewQueuePage(github, herdr), {
      width: 100,
      height: 30,
    });
    await view.waitForFrame((frame) => frame.includes(secondPullRequest.title));
    await act(async () => view.mockInput.pressArrow('down'));

    await act(async () => view.mockInput.pressKey('d'));
    expect(openDiff).toHaveBeenCalledWith(secondPullRequest);
    await act(async () => view.mockInput.pressKey('c'));
    expect(openReviewCommand).toHaveBeenCalledWith(secondPullRequest);

    const unchanged = await view.waitForFrame(
      (frame) =>
        frame.includes(secondPullRequest.title) &&
        frame.includes(pullRequest.title)
    );
    expect(unchanged).toContain(secondPullRequest.title);
    view.renderer.destroy();
  });

  test('shows an immediate Herdr CLI failure and allows another action', async () => {
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      loadPullRequestDetails: pendingDetails,
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const failedAttempt = Promise.withResolvers<HerdrResult>();
    const openReviewCommand = jest
      .fn<Herdr['openReviewCommand']>()
      .mockReturnValueOnce(failedAttempt.promise)
      .mockResolvedValueOnce({ ok: true });
    const herdr = {
      async openDiff() {
        return { ok: true } as const;
      },
      openReviewCommand,
    } satisfies Herdr;
    const view = await testRender(reviewQueuePage(github, herdr), {
      width: 100,
      height: 30,
    });
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));

    await act(async () => view.mockInput.pressKey('c'));
    await act(async () =>
      failedAttempt.resolve({
        ok: false,
        failure: {
          operation: 'createTab',
          message: 'herdr-core CLI failed while trying to create a tab.',
          exitCode: 17,
          stderr: 'workspace unavailable',
        },
      })
    );
    const failure = await view.waitForFrame((frame) =>
      frame.includes('workspace unavailable')
    );
    expect(failure).toContain('Could not open Review Command');
    expect(failure).toContain('exit code');
    expect(failure).toContain('17)');
    expect(failure).toContain(`${pullRequest.repository} #7`);

    await act(async () => view.mockInput.pressKey('c'));
    const retried = await view.waitForFrame(
      (frame) => !frame.includes('Could not open Review Command')
    );
    expect(retried).toContain(`${pullRequest.repository} #7`);
    expect(openReviewCommand).toHaveBeenCalledTimes(2);
    view.renderer.destroy();
  });

  test('names the diff in an immediate diff failure', async () => {
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      loadPullRequestDetails: pendingDetails,
      async submitReview() {
        throw new Error('Review Submission is not part of this page test');
      },
    } satisfies GitHub;
    const herdr = {
      async openDiff() {
        return {
          ok: false,
          failure: {
            operation: 'createTab',
            message:
              'lumen diff requires review to start inside a Git or Jujutsu repository.',
          },
        } as const;
      },
      async openReviewCommand() {
        throw new Error('The Review Command is not part of this page test');
      },
    } satisfies Herdr;
    const view = await testRender(reviewQueuePage(github, herdr), {
      width: 100,
      height: 30,
    });
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));

    await act(async () => view.mockInput.pressKey('d'));

    const failure = await view.waitForFrame((frame) =>
      frame.includes('Could not open diff')
    );
    expect(failure).toContain('Git or Jujutsu repository');
    view.renderer.destroy();
  });
});

describe('Review Submission', () => {
  test('details and submission own the scope key, and submission refresh keeps repo scope', async () => {
    const loadReviewQueue = jest.fn(
      async (
        _signal: AbortSignal,
        _list?: PullRequestList,
        _search?: readonly string[],
        _repository?: GitHubRepository,
        _page?: PullRequestPageRequest,
        _repositoryFilter?: readonly string[]
      ) => success([pullRequest])
    );
    const submitReview = jest.fn(async () => success(undefined));
    const view = await testRender(
      <ReviewQueuePage
        github={withPages({
          loadReviewQueue,
          loadPullRequestDetails: async () =>
            detailSources(pullRequestDetails('Scoped details')),
          openPullRequestInBrowser: unusedOpenPullRequestInBrowser,
          submitReview,
        })}
        herdr={unusedHerdr}
        keyBindings={defaultKeyBindings}
        refreshIntervalMinutes={5}
        githubSearchText="is:pr review-requested:@me state:open"
        loadCurrentRepository={async () => ({
          ok: true,
          repository: { nameWithOwner: 'acme/widgets', hostname: 'github.com' },
        })}
        onQuit={() => undefined}
      />,
      { width: 100, height: 30 }
    );
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));
    await act(async () => view.mockInput.pressKey('l'));
    await view.waitForFrame((frame) =>
      frame.includes('Review requests acme/widgets 1 open')
    );
    await act(view.mockInput.pressEnter);
    await view.waitForFrame((frame) => frame.includes('Scoped details'));
    await act(async () => view.mockInput.pressKey('l'));
    expect(listLoads(loadReviewQueue, 'reviewQueue')).toHaveLength(2);
    await act(view.mockInput.pressEscape);
    await view.waitForFrame((frame) => !frame.includes('Scoped details'));
    await act(async () => view.mockInput.pressKey('s'));
    await view.waitForFrame((frame) => frame.includes('Ctrl+A Approve'));
    await act(async () => view.mockInput.typeText('local feedback'));
    await view.waitForFrame((frame) => frame.includes('local feedback'));
    expect(listLoads(loadReviewQueue, 'reviewQueue')).toHaveLength(2);
    await act(async () => view.mockInput.pressKey('c', { ctrl: true }));
    const completed = await view.waitForFrame(
      (frame) => !frame.includes('Ctrl+A Approve')
    );
    expect(completed).toContain('Review requests acme/widgets 1 open');
    expect(completed).not.toContain('Commented on');
    expect(submitReview).toHaveBeenCalledTimes(1);
    expect(listLoads(loadReviewQueue, 'reviewQueue')).toHaveLength(3);
    expect(listLoads(loadReviewQueue, 'reviewQueue').at(-1)).toEqual([
      expect.any(AbortSignal),
      'reviewQueue',
      ['is:pr', 'review-requested:@me', 'state:open'],
      { nameWithOwner: 'acme/widgets', hostname: 'github.com' },
      { size: 25 },
      [],
    ]);
    view.renderer.destroy();
  });
  test('submits an exact multiline comment to the captured target and refreshes', async () => {
    const submission = Promise.withResolvers<GitHubResult<void>>();
    const loadReviewQueue = jest.fn(async () =>
      success([pullRequest, secondPullRequest])
    );
    const submitReview = jest.fn(() => submission.promise);
    const github = {
      loadReviewQueue,
      loadPullRequestDetails: pendingDetails,
      submitReview,
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 30,
    });
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));

    await act(async () => view.mockInput.pressKey('s'));
    const modal = await view.waitForFrame((frame) =>
      frame.includes('Ctrl+A Approve')
    );
    expect(modal).not.toContain('Review acme/widgets');
    expect(modal).not.toContain('Tab decision');
    await act(async () => view.mockInput.pressArrow('down'));
    await act(async () => view.mockInput.typeText('First line'));
    await act(view.mockInput.pressEnter);
    await act(async () => view.mockInput.typeText('Second line'));
    const composed = await view.waitForFrame((frame) =>
      frame.includes('Second line')
    );
    const rows = composed.split('\n');
    const titleRow = rows.findLastIndex((row) =>
      row.includes(pullRequest.title)
    );
    expect(rows[titleRow - 1]).toContain('acme/widgets #7');
    const contentColumn = rows[titleRow]?.indexOf(pullRequest.title) ?? -1;
    expect(rows[titleRow + 1]?.at(contentColumn)).toBe(' ');
    expect(rows[titleRow + 2]?.indexOf('First line')).toBe(contentColumn);
    await act(async () => {
      view.mockInput.pressKey('c', { ctrl: true });
      view.mockInput.pressKey('c', { ctrl: true });
    });

    expect(submitReview).toHaveBeenCalledTimes(1);
    expect(submitReview).toHaveBeenCalledWith(
      {
        url: pullRequest.url,
        message: 'First line\nSecond line',
        decision: 'comment',
      },
      expect.any(AbortSignal)
    );
    const active = await view.waitForFrame((frame) =>
      frame.includes('Submitting comment')
    );
    expect(active).toContain('Submitting comment');
    expect(active).not.toContain('actions are locked');
    expect(active.split('\n').findIndex((row) => row.includes('Ctrl+A'))).toBe(
      rows.findIndex((row) => row.includes('Ctrl+A'))
    );
    expect(
      active.split('\n').findIndex((row) => row.includes('First line'))
    ).toBe(rows.findIndex((row) => row.includes('First line')));
    await act(async () => submission.resolve(success(undefined)));
    const complete = await view.waitForFrame(
      (frame) => !frame.includes('Ctrl+A Approve')
    );
    expect(complete).not.toContain('Commented on');
    expect(complete).not.toContain('Refreshing');
    expect(listLoads(loadReviewQueue, 'reviewQueue')).toHaveLength(2);
    view.renderer.destroy();
  });

  test('shows a refresh failure after submission like any refresh failure', async () => {
    let loadCount = 0;
    const loadReviewQueue = jest.fn<GitHub['loadReviewQueue']>(
      async (_signal, list = 'reviewQueue') => {
        if (list !== 'reviewQueue') return success([]);
        loadCount += 1;
        if (loadCount === 1 || loadCount === 3) return success([pullRequest]);
        return {
          ok: false,
          failure: {
            kind: 'exit',
            operation: 'reviewQueue',
            exitCode: 1,
            stderr: `refresh-${'x'.repeat(45)}-TAIL`,
          },
        } as const;
      }
    );
    const github = {
      loadReviewQueue,
      loadPullRequestDetails: pendingDetails,
      async submitReview() {
        return success(undefined);
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 40,
      height: 30,
    });
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));

    await act(async () => view.mockInput.pressKey('s'));
    await view.waitForFrame((frame) => frame.includes('acme/widgets #7'));
    await act(async () => view.mockInput.pressArrow('down'));
    await act(async () => view.mockInput.typeText('Looks good'));
    await act(async () => view.mockInput.pressKey('c', { ctrl: true }));

    const failure = await view.waitForFrame(
      (frame) =>
        frame.includes('Review Queue not') && frame.includes('refreshed')
    );
    expect(failure).toContain('refresh-');
    expect(failure).not.toContain('Commented on');
    await act(async () => view.mockInput.pressKey('END'));
    await view.waitForFrame((frame) => frame.includes('TAIL'));
    await act(async () => view.mockInput.pressKey('r'));
    const refreshed = await view.waitForFrame(
      (frame) => !frame.includes('refresh-')
    );
    expect(refreshed).toContain(pullRequest.title);
    expect(listLoads(loadReviewQueue, 'reviewQueue')).toHaveLength(3);
    view.renderer.destroy();
  });

  test('keeps the accepted controls visible on a narrow terminal', async () => {
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      loadPullRequestDetails: pendingDetails,
      async submitReview() {
        return success(undefined);
      },
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 40,
      height: 15,
    });
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));

    await act(async () => view.mockInput.pressKey('s'));
    const modal = await view.waitForFrame((frame) =>
      frame.includes('^A Approve')
    );
    expect(modal).toContain('^C Comment');
    expect(modal).toContain('^R Request changes');
    expect(modal).toContain('Esc Discard');
    expect(modal).not.toContain('Review Submission');
    expect(modal).not.toContain('message editor is always active');
    view.renderer.destroy();
  });

  test('allows an empty approval and validates request changes only on submit', async () => {
    const submitReview = jest.fn(async () => success(undefined));
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      loadPullRequestDetails: pendingDetails,
      submitReview,
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 30,
    });
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));

    await act(async () => view.mockInput.pressKey('s'));
    await act(async () => view.mockInput.pressKey('a', { ctrl: true }));
    const approved = await view.waitForFrame(
      (frame) => !frame.includes('Ctrl+A Approve')
    );
    expect(approved).not.toContain('Approved acme/widgets');
    expect(submitReview).toHaveBeenNthCalledWith(
      1,
      { url: pullRequest.url, message: '', decision: 'approve' },
      expect.any(AbortSignal)
    );

    await act(async () => view.mockInput.pressKey('s'));
    await act(async () => view.mockInput.pressKey('r', { ctrl: true }));
    const invalid = await view.waitForFrame((frame) =>
      frame.includes('Request changes requires a nonblank message.')
    );
    expect(invalid).toContain('Ctrl+R Request changes');
    expect(submitReview).toHaveBeenCalledTimes(1);

    await act(async () => view.mockInput.typeText('  Please fix this  '));
    await view.waitForFrame(
      (frame) => !frame.includes('requires a nonblank message.')
    );
    await act(async () => view.mockInput.pressKey('r', { ctrl: true }));
    await view.waitForFrame((frame) => !frame.includes('Ctrl+A Approve'));
    expect(submitReview).toHaveBeenNthCalledWith(
      2,
      {
        url: pullRequest.url,
        message: '  Please fix this  ',
        decision: 'requestChanges',
      },
      expect.any(AbortSignal)
    );
    view.renderer.destroy();
  });

  test('keeps the same submission controls after a failure', async () => {
    const firstAttempt = Promise.withResolvers<GitHubResult<void>>();
    const secondAttempt = Promise.withResolvers<GitHubResult<void>>();
    const attempts = [firstAttempt.promise, secondAttempt.promise];
    let attemptIndex = 0;
    const submitReview = jest.fn(
      (..._arguments: Parameters<GitHub['submitReview']>) => {
        const attempt = attempts[attemptIndex];
        attemptIndex += 1;
        return attempt;
      }
    );
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      loadPullRequestDetails: pendingDetails,
      submitReview,
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 30,
    });
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));
    await act(async () => view.mockInput.pressKey('s'));
    await act(async () => view.mockInput.typeText('Ship it'));
    await act(async () => view.mockInput.pressKey('c', { ctrl: true }));
    await act(async () =>
      firstAttempt.resolve({
        ok: false,
        failure: {
          kind: 'exit',
          operation: 'reviewSubmission',
          url: pullRequest.url,
          exitCode: 1,
          stderr: 'permission denied',
        },
      })
    );
    const failed = await view.waitForFrame((frame) =>
      frame.includes('permission denied')
    );
    expect(failed).toContain('Ship it');
    expect(failed).toContain('Ctrl+C Comment');
    expect(failed).not.toContain('retry');
    expect(submitReview).toHaveBeenCalledTimes(1);

    await act(async () => view.mockInput.pressKey('c', { ctrl: true }));
    const submitting = await view.waitForFrame((frame) =>
      frame.includes('Submitting comment')
    );
    expect(submitting).not.toContain('permission denied');
    expect(submitReview).toHaveBeenCalledTimes(2);
    expect(submitReview.mock.calls[1][0]).toEqual(
      submitReview.mock.calls[0][0]
    );
    await act(async () => secondAttempt.resolve(success(undefined)));
    await view.waitForFrame((frame) => !frame.includes('Ctrl+C Comment'));
    view.renderer.destroy();
  });

  test('immediately discards unchanged and changed drafts', async () => {
    const submitReview = jest.fn(async () => success(undefined));
    const github = {
      async loadReviewQueue() {
        return success([pullRequest, secondPullRequest]);
      },
      loadPullRequestDetails: pendingDetails,
      submitReview,
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 30,
      kittyKeyboard: true,
    });
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));

    await act(async () => view.mockInput.pressKey('s'));
    await view.waitForFrame((frame) => frame.includes('Ctrl+A Approve'));
    await act(view.mockInput.pressEscape);
    await view.waitForFrame((frame) => !frame.includes('Ctrl+A Approve'));

    await act(async () => view.mockInput.pressKey('s'));
    await act(async () => view.mockInput.typeText('Draft'));
    await act(async () => {
      view.mockInput.pressEscape();
      view.mockInput.pressKey('a', { ctrl: true });
    });
    const discarded = await view.waitForFrame(
      (frame) => !frame.includes('Draft')
    );
    expect(discarded).toContain('acme/widgets #7');
    expect(discarded).not.toContain('Discard this Review Submission?');
    expect(submitReview).not.toHaveBeenCalled();
    view.renderer.destroy();
  });

  test('closes and aborts an in-flight submission without reopening', async () => {
    const submission = Promise.withResolvers<GitHubResult<void>>();
    const submitReview = jest.fn(
      (
        _submission: Parameters<GitHub['submitReview']>[0],
        signal: AbortSignal
      ) => {
        expect(signal.aborted).toBe(false);
        return submission.promise;
      }
    );
    const github = {
      async loadReviewQueue() {
        return success([pullRequest]);
      },
      loadPullRequestDetails: pendingDetails,
      submitReview,
    } satisfies GitHub;
    const view = await testRender(reviewQueuePage(github), {
      width: 100,
      height: 30,
      kittyKeyboard: true,
    });
    await view.waitForFrame((frame) => frame.includes(pullRequest.title));

    await act(async () => view.mockInput.pressKey('s'));
    await act(async () => {
      view.mockInput.pressKey('a', { ctrl: true });
      view.mockInput.pressKey('c', { ctrl: true });
    });
    const submitting = await view.waitForFrame((frame) =>
      frame.includes('Approving pull request …')
    );
    expect(submitting).not.toContain('requires a nonblank message');
    expect(submitReview).toHaveBeenCalledTimes(1);
    expect(submitReview.mock.calls[0]?.[0].decision).toBe('approve');
    const signal = submitReview.mock.calls[0]?.[1];
    await act(view.mockInput.pressEscape);
    expect(signal.aborted).toBe(true);
    await view.waitForFrame((frame) => !frame.includes('Ctrl+A Approve'));

    await act(async () =>
      submission.resolve({
        ok: false,
        failure: {
          kind: 'interrupted',
          operation: 'reviewSubmission',
          url: pullRequest.url,
          reason: 'signal',
          signal: 'SIGTERM',
          stderr: '',
        },
      })
    );
    const closed = await view.waitForFrame((frame) =>
      frame.includes('Review requests All repositories 1 open')
    );
    expect(closed).not.toContain('Review Submission');
    view.renderer.destroy();
  });
});

test('fallback surfaces use the unchanged Review Queue terminal defaults', async () => {
  const github = {
    async loadReviewQueue() {
      return success([pullRequest, secondPullRequest]);
    },
    loadPullRequestDetails: pendingDetails,
    async submitReview() {
      throw new Error('Review Submission is not part of this page test');
    },
  } satisfies GitHub;
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    value: true,
  });
  const view = await createTestRenderer({ width: 100, height: 30 });
  jest
    .spyOn(view.renderer, 'getPalette')
    .mockRejectedValue(new Error('palette unavailable'));
  const root = createRoot(view.renderer);
  act(() => root.render(reviewQueuePage(github)));

  await view.waitForFrame((frame) => frame.includes(pullRequest.title));
  const queueFrame = view.captureSpans();
  const repositoryColor = spanContaining(queueFrame, pullRequest.repository).fg;

  await act(async () => view.mockInput.pressKey('?'));
  await view.waitForFrame((frame) => frame.includes('Review Queue keys'));
  const helpFrame = view.captureSpans();
  const helpTitle = spanContaining(helpFrame, 'Review Queue keys');
  expect(helpTitle.fg.toInts()).toEqual(repositoryColor.toInts());
  expect(helpTitle.fg.intent).toBe(repositoryColor.intent);
  expect(helpTitle.bg.intent).toBe('default');
  view.renderer.destroy();
});

describe.each(terminalPalettes)(
  'application colors with a $name terminal palette',
  ({ colors, highlightedBackground, muted }) => {
    test('keeps loading, empty, and unavailable states on the Review Queue baseline', async () => {
      const initialLoad = Promise.withResolvers<GitHubResult<ReviewQueue>>();
      const failedRefresh = Promise.withResolvers<GitHubResult<ReviewQueue>>();
      const loads = [initialLoad.promise, failedRefresh.promise];
      let loadIndex = 0;
      const github = {
        async loadReviewQueue(_signal: AbortSignal, list = 'reviewQueue') {
          if (list !== 'reviewQueue') return success([]);
          const result = loads[loadIndex];
          loadIndex += 1;
          return result;
        },
        loadPullRequestDetails: pendingDetails,
        async submitReview() {
          throw new Error('Review Submission is not part of this page test');
        },
      } satisfies GitHub;
      const view = await renderWithPalette(github, colors);
      const foreground = '#ffffff';
      const background = '#00000000';

      await view.waitFor(() =>
        spanContaining(view.captureSpans(), 'Fetching PRs to review').fg.equals(
          RGBA.fromHex(foreground)
        )
      );
      let frame = view.captureSpans();
      expectColor(
        spanContaining(frame, 'Fetching PRs to review').fg,
        foreground
      );
      expectColor(
        spanContaining(frame, 'Fetching PRs to review').bg,
        background
      );

      await act(async () => initialLoad.resolve(success([])));
      await view.waitForFrame((characters) =>
        characters.includes('No reviews waiting')
      );
      frame = view.captureSpans();
      expectColor(spanContaining(frame, 'No reviews waiting').fg, foreground);
      expectColor(spanContaining(frame, 'No reviews waiting').bg, background);
      expectColor(spanContaining(frame, 'Press r to refresh').fg, muted);

      await act(async () => view.mockInput.pressKey('r'));
      await act(async () =>
        failedRefresh.resolve({
          ok: false,
          failure: {
            kind: 'exit',
            operation: 'reviewQueue',
            exitCode: 1,
            stderr: 'search unavailable',
          },
        })
      );
      await view.waitForFrame((characters) =>
        characters.includes('Review Queue unavailable')
      );
      frame = view.captureSpans();
      expectColor(
        spanContaining(frame, 'Review Queue unavailable').fg,
        '#a51010'
      );
      expectColor(
        spanContaining(frame, 'Review Queue unavailable').bg,
        background
      );
      expectColor(spanContaining(frame, 'search unavailable').fg, muted);
      const errorLines = view.captureCharFrame().split('\n');
      const errorLine = errorLines.find((line) =>
        line.includes('search unavailable')
      );
      if (errorLine === undefined) throw new Error('Expected error detail');
      expect(errorLine.trim().startsWith('search unavailable')).toBe(true);
      expect(errorLine.indexOf(errorLine.trim())).toBe(
        Math.floor((100 - errorLine.trim().length) / 2)
      );
      view.renderer.destroy();
    });

    test('uses the queue baseline and accents on each interactive surface', async () => {
      const detailsLoad = Promise.withResolvers<PullRequestDetailSources>();
      const failedSubmission = Promise.withResolvers<GitHubResult<void>>();
      const successfulSubmission = Promise.withResolvers<GitHubResult<void>>();
      const submissions = [
        failedSubmission.promise,
        successfulSubmission.promise,
      ];
      let submissionIndex = 0;
      const github = {
        async loadReviewQueue() {
          return success([pullRequest, secondPullRequest]);
        },
        async loadPullRequestDetails() {
          return detailsLoad.promise;
        },
        async submitReview() {
          const result = submissions[submissionIndex];
          submissionIndex += 1;
          return result;
        },
      } satisfies GitHub;
      const herdr = {
        async openDiff() {
          return { ok: true } as const;
        },
        async openReviewCommand() {
          return {
            ok: false,
            failure: {
              operation: 'createTab',
              message: 'herdr-core CLI failed.',
              stderr: 'action diagnostic',
            },
          } as const;
        },
      } satisfies Herdr;
      const view = await renderWithPalette(github, colors, herdr);
      const foreground = '#ffffff';
      const queueBackground = '#00000000';
      const surfaceBackground = '#000000';

      await view.waitForFrame((frame) => frame.includes(pullRequest.title));
      let frame = view.captureSpans();
      expectColor(spanContaining(frame, pullRequest.title).fg, foreground);
      expectColor(
        spanContaining(frame, pullRequest.title).bg,
        highlightedBackground
      );
      expectColor(
        spanContaining(frame, secondPullRequest.title).bg,
        queueBackground
      );
      expectColor(spanContaining(frame, pullRequest.repository).fg, '#087f8c');
      expectColor(spanContaining(frame, pullRequest.author).fg, '#8a328a');
      expectColor(spanContaining(frame, '+10').fg, '#168216');
      expectColor(spanContaining(frame, '-2').fg, '#a51010');
      expectColor(spanContaining(frame, 'review').fg, '#8a6900');
      const mutedColor = spanContaining(frame, '#7 opened by').fg.toInts();
      expectColor(spanContaining(frame, 'move  enter details').fg, foreground);

      await act(async () => view.mockInput.pressKey('?'));
      await view.waitForFrame((characters) =>
        characters.includes('Review Queue keys')
      );
      frame = view.captureSpans();
      expectColor(spanContaining(frame, 'Review Queue keys').fg, '#087f8c');
      expectColor(
        spanContaining(frame, 'Review Queue keys').bg,
        surfaceBackground
      );
      expectColor(spanContaining(frame, 'open details').fg, foreground);
      expectColor(spanContaining(frame, 'q/escape').fg, '#8a328a');
      expectColor(spanContaining(frame, 'quit').fg, foreground);
      expectColor(spanContaining(frame, 'Esc close').fg, foreground);
      await act(async () => view.mockInput.pressKey('?'));

      act(view.mockInput.pressEnter);
      await view.waitForFrame((characters) =>
        characters.includes('Refreshing details')
      );
      frame = view.captureSpans();
      expectColor(spanContaining(frame, 'Pull request details').fg, foreground);
      expectColor(
        spanContaining(frame, 'Pull request details').bg,
        surfaceBackground
      );
      expectColor(spanContaining(frame, 'acme/widgets').fg, '#087f8c');
      expectColor(spanContaining(frame, 'Refreshing details').fg, '#087f8c');

      await act(async () =>
        detailsLoad.resolve({
          metadata: success({
            ...pullRequestDetails('Colored details'),
            body: 'Ordinary description text',
            labels: ['review'],
            reviewDecision: 'CHANGES_REQUESTED',
            reviewRequests: ['requested-reviewer'],
          }),
          reviews: success([
            {
              author: 'submitted-reviewer',
              state: 'APPROVED',
              submittedAt: '2026-08-21T11:00:00Z',
              body: 'Review body',
            },
          ]),
          checks: success([{ name: 'unit', state: 'SUCCESS' }]),
          issueComments: {
            ok: false,
            failure: {
              kind: 'exit',
              operation: 'pullRequestIssueComments',
              url: pullRequest.url,
              exitCode: 1,
              stderr: 'complete detail diagnostic',
            },
          },
          inlineComments: success([
            {
              id: 'inline-color',
              threadId: 'thread-88',
              author: 'inline-reviewer',
              createdAt: '2026-08-21T12:00:00Z',
              body: 'Inline review body',
              path: 'src/widget.ts',
              startLine: 4,
              line: 7,
              inReplyToId: '88',
              resolved: false,
              outdated: true,
            },
          ]),
        })
      );
      await view.waitForFrame((characters) =>
        characters.includes('Issue comments unavailable')
      );
      frame = view.captureSpans();
      expectColor(spanContaining(frame, 'Colored details').fg, foreground);
      for (const title of [
        'Reviewers',
        'Checks',
        'Description',
        'Conversation',
      ]) {
        expectColor(spanContaining(frame, title).fg, '#087f8c');
      }
      expectColor(spanContaining(frame, 'Ordinary description').fg, foreground);
      expectColor(spanContaining(frame, pullRequest.author).fg, '#8a328a');
      expectColor(spanContaining(frame, 'requested-reviewer').fg, '#8a328a');
      expectColor(spanContaining(frame, 'submitted-reviewer').fg, '#8a328a');
      expect(spanContaining(frame, 'main ← widgets').fg.toInts()).toEqual(
        mutedColor
      );
      expect(spanContaining(frame, '2026-08-21T11:00:00Z').fg.toInts()).toEqual(
        mutedColor
      );
      expectColor(spanContaining(frame, 'CHANGES_REQUESTED').fg, '#a51010');
      expectColor(spanContaining(frame, 'APPROVED').fg, '#168216');
      expectColor(spanContaining(frame, '+10').fg, '#168216');
      expectColor(spanContaining(frame, '-2').fg, '#a51010');
      expectColor(spanContaining(frame, 'SUCCESS').fg, '#168216');
      expectColor(
        spanContaining(frame, 'Issue comments unavailable').fg,
        '#a51010'
      );
      await act(async () => view.mockInput.pressKey('END'));
      await view.waitForFrame((characters) =>
        characters.includes('src/widget.ts:4-7')
      );
      frame = view.captureSpans();
      expect(spanContaining(frame, 'src/widget.ts:4-7').fg.toInts()).toEqual(
        mutedColor
      );

      await act(async () => view.mockInput.pressKey('e'));
      await view.waitForFrame((characters) =>
        characters.includes('complete detail diagnostic')
      );
      frame = view.captureSpans();
      expectColor(
        spanContaining(frame, 'Pull request detail errors').fg,
        foreground
      );
      expectColor(
        spanContaining(frame, 'Pull request detail errors').bg,
        surfaceBackground
      );
      expectColor(
        spanContaining(frame, 'complete detail diagnostic').fg,
        foreground
      );
      expectColor(spanContaining(frame, 'Esc return').fg, foreground);
      await act(view.mockInput.pressEscape);
      await view.waitForFrame(
        (characters) => !characters.includes('complete detail diagnostic')
      );
      await act(async () => view.mockInput.pressKey('q'));
      await view.waitForFrame((characters) =>
        characters.includes('Review requests All repositories 2 open')
      );

      await act(async () => view.mockInput.pressKey('s'));
      await view.waitForFrame((characters) =>
        characters.includes('Ctrl+A Approve')
      );
      frame = view.captureSpans();
      expectColor(spanContaining(frame, 'Improve widgets').fg, foreground);
      expectColor(spanContaining(frame, 'acme/widgets').fg, '#087f8c');
      expectColor(spanContaining(frame, 'Comment').bg, surfaceBackground);
      expect(spanContaining(frame, 'Ctrl+C').fg.toInts()).toEqual(mutedColor);

      await act(async () => view.mockInput.pressKey('r', { ctrl: true }));
      await view.waitForFrame((characters) =>
        characters.includes('Request changes requires a nonblank message')
      );
      frame = view.captureSpans();
      expectColor(
        spanContaining(frame, 'requires a nonblank message').fg,
        '#a51010'
      );
      expectColor(
        spanContaining(frame, 'requires a nonblank message').bg,
        surfaceBackground
      );

      await act(async () => view.mockInput.typeText('Draft message'));
      await view.waitForFrame((characters) =>
        characters.includes('Draft message')
      );
      frame = view.captureSpans();
      expectColor(spanContaining(frame, 'Draft').fg, foreground);
      expectColor(spanContaining(frame, 'Draft').bg, surfaceBackground);

      await act(async () => view.mockInput.pressKey('r', { ctrl: true }));
      await view.waitForFrame((characters) =>
        characters.includes('Requesting changes')
      );
      frame = view.captureSpans();
      expectColor(spanContaining(frame, 'Requesting changes').fg, '#087f8c');
      expectColor(
        spanContaining(frame, 'Requesting changes').bg,
        surfaceBackground
      );
      await act(async () =>
        failedSubmission.resolve({
          ok: false,
          failure: {
            kind: 'exit',
            operation: 'reviewSubmission',
            url: pullRequest.url,
            exitCode: 1,
            stderr: 'permission denied',
          },
        })
      );
      await view.waitForFrame((characters) =>
        characters.includes('permission denied')
      );
      frame = view.captureSpans();
      expectColor(spanContaining(frame, 'permission denied').fg, '#a51010');
      expectColor(
        spanContaining(frame, 'permission denied').bg,
        surfaceBackground
      );

      await act(async () => view.mockInput.pressKey('r', { ctrl: true }));
      await view.waitForFrame((characters) =>
        characters.includes('Requesting changes')
      );
      await act(async () => successfulSubmission.resolve(success(undefined)));
      await view.waitForFrame(
        (characters) => !characters.includes('Requesting changes')
      );

      await act(async () => view.mockInput.pressKey('c'));
      await view.waitForFrame((characters) =>
        characters.includes('action diagnostic')
      );
      frame = view.captureSpans();
      expectColor(spanContaining(frame, 'Could not open').fg, '#a51010');
      expectColor(spanContaining(frame, 'action diagnostic').fg, '#a51010');
      expectColor(
        spanContaining(frame, 'action diagnostic').bg,
        queueBackground
      );
      view.renderer.destroy();
    });
  }
);
