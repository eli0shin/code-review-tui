import {
  BoxRenderable,
  CodeRenderable,
  ImageRenderable,
  TextRenderable,
  TextTableRenderable,
  SyntaxStyle,
  type RGBA,
  type MarkdownOptions,
  type RenderContext,
} from '@opentui/core';
import { useMemo, useEffect } from 'react';
import type { SystemTheme } from '../terminal/theme.ts';
import { displayPng, sourceImage } from './display-image.ts';
import type { LoadImage } from './images.ts';
import { stripHtml } from './strip-html.ts';

export function MarkdownBody({
  body,
  syntaxStyle,
  theme,
  loadImage,
  fallbackFiletype,
  spaceBefore = false,
}: {
  readonly body: string;
  readonly syntaxStyle: SyntaxStyle;
  readonly theme: SystemTheme;
  readonly loadImage: LoadImage;
  readonly fallbackFiletype?: string;
  readonly spaceBefore?: boolean;
}) {
  const renderNode = useMemo(
    () =>
      createMarkdownNodeRenderer(
        theme.selectionBackground,
        theme.selectionForeground,
        theme.subtleSurface,
        theme.textMuted,
        loadImage,
        fallbackFiletype
      ),
    [
      theme.selectionBackground,
      theme.selectionForeground,
      theme.subtleSurface,
      theme.textMuted,
      loadImage,
      fallbackFiletype,
    ]
  );

  return (
    <markdown
      key={JSON.stringify([body, fallbackFiletype])}
      ref={(markdown) => {
        if (markdown === null) return;
        const blocks = markdown.getChildren();
        let previousWasCode = false;
        for (const block of blocks) {
          const isCode = block.id.endsWith('-background');
          // Share one unshaded gap between code and adjacent Markdown blocks.
          if (isCode || previousWasCode) block.marginTop = 1;
          previousWasCode = isCode;
        }
        markdown.marginTop =
          spaceBefore && !blocks[0]?.id.endsWith('-background') ? 1 : 0;
      }}
      content={stripHtml(body)}
      syntaxStyle={syntaxStyle}
      renderNode={renderNode}
      width="100%"
      fg={theme.foreground}
      conceal
      concealCode={false}
      streaming
      internalBlockMode="top-level"
    />
  );
}

function createMarkdownNodeRenderer(
  selectionBackground: RGBA,
  selectionForeground: RGBA,
  codeBackground: RGBA,
  mutedColor: RGBA,
  loadImage: LoadImage,
  fallbackFiletype: string | undefined
): NonNullable<MarkdownOptions['renderNode']> {
  return (token, context) => {
    const images = paragraphImages(token);
    if (images !== undefined) {
      // The default rendering is only needed for its render context and ID.
      const text = context.defaultRender();
      if (text === null) return text;
      const block = new BoxRenderable(text.ctx, {
        id: `${text.id}-images`,
        width: '100%',
        flexDirection: 'column',
        // Markdown keeps a numeric top margin and adds its paragraph gap to it.
        marginTop: 0,
      });
      images.forEach((image, index) => {
        block.add(
          new MarkdownImageRenderable(text.ctx, {
            id: `${block.id}-${index}`,
            image,
            loadImage,
            labelColor: mutedColor,
          })
        );
      });
      return block;
    }
    if (token.type !== 'table') {
      const renderable = renderMarkdownNode(token, context);
      if (token.type === 'code' && renderable instanceof CodeRenderable) {
        renderable.bg = codeBackground;
        if (
          (!(typeof token.lang === 'string' && token.lang.trim()) ||
            token.lang === 'suggestion') &&
          fallbackFiletype !== undefined
        ) {
          renderable.filetype = fallbackFiletype;
        }
        const block = new BoxRenderable(renderable.ctx, {
          id: `${renderable.id}-background`,
          width: '100%',
          backgroundColor: codeBackground,
          paddingTop: 1,
          paddingBottom: 1,
          marginBottom: renderable.marginBottom ?? 0,
          flexDirection: 'column',
        });
        renderable.marginTop = 0;
        renderable.marginBottom = 0;
        block.add(renderable);
        return block;
      }
      return renderable;
    }
    const table = context.defaultRender();
    if (!(table instanceof TextTableRenderable)) return table;

    return new TextTableRenderable(table.ctx, {
      id: table.id,
      content: table.content,
      width: '100%',
      columnWidthMode: table.columnWidthMode,
      columnFitter: table.columnFitter,
      wrapMode: table.wrapMode,
      cellPaddingX: table.cellPaddingX,
      cellPaddingY: table.cellPaddingY,
      columnGap: table.columnGap,
      border: table.border,
      outerBorder: table.outerBorder,
      showBorders: table.showBorders,
      borderStyle: table.borderStyle,
      borderColor: table.borderColor,
      selectable: table.selectable,
      selectionBg: selectionBackground,
      selectionFg: selectionForeground,
    });
  };
}

