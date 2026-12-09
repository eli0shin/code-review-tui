import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { tokenizeSearch } from '../../configuration/index.ts';
import type { ReviewQueue } from '../../domain/pull-request.ts';
import type {
  GitHub,
  GitHubFailure,
  GitHubRepository,
  PullRequestList,
  PullRequestPage,
} from '../../github/types.ts';

const emptyReviewQueue: ReviewQueue = [];

export type SearchScope = 'allRepositories' | 'repository';

/** A visited page's cursor and the Stack layers already shown on earlier pages. */
type PageStart = {
  readonly after: string;
  readonly excludeUrls: readonly string[];
};

export function useReviewQueue({
  github,
  githubSearchText,
  repositorySearchText,
  refreshIntervalMinutes,
  pageSize,
  repository,
}: {
  readonly github: GitHub;
  readonly githubSearchText: string;
  readonly repositorySearchText: string | undefined;
  readonly refreshIntervalMinutes: number;
  readonly pageSize: number;
  readonly repository: GitHubRepository | undefined;
}) {
  const [cursor, setCursor] = useState(0);
  // The lists an explicit refresh marked, so their next load skips the shared
  // GitHub cache.
  const freshLoadsRef = useRef(new Set<PullRequestList>());
  const [pageStarts, setPageStarts] = useState<readonly PageStart[]>([]);
  const pageStart = pageStarts.at(-1);
  const after = pageStart?.after;
  const [list, setList] = useState<PullRequestList>('reviewQueue');
  const hiddenList: PullRequestList =
    list === 'reviewQueue' ? 'authored' : 'reviewQueue';
  const listName = list === 'reviewQueue' ? 'Review Queue' : 'My PRs';
  // Each search scope keeps its own session query. Without a configured
  // repository search, repository scope shares the all-repositories query.
  const [searchTexts, setSearchTexts] = useState({
    allRepositories: githubSearchText,
    repository: repositorySearchText,
  });
  const repositorySearch =
    repository === undefined ? undefined : searchTexts.repository;
  const searchScope: SearchScope =
    repositorySearch === undefined ? 'allRepositories' : 'repository';
  const searchText = repositorySearch ?? searchTexts.allRepositories;
  const search = useMemo(() => {
    const parsed = tokenizeSearch(searchText);
    if (!parsed.ok) throw new Error(parsed.problem);
    return parsed.value;
  }, [searchText]);

  // Each list keeps its own repository filter; empty shows every repository.
  const [repositoryFilters, setRepositoryFilters] = useState<
    Readonly<Record<PullRequestList, readonly string[]>>
  >({ reviewQueue: [], authored: [] });
  const repositoryFilter = repositoryFilters[list];
  const listSearch = list === 'reviewQueue' ? search : undefined;

  function pageQuery(
    pageList: PullRequestList,
    start: PageStart | undefined
  ): UseQueryOptions<PullRequestPage, GitHubFailure> {
    const pageSearch = pageList === 'reviewQueue' ? search : undefined;
    const pageFilter = repositoryFilters[pageList];
    return {
      queryKey: [
        'reviewQueue',
        pageList,
        pageSearch ?? null,
        repository,
        pageFilter,
        pageSize,
        start,
      ],
      async queryFn({ signal }) {
        const fresh = freshLoadsRef.current.delete(pageList);
        const result = await github.loadReviewQueue(
          signal,
          pageList,
          pageSearch,
          repository,
          { size: pageSize, ...start, ...(fresh ? { fresh } : {}) },
          pageFilter
        );
        if (!result.ok) throw result.failure;
        return result.value;
      },
      refetchInterval: refreshIntervalMinutes * 60_000,
    };
  }

  const query = useQuery(pageQuery(list, pageStart));
  // Switching lists shows the other list's first page, so keep that page
  // loaded and refreshed while it is hidden.
  const hiddenQuery = useQuery(pageQuery(hiddenList, undefined));
  const queue = query.data?.queue ?? emptyReviewQueue;
  if (
    query.isSuccess &&
    !query.isFetching &&
    queue.length === 0 &&
    after !== undefined
  ) {
    resetPage();
  }
  const cursorPosition = Math.min(cursor, Math.max(queue.length - 1, 0));
  if (cursor !== cursorPosition) setCursor(cursorPosition);

  function resetPage(): void {
    setPageStarts([]);
    setCursor(0);
  }

  function refreshFromStart(): void {
    freshLoadsRef.current.add(list).add(hiddenList);
    setCursor(0);
    if (after === undefined) void query.refetch();
    else setPageStarts([]);
    void hiddenQuery.refetch();
  }

  function changePage(direction: 'previous' | 'next'): boolean {
    if (direction === 'previous') {
      if (pageStarts.length === 0) return false;
      setPageStarts(pageStarts.slice(0, -1));
    } else {
      if (query.isFetching) return false;
      const nextCursor = query.data?.nextCursor;
      if (!nextCursor || pageStarts.some((start) => start.after === nextCursor))
        return false;
      setPageStarts([
        ...pageStarts,
        {
          after: nextCursor,
          excludeUrls: [
            ...(pageStart?.excludeUrls ?? []),
            ...queue.map((pullRequest) => pullRequest.url),
          ],
        },
      ]);
    }
    setCursor(0);
    return true;
  }

  function toggleList(): void {
    setList((current) =>
      current === 'reviewQueue' ? 'authored' : 'reviewQueue'
    );
    resetPage();
  }

  function applySearch(text: string): ReturnType<typeof tokenizeSearch> {
    const parsed = tokenizeSearch(text);
    if (!parsed.ok) return parsed;
    setSearchTexts((current) => ({ ...current, [searchScope]: text }));
    resetPage();
    if (
      after === undefined &&
      JSON.stringify(parsed.value) === JSON.stringify(search)
    ) {
      void query.refetch();
    }
    return parsed;
  }

  function setRepositoryFilter(names: readonly string[]): void {
    setRepositoryFilters((current) => ({ ...current, [list]: names }));
    resetPage();
  }

  function clearRepositoryFilters(): void {
    setRepositoryFilters({ reviewQueue: [], authored: [] });
  }

  function moveCursor(direction: 'previous' | 'next'): void {
    const nextPosition = cursorPosition + (direction === 'next' ? 1 : -1);
    if (nextPosition >= 0 && nextPosition < queue.length) {
      setCursor(nextPosition);
    }
  }

  return {
    query,
    queue,
    cursorPosition,
    highlightedPullRequest: queue.at(cursorPosition),
    list,
    listName,
    searchScope,
    searchText,
    listSearch,
    repositoryFilter,
    pageNumber: pageStarts.length + 1,
    resetPage,
    refreshFromStart,
    changePage,
    toggleList,
    applySearch,
    setRepositoryFilter,
    clearRepositoryFilters,
    moveCursor,
  };
}
