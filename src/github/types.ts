import type {
  PullRequestCheck,
  PullRequestDetails,
  PullRequestInlineComment,
  PullRequestIssueComment,
  PullRequestReview,
  ReviewQueue,
  ReviewSubmission,
} from '../domain/pull-request.ts';

export type PullRequestList = 'reviewQueue' | 'authored';

export type PullRequestPage = {
  readonly queue: ReviewQueue;
  readonly nextCursor: string | null;
};

export type PullRequestPageRequest = {
  readonly size: number;
  readonly after?: string;
  /** Pull requests already shown on earlier pages, such as pulled-in Stack layers. */
  readonly excludeUrls?: readonly string[];
  /** Read from GitHub rather than the shared cache: the user asked to refresh. */
  readonly fresh?: boolean;
};

export type GitHubRepository = {
  readonly nameWithOwner: string;
  readonly hostname: string;
};

/** A repository in a list's search and how many of its pull requests match. */
export type RepositoryCount = {
  readonly nameWithOwner: string;
  readonly count: number;
};

export type GitHubOperation =
  | 'reviewQueue'
  | 'reviewQueueRepositories'
  | 'pullRequestMetadata'
  | 'pullRequestReviews'
  | 'pullRequestChecks'
  | 'pullRequestIssueComments'
  | 'pullRequestReviewThreads'
  | 'pullRequestImages'
  | 'openPullRequestInBrowser'
  | 'reviewSubmission';

export type PullRequestDetailSources = {
  readonly metadata: GitHubResult<PullRequestDetails>;
  readonly reviews: GitHubResult<readonly PullRequestReview[]>;
  readonly checks: GitHubResult<readonly PullRequestCheck[]>;
  readonly issueComments: GitHubResult<readonly PullRequestIssueComment[]>;
  readonly inlineComments: GitHubResult<readonly PullRequestInlineComment[]>;
};

type FailureContext = {
  readonly operation: GitHubOperation;
  readonly url?: string;
};

export type GitHubFailure =
  | (FailureContext & {
      readonly kind: 'startup';
      readonly executable: 'gh' | 'ghp';
      readonly diagnostic: string;
    })
  | (FailureContext & {
      readonly kind: 'exit';
      readonly exitCode: number;
      readonly stderr: string;
    })
  | (FailureContext & {
      readonly kind: 'interrupted';
      readonly reason: 'aborted' | 'signal' | 'io';
      readonly signal?: NodeJS.Signals;
      readonly diagnostic?: string;
      readonly stderr: string;
    })
  | (FailureContext & {
      readonly kind: 'malformedData';
      readonly diagnostic: string;
      readonly stderr: string;
    })
  | (FailureContext & {
      readonly kind: 'incompatibleData';
      readonly diagnostic: string;
      readonly stderr: string;
    });

export type GitHubResult<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly failure: GitHubFailure };

export type GitHub = {
  loadReviewQueue(
    signal: AbortSignal,
    list?: PullRequestList,
    search?: readonly string[],
    repository?: GitHubRepository,
    page?: PullRequestPageRequest,
    /** Show only these repositories' pull requests; empty shows every repository. */
    repositories?: readonly string[]
  ): Promise<GitHubResult<PullRequestPage>>;
  /** Every repository in a list's search, without a repository filter. */
  loadReviewQueueRepositories(
    signal: AbortSignal,
    list: PullRequestList,
    search: readonly string[] | undefined,
    repository: GitHubRepository | undefined
  ): Promise<GitHubResult<readonly RepositoryCount[]>>;
  loadPullRequestDetails(
    url: string,
    signal: AbortSignal,
    options?: { readonly fresh?: boolean }
  ): Promise<PullRequestDetailSources>;
  /**
   * Each image's bytes, in the order of `imageUrls`, as GitHub shows the
   * images in the pull request's repository. An image GitHub cannot serve is
   * `undefined`.
   */
  loadImages(
    pullRequestUrl: string,
    imageUrls: readonly string[],
    signal: AbortSignal
  ): Promise<GitHubResult<readonly (Uint8Array | undefined)[]>>;
  openPullRequestInBrowser(
    url: string,
    signal: AbortSignal
  ): Promise<GitHubResult<void>>;
  submitReview(
    submission: ReviewSubmission,
    signal: AbortSignal
  ): Promise<GitHubResult<void>>;
};
