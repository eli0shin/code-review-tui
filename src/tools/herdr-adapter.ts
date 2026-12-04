import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { PullRequestSummary } from '../domain/pull-request.ts';
import type { Herdr, HerdrFailure, HerdrResult } from './types.ts';

type AdapterOptions = {
  readonly reviewCommand: string;
  readonly diffCommand?: string;
  readonly workingDirectory: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly herdrEnvironment?: Readonly<NodeJS.ProcessEnv>;
};

type TabAction =
  | { readonly kind: 'lumen' }
  | {
      readonly kind: 'command';
      readonly name: 'Diff' | 'Review';
      readonly command: string;
    };

type ProcessOutput = {
  readonly stdout: string;
  readonly stderr: string;
};

type Failed = { readonly ok: false; readonly failure: HerdrFailure };

// herdr-core runs the terminals, and Horde, the window, shows them. `review`
// starts each tab's terminal with `hc run` and labels that tell Horde where
// to place it, what to name its tab, and which windows focus it. It never talks to a window, so it works the same whichever
// machine runs it and whichever window shows it.
export function createHerdrCliAdapter(options: AdapterOptions): Herdr {
  const herdrEnvironment = options.herdrEnvironment ?? process.env;
  const reviewQueueTerminal = herdrEnvironment.HC_TERMINAL_ID?.trim();
  if (!reviewQueueTerminal) {
    throw new Error('Run review inside a Horde tab.');
  }

  const open = (action: TabAction, pullRequest: PullRequestSummary) =>
    openTab(
      options,
      herdrEnvironment,
      reviewQueueTerminal,
      action,
      pullRequest
    );
  const diff = (
    options.diffCommand === undefined
      ? { kind: 'lumen' }
      : { kind: 'command', name: 'Diff', command: options.diffCommand }
  ) satisfies TabAction;
  const review = {
    kind: 'command',
    name: 'Review',
    command: options.reviewCommand,
  } satisfies TabAction;

  return {
    openDiff: (pullRequest) => open(diff, pullRequest),
    openReviewCommand: (pullRequest) => open(review, pullRequest),
  };
}

// The tab runs `review`'s environment and the launched command through
// `/usr/bin/env` and `/bin/sh`. Its terminal ends with the program, and Horde
// then removes its pane and tab and goes back to the tab that opened it.
async function openTab(
  options: AdapterOptions,
  herdrEnvironment: Readonly<NodeJS.ProcessEnv>,
  reviewQueueTerminal: string,
  action: TabAction,
  pullRequest: PullRequestSummary
): Promise<HerdrResult> {
  if (
    action.kind === 'lumen' &&
    !(await isInsideRepository(options.workingDirectory))
  ) {
    return failed(
      'lumen diff requires review to start inside a Git or Jujutsu repository.'
    );
  }

  const space = await reviewQueueSpace(herdrEnvironment, reviewQueueTerminal);
  if (!space.ok) return space;

  // herdr-core gives each terminal its own HC_* identity.
  const environment = Object.entries(
    childEnvironment(options.environment, action, pullRequest)
  ).filter(([name]) => !name.startsWith('HC_'));
  const run = await runHc(
    [
      'run',
      '--bg',
      '--keep',
      '--no-parent',
      '--json',
      '--cwd',
      options.workingDirectory,
      '--label',
      `herdr.space=${space.value}`,
      '--label',
      `herdr.tab=${freshTabId()}`,
      '--label',
      `herdr.tab_name=${tabLabel(action, pullRequest)}`,
      // Horde focuses the new tab only in a window that is showing the
      // Review Queue Tab when the terminal lands.
      '--label',
      `herdr.focus_from=${reviewQueueTerminal}`,
      '--',
      '/usr/bin/env',
      ...environment.map(([name, value]) => `${name}=${value}`),
      '/bin/sh',
      '-c',
      tabScript(action, pullRequest),
    ],
    herdrEnvironment
  );
  return run.ok ? { ok: true } : run;
}

// The space Horde placed the Review Queue's terminal in, from its
// `herdr.space` label.
async function reviewQueueSpace(
  herdrEnvironment: Readonly<NodeJS.ProcessEnv>,
  reviewQueueTerminal: string
): Promise<{ readonly ok: true; readonly value: string } | Failed> {
  const shown = await runHc(
    ['get', '--json', reviewQueueTerminal],
    herdrEnvironment
  );
  if (!shown.ok) return shown;
  const parsed = parseJson(shown.value.stdout);
  if (!parsed.ok) {
    return failed(
      `herdr-core CLI returned malformed JSON: ${parsed.error}`,
      undefined,
      shown.value.stderr
    );
  }
  const labels =
    isRecord(parsed.value) && isRecord(parsed.value.labels)
      ? parsed.value.labels
      : {};
  const space = labels['herdr.space'];
  if (typeof space === 'string' && space) return { ok: true, value: space };
  return failed(
    'This terminal is not in a Horde space. Run review in a Horde tab.'
  );
}

