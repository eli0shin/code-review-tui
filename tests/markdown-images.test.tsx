import { describe, expect, test } from 'bun:test';
import { PassThrough, Writable } from 'node:stream';
import { deflateSync } from 'node:zlib';
import { createCliRenderer, NativeImage } from '@opentui/core';
import { createRoot } from '@opentui/react';
import { maxDisplayPngBytes } from '../src/presentation/details/display-image.ts';
import {
  MarkdownBody,
  useMarkdownStyle,
} from '../src/presentation/details/markdown.tsx';
import { fallbackSystemTheme } from '../src/presentation/terminal/theme.ts';

const columns = 100;
const rows = 40;
// Cells 10×20 pixels, as the terminal reports its size in pixels.
const cell = { width: 10, height: 20 };

// A Kitty-capable terminal: it answers the graphics query and reports its
// pixel size, and everything the renderer writes is kept.
async function kittyTerminal({
  reportCellSize = true,
  pixels = { width: columns * cell.width, height: rows * cell.height },
} = {}) {
  const written: Buffer[] = [];
  const stdout = Object.assign(
    new Writable({
      write(chunk: Buffer, _encoding, callback) {
        written.push(Buffer.from(chunk));
        callback();
      },
    }),
    { isTTY: true, columns, rows, getWindowSize: () => [columns, rows] }
  );
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode() {
      return stdin;
    },
  });
  const renderer = await createCliRenderer({
    // @ts-expect-error The streams implement what the renderer uses of a TTY.
    stdin,
    // @ts-expect-error The streams implement what the renderer uses of a TTY.
    stdout,
    consoleMode: 'disabled',
    exitOnCtrlC: false,
  });
  const reportPixelSize = () => {
    stdin.emit('data', Buffer.from(`\x1b[4;${pixels.height};${pixels.width}t`));
  };
  stdin.emit('data', Buffer.from('\x1b_Gi=31337;OK\x1b\\'));
  if (reportCellSize) reportPixelSize();
  await Bun.sleep(50);
  written.length = 0;
  let unmount = (): void => undefined;
  return {
    renderer,
    onUnmount: (handler: () => void) => {
      unmount = handler;
    },
    close: () => {
      unmount();
      renderer.destroy();
    },
    reportPixelSize,
    output: () => Buffer.concat(written).toString('binary'),
    clear: () => {
      written.length = 0;
    },
  };
}

type Upload = {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly placement: string;
};

// Reassemble the PNG the terminal receives and the placement that shows it.
function upload(output: string): Upload | undefined {
  let payload: string | undefined;
  for (const [, keys = '', data = ''] of output.matchAll(
    /\x1b_G([^;\x1b]*);([^\x1b]*)\x1b\\/g
  )) {
    if (keys.startsWith('a=t,f=100')) payload = '';
    if (payload !== undefined && !keys.startsWith('a=p')) payload += data;
  }
  const placement = /\x1b_G(a=p,[^;\x1b]*)/.exec(output)?.[1];
  if (payload === undefined || placement === undefined) return undefined;
  const png = Uint8Array.fromBase64(payload);
  const image = NativeImage.decode(png);
  const { width, height } = image;
  image.dispose();
  return { png, width, height, placement };
}

const key = (placement: string, name: string) =>
  Number(new RegExp(`(?:^|,)${name}=(\\d+)`).exec(placement)?.[1]);

async function showImage(bytes: Uint8Array): Promise<Upload> {
  const terminal = await kittyTerminal();
  const sent = await nextUpload(terminal, bytes);
  terminal.close();
  return sent;
}

type Terminal = Awaited<ReturnType<typeof kittyTerminal>>;

function render(terminal: Terminal, bytes: Uint8Array): void {
  function Body() {
    const syntaxStyle = useMarkdownStyle(fallbackSystemTheme);
    return (
      <box width="100%" flexDirection="column">
        <MarkdownBody
          body="![Screenshot](https://github.com/user-attachments/assets/shot)"
          syntaxStyle={syntaxStyle}
          theme={fallbackSystemTheme}
          loadImage={async () => bytes}
        />
      </box>
    );
  }
  const root = createRoot(terminal.renderer);
  root.render(<Body />);
  terminal.onUnmount(() => {
    root.unmount();
  });
}

