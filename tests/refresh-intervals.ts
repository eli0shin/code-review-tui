import { expect, jest } from 'bun:test';
import { act } from 'react';

/**
 * Records the intervals that are running. A query restarts its refresh
 * interval after each fetch, so only the live ones belong to a query.
 */
export function trackIntervals() {
  const setSpy = jest.spyOn(globalThis, 'setInterval');
  const clearSpy = jest.spyOn(globalThis, 'clearInterval');
  const live = () =>
    setSpy.mock.calls
      .map(([callback, delay], index) => ({
        callback,
        delay,
        id: setSpy.mock.results[index]?.value,
      }))
      .filter(
        ({ id }) => !clearSpy.mock.calls.some(([cleared]) => cleared === id)
      );
  return {
    /** Runs the refresh interval of each list, the shown and the hidden. */
    async runRefreshes(delay: number): Promise<void> {
      const callbacks = live()
        .filter((interval) => interval.delay === delay)
        .map((interval) => interval.callback);
      expect(callbacks).toHaveLength(2);
      await act(async () => {
        for (const callback of callbacks) callback();
        await Promise.resolve();
      });
    },
    restore(): void {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    },
  };
}
