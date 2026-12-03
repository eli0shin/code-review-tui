import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

// Horde keeps spaces, tabs, and splits in this herdr-core document and mirrors
// it live, so edits here show in the window, or when it next opens. The name
// is historical.
export const LAYOUT_DOCUMENT = 'herdr-app';
const RETRIES = 8;

export class CoreError extends Error {
  constructor(
    readonly kind: string,
    message: string
  ) {
    super(message);
  }
}

export type Core = {
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
  close(): void;
};

// One `hc connect` session in plain JSON-RPC mode: one request per line on
// stdin, one reply or event per line on stdout.
export function connectCore(environment: Readonly<NodeJS.ProcessEnv>): Core {
  const subprocess = spawn('hc', ['connect'], {
    env: { ...environment },
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // When it cannot reach the core, `hc connect` prints
  // `{"error":{"kind","message","hint"}}` on stderr and exits.
  let stderr = '';
  subprocess.stderr.setEncoding('utf8');
  subprocess.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const pending = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: Error) => void;
    }
  >();
  let ended: Error | undefined;
  let nextId = 0;
  const end = (error: Error) => {
    ended ??= error;
    for (const waiter of pending.values()) waiter.reject(ended);
    pending.clear();
  };

  subprocess.once('error', (error) => {
    end(
      new CoreError(
        'hc_missing',
        `hc connect could not start: ${error.message}`
      )
    );
  });
  subprocess.once('close', () => {
    end(closedError(stderr));
  });
  // Writes after the session ends fail through `close` above.
  subprocess.stdin.on('error', () => undefined);
  createInterface({ input: subprocess.stdout }).on('line', (line) => {
    const parsed = parseJson(line);
    const reply = parsed.ok ? parsed.value : undefined;
    if (!isRecord(reply) || typeof reply.id !== 'number') return; // an event
    const waiter = pending.get(reply.id);
    if (waiter === undefined) return;
    pending.delete(reply.id);
    if (isRecord(reply.error)) {
      const data = isRecord(reply.error.data) ? reply.error.data : {};
      waiter.reject(
        new CoreError(
          typeof data.kind === 'string' ? data.kind : 'error',
          String(reply.error.message ?? 'herdr-core returned an error')
        )
      );
    } else {
      waiter.resolve(reply.result);
    }
  });

  return {
    call(method, params) {
      if (ended) return Promise.reject(ended);
      nextId += 1;
      const id = nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, {
          resolve,
          reject: (error) =>
            reject(
              error instanceof CoreError
                ? new CoreError(error.kind, `${method}: ${error.message}`)
                : error
            ),
        });
        subprocess.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`
        );
      });
    },
    close() {
      subprocess.stdin.end();
    },
  };
}

function closedError(stderr: string): CoreError {
  const parsed = parseJson(stderr.trim());
  const error =
    parsed.ok && isRecord(parsed.value) && isRecord(parsed.value.error)
      ? parsed.value.error
      : undefined;
  if (error !== undefined && typeof error.message === 'string') {
    return new CoreError(
      typeof error.kind === 'string' ? error.kind : 'closed',
      `hc connect ended: ${error.message}`
    );
  }
  const detail = stderr.trim().split('\n')[0];
  return new CoreError(
    'closed',
    detail ? `hc connect ended: ${detail}` : 'hc connect ended before answering'
  );
}

type Json = Record<string, unknown>;

export type Placement = {
  readonly terminal: string;
  readonly space: string;
  readonly tab: string;
  readonly tabName: string;
  readonly folder: string;
};

// The space on this computer whose tabs show the terminal.
export async function spaceShowing(
  core: Core,
  terminal: string
): Promise<string | undefined> {
  const { value } = await readLayout(core);
  const id = locate(value, terminal)?.space.id;
  return typeof id === 'string' ? id : undefined;
}

// Puts a terminal `hc run` started into its labeled tab, as a new named tab
// unless the window adopted it first. Then the space exists even with no
// window open.
export async function placeTerminal(
  core: Core,
  placement: Placement
): Promise<void> {
  await editLayout(core, (value) => {
    const found = locate(value, placement.terminal);
    if (found) {
      if (found.tab.id === placement.tab && !found.tab.name) {
        found.tab.name = placement.tabName;
      }
      return;
    }
    const pane = {
      id: freshId('p'),
      type: 'block',
      content: { terminal: placement.terminal },
    };
    const spaces = arrayField(value, 'spaces');
    let space = spaces.find(
      (candidate): candidate is Json =>
        isRecord(candidate) && candidate.id === placement.space
    );
    if (space === undefined) {
      space = { id: placement.space, name: '', folder: placement.folder };
      spaces.push(space);
    }
    const tabs = arrayField(space, 'tabs');
    const tab = tabs.find(
      (candidate): candidate is Json =>
        isRecord(candidate) && candidate.id === placement.tab
    );
    if (tab === undefined) {
      tabs.push({
        id: placement.tab,
        name: placement.tabName,
        root: { id: placement.tab, type: 'row', children: [pane] },
      });
      return;
    }
    const root = isRecord(tab.root)
      ? tab.root
      : { id: placement.tab, type: 'row', children: [] };
    tab.root = root;
    arrayField(root, 'children').push(pane);
    if (!tab.name) tab.name = placement.tabName;
  });
}

// Ends a terminal; one already gone is not an error.
export async function killTerminal(
  core: Core,
  terminal: string
): Promise<void> {
  try {
    await core.call('terminal.kill', { terminal });
  } catch (error) {
    if (
      !(error instanceof CoreError) ||
      (error.kind !== 'not_found' && error.kind !== 'finished')
    ) {
      throw error;
    }
  }
}

// Whether herdr-core reports the terminal finished or no longer has it.
export async function terminalEnded(
  core: Core,
  terminal: string
): Promise<boolean> {
  try {
    const record = await core.call('terminal.get', { terminal });
    return isRecord(record) && record.state === 'finished';
  } catch (error) {
    return error instanceof CoreError && error.kind === 'not_found';
  }
}

export function freshId(prefix: string): string {
  return `${prefix}${randomUUID().replaceAll('-', '')}`;
}

async function readLayout(
  core: Core
): Promise<{ readonly value: Json; readonly version: unknown }> {
  const result = await core.call('doc.get', { name: LAYOUT_DOCUMENT });
  if (!isRecord(result)) {
    throw new CoreError('incompatible', 'doc.get returned no document');
  }
  return {
    value: isRecord(result.value) ? result.value : { spaces: [] },
    version: result.version,
  };
}

// Applies `change` to the raw document in place, so fields this code does not
// know survive, and writes it at the version read. Retries on conflict, and
// writes nothing when `change` changed nothing.
async function editLayout(
  core: Core,
  change: (value: Json) => void
): Promise<void> {
  for (let attempt = 0; attempt < RETRIES; attempt += 1) {
    const { value, version } = await readLayout(core);
    const before = JSON.stringify(value);
    change(value);
    if (JSON.stringify(value) === before) return;
    try {
      await core.call('doc.set', { name: LAYOUT_DOCUMENT, value, version });
      return;
    } catch (error) {
      if (!(error instanceof CoreError) || error.kind !== 'conflict') {
        throw error;
      }
    }
  }
  throw new CoreError(
    'conflict',
    `the layout kept changing; gave up after ${RETRIES} tries`
  );
}

function locate(
  value: Json,
  terminal: string
): { readonly space: Json; readonly tab: Json } | undefined {
  for (const space of records(value.spaces)) {
    for (const tab of records(space.tabs)) {
      if (isRecord(tab.root) && showsTerminal(tab.root, terminal)) {
        return { space, tab };
      }
    }
  }
  return undefined;
}

function showsTerminal(node: Json, terminal: string): boolean {
  if (
    node.type === 'block' &&
    isRecord(node.content) &&
    node.content.terminal === terminal
  ) {
    return true;
  }
  return records(node.children).some((child) => showsTerminal(child, terminal));
}

function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function arrayField(record: Json, field: string): unknown[] {
  const existing = record[field];
  if (Array.isArray(existing)) return existing;
  const created: unknown[] = [];
  record[field] = created;
  return created;
}

export function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJson(
  text: string
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