async function nextUpload(
  terminal: Terminal,
  bytes?: Uint8Array
): Promise<Upload> {
  terminal.clear();
  if (bytes !== undefined) render(terminal, bytes);
  for (let attempt = 0; attempt < 100; attempt++) {
    await Bun.sleep(20);
    terminal.renderer.requestRender();
    await terminal.renderer.idle();
    const sent = upload(terminal.output());
    if (sent !== undefined) return sent;
  }
  terminal.close();
  throw new Error('The image was never sent to the terminal');
}

// An unfiltered RGBA PNG of `pixel(x, y)`, as an image host would serve one.
function png(
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly number[]
): Uint8Array {
  const rows = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      rows.set(pixel(x, y), y * (width * 4 + 1) + 1 + x * 4);
    }
  }
  const chunk = (type: string, body: Uint8Array) => {
    const bytes = new Uint8Array(12 + body.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, body.length);
    bytes.set(new TextEncoder().encode(type), 4);
    bytes.set(body, 8);
    view.setUint32(8 + body.length, Bun.hash.crc32(bytes.subarray(4, -4)));
    return bytes;
  };
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, height);
  header.set([8, 6], 8);
  return new Uint8Array([
    ...[137, 80, 78, 71, 13, 10, 26, 10],
    ...chunk('IHDR', header),
    ...chunk('IDAT', deflateSync(rows)),
    ...chunk('IEND', new Uint8Array()),
  ]);
}

describe('Markdown images in a Kitty terminal', () => {
  test('sends a large screenshot at the pixel size of its cells, not its full resolution', async () => {
    const screenshot = png(1600, 1000, (x, y) =>
      (Math.floor(x / 200) + Math.floor(y / 150)) % 2 === 0
        ? [30, 30, 30, 255]
        : [40, 120, 220, 255]
    );

    const sent = await showImage(screenshot);

    // 1600 pixels is 160 cells, shrunk to the 100 available: 31 rows keep
    // its shape in 10×20 cells.
    expect([key(sent.placement, 'c'), key(sent.placement, 'r')]).toEqual([
      100, 31,
    ]);
    expect([sent.width, sent.height]).toEqual([
      100 * cell.width,
      31 * cell.height,
    ]);
  });

  test('keeps a thin image at its own size', async () => {
    const divider = png(4, 200, () => [30, 30, 30, 255]);

    const sent = await showImage(divider);

    // 200 pixels is 10 rows of 20; 4 pixels still needs one column.
    expect([key(sent.placement, 'c'), key(sent.placement, 'r')]).toEqual([
      1, 10,
    ]);
  });

  test('takes cells as 8×16 pixels when the terminal reports a zero pixel size', async () => {
    const terminal = await kittyTerminal({ pixels: { width: 0, height: 0 } });
    const sent = await nextUpload(
      terminal,
      png(160, 80, () => [30, 30, 30, 255])
    );
    terminal.close();

    expect([key(sent.placement, 'c'), key(sent.placement, 'r')]).toEqual([
      20, 5,
    ]);
    expect([sent.width, sent.height]).toEqual([160, 80]);
  });

  test('sends the image again at the new pixel size when the terminal reports its cell size late', async () => {
    const terminal = await kittyTerminal({ reportCellSize: false });
    const screenshot = png(1600, 1000, (x) =>
      x < 800 ? [30, 30, 30, 255] : [40, 120, 220, 255]
    );

    // Until the terminal reports otherwise, cells are taken as 8×16 pixels.
    const assumed = await nextUpload(terminal, screenshot);
    terminal.reportPixelSize();
    const reported = await nextUpload(terminal);
    terminal.close();

    expect([assumed.width, assumed.height]).toEqual([800, 496]);
    expect([reported.width, reported.height]).toEqual([1000, 620]);
  });

  test('sends a photograph that compresses poorly with fewer pixels in the same cells', async () => {
    let seed = 7;
    const noise = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed >> 16) & 0xff;
    };
    const photograph = png(2000, 1500, () => [noise(), noise(), noise(), 255]);

    const sent = await showImage(photograph);

    // Its height is capped at the terminal's 40 rows less 4.
    expect([key(sent.placement, 'c'), key(sent.placement, 'r')]).toEqual([
      96, 36,
    ]);
    expect(sent.png.length).toBeLessThanOrEqual(maxDisplayPngBytes);
    expect(sent.width).toBeLessThan(96 * cell.width);
    expect(sent.width / sent.height).toBeCloseTo((96 * 10) / (36 * 20), 1);
  });
});
