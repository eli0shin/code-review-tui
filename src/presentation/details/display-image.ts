// herdr-core drops a viewer's backlog past 4 MiB and repaints it without
// images, so one large Kitty upload can leave a picture blank. Images that
// compress poorly as PNG, such as photographs, get fewer pixels in the same
// cells to stay within this; screenshots keep the terminal's pixel density.
export const maxDisplayPngBytes = 512 * 1024;

export type PixelSize = { readonly width: number; readonly height: number };

type SourceImage = PixelSize & { readonly format: string };

/**
 * The size and format of an encoded image, or `undefined` when Bun cannot
 * decode it. Bun's image pipeline runs on a worker thread, so decoding,
 * scaling, and encoding never hold up the terminal.
 */
export async function sourceImage(
  bytes: Uint8Array
): Promise<SourceImage | undefined> {
  return new Bun.Image(bytes)
    .metadata()
    .then(({ width, height, format }) =>
      width > 0 && height > 0 ? { width, height, format } : undefined
    )
    .catch(() => undefined);
}

/**
 * A PNG of the image scaled to `target`, or with fewer pixels when that PNG
 * would exceed `maxDisplayPngBytes`, or `undefined` when no PNG fits. An image that already fits the target
 * keeps its own pixels, and a PNG that also fits the budget is sent as it is.
 * The terminal scales the PNG to the cells it is placed in.
 */
export async function displayPng(
  bytes: Uint8Array,
  source: SourceImage,
  target: PixelSize
): Promise<Uint8Array | undefined> {
  const fits = source.width <= target.width && source.height <= target.height;
  if (fits && source.format === 'png' && bytes.length <= maxDisplayPngBytes) {
    return bytes;
  }
  let size = fits ? source : target;
  for (let attempt = 0; ; attempt++) {
    const png = await new Bun.Image(bytes)
      .resize(size.width, size.height, { fit: 'fill' })
      .png()
      .bytes()
      .catch(() => undefined);
    if (png === undefined || png.length <= maxDisplayPngBytes) return png;
    // Metadata such as a color profile survives scaling, so fewer pixels
    // cannot always reach the budget; such an image is not shown.
    if (attempt === 4 || (size.width === 1 && size.height === 1)) {
      return undefined;
    }
    // PNG size tracks pixel count; aim a little under so one retry usually
    // suffices.
    const scale = Math.sqrt(maxDisplayPngBytes / png.length) * 0.95;
    size = {
      width: Math.max(1, Math.floor(size.width * scale)),
      height: Math.max(1, Math.floor(size.height * scale)),
    };
  }
}
