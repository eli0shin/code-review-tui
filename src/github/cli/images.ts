import type { GitHubResult } from '../types.ts';
import { failure, runGh } from './process.ts';

const operation = 'pullRequestImages';

/**
 * Downloads images the way GitHub shows them in the pull request's
 * repository. GitHub's Markdown API turns each URL into the address its own
 * pages use: attachments to private repositories become short-lived signed
 * URLs, and other hosts go through GitHub's image proxy. Those addresses need
 * no credentials, so each one is fetched directly, and no image host other
 * than GitHub's sees the request.
 */
export async function loadImages(
  pullRequestUrl: string,
  imageUrls: readonly string[],
  signal: AbortSignal
): Promise<GitHubResult<readonly (Uint8Array | undefined)[]>> {
  const pullRequest = new URL(pullRequestUrl);
  const repository = pullRequest.pathname.split('/').slice(1, 3).join('/');
  const rendered = await runGh(
    ['api', '--hostname', pullRequest.hostname, 'markdown', '--input', '-'],
    JSON.stringify({
      mode: 'gfm',
      context: repository,
      // One paragraph per image keeps each rendered address beside its URL.
      text: imageUrls.map((url) => `![](<${url}>)`).join('\n\n'),
    }),
    operation,
    pullRequestUrl,
    signal
  );
  if (!rendered.ok) return rendered;
  const paragraphs = rendered.value.stdout.match(/<p\b[\s\S]*?<\/p>/g) ?? [];
  if (paragraphs.length !== imageUrls.length) {
    return failure({
      kind: 'incompatibleData',
      operation,
      url: pullRequestUrl,
      diagnostic: `GitHub rendered ${paragraphs.length} paragraphs for ${imageUrls.length} images`,
      stderr: rendered.value.stderr,
    });
  }
  return {
    ok: true,
    value: await Promise.all(
      paragraphs.map((paragraph) => {
        const source = /<img\b[^>]*?\ssrc="([^"]*)"/.exec(paragraph)?.[1];
        return source === undefined
          ? undefined
          : download(decodeAttribute(source), signal);
      })
    ),
  };
}

// An image URL can name any file, such as a release asset. Larger downloads
// are not images worth showing, and OpenTUI declines to load them too.
const maxImageBytes = 64 * 1024 * 1024;

async function download(
  source: string,
  signal: AbortSignal
): Promise<Uint8Array | undefined> {
  try {
    const url = new URL(source);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    const response = await fetch(url, { signal });
    if (
      !response.ok ||
      response.body === null ||
      Number(response.headers.get('content-length')) > maxImageBytes
    ) {
      await response.body?.cancel();
      return undefined;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxImageBytes) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  } catch {
    return undefined;
  }
}

const attributeReferences = new Map([
  ['amp', '&'],
  ['quot', '"'],
  ['#39', "'"],
  ['lt', '<'],
  ['gt', '>'],
]);

function decodeAttribute(value: string): string {
  return value.replace(
    /&(amp|quot|#39|lt|gt);/g,
    (reference, name: string) => attributeReferences.get(name) ?? reference
  );
}
