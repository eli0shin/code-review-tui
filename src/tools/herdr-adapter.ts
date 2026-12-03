import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PullRequestSummary } from '../domain/pull-request.ts';
import {
  type Core,
  connectCore,
  CoreError,
  freshId,
  isRecord,
  killTerminal,
  parseJson,
  placeTerminal,
  spaceShowing,
  terminalEnded,
} from './herdr-core.ts';
import type {
  Herdr,
  HerdrFailure,
  HerdrOperation,
  HerdrResult,
} from './types.ts';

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

// How long focus waits for Horde to mirror the new tab, so it lands on the
// tab rather than a peek.
const HORDE_TAB_TIMEOUT_MS = 5000;
const HORDE_TAB_POLL_MS = 50;

// herdr-core runs the terminals and keeps the layout; Horde, the window,
// mirrors it. `review` starts each tab's terminal with `hc run`, places it in
// herdr-core's layout document, and asks Horde only to focus it.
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
// `/usr/bin/env` and `/bin/sh`, then puts focus back on the Review Queue. Its
// terminal ends with the program, and Horde then removes its pane and tab.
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
      'createTab',
      'lumen diff requires review to start inside a Git or Jujutsu repository.'
    );
  }

  const core = connectCore(herdrEnvironment);
  try {
    let space: string | undefined;
    try {
      space = await spaceShowing(core, reviewQueueTerminal);
    } catch (error) {
      return coreFailed('createTab', error);
    }
    if (space === undefined) {
      return failed(
        'createTab',
        'Horde does not show this terminal. Run review in a Horde tab on this computer.'
      );
    }

    // herdr-core gives each terminal its own HC_* identity.
    const environment = Object.entries(
      childEnvironment(options.environment, action, pullRequest)
    ).filter(([name]) => !name.startsWith('HC_'));
    const cleanup = `horde do agent.focus ${shellQuote(JSON.stringify({ terminal: reviewQueueTerminal }))}`;
    const tab = freshId('tb');
    const tabName = tabLabel(action, pullRequest);
    const run = await runProgram(
      'hc',
      [
        'run',
        '--bg',
        '--keep',
        '--no-parent',
        '--json',
        '--cwd',
        options.workingDirectory,
        '--label',
        `herdr.space=${space}`,
        '--label',
        `herdr.tab=${tab}`,
        '--',
        '/usr/bin/env',
        ...environment.map(([name, value]) => `${name}=${value}`),
        '/bin/sh',
        '-c',
        tabScript(action, pullRequest, cleanup),
      ],
      herdrEnvironment,
      'createTab'
    );
    if (!run.ok) return run;
    const terminal = parseStartedTerminal(run.value);
    if (!terminal.ok) return terminal;

    try {
      await placeTerminal(core, {
        terminal: terminal.value,
        space,
        tab,
        tabName,
        folder: options.workingDirectory,
      });
    } catch (error) {
      // Don't leave a command running where nothing shows it.
      await killTerminal(core, terminal.value).catch(() => undefined);
      return coreFailed('placeTab', error);
    }

    const notice = await focusTab(herdrEnvironment, core, tab, terminal.value);
    return notice === undefined
      ? { ok: true }
      : { ok: true, notice: `Opened ${tabName}, but ${notice}` };
  } finally {
    core.close();
  }
}

// Focus lives only in the window, so it goes through Horde's CLI and fails
// softly: the reason it could not focus, or nothing.
async function focusTab(
  herdrEnvironment: Readonly<NodeJS.ProcessEnv>,
  core: Core,
  tab: string,
  terminal: string
): Promise<string | undefined> {
  const deadline = Date.now() + HORDE_TAB_TIMEOUT_MS;
  for (;;) {
    const listed = await runProgram(
      'horde',
      ['ls'],
      herdrEnvironment,
      'focusTab'
    );
    if (!listed.ok) return focusFailure(listed.failure);
    if (hordeShows(listed.value, tab, terminal)) break;
    // A command that returns at once can end before Horde shows it; it still
    // ran, and there is nothing left to focus.
    if (await terminalEnded(core, terminal)) return undefined;
    if (Date.now() >= deadline) break;
    await sleep(HORDE_TAB_POLL_MS);
  }
  const focus = await runProgram(
    'horde',
    ['do', 'agent.focus', JSON.stringify({ terminal })],
    herdrEnvironment,
    'focusTab'
  );
  if (focus.ok || (await terminalEnded(core, terminal))) return undefined;
  return focusFailure(focus.failure);
}

