import type { PullRequestSummary } from '../domain/pull-request.ts';

export type HerdrOperation = 'createTab' | 'placeTab' | 'focusTab';

export type HerdrFailure = {
  readonly operation: HerdrOperation;
  readonly message: string;
  readonly exitCode?: number;
  readonly stderr?: string;
};

// A tab that opened can still carry a notice, such as why Horde could not
// focus it.
export type HerdrResult =
  | { readonly ok: true; readonly notice?: string }
  | { readonly ok: false; readonly failure: HerdrFailure };

export type Herdr = {
  openDiff(pullRequest: PullRequestSummary): Promise<HerdrResult>;
  openReviewCommand(pullRequest: PullRequestSummary): Promise<HerdrResult>;
};