async function runHc(
  arguments_: readonly string[],
  environment: Readonly<NodeJS.ProcessEnv>
): Promise<{ readonly ok: true; readonly value: ProcessOutput } | Failed> {
  const subprocess = spawn('hc', [...arguments_], {
    env: { ...environment },
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  subprocess.stdout.setEncoding('utf8');
  subprocess.stderr.setEncoding('utf8');
  subprocess.stdout.on('data', (chunk: string) => {
    stdout += chunk;
  });
  subprocess.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });

  const outcome = await new Promise<
    | { readonly kind: 'error'; readonly message: string }
    | { readonly kind: 'close'; readonly exitCode: number | null }
  >((resolve) => {
    subprocess.once('error', (error) => {
      resolve({ kind: 'error', message: describeError(error) });
    });
    subprocess.once('close', (exitCode) => {
      resolve({ kind: 'close', exitCode });
    });
  });

  if (outcome.kind === 'error') {
    return failed(`herdr-core CLI could not start: ${outcome.message}`);
  }
  if (outcome.exitCode !== 0) {
    return failed(
      'herdr-core CLI failed while trying to create a tab.',
      outcome.exitCode ?? -1,
      stderr
    );
  }
  return { ok: true, value: { stdout, stderr } };
}

function childEnvironment(
  inherited: Readonly<NodeJS.ProcessEnv>,
  action: TabAction,
  pullRequest: PullRequestSummary
): Record<string, string> {
  const environment = Object.fromEntries(
    Object.entries(inherited).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  );
  if (action.kind === 'command') {
    Object.assign(environment, {
      REVIEW_PR_URL: pullRequest.url,
      REVIEW_PR_REPOSITORY: pullRequest.repository,
      REVIEW_PR_NUMBER: String(pullRequest.number),
      REVIEW_PR_TITLE: pullRequest.title,
      REVIEW_PR_AUTHOR: pullRequest.author,
      REVIEW_PR_IS_DRAFT: String(pullRequest.isDraft),
      REVIEW_PR_STATE: pullRequest.state,
      REVIEW_PR_CREATED_AT: pullRequest.createdAt,
      REVIEW_PR_UPDATED_AT: pullRequest.updatedAt,
    });
  }
  return environment;
}

// Tabs are narrow, so the label leads with the pull request number and drops
// the repository owner.
function tabLabel(action: TabAction, pullRequest: PullRequestSummary): string {
  const name = action.kind === 'lumen' ? 'Lumen' : action.name;
  const repositoryName = pullRequest.repository.split('/').at(-1);
  return `${name} #${pullRequest.number}@${repositoryName}`;
}

// The POSIX script a tab runs.
function tabScript(action: TabAction, pullRequest: PullRequestSummary): string {
  if (action.kind === 'command') return action.command;
  const destinationDirectory = `/tmp/review/lumen/${pullRequest.repository}`;
  const destination = `${destinationDirectory}/${pullRequest.number}.txt`;
  return `if comments=$(mktemp); then if lumen diff ${shellQuote(pullRequest.url)} >"$comments" && [ -s "$comments" ]; then mkdir -p ${shellQuote(destinationDirectory)} && mv "$comments" ${shellQuote(destination)} || rm -f "$comments"; else rm -f "$comments"; fi; fi`;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

async function isInsideRepository(start: string): Promise<boolean> {
  let current = start;
  for (;;) {
    for (const marker of ['.git', '.jj']) {
      try {
        await access(join(current, marker));
        return true;
      } catch {
        // Continue the ancestor walk.
      }
    }
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function failed(message: string, exitCode?: number, stderr?: string): Failed {
  return {
    ok: false,
    failure: {
      operation: 'createTab',
      message,
      ...(exitCode === undefined ? {} : { exitCode }),
      ...(stderr === undefined ? {} : { stderr }),
    },
  };
}

// A tab ID as Horde makes them: `tb` and 32 hexadecimal digits.
function freshTabId(): string {
  return `tb${randomUUID().replaceAll('-', '')}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(
  text: string
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
