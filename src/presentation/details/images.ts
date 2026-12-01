import { useEffect, useMemo } from 'react';
import type { GitHub } from '../../github/types.ts';

/** An image's bytes, or `undefined` when it cannot be shown. */
export type LoadImage = (url: string) => Promise<Uint8Array | undefined>;

/**
 * Loads the images in one pull request's bodies while its details are open.
 * Markdown blocks ask for images as they render, so every request made in
 * the same turn goes to GitHub together, and each URL is fetched once.
 */
export function usePullRequestImages(
  loadImages: GitHub['loadImages'],
  pullRequestUrl: string
): LoadImage {
  const loader = useMemo(() => {
    const controller = new AbortController();
    return {
      load: createImageLoader(loadImages, pullRequestUrl, controller.signal),
      abort: controller.abort.bind(controller),
    };
  }, [loadImages, pullRequestUrl]);
  // Closing details, or opening another pull request, stops its downloads.
  useEffect(() => loader.abort, [loader]);
  return loader.load;
}

type Request = {
  readonly url: string;
  readonly resolve: (bytes: Uint8Array | undefined) => void;
};

function createImageLoader(
  loadImages: GitHub['loadImages'],
  pullRequestUrl: string,
  signal: AbortSignal
): LoadImage {
  const images = new Map<string, Promise<Uint8Array | undefined>>();
  let batch: Request[] | undefined;

  async function send(requests: readonly Request[]): Promise<void> {
    const loaded = await loadImages(
      pullRequestUrl,
      requests.map((request) => request.url),
      signal
    )
      .then((result) => (result.ok ? result.value : []))
      .catch(() => []);
    requests.forEach((request, index) => {
      request.resolve(loaded[index]);
    });
  }

  function load(url: string): Promise<Uint8Array | undefined> {
    const existing = images.get(url);
    if (existing !== undefined) return existing;
    const image = new Promise<Uint8Array | undefined>((resolve) => {
      if (batch === undefined) {
        const requests: Request[] = [];
        batch = requests;
        queueMicrotask(() => {
          batch = undefined;
          void send(requests);
        });
      }
      batch.push({ url, resolve });
    });
    images.set(url, image);
    return image;
  }

  return load;
}