type MarkdownToken = Parameters<NonNullable<MarkdownOptions['renderNode']>>[0];

type MarkdownImage = { readonly url: string; readonly alt: string };

/**
 * The images of a paragraph that holds nothing else, including images that
 * link elsewhere, or `undefined` for any other block.
 */
function paragraphImages(
  token: MarkdownToken
): readonly MarkdownImage[] | undefined {
  if (token.type !== 'paragraph' || !('tokens' in token)) return undefined;
  const images: MarkdownImage[] = [];
  const collect = (
    tokens: readonly MarkdownToken[],
    linked: boolean
  ): boolean =>
    tokens.every((inline) => {
      if (inline.type === 'image') {
        const url: unknown = inline.href;
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
        const alt: unknown = inline.text;
        images.push({
          url,
          // The label shows as plain text, without Markdown escapes.
          alt:
            typeof alt === 'string'
              ? alt.replace(/\\([!-/:-@[-`{-~])/g, '$1')
              : '',
        });
        return true;
      }
      if (inline.type === 'link' && !linked && 'tokens' in inline) {
        return collect(inline.tokens ?? [], true);
      }
      if (inline.type === 'br') return true;
      return inline.type === 'text' && inline.raw.trim() === '';
    });
  return collect(token.tokens ?? [], false) && images.length > 0
    ? images
    : undefined;
}

// Terminals that do not report their pixel size are assumed to draw cells
// this many pixels wide and twice as tall, which keeps small images such as
// icons small.
const assumedCell = { width: 8, height: 16 };

/**
 * The size, in cells, at which an image shows at its natural size, shrunk to
 * fit the available width and the viewport height without changing its
 * aspect ratio.
 */
function imageCellSize({
  pixelWidth,
  pixelHeight,
  cell,
  maxWidth,
  maxHeight,
}: {
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly cell: { readonly width: number; readonly height: number };
  readonly maxWidth: number;
  readonly maxHeight: number;
}): { readonly width: number; readonly height: number } {
  const rowsPerColumn = (pixelHeight * cell.width) / (pixelWidth * cell.height);
  const width = Math.min(maxWidth, Math.ceil(pixelWidth / cell.width));
  const height = Math.round(width * rowsPerColumn);
  if (height <= maxHeight) {
    return { width: Math.max(1, width), height: Math.max(1, height) };
  }
  return {
    width: Math.max(1, Math.round(maxHeight / rowsPerColumn)),
    height: Math.max(1, maxHeight),
  };
}

// Rows kept free around an image so that a full-height image still shows
// some of the text around it.
const imageViewportMargin = 4;

/**
 * One Markdown image: its alt text while it loads or when it cannot be shown,
 * then the picture, drawn through the terminal's image protocol when it has
 * one and as colored cells when it does not. The picture is sent at the
 * pixel size of the cells it covers, never the original's full resolution.
 */
class MarkdownImageRenderable extends BoxRenderable {
  private readonly label: TextRenderable;
  private readonly alt: string;
  private loaded:
    | {
        readonly bytes: Uint8Array;
        readonly source: NonNullable<Awaited<ReturnType<typeof sourceImage>>>;
      }
    | undefined;
  private picture: ImageRenderable | undefined;
  // The cells and pixels of the latest fit; a PNG encoded for an earlier fit
  // is discarded when it arrives.
  private fit = '';

  constructor(
    ctx: RenderContext,
    {
      id,
      image,
      loadImage,
      labelColor,
    }: {
      readonly id: string;
      readonly image: MarkdownImage;
      readonly loadImage: LoadImage;
      readonly labelColor: RGBA;
    }
  ) {
    super(ctx, { id, width: '100%', flexDirection: 'column' });
    this.alt = image.alt.trim() || image.url;
    this.label = new TextRenderable(ctx, {
      id: `${id}-label`,
      content: `Loading image: ${this.alt}`,
      fg: labelColor,
      width: '100%',
      wrapMode: 'char',
    });
    this.add(this.label);
    void this.load(loadImage, image.url);
  }

  private async load(loadImage: LoadImage, url: string): Promise<void> {
    const bytes = await loadImage(url);
    const source = bytes === undefined ? undefined : await sourceImage(bytes);
    if (this.isDestroyed) return;
    if (bytes === undefined || source === undefined) {
      this.showUnavailable();
      return;
    }
    this.loaded = { bytes, source };
    this.requestRender();
  }

  // Every frame checks the fit, because the width follows the layout, the
  // height limit follows the terminal, and the cell size can arrive after
  // either changes.
  protected override onUpdate(deltaTime: number): void {
    super.onUpdate(deltaTime);
    this.fitPicture();
  }

  private showUnavailable(): void {
    if (this.isDestroyed) return;
    this.picture?.destroy();
    this.picture = undefined;
    this.label.content = `Image unavailable: ${this.alt}`;
    this.label.visible = true;
  }

  private fitPicture(): void {
    const loaded = this.loaded;
    if (loaded === undefined || this.width <= 0) return;
    const terminalWidth = this.ctx.terminalWidth ?? 0;
    const terminalHeight = this.ctx.terminalHeight ?? 0;
    const resolution = this.ctx.resolution;
    const cell =
      resolution && terminalWidth > 0 && terminalHeight > 0
        ? {
            width: resolution.width / terminalWidth,
            height: resolution.height / terminalHeight,
          }
        : assumedCell;
    const cells = imageCellSize({
      pixelWidth: loaded.source.width,
      pixelHeight: loaded.source.height,
      cell,
      maxWidth: this.width,
      maxHeight: Math.max(1, this.ctx.height - imageViewportMargin),
    });
    const pixels = {
      width: Math.max(1, Math.round(cells.width * cell.width)),
      height: Math.max(1, Math.round(cells.height * cell.height)),
    };
    const fit = JSON.stringify([cells, pixels]);
    if (fit === this.fit) return;
    this.fit = fit;
    void displayPng(loaded.bytes, loaded.source, pixels).then((png) => {
      if (this.isDestroyed || fit !== this.fit) return;
      if (png === undefined) {
        this.showUnavailable();
        return;
      }
      this.showPng(png, cells);
    });
  }

  private showPng(
    png: Uint8Array,
    cells: { readonly width: number; readonly height: number }
  ): void {
    if (this.picture === undefined) {
      const picture = new ImageRenderable(this.ctx, {
        id: `${this.id}-picture`,
        visible: false,
        fit: 'fill',
        onLoad: () => {
          picture.visible = true;
          this.label.visible = false;
        },
        onError: () => {
          this.showUnavailable();
        },
      });
      this.picture = picture;
      this.add(picture);
    }
    this.picture.width = cells.width;
    this.picture.height = cells.height;
    this.picture.source = png;
  }
}

const renderMarkdownNode: NonNullable<MarkdownOptions['renderNode']> = (
  token,
  context
) => {
  if (token.type !== 'code' && token.type !== 'blockquote') return undefined;
  const renderable = context.defaultRender();
  const code =
    renderable instanceof CodeRenderable
      ? renderable
      : renderable instanceof BoxRenderable
        ? renderable
            .getChildren()
            .find((child) => child instanceof CodeRenderable)
        : undefined;
  if (code instanceof CodeRenderable) code.drawUnstyledText = true;
  return renderable;
};

export function useMarkdownStyle(theme: SystemTheme): SyntaxStyle {
  const syntaxStyle = useMemo(
    () =>
      SyntaxStyle.fromStyles({
        default: { fg: theme.foreground },
        keyword: { fg: theme.secondary, bold: true },
        string: { fg: theme.success },
        comment: { fg: theme.textMuted, italic: true },
        number: { fg: theme.warning },
        boolean: { fg: theme.warning },
        constant: { fg: theme.warning },
        function: { fg: theme.secondary },
        type: { fg: theme.secondary },
        constructor: { fg: theme.secondary },
        operator: { fg: theme.secondary },
        variable: { fg: theme.foreground },
        property: { fg: theme.foreground },
        punctuation: { fg: theme.textMuted },
        conceal: { fg: theme.textMuted },
        'markup.heading': { fg: theme.secondary, bold: true },
        'markup.strong': { fg: theme.foreground, bold: true },
        'markup.italic': { fg: theme.foreground, italic: true },
        'markup.strikethrough': { fg: theme.textMuted, dim: true },
        'markup.raw': { fg: theme.warning },
        'markup.list': { fg: theme.info },
        'markup.quote': { fg: theme.textMuted, italic: true },
        'markup.link': { fg: theme.secondary },
        'markup.link.label': { fg: theme.secondary, underline: true },
        'markup.link.url': { fg: theme.textMuted, underline: true },
      }),
    [theme]
  );

  useEffect(
    () => () => {
      syntaxStyle.destroy();
    },
    [syntaxStyle]
  );

  return syntaxStyle;
}