function focusFailure(failure: HerdrFailure): string {
  const output = (failure.stderr || failure.message).trim();
  // `horde do` reports `{"error": …}` as pretty JSON; the CLI's own messages,
  // such as when no window is open, are plain text.
  const parsed = parseJson(output);
  const reply = parsed.ok ? parsed.value : undefined;
  const detail =
    isRecord(reply) && typeof reply.error === 'string'
      ? reply.error
      : output.split('\n')[0];
  return `Horde could not focus it${detail ? `: ${detail}` : '.'}`;
}

function hordeShows(
  output: ProcessOutput,
  tab: string,
  terminal: string
): boolean {
  const parsed = parseJson(output.stdout);
  const listing = parsed.ok ? parsed.value : undefined;
  const spaces =
    isRecord(listing) && Array.isArray(listing.spaces) ? listing.spaces : [];
  return spaces.some(
    (space) =>
      isRecord(space) &&
      !space.machine &&
      Array.isArray(space.tabs) &&
      space.tabs.some(
        (candidate) =>
          isRecord(candidate) &&
          candidate.id === tab &&
          Array.isArray(candidate.terminals) &&
          candidate.terminals.some(
            (shown) => isRecord(shown) && shown.terminal === terminal
          )
      )
  );
}

function parseStartedTerminal(
  output: ProcessOutput
): { readonly ok: true; readonly value: string } | Failed {
  const parsed = parseJson(output.stdout);
  if (!parsed.ok) {
    return failed(
      'createTab',
      `herdr-core CLI returned malformed JSON: ${parsed.error}`,
      undefined,
      output.stderr
    );
  }
  const record = isRecord(parsed.value) ? parsed.value : {};
  const address =
    record.address ??
    (isRecord(record.terminal) ? record.terminal.address : undefined);
  if (typeof address === 'string' && address) {
    return { ok: true, value: address };
  }
  return failed(
    'createTab',
    'herdr-core CLI returned incompatible terminal data: address must be a string',
    undefined,
    output.stderr
  );
}

async function runProgram(
  program: 'hc' | 'horde',
  arguments_: readonly string[],
  environment: Readonly<NodeJS.ProcessEnv>,
  operation: HerdrOperation
): Promise<{ readonly ok: true; readonly value: ProcessOutput } | Failed> {
  const cli = program === 'hc' ? 'herdr-core CLI' : 'Horde CLI';
  const subprocess = spawn(program, [...arguments_], {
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
    return failed(operation, `${cli} could not start: ${outcome.message}`);
  }
  if (outcome.exitCode !== 0) {
    return failed(
      operation,
      `${cli} failed while trying to ${operationDescription(operation)}.`,
      outcome.exitCode ?? -1,
      // `horde do` reports errors as JSON on stdout.
      program === 'horde' ? stderr || stdout : stderr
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

// The POSIX script a tab runs: the launched interaction, then its cleanup.
function tabScript(
  action: TabAction,
  pullRequest: PullRequestSummary,
  cleanup: string
): string {
  if (action.kind === 'command') {
    return `/bin/sh -c ${shellQuote(action.command)}; ${cleanup}`;
  }
  const destinationDirectory = `/tmp/review/lumen/${pullRequest.repository}`;
  const destination = `${destinationDirectory}/${pullRequest.number}.txt`;
  return `if comments=$(mktemp); then if lumen diff ${shellQuote(pullRequest.url)} >"$comments" && [ -s "$comments" ]; then mkdir -p ${shellQuote(destinationDirectory)} && mv "$comments" ${shellQuote(destination)} || rm -f "$comments"; else rm -f "$comments"; fi; fi; ${cleanup}`;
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

function operationDescription(operation: HerdrOperation): string {
  switch (operation) {
    case 'createTab':
      return 'create a tab';
    case 'placeTab':
      return 'place the tab in the layout';
    case 'focusTab':
      return 'focus the tab';
  }
}

function coreFailed(operation: HerdrOperation, error: unknown): Failed {
  return failed(
    operation,
    `herdr-core failed while trying to ${operationDescription(operation)}.`,
    undefined,
    error instanceof CoreError
      ? `${error.message} (${error.kind})`
      : describeError(error)
  );
}

function failed(
  operation: HerdrOperation,
  message: string,
  exitCode?: number,
  stderr?: string
): Failed {
  return {
    ok: false,
    failure: {
      operation,
      message,
      ...(exitCode === undefined ? {} : { exitCode }),
      ...(stderr === undefined ? {} : { stderr }),
    },
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
