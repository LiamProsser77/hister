<script lang="ts">
  import { onMount, tick, untrack, type Component } from 'svelte';
  import { buildPreviewUrl, PreviewState } from '#lib/preview.svelte.js';
  import { resolve } from '$app/paths';
  import { beforeNavigate } from '$app/navigation';
  import {
    WebSocketManager,
    KeyHandler,
    getSearchUrl,
    collectSearchPages,
    exportJSON,
    exportCSV,
    exportRSS,
    scrollTo,
    buildSearchQuery,
    parseSearchResults,
    formatRelativeTime,
    formatTimestamp,
    openURL,
    isIMEKeyboardEvent,
  } from '#lib/search.js';
  import { fetchConfig, apiFetch, getUserId } from '#lib/api.js';
  import { canDeleteDocumentByID, deleteDocumentByID } from '#lib/document-delete.js';
  import DeleteResultDialog from '#lib/components/DeleteResultDialog.svelte';
  import PreferenceStatus from '#lib/components/PreferenceStatus.svelte';
  import PreferenceGroup from '#lib/components/PreferenceGroup.svelte';
  import { getPreferences } from '#lib/preferences.svelte.js';
  import { createDebouncer } from '#lib/debounce.js';
  import { ResultLinks, ResultState } from '#lib/result-state.svelte.js';
  import {
    mergeSearchResults,
    removeSearchResultByID,
    removeSearchResults,
  } from '#lib/search-results.js';
  import { publicConfig, showHelp } from '#lib/stores.js';
  import { hotkeyDescriptions } from '#lib/hotkeys.js';
  import type {
    SearchResults,
    SearchResult,
    SearchQueryOptions,
    FacetsResult,
    WebSocketRequest,
  } from '#lib/search.js';
  import { RESULTS_PER_PAGE } from '#lib/search.js';
  import {
    customDatesFromQuery,
    removeTimeFilters,
    replaceTimeFilters,
    shiftISODate,
    timeFilters,
  } from '#lib/time-filters.js';
  import { emptySearchCapabilities, valuesForFacet } from '#lib/search-schema.js';
  import { queryFilters, removeQueryFilters, toggleQueryFilter } from '#lib/query-filters.js';
  import type { QueryFilter } from '#lib/query-filters.js';
  import type { SearchCapabilities, SearchFacetDefinition } from '#lib/search-schema.js';
  import {
    removeSortDirectives,
    replaceSortDirective,
    sortDirectiveFromQuery,
    sortValueFromQuery,
  } from '#lib/sort-directive.js';
  import {
    applyQuerySuggestion,
    buildQuerySuggestions,
    facetSuggestionContext,
  } from '#lib/query-suggestions.js';
  import type { QuerySuggestion } from '#lib/query-suggestions.js';
  import { animate } from 'animejs';
  import { Input } from '@nogon/components/ui/input';
  import { Button } from '@nogon/components/ui/button';
  import { Badge } from '@nogon/components/ui/badge';
  import { Separator } from '@nogon/components/ui/separator';
  import * as Dialog from '@nogon/components/ui/dialog';
  import * as Card from '@nogon/components/ui/card';
  import * as DropdownMenu from '@nogon/components/ui/dropdown-menu';
  import { Popover } from 'bits-ui';
  import * as Tooltip from '@nogon/components/ui/tooltip';
  import { ScrollArea } from '@nogon/components/ui/scroll-area';
  import {
    PreviewPanel,
    QuerySuggestions,
    SearchLoading,
    ResultActionsMenu,
    ResultFavicon,
  } from '#lib/components/index.js';
  import { Kbd } from '@nogon/components/ui/kbd';
  import { toast } from '@nogon/components/ui/sonner';
  import {
    Search,
    Star,
    Pin,
    PinOff,
    Globe,
    Eye,
    Trash2,
    Tag,
    Download,
    ExternalLink,
    History,
    FileText,
    Shield,
    Link2,
    Keyboard,
    HelpCircle,
    X,
    Calendar,
    Filter,
    Sparkles,
    Ellipsis,
    Check,
    ArrowUpDown,
    RefreshCw,
    WifiOff,
  } from '@lucide/svelte';
  import type { HistoryItem } from '#lib/types.js';

  interface Config {
    wsUrl: string;
    title: string;
    subtitle: string;
    searchUrl: string;
    hotkeys: Record<string, string>;
    authenticated: boolean;
    public: boolean;
    canWrite: boolean;
    historyEnabled: boolean;
    search: SearchCapabilities;
  }

  interface DisplayResult {
    id?: string;
    url: string;
    title: string;
    domain: string;
    score?: number;
    text?: string;
    favicon?: string;
    favicon_key?: string;
    added?: number;
    updated?: number;
    add_count?: number;
    label?: string;
    semanticScore?: number;
    finalScore?: number;
    sourceType?: 'keyword' | 'semantic' | 'both';
    isPinned: boolean;
    isHistoryResult: boolean;
  }

  let config: Config = $state({
    wsUrl: '',
    title: 'Nogon',
    subtitle: 'Your own search engine',
    searchUrl: '',
    hotkeys: {},
    authenticated: true,
    public: false,
    canWrite: true,
    historyEnabled: true,
    search: emptySearchCapabilities(),
  });

  const sortOptions = $derived(
    config.search.sort.options
      .filter((option) => option.visible)
      .map((option) => ({ value: option.default ? '' : option.value, label: option.label })),
  );
  const sortValues = $derived(new Set(config.search.sort.options.map((option) => option.value)));

  let wsManager: WebSocketManager | undefined;
  let keyHandler: KeyHandler | undefined;
  let inputEl: HTMLInputElement | null = $state(null);

  let query = $state('');
  let isComposing = $state(false);
  let compositionEndPending = $state(false);
  let compositionEndFrame: number | undefined;
  let compositionStartedOnHome = $state(false);
  let autocomplete = $state('');
  let queryCursor = $state(0);
  let querySuggestionOpen = $state(false);
  let querySuggestionIndex = $state(0);
  let querySuggestionKeyboardActive = $state(false);
  let querySuggestionFacets = $state<FacetsResult | null>(null);
  let querySuggestionFacetKey = $state('');
  let querySuggestionFacetsLoading = $state(false);
  let searchAliases = $state<Record<string, string>>({});
  let querySuggestionFacetRequest = 0;
  type ConnectionState = 'connecting' | 'connected' | 'disconnected';
  let connectionState = $state<ConnectionState>('connecting');
  let connected = $state(false);
  let unloading = false;
  let lastResults = $state<SearchResults | null>(null);
  let searchInProgress = $state(false);
  let completedSearchMessage = $state('');
  let latestSearchRequest = 0;
  let pendingPageRequest = 0;
  const hasMore = $derived(!!lastResults?.page_key);
  const exportFormats = ['JSON', 'CSV', 'RSS'] as const;
  let exportScope = $state<'loaded' | 'all'>('loaded');
  let exportRequest = $state<AbortController | null>(null);
  let exportError = $state('');
  let sentinelEl = $state<HTMLElement | undefined>();
  let highlightIdx = $state(0);
  const currentSort = $derived(sortValueFromQuery(query, config.search));
  const currentSortLabel = $derived(
    config.search.sort.options.find((option) =>
      currentSort ? option.value === currentSort : option.default,
    )?.label ?? 'Relevance',
  );
  let dateFrom = $state('');
  let dateTo = $state('');
  let showPopup = $state(false);
  let popupUrl = $state('');
  let popupHintTitle = $state('');
  const preferences = getPreferences();
  const resultLinks = new ResultLinks();
  const suggestionsPreference = $derived(preferences.read('showSuggestions'));
  const showSuggestions = $derived(preferences.status !== 'loading' && suggestionsPreference.value);

  const previewState = new PreviewState({
    panelPreference: 'openSearchPanel',
    onReturn: pushSearchHistory,
    replaceWithResults: replaceSearchHistory,
    beforeOpen: () => debouncedURLUpdate.flush(),
  });

  let resultsShown = $state(false);

  const semanticAvailable = $derived(preferences.read('useSemanticSearch').available);
  const useSemanticSearch = preferences.observeValue('useSemanticSearch');
  const similarityThreshold = preferences.observeValue('similarityThreshold');
  const semanticWeight = preferences.observeValue('semanticWeight');
  const semanticOn = $derived(semanticAvailable && useSemanticSearch() === true);
  const currentSearchMessage = $derived.by(() => {
    if (
      semanticAvailable &&
      (useSemanticSearch() === undefined || (semanticOn && similarityThreshold() === undefined))
    )
      return null;
    return JSON.stringify(buildSearchQuery(query, searchQueryOpts()));
  });
  const searchPending = $derived(
    !!query && (searchInProgress || currentSearchMessage !== completedSearchMessage),
  );
  const isSearchLoading = $derived(searchPending && connectionState !== 'disconnected');

  let deleteDialog: ReturnType<typeof DeleteResultDialog>;
  const canDeleteByID = $derived(canDeleteDocumentByID($publicConfig));

  let showDeleteAllConfirm = $state(false);
  let deleteError: string | null = $state(null);
  let deleteErrorTimer: any = null;

  let recentSearches: string[] = $state([]);
  let pinnedSearches = $state.raw<string[]>([]);
  const pinPrefix = $derived.by(() => {
    const config = $publicConfig;
    if (!config) return null;
    const owner = config.authenticated ? (config.userId ?? 'instance') : 'guest';
    return `nogon-pinned-search:${JSON.stringify([config.basePath || '/', owner])}:`;
  });
  const currentSearchPinned = $derived(pinnedSearches.includes(query.trim()));
  const recentUnpinnedSearches = $derived(
    [...new Set(recentSearches)]
      .filter((search) => !pinnedSearches.includes(search.trim()))
      .slice(0, 8),
  );
  let rulesCount = $state(0);
  let aliasesCount = $state(0);
  let historyCount = $state(0);
  let fileCount = $state(0);
  let statsLoaded = $state(false);
  let statsAvailable = $state(false);

  let displayHistoryCount = $state(0);
  let displayFileCount = $state(0);
  let displayRulesCount = $state(0);
  let displayAliasesCount = $state(0);

  let heroTitleEl: HTMLElement | undefined = $state();
  let searchBoxEl: HTMLElement | undefined = $state();
  let statsRowEl: HTMLElement | undefined = $state();
  let kbdEl: HTMLElement | null = $state(null);
  let underlineEl: HTMLElement | undefined = $state();

  const querySuggestionListId = 'query-suggestions';
  const queryFacetContext = $derived(facetSuggestionContext(query, queryCursor, config.search));
  const querySuggestionFacetData = $derived(
    queryFacetContext?.key === querySuggestionFacetKey ? querySuggestionFacets : null,
  );
  const querySuggestions = $derived(
    buildQuerySuggestions({
      query,
      cursor: queryCursor,
      aliases: searchAliases,
      recentSearches,
      capabilities: config.search,
      facets: querySuggestionFacetData,
      serverSuggestion: autocomplete,
    }),
  );
  const querySuggestionsVisible = $derived(
    showSuggestions &&
      query.trim().length > 0 &&
      querySuggestionOpen &&
      (querySuggestions.length > 0 || querySuggestionFacetsLoading),
  );
  const activeQuerySuggestionId = $derived(
    querySuggestionsVisible && querySuggestionKeyboardActive && querySuggestions.length > 0
      ? `${querySuggestionListId}-option-${querySuggestionIndex}`
      : undefined,
  );
  const connectionStatus = $derived.by(() => {
    if (connectionState === 'connected') {
      return { label: 'Online', description: 'Server connected', dotClass: 'bg-nogon-lime' };
    }
    if (connectionState === 'connecting') {
      return {
        label: 'Connecting',
        description: 'Connecting to server',
        dotClass: 'bg-nogon-amber',
      };
    }
    return { label: 'Offline', description: 'Server disconnected', dotClass: 'bg-nogon-rose' };
  });

  let animationHandles: any[] = [];

  type TipPart =
    | { type: 'text'; value: string }
    | { type: 'kbd'; value: string }
    | { type: 'code'; value: string }
    | { type: 'link'; value: string; href: string }
    | { type: 'hotkey'; action: string };

  const tips: TipPart[][] = [
    [
      { type: 'text', value: 'Press' },
      { type: 'hotkey', action: 'focus_search_input' },
      { type: 'text', value: 'to focus search anywhere' },
    ],
    [
      { type: 'text', value: 'Use' },
      { type: 'code', value: '"quotes"' },
      { type: 'text', value: 'to search for an exact phrase' },
    ],
    [
      { type: 'text', value: 'Prefix a term with' },
      { type: 'code', value: '-' },
      { type: 'text', value: 'to exclude it from results' },
    ],
    [
      { type: 'text', value: 'Use' },
      { type: 'code', value: 'domain:example.com' },
      { type: 'text', value: 'to search within a specific domain' },
    ],
    [
      { type: 'text', value: 'Use' },
      { type: 'code', value: 'title:keyword' },
      { type: 'text', value: 'to search only in page titles' },
    ],
    [
      { type: 'text', value: 'Use' },
      { type: 'code', value: 'url:*pattern*' },
      { type: 'text', value: 'to match URL patterns with wildcards' },
    ],
    [
      { type: 'text', value: 'Use' },
      { type: 'code', value: '(a|b|c)' },
      { type: 'text', value: 'to match any of the listed terms' },
    ],
    [
      { type: 'text', value: 'Use' },
      { type: 'code', value: 'type:web' },
      { type: 'text', value: 'or' },
      { type: 'code', value: 'type:file' },
      { type: 'text', value: 'to filter by document type' },
    ],
    [
      { type: 'text', value: 'Use' },
      { type: 'code', value: 'language:en' },
      { type: 'text', value: 'to filter results by language' },
    ],
    [
      { type: 'text', value: 'Press' },
      { type: 'hotkey', action: 'open_result' },
      { type: 'text', value: 'to open the first result directly' },
    ],
    [
      { type: 'text', value: 'Press' },
      { type: 'hotkey', action: 'select_next_result' },
      { type: 'text', value: '/' },
      { type: 'hotkey', action: 'select_previous_result' },
      { type: 'text', value: 'to navigate between results' },
    ],
    [
      { type: 'text', value: 'Press' },
      { type: 'hotkey', action: 'open_result_in_new_tab' },
      { type: 'text', value: 'to open a result in a new tab' },
    ],
    [
      { type: 'text', value: 'Press' },
      { type: 'hotkey', action: 'open_query_in_search_engine' },
      { type: 'text', value: 'to open the query in your configured search engine' },
    ],
    [
      { type: 'text', value: 'Define aliases in the' },
      { type: 'link', value: 'Rules page', href: resolve('/rules') },
      { type: 'text', value: 'to shorten common queries' },
    ],
    [
      { type: 'text', value: 'Use' },
      { type: 'code', value: 'word*' },
      { type: 'text', value: 'for wildcard searches' },
    ],
  ];

  function visibleTips(): TipPart[][] {
    if (config.canWrite) return tips;
    return tips.filter(
      (tip) => !tip.some((part) => part.type === 'link' && part.href.endsWith('/rules')),
    );
  }

  let currentTip = $state(tips[Math.floor(Math.random() * tips.length)]);

  const hotkeyByAction = $derived(
    Object.fromEntries(Object.entries(config.hotkeys).map(([key, action]) => [action, key])),
  );

  const chipColors = [
    { border: 'border-nogon-indigo', bg: 'bg-nogon-indigo/10', text: 'text-nogon-indigo' },
    { border: 'border-nogon-teal', bg: 'bg-nogon-teal/10', text: 'text-nogon-teal' },
    { border: 'border-nogon-coral', bg: 'bg-nogon-coral/10', text: 'text-nogon-coral' },
    { border: 'border-nogon-amber', bg: 'bg-nogon-amber/10', text: 'text-nogon-amber' },
  ];

  const hotkeyActions: Record<
    string,
    (e?: KeyboardEvent, isInputFocus?: boolean) => void | boolean
  > = {
    open_result: openSelectedResult,
    open_result_in_new_tab: (e?: KeyboardEvent, i?: boolean) => openSelectedResult(e, i, true),
    select_next_result: selectNextResult,
    select_previous_result: selectPreviousResult,
    open_query_in_search_engine: openQueryInSearchEngine,
    focus_search_input: focusSearchInput,
    view_result_popup: viewResultPopup,
    autocomplete: autocompleteQuery,
    show_hotkeys: showHotkeys,
    delete_result: deleteSelectedResult,
  };

  const isSearching = $derived(
    (query.length > 0 && (!isComposing || !compositionStartedOnHome)) || resultsShown,
  );

  let tipWasSearching = false;
  $effect(() => {
    if (tipWasSearching && !isSearching) {
      const choices = visibleTips();
      currentTip = choices[Math.floor(Math.random() * choices.length)];
    }
    tipWasSearching = isSearching;
  });

  function getDisplayResults(results: SearchResults | null): DisplayResult[] {
    const merged = mergeSearchResults(results?.documents ?? [], results?.semantic_hits, {
      semanticEnabled: semanticOn,
      weight: semanticWeight() ?? 0,
      sort: currentSort,
      userId: getUserId(),
    });
    return [
      ...(results?.history ?? []).map((r) => ({
        ...r,
        isPinned: r.pinned ?? false,
        isHistoryResult: true,
      })),
      ...merged.map((r) => ({ ...r, isPinned: false, isHistoryResult: false })),
    ];
  }

  const displayResults = $derived(getDisplayResults(lastResults));
  const totalResults = $derived(displayResults.length);
  // Pinned and semantic results can overlap keyword matches on later pages.
  const exportTotal = $derived(
    lastResults?.history?.length || lastResults?.semantic_hits?.length
      ? undefined
      : lastResults?.total,
  );
  const hasMoreToExport = $derived(
    hasMore && (exportTotal === undefined || totalResults < exportTotal),
  );
  const resultCount = $derived(Math.max(lastResults?.total ?? 0, totalResults));
  const hasResults = $derived(!searchPending && totalResults > 0);
  const showPreviewPanel = $derived(
    hasResults &&
      previewState.available &&
      (previewState.fullscreen || (previewState.panelOpen && previewState.isDesktop)),
  );
  const panelResult = $derived(
    displayResults.find(
      (result) =>
        result.url === previewState.url &&
        (!previewState.documentId || result.id === previewState.documentId),
    ),
  );
  const panelSearchScore = $derived(
    semanticOn && !panelResult?.isPinned ? panelResult?.finalScore : undefined,
  );

  // Faceted navigation — lazy fetch on dropdown open
  const termFacetDefinitions = $derived(
    config.search.facets.filter((facet) => facet.kind !== 'date_ranges'),
  );
  const dateFacetDefinition = $derived(
    config.search.facets.find((facet) => facet.kind === 'date_ranges'),
  );
  const dateFacetValues = $derived(
    dateFacetDefinition ? valuesForFacet(config.search, dateFacetDefinition) : [],
  );
  const facetIcons: Record<string, typeof Globe> = {
    calendar: Calendar,
    eye: Eye,
    globe: Globe,
    tag: Tag,
  };
  // facetsCache maps a canonical query key to the fetched FacetsResult.
  let facetsCache = $state(new Map<string, FacetsResult>());
  let facetsLoading = $state(false);
  let filtersDropdownOpen = $state(false);
  let actionsOpen = $state(false);
  let sortDropdownOpen = $state(false);
  // Maps facet name (e.g. "domains", "languages") to the requested top-N size.
  let facetSizes = $state(new Map<string, number>());

  function facetSize(name: string): number {
    return (
      facetSizes.get(name) ??
      config.search.facets.find((definition) => definition.name === name)?.defaultSize ??
      0
    );
  }

  function facetsCacheKey(): string {
    const sizes = [...facetSizes.entries()].sort(([a], [b]) => a.localeCompare(b));
    return `${query}|${JSON.stringify(sizes)}`;
  }

  const currentFacets = $derived(facetsCache.get(facetsCacheKey()));

  async function fetchFacets() {
    if (!query || facetsLoading) return;
    const key = facetsCacheKey();
    if (facetsCache.has(key)) return;
    facetsLoading = true;
    try {
      const params = new URLSearchParams({ q: query });
      for (const [name, size] of facetSizes) {
        const defaultSize =
          config.search.facets.find((definition) => definition.name === name)?.defaultSize ?? 0;
        if (size !== defaultSize) params.set(`size_${name}`, String(size));
      }
      const res = await fetch(`api/facets?${params}`);
      if (res.ok) {
        const data: FacetsResult = await res.json();
        facetsCache = new Map(facetsCache).set(key, data);
      }
    } finally {
      facetsLoading = false;
    }
  }

  function loadMoreFacet(name: string) {
    const increment =
      config.search.facets.find((definition) => definition.name === name)?.defaultSize ?? 0;
    if (increment === 0) return;
    facetSizes = new Map(facetSizes).set(name, facetSize(name) + increment);
    fetchFacets();
  }

  $effect(() => {
    if (filtersDropdownOpen) fetchFacets();
  });

  // Invalidate cache and reset sizes when the canonical query changes.
  $effect(() => {
    const _q = query;
    facetsCache = new Map();
    facetSizes = new Map();
  });

  const filterFields = $derived([
    ...new Set([
      ...config.search.facets.map((facet) => facet.queryField),
      ...config.search.fields.filter((field) => field.kind === 'time').map((field) => field.name),
    ]),
  ]);
  const activeQueryFilters = $derived(queryFilters(query, filterFields, config.search));
  const activeFilterChips = $derived(
    activeQueryFilters.map((filter) => {
      const facet = config.search.facets.find((facet) => facet.queryField === filter.field);
      const field = config.search.fields.find((field) => field.name === filter.field);
      const values = facet
        ? valuesForFacet(config.search, facet)
        : (config.search.valueSets[field?.valueSet ?? ''] ?? []);
      const valueLabel =
        values.find((value) => value.value === filter.value)?.label ??
        currentFacets?.terms?.[facet?.name ?? '']?.terms?.find((term) => term.term === filter.value)
          ?.label ??
        filter.value;
      return {
        filter,
        label: `${field?.label ?? facet?.label ?? filter.field}: ${filter.negated ? 'Not ' : ''}${valueLabel}`,
      };
    }),
  );
  const activeFacetFilters = $derived(
    new Map(
      termFacetDefinitions.map((facet) => [
        facet.name,
        new Set(
          activeQueryFilters
            .filter((filter) => filter.field === facet.queryField && !filter.negated)
            .map((filter) => filter.value),
        ),
      ]),
    ),
  );
  const activeTimeFilters = $derived(
    timeFilters(query, dateFacetDefinition?.queryField ?? '', config.search),
  );
  const activeDateBucket = $derived(
    activeTimeFilters.length === 1
      ? (dateFacetValues.find(
          (value) =>
            value.value ===
            `${activeTimeFilters[0].comparison}${activeTimeFilters[0].value.toLowerCase()}`,
        )?.facetBucket ?? null)
      : null,
  );
  const activeFilterCount = $derived(activeQueryFilters.length);

  function removeFilters(filters: QueryFilter[]) {
    query = removeQueryFilters(query, filters, config.search) || '*';
    querySuggestionOpen = false;
  }

  function clearFilters() {
    removeFilters(activeQueryFilters);
  }

  function facetTerms(facet: SearchFacetDefinition) {
    const terms = new Map(
      (currentFacets?.terms?.[facet.name]?.terms ?? []).map((term) => [term.term, term]),
    );
    for (const value of activeFiltersForFacet(facet.name)) {
      if (!terms.has(value)) {
        terms.set(value, {
          term: value,
          count: 0,
          label: valuesForFacet(config.search, facet).find((option) => option.value === value)
            ?.label,
        });
      }
    }
    return [...terms.values()];
  }

  function showFacetCategory(facet: SearchFacetDefinition) {
    return (
      (currentFacets?.terms?.[facet.name]?.terms?.length ?? 0) > 1 ||
      (activeFacetFilters.get(facet.name)?.size ?? 0) > 0
    );
  }
  function activeFiltersForFacet(name: string): Set<string> {
    return activeFacetFilters.get(name) ?? new Set<string>();
  }
  const visibleTermFacets = $derived(termFacetDefinitions.filter(showFacetCategory));
  const showFiltersButton = $derived(config.search.facets.length > 0 || activeFilterCount > 0);

  function toggleQueryToken(prefix: string, value: string) {
    query = toggleQueryFilter(query, prefix, value, config.search);
    querySuggestionOpen = false;
  }

  function toggleDateBucket(name: string) {
    const field = dateFacetDefinition?.queryField ?? '';
    if (activeDateBucket === name) {
      query = removeTimeFilters(query, field, config.search);
    } else {
      const filter = dateFacetValues.find((value) => value.facetBucket === name)?.value;
      if (filter) query = replaceTimeFilters(query, field, [filter], config.search);
    }
  }

  function updateCustomDateFilter(field: 'from' | 'to', value: string) {
    const from = field === 'from' ? value : dateFrom;
    const to = field === 'to' ? value : dateTo;
    dateFrom = from;
    dateTo = to;
    const filters: string[] = [];
    if (shiftISODate(from, 0)) filters.push(`>=${from}`);
    const exclusiveTo = shiftISODate(to, 1);
    if (exclusiveTo) filters.push(`<${exclusiveTo}`);
    query = replaceTimeFilters(
      query,
      dateFacetDefinition?.queryField ?? '',
      filters,
      config.search,
    );
  }

  $effect(() => {
    const dates = customDatesFromQuery(query, dateFacetDefinition?.queryField ?? '', config.search);
    untrack(() => {
      dateFrom = dates.from;
      dateTo = dates.to;
    });
  });

  function connect() {
    connectionState = 'connecting';
    wsManager = new WebSocketManager(config.wsUrl, {
      onOpen: () => {
        connected = true;
        connectionState = 'connected';
      },
      onMessage: renderResults,
      onClose: () => {
        if (unloading) return;
        connected = false;
        connectionState = 'disconnected';
      },
      onError: () => {
        if (unloading) return;
        connected = false;
        connectionState = 'disconnected';
      },
    });
    wsManager.connect();
  }

  beforeNavigate(({ willUnload, complete, shallow }) => {
    if (shallow) return;
    debouncedURLUpdate.cancel();
    if (!willUnload) return;
    unloading = true;
    complete.catch(() => {
      unloading = false;
    });
  });

  function retryConnection() {
    connected = false;
    connectionState = 'connecting';
    wsManager?.reconnect();
  }

  function searchQueryOpts(pageKey = ''): SearchQueryOptions {
    return {
      semantic: { enabled: semanticOn, threshold: semanticOn ? (similarityThreshold() ?? 0) : 0 },
      pageKey,
      limit: RESULTS_PER_PAGE,
    };
  }

  function sendQuery() {
    if (currentSearchMessage === null) return;
    searchInProgress = true;
    pendingPageRequest = 0;
    latestSearchRequest = wsManager?.send(currentSearchMessage) ?? 0;
  }

  function loadMoreResults() {
    const pageKey = lastResults?.page_key;
    if (searchPending || !pageKey || pendingPageRequest) return;
    pendingPageRequest =
      wsManager?.sendImmediate(JSON.stringify(buildSearchQuery(query, searchQueryOpts(pageKey)))) ??
      0;
  }

  async function exportResults(format: (typeof exportFormats)[number]) {
    if (!lastResults || searchPending || exportRequest) return;
    const text = query;
    const controller = new AbortController();
    exportRequest = controller;
    exportError = '';
    try {
      const results =
        exportScope === 'all' && hasMoreToExport
          ? await collectSearchPages(
              lastResults,
              new URL(config.wsUrl).pathname,
              buildSearchQuery(text, searchQueryOpts()),
              controller.signal,
            )
          : lastResults;
      if (controller.signal.aborted) return;
      if (format === 'JSON') {
        exportJSON(results);
        return;
      }
      const rows = results === lastResults ? displayResults : getDisplayResults(results);
      if (format === 'CSV') exportCSV(rows);
      else exportRSS(rows, text);
    } catch {
      if (!controller.signal.aborted) exportError = 'Could not export the results. Try again.';
    } finally {
      exportRequest = null;
    }
  }

  $effect(() => {
    currentSearchMessage;
    exportScope = 'loaded';
    exportError = '';
    return () => exportRequest?.abort();
  });

  let lastPushedEmpty = true;
  const debouncedURLUpdate = createDebouncer(updateURL, 1000);

  // --- URL builders ---

  function queryFromSearchParams(params: URLSearchParams): string {
    let value = params.get('q') || '';
    const legacySort = params.get('sort');
    if (
      legacySort &&
      sortValues.has(legacySort) &&
      sortDirectiveFromQuery(value, config.search) === null
    ) {
      value = replaceSortDirective(value, legacySort, config.search);
    }
    return value;
  }

  function buildSearchUrl(): string {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    const search = params.toString();
    return `${resolve('/')}${search ? `?${search}` : ''}${window.location.hash}`;
  }

  // --- History state helpers ---

  function pushSearchHistory() {
    const url = buildSearchUrl();
    history.pushState({ type: 'search', query }, '', url);
    lastPushedEmpty = !query;
  }

  function replaceSearchHistory() {
    const url = buildSearchUrl();
    history.replaceState({ type: 'search', query }, '', url);
    lastPushedEmpty = !query;
  }

  function updateURL() {
    if (previewState.skipUrl) return;
    if (previewState.fullscreen) return;
    const isEmpty = !query;
    if (isEmpty !== lastPushedEmpty) {
      pushSearchHistory();
    } else {
      replaceSearchHistory();
    }
  }

  function handlePopState(event: PopStateEvent) {
    debouncedURLUpdate.cancel();
    if (previewState.restore(event)) return;
    previewState.withSkipUrl(() => {
      const params = new URLSearchParams(window.location.search);
      query = queryFromSearchParams(params);
      lastPushedEmpty = !query;
      if (query && connected) sendQuery();
      if (!query) {
        autocomplete = '';
        lastResults = null;
      }
    });
  }

  function renderResults(event: MessageEvent, request: WebSocketRequest) {
    if (!query) return;
    if (request.id === pendingPageRequest && !searchPending && lastResults) {
      const page = parseSearchResults(event.data);
      lastResults = {
        ...lastResults,
        ...page,
        documents: [...(lastResults.documents ?? []), ...(page.documents ?? [])],
        page_key: page.page_key,
      };
      pendingPageRequest = 0;
      return;
    }
    if (request.id !== latestSearchRequest || request.message !== currentSearchMessage) return;
    const res = parseSearchResults(event.data);
    lastResults = { ...res, documents: res.documents ?? [] };
    searchInProgress = false;
    completedSearchMessage = request.message;
    autocomplete = res.query_suggestion || '';
    highlightIdx = 0;
    if (!isComposing) resultsShown = true;
  }

  function recordResultOpen(url: string, title: string) {
    debouncedURLUpdate.flush();
    if (!config.historyEnabled) return;
    const payload = JSON.stringify({
      url,
      title,
      query,
      delete: false,
    });
    try {
      navigator.sendBeacon('api/history', new Blob([payload], { type: 'application/json' }));
    } catch {
      // History is best effort and must not prevent opening a result.
    }
  }

  function setSort(sortId: string) {
    if (currentSort === sortId) return;
    query = replaceSortDirective(query, sortId, config.search);
  }

  function setDeleteError(msg: string) {
    deleteError = msg;
    if (deleteErrorTimer) clearTimeout(deleteErrorTimer);
    deleteErrorTimer = setTimeout(() => {
      deleteError = null;
    }, 6000);
  }

  async function deleteResult(id: string) {
    try {
      await deleteDocumentByID(id);
      if (lastResults) applyResultRemoval(removeSearchResultByID(lastResults, id));
    } catch (error) {
      setDeleteError((error as Error).message);
    }
  }

  function deleteSelectedResult(e?: KeyboardEvent) {
    if (e) e.preventDefault();
    if (hasResults && !previewState.fullscreen) requestDelete(displayResults[highlightIdx]);
  }

  function requestDelete(result: DisplayResult | undefined) {
    if (result && !result.isPinned) deleteDialog.request(result);
  }

  async function deleteAllResults() {
    if (!config.canWrite) return;
    const searchText = removeSortDirectives(query, config.search) || '*';
    const q = searchText + (getUserId() !== undefined ? ' user_id:' + getUserId() : '');
    const res = await apiFetch('/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q }),
    });
    if (!res.ok) {
      const text = await res.text();
      setDeleteError(text || 'Delete all failed.');
      return;
    }
    const data = await res.json();
    if (!data.deleted) {
      setDeleteError(
        'No matching documents found in index. Run "nogon reindex" if results appear stale.',
      );
      return;
    }
    // Refresh because semantic and history matches may fall outside the deleted query.
    if (connected) sendQuery();
    else removeMatchingResults(() => true);
  }

  function confirmDeleteAll() {
    showDeleteAllConfirm = false;
    deleteAllResults();
  }

  function cancelDeleteAll() {
    showDeleteAllConfirm = false;
    actionsOpen = true;
  }

  const resultStates = new Map<string, ResultState>();

  function getResultState(result: DisplayResult): ResultState {
    // A global document's ID can equal the URL of a history entry.
    const source = result.isHistoryResult ? 'history' : 'document';
    const key = `${source}:${result.id || result.url}`;
    let state = resultStates.get(key);
    if (!state) {
      state = new ResultState(result.label);
      resultStates.set(key, state);
    }
    return state;
  }

  let appliedSnippetDefault = $state(false);
  $effect(() => {
    // Keep excerpts in place while a returning tab verifies the current account.
    if (preferences.status === 'loading') return;
    const expanded = preferences.read('expandSnippets').value;
    if (expanded === appliedSnippetDefault) return;
    appliedSnippetDefault = expanded;
    for (const state of resultStates.values()) state.snippetExpanded = undefined;
  });

  $effect(() => {
    querySuggestionOpen = showSuggestions;
    querySuggestionIndex = 0;
    querySuggestionKeyboardActive = false;
  });

  function measureSnippet(node: HTMLElement, result: { state: ResultState; text: string }) {
    let active = true;
    let frame = 0;
    function measure() {
      if (!active) return;
      const lineHeight = parseFloat(getComputedStyle(node).lineHeight);
      result.state.snippetOverflows = node.scrollHeight > lineHeight * 3 + 1;
    }
    function scheduleMeasure() {
      if (!active) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    }
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(node);
    document.fonts.ready.then(scheduleMeasure);
    return {
      update(next: typeof result) {
        result = next;
        tick().then(scheduleMeasure);
      },
      destroy() {
        active = false;
        cancelAnimationFrame(frame);
        observer.disconnect();
      },
    };
  }

  function removeMatchingResults(matches: (doc: SearchResult) => boolean) {
    if (lastResults) applyResultRemoval(removeSearchResults(lastResults, matches));
  }

  function applyResultRemoval(remaining: SearchResults) {
    lastResults = remaining;
    highlightIdx = Math.min(highlightIdx, Math.max(0, totalResults - 1));
    facetsCache = new Map();
    // Discard a page fetched before deletion so it cannot restore stale results.
    pendingPageRequest = 0;
    if (lastResults.total === 0 && totalResults === 0) {
      lastResults.page_key = undefined;
    }
  }

  function removeResult(url: string) {
    removeMatchingResults((doc) => doc.url === url);
  }

  function removeResultsByDomain(domain: string) {
    removeMatchingResults((doc) => doc.domain === domain);
  }

  // Convert file document URLs to browser viewable Nogon URLs.
  function fileResultUrl(url: string, documentID?: string, title = ''): string {
    if (url.startsWith('file://') || url.startsWith('remote-file://'))
      return buildPreviewUrl(url, title, undefined, documentID);
    return url;
  }

  function displayResultPath(url: string, domain: string): string {
    const withoutProtocol = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    const withoutDomain =
      domain && withoutProtocol.startsWith(domain)
        ? withoutProtocol.slice(domain.length)
        : withoutProtocol;
    return withoutDomain || '/';
  }

  function openReadable(e: Event, url: string, title: string, documentId = '') {
    e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    previewState.open(url, title, documentId);
  }

  function selectNthResult(n: number) {
    if (!hasResults) return;
    highlightIdx = (highlightIdx + n + totalResults) % totalResults;
    const results = document.querySelectorAll('[data-result]');
    if (results[highlightIdx]) scrollTo(results[highlightIdx]);
  }

  function selectNextResult(e?: KeyboardEvent) {
    if (e) e.preventDefault();
    selectNthResult(1);
  }
  function selectPreviousResult(e?: KeyboardEvent) {
    if (e) e.preventDefault();
    selectNthResult(-1);
  }

  function openSelectedResult(e?: KeyboardEvent, isInputFocus?: boolean, newWindow = false) {
    if (e) e.preventDefault();
    if (query.startsWith('!!')) {
      debouncedURLUpdate.flush();
      openURL(getSearchUrl(config.searchUrl, query.substring(2)), newWindow);
      return;
    }
    if (searchPending) return;
    const res = document.querySelectorAll<HTMLAnchorElement>('[data-result] [data-result-link]')[
      highlightIdx
    ];
    if (res) {
      resultLinks.open(res.href, newWindow, () =>
        recordResultOpen(res.dataset.resultLink || res.href, res.innerText),
      );
    }
  }

  function viewResultPopup(e?: KeyboardEvent) {
    if (e) e.preventDefault();
    if (searchPending) return;
    previewState.toggle(openHighlightedReadable);
  }

  function openHighlightedReadable() {
    const el = document.querySelectorAll<HTMLElement>('[data-result] [data-readable]')[
      highlightIdx
    ];
    if (!el) return;
    const link = el
      .closest('[data-result]')!
      .querySelector<HTMLAnchorElement>('[data-result-link]')!;
    previewState.open(
      link.getAttribute('data-result-link')!,
      link.innerText,
      el.getAttribute('data-document-id') || '',
    );
  }

  function autocompleteQuery(e?: KeyboardEvent, isInputFocus?: boolean) {
    if (!showSuggestions) return true;
    if (e) e.preventDefault();
    if (isInputFocus && autocomplete && query !== autocomplete) {
      query = autocomplete;
      sendQuery();
    } else {
      return true;
    }
  }

  function handleQueryInput(event: Event) {
    const target = event.currentTarget as HTMLInputElement;
    query = target.value;
    queryCursor = target.selectionStart ?? target.value.length;
    if (compositionEndPending && !(event as InputEvent).isComposing) {
      if (compositionEndFrame !== undefined) cancelAnimationFrame(compositionEndFrame);
      isComposing = false;
      compositionEndPending = false;
      compositionEndFrame = undefined;
    }
    querySuggestionIndex = 0;
    querySuggestionKeyboardActive = false;
    querySuggestionOpen = true;
  }

  function handleCompositionStart() {
    if (compositionEndFrame !== undefined) cancelAnimationFrame(compositionEndFrame);
    compositionEndFrame = undefined;

    compositionStartedOnHome = !isSearching;
    isComposing = true;
    compositionEndPending = false;
  }

  function handleCompositionEnd(event: CompositionEvent) {
    compositionEndPending = true;
    const input = event.currentTarget as HTMLInputElement;
    compositionEndFrame = requestAnimationFrame(() => {
      compositionEndFrame = undefined;
      if (!compositionEndPending) return;
      query = input.value;
      queryCursor = input.selectionStart ?? input.value.length;
      isComposing = false;
      compositionEndPending = false;
    });
  }

  function handleQuerySelection(event: Event) {
    const target = event.currentTarget as HTMLInputElement;
    queryCursor = target.selectionStart ?? target.value.length;
    querySuggestionIndex = 0;
    querySuggestionKeyboardActive = false;
    querySuggestionOpen = true;
  }

  function handleQueryFocus(event: FocusEvent) {
    handleQuerySelection(event);
  }

  function selectQuerySuggestion(suggestion: QuerySuggestion) {
    const applied = applyQuerySuggestion(query, queryCursor, suggestion);
    query = applied.query;
    queryCursor = applied.cursor;
    querySuggestionIndex = 0;
    querySuggestionKeyboardActive = false;
    querySuggestionOpen = suggestion.keepOpen ?? false;
    tick().then(() => {
      inputEl?.focus();
      inputEl?.setSelectionRange(applied.cursor, applied.cursor);
      if (suggestion.keepOpen) querySuggestionOpen = true;
    });
  }

  function setActiveQuerySuggestion(index: number) {
    querySuggestionIndex = index;
    querySuggestionKeyboardActive = true;
  }

  function handleQueryInputKeydown(event: KeyboardEvent) {
    if (isIMEKeyboardEvent(event)) return;
    if (!querySuggestionsVisible || querySuggestions.length === 0) return;

    if (event.key === 'Tab' && event.shiftKey) {
      event.stopPropagation();
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      if (!querySuggestionKeyboardActive) {
        querySuggestionIndex = event.key === 'ArrowDown' ? 0 : querySuggestions.length - 1;
      } else {
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        querySuggestionIndex =
          (querySuggestionIndex + direction + querySuggestions.length) % querySuggestions.length;
      }
      querySuggestionKeyboardActive = true;
      return;
    }

    if (event.key === 'Tab' || (event.key === 'Enter' && querySuggestionKeyboardActive)) {
      event.preventDefault();
      event.stopPropagation();
      selectQuerySuggestion(querySuggestions[querySuggestionIndex] ?? querySuggestions[0]);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      querySuggestionOpen = false;
      querySuggestionKeyboardActive = false;
    }
  }

  function openQueryInSearchEngine(e?: KeyboardEvent) {
    if (e) e.preventDefault();
    debouncedURLUpdate.flush();
    openURL(getSearchUrl(config.searchUrl, query));
  }
  function focusSearchInput(e?: KeyboardEvent, isInputFocus?: boolean) {
    if (!isInputFocus) {
      if (e) e.preventDefault();
      inputEl?.focus();
    }
  }

  function closePopup(): boolean {
    if (previewState.fullscreen) {
      previewState.close();
      return true;
    }
    if (showPopup) {
      showPopup = false;
      return true;
    }
    return false;
  }

  function showHotkeys(e?: KeyboardEvent, isInputFocus?: boolean) {
    if ($showHelp) {
      $showHelp = false;
      return;
    }
    if (!isInputFocus) {
      $showHelp = true;
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (actionsOpen || e.defaultPrevented || isIMEKeyboardEvent(e)) return;
    if (
      !isSearching &&
      (e.key === 'Tab' ||
        ((e.key === 'Enter' || e.key === ' ') && e.target instanceof HTMLButtonElement))
    )
      return;
    if (deleteDialog?.handleKeydown(e)) return;
    const isInputFocus =
      document.activeElement instanceof HTMLInputElement ||
      document.activeElement instanceof HTMLTextAreaElement;
    keyHandler?.handle(e, isInputFocus);
    if (e.key === 'Escape') {
      if ($showHelp) {
        $showHelp = false;
        e.preventDefault();
        return;
      }
      if (closePopup()) {
        e.preventDefault();
        return;
      }
      if (isSearching) {
        query = '';
        resultsShown = false;
        return;
      }
    }
  }

  function clickChip(q: string) {
    query = q;
    inputEl?.focus();
  }

  function loadPinnedSearches() {
    const prefix = pinPrefix;
    const searches: string[] = [];
    if (prefix) {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(prefix)) searches.push(key.slice(prefix.length));
      }
    }
    pinnedSearches = searches.sort((a, b) => a.localeCompare(b));
  }

  $effect(loadPinnedSearches);

  function syncPinnedSearches(event: StorageEvent) {
    if (
      event.storageArea === localStorage &&
      pinPrefix &&
      (event.key === null || event.key.startsWith(pinPrefix))
    ) {
      loadPinnedSearches();
    }
  }

  function setSearchPinned(text: string, pinned: boolean) {
    const search = text.trim();
    if (!pinPrefix || !search) return;
    // Each query has its own key so concurrent edits in other tabs cannot drop a pin.
    const key = pinPrefix + search;
    try {
      if (pinned) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch {
      toast.error('Could not update pinned searches in this browser.');
      return;
    }
    loadPinnedSearches();
    if (pinned && !(localStorage instanceof Storage)) {
      toast.info('Search pinned for this tab only.');
    } else if (isSearching) {
      toast.success(pinned ? 'Search pinned to your home page.' : 'Search unpinned.');
    }
  }

  async function loadQueryAliases() {
    if (!config.canWrite) return;
    try {
      const res = await apiFetch('/rules', {
        headers: { Accept: 'application/json' },
        redirectOnForbidden: false,
      });
      if (!res.ok) return;
      const data = await res.json();
      searchAliases = data.aliases ?? {};
    } catch {}
  }

  async function loadHomeStats() {
    statsAvailable = false;
    try {
      const statsRes = await apiFetch('/stats', { headers: { Accept: 'application/json' } });

      if (statsRes.ok) {
        const stats = await statsRes.json();
        rulesCount = stats.rule_count ?? 0;
        aliasesCount = stats.alias_count ?? 0;
        historyCount = stats.doc_count ?? 0;
        fileCount = stats.file_count ?? 0;
        statsAvailable = true;
        recentSearches = (stats.recent_searches ?? []).map((s: { query: string }) => s.query);
      }
    } catch (e) {
      console.log('Failed to retrieve stats', e);
    }
    statsLoaded = true;
  }

  function addAnimation(target: HTMLElement | null | undefined, options: any) {
    if (!target) {
      return;
    }
    animationHandles.push(animate(target, options));
  }

  function startHeroAnimations() {
    cleanupAnimations();

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      underlineEl?.style.setProperty('transform', 'scaleX(1)');
      return;
    }

    addAnimation(heroTitleEl, {
      backgroundPosition: ['0% 50%', '100% 50%'],
      ease: 'inOutSine',
      duration: 6000,
      loop: true,
      alternate: true,
    });

    addAnimation(kbdEl, {
      translateY: [0, 3, 0],
      duration: 400,
      ease: 'inOutSine',
      loop: true,
      loopDelay: 10000,
    });

    addAnimation(underlineEl, {
      scaleX: [0, 1],
      duration: 800,
      ease: 'outCubic',
      delay: 300,
    });

    addAnimation(searchBoxEl, {
      translateY: [8, 0],
      opacity: [0, 1],
      duration: 420,
      ease: 'outCubic',
    });
  }

  function animateCounters() {
    const counterObj = {
      h: displayHistoryCount,
      f: displayFileCount,
      r: displayRulesCount,
      a: displayAliasesCount,
    };
    animationHandles.push(
      animate(counterObj, {
        h: historyCount,
        f: fileCount,
        r: rulesCount,
        a: aliasesCount,
        duration: 800,
        ease: 'outCubic',
        onRender: () => {
          displayHistoryCount = Math.round(counterObj.h);
          displayFileCount = Math.round(counterObj.f);
          displayRulesCount = Math.round(counterObj.r);
          displayAliasesCount = Math.round(counterObj.a);
        },
      }),
    );
  }

  function cleanupAnimations() {
    for (const h of animationHandles) {
      try {
        h.revert();
      } catch {}
    }
    animationHandles = [];
  }

  $effect(() => {
    if (!isSearching) {
      tick().then(() => startHeroAnimations());
    }
    return () => cleanupAnimations();
  });

  $effect(() => {
    if (statsLoaded && statsAvailable && !isSearching) {
      tick().then(() => animateCounters());
    }
  });

  $effect(() => {
    isSearching;
    (async () => {
      await tick();
      inputEl?.focus();
    })();
  });
  $effect(() => {
    const count = querySuggestions.length;
    if (count === 0) {
      querySuggestionIndex = 0;
      querySuggestionKeyboardActive = false;
    } else if (querySuggestionIndex >= count) {
      querySuggestionIndex = count - 1;
    }
  });
  $effect(() => {
    const context = queryFacetContext;
    const isOpen = querySuggestionOpen;
    const request = ++querySuggestionFacetRequest;
    if (!showSuggestions || !context || !isOpen) {
      querySuggestionFacetsLoading = false;
      return;
    }

    querySuggestionFacetsLoading = true;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: context.baseQuery });
        params.set(`size_${context.facetName}`, '20');
        const res = await apiFetch(`/facets?${params}`, { signal: controller.signal });
        if (!res.ok || request !== querySuggestionFacetRequest) return;
        querySuggestionFacets = await res.json();
        querySuggestionFacetKey = context.key;
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          querySuggestionFacets = null;
        }
      } finally {
        if (request === querySuggestionFacetRequest) querySuggestionFacetsLoading = false;
      }
    }, 120);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  });
  $effect(() => {
    if (query && connected) {
      sendQuery();
      localStorage.setItem('lastQuery', query);
    }
  });
  $effect(() => {
    if (!query) {
      searchInProgress = false;
      completedSearchMessage = '';
      latestSearchRequest = 0;
      pendingPageRequest = 0;
      autocomplete = '';
      lastResults = null;
    }
  });
  $effect(() => {
    if (lastResults && !searchPending && !hasResults && previewState.fullscreen)
      previewState.exitFullscreen();
  });

  // Auto-load the readability panel for the focused result on desktop.
  // Tracks displayResults so that reordering caused by
  // the semantic weight slider also refreshes the panel.
  // Uses data instead of DOM queries so it works when results are hidden (fullscreen mode).
  $effect(() => {
    if (searchPending) return;
    const idx = highlightIdx;
    const result = displayResults[idx]; // reactive: covers both pinned and regular results
    previewState.syncSelection(result?.url || '', result?.title || '', result?.id || '');
  });
  $effect(() => {
    // Read the query synchronously so each edit restarts the URL debounce.
    const url = buildSearchUrl();
    if (!config.wsUrl || previewState.skipUrl || previewState.fullscreen) return;
    if (url === window.location.pathname + window.location.search + window.location.hash) return;
    debouncedURLUpdate.schedule();
    return debouncedURLUpdate.cancel;
  });
  $effect.pre(() => {
    const q = new URLSearchParams(window.location.search).get('q') ?? '';
    query = q;
    lastPushedEmpty = !q;
  });

  // IntersectionObserver: load more results when the sentinel comes into view.
  $effect(() => {
    const el = sentinelEl;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMoreResults();
      },
      { rootMargin: '200px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  });

  onMount(() => {
    (async () => {
      const appConfig = await fetchConfig();
      const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = new URL(appConfig.wsUrl);
      config = {
        wsUrl: `${wsProto}//${location.host}${wsUrl.pathname}`,
        title: appConfig.title ?? 'Nogon',
        subtitle: appConfig.subtitle ?? 'Your own search engine',
        searchUrl: appConfig.searchUrl,
        hotkeys: appConfig.hotkeys,
        authenticated: appConfig.authenticated,
        public: appConfig.public,
        canWrite: appConfig.canWrite,
        historyEnabled: appConfig.historyEnabled,
        search: appConfig.search,
      };
      if (
        !config.canWrite &&
        currentTip.some((part) => part.type === 'link' && part.href.endsWith('/rules'))
      ) {
        const choices = visibleTips();
        currentTip = choices[Math.floor(Math.random() * choices.length)];
      }
      const fallback = document.getElementById('basic-search');
      const field = fallback?.querySelector<HTMLInputElement>('input[name=q]');
      const params = new URLSearchParams(window.location.search);
      params.set('q', field?.value ?? query);
      query = queryFromSearchParams(params);
      // Changing the query can switch from the home input to the results input.
      await tick();
      if (inputEl) {
        const keepSelection =
          field && (field === document.activeElement || field.value !== field.defaultValue);
        fallback?.remove();
        inputEl.focus();
        if (keepSelection && field.selectionStart !== null && field.selectionEnd !== null) {
          inputEl.setSelectionRange(
            field.selectionStart,
            field.selectionEnd,
            field.selectionDirection ?? 'none',
          );
        }
      }
      connect();
      keyHandler = new KeyHandler(config.hotkeys, hotkeyActions);
      loadHomeStats();
      loadQueryAliases();
    })();
    return () => {
      wsManager?.close();
      cleanupAnimations();
    };
  });
</script>

<svelte:head>
  <title>{query ? `${query} - ${config.title} search` : config.title}</title>
</svelte:head>

<svelte:window
  onkeydown={handleKeydown}
  onpopstate={handlePopState}
  onstorage={syncPinnedSearches}
/>

<Dialog.Root bind:open={$showHelp}>
  <Dialog.Content
    showCloseButton={false}
    class="border-border-brand bg-card-surface max-w-md gap-0 overflow-hidden rounded-none border-[3px] p-0 shadow-[6px_6px_0px_var(--nogon-indigo)]"
  >
    <Dialog.Header class="bg-nogon-indigo flex-row items-center justify-between gap-2 px-5 py-4">
      <Dialog.Title class="flex items-center gap-2">
        <Keyboard class="text-primary-foreground size-5" />
        <span class="font-outfit text-primary-foreground text-lg font-extrabold">
          Keyboard Shortcuts
        </span>
      </Dialog.Title>
      <Dialog.Close class="text-primary-foreground/70 hover:text-primary-foreground p-0.5">
        <X class="size-5" />
      </Dialog.Close>
    </Dialog.Header>
    <Card.Content class="space-y-0 p-4">
      {#each Object.entries(config.hotkeys).filter(([, action]) => config.canWrite || action !== 'delete_result') as [key, action]}
        <div
          class="border-border-brand-muted flex items-center justify-between border-b-[1px] py-2.5"
        >
          <span class="font-inter text-text-brand-secondary">
            {hotkeyDescriptions[action] || action}
          </span>
          <Kbd
            class="bg-muted-surface border-border-brand-muted font-fira text-text-brand h-auto rounded-none border-[2px] px-2.5 py-0.5 text-xs font-semibold"
          >
            {key}
          </Kbd>
        </div>
      {/each}
    </Card.Content>
    <Card.Footer class="bg-muted-surface border-border-brand-muted border-t-[2px] px-5 py-3">
      <p class="font-inter text-text-brand-muted text-xs">
        Press <Kbd
          class="bg-card-surface border-border-brand-muted font-fira h-auto rounded-none border px-1.5 py-0.5 text-[10px]"
        >
          ?
        </Kbd> to toggle this dialog
      </p>
    </Card.Footer>
  </Dialog.Content>
</Dialog.Root>

<DeleteResultDialog bind:this={deleteDialog} onDelete={deleteResult} />

<Dialog.Root bind:open={showDeleteAllConfirm}>
  <Dialog.Content
    escapeKeydownBehavior="ignore"
    showCloseButton={false}
    class="border-border-brand bg-card-surface flex max-h-[80vh] max-w-md flex-col gap-0 overflow-hidden rounded-none border-[3px] p-0 shadow-[6px_6px_0px_var(--brutal-shadow)]"
  >
    <Dialog.Header class="bg-nogon-rose flex-row items-center justify-between gap-2 px-5 py-4">
      <Dialog.Title class="flex items-center gap-2">
        <Trash2 class="text-primary-foreground size-5" />
        <span class="font-outfit text-primary-foreground text-lg font-extrabold">
          Delete all matching results
        </span>
      </Dialog.Title>
    </Dialog.Header>
    <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
      <p class="font-inter text-text-brand-secondary text-sm">
        Are you sure you want to delete <strong>
          all {lastResults?.total || totalResults} result(s)
        </strong> matching:
      </p>
      <code
        class="font-fira bg-muted-surface text-text-brand-muted block px-2 py-1 text-xs break-all"
      >
        {query}
      </code>
      <p class="font-inter text-nogon-rose text-xs font-semibold">This action cannot be undone.</p>
    </div>
    <div class="border-border-brand-muted flex shrink-0 justify-end gap-2 border-t-[3px] px-5 py-3">
      <Button
        variant="outline"
        size="sm"
        class="border-border-brand-muted text-text-brand-secondary rounded-none"
        onclick={cancelDeleteAll}
      >
        No
      </Button>
      <Button
        size="sm"
        class="bg-nogon-rose text-primary-foreground hover:bg-nogon-rose/90 rounded-none border-0"
        onclick={confirmDeleteAll}
      >
        Yes, delete all
      </Button>
    </div>
  </Dialog.Content>
</Dialog.Root>

{#snippet connectionNotice(className: string)}
  {#if connectionState === 'disconnected'}
    <div
      class="border-nogon-rose bg-nogon-rose/10 flex flex-col gap-3 border-[3px] px-4 py-3 sm:flex-row sm:items-center {className}"
      role="alert"
    >
      <WifiOff class="text-nogon-rose size-5 shrink-0" />
      <div class="min-w-0 flex-1">
        <p class="font-outfit text-nogon-rose font-bold">Cannot connect to Nogon</p>
        <p class="font-inter text-text-brand-secondary text-sm">
          {hasResults
            ? 'Showing the last loaded results while automatic reconnection continues.'
            : 'Search is unavailable while automatic reconnection continues.'}
        </p>
      </div>
      <div class="flex shrink-0 flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          class="border-nogon-rose text-nogon-rose hover:bg-nogon-rose/10 border-[2px]"
          onclick={retryConnection}
        >
          <RefreshCw class="size-3.5" />
          Retry now
        </Button>
        <Button
          variant="ghost"
          size="sm"
          href="https://nogon.eu/docs/troubleshooting"
          target="_blank"
          rel="noopener noreferrer"
          class="text-text-brand-secondary hover:text-nogon-indigo"
        >
          Troubleshooting
          <ExternalLink class="size-3.5" />
        </Button>
      </div>
    </div>
  {/if}
{/snippet}

{#snippet homeStatChip(
  href: string,
  colorClass: string,
  ariaLabel: string,
  Icon: Component<{ class?: string }>,
  count: number,
  label: string,
  searchQuery: string | null,
)}
  <a
    {href}
    class="home-stat-pill home-stat-link {colorClass}"
    aria-label={ariaLabel}
    onclick={(event) => {
      if (searchQuery === null) return;
      event.preventDefault();
      clickChip(searchQuery);
    }}
  >
    <Icon class="size-3.5 md:size-4" />
    <span class="font-outfit text-xl font-extrabold">{count}</span>
    <span class="font-inter text-text-brand-secondary text-sm">{label}</span>
  </a>
{/snippet}

{#if isSearching}
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="relative z-40 shrink-0">
      <div
        class="search bg-page-bg border-brutal-border flex h-10 items-center gap-3 border-b-[3px] px-4 md:h-14"
      >
        <Search class="text-text-brand-muted size-4 md:size-6" />
        <Input
          bind:ref={inputEl}
          bind:value={query}
          type="search"
          placeholder="Search..."
          aria-autocomplete={showSuggestions ? 'list' : 'none'}
          aria-controls={querySuggestionsVisible ? querySuggestionListId : undefined}
          aria-expanded={querySuggestionsVisible}
          aria-haspopup="listbox"
          aria-activedescendant={activeQuerySuggestionId}
          oninput={handleQueryInput}
          oncompositionstart={handleCompositionStart}
          oncompositionend={handleCompositionEnd}
          onfocus={handleQueryFocus}
          onselect={handleQuerySelection}
          onclick={handleQuerySelection}
          onkeydown={handleQueryInputKeydown}
          class="font-inter text-text-brand placeholder:text-text-brand-muted h-full flex-1 border-0 bg-transparent p-0 text-lg font-medium shadow-none focus-visible:ring-0 md:text-2xl"
        />
        {#if semanticAvailable}
          <Tooltip.Provider delayDuration={0}>
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <button
                    {...props}
                    type="button"
                    disabled={!preferences.canEdit('useSemanticSearch')}
                    onclick={() => preferences.set('useSemanticSearch', !semanticOn)}
                    class="flex shrink-0 items-center gap-1 px-1.5 py-0.5 text-xs font-semibold transition-colors {semanticOn
                      ? 'text-nogon-indigo'
                      : 'text-text-brand-muted hover:text-nogon-indigo'}"
                    aria-pressed={semanticOn}
                    aria-describedby={preferences.read('useSemanticSearch').saveStatus &&
                    !actionsOpen
                      ? 'semantic-save-status'
                      : props['aria-describedby']}
                    aria-label="Toggle semantic search"
                  >
                    <Sparkles class="size-3.5" />
                    <span class="hidden md:inline">Semantic</span>
                  </button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content>
                  {semanticOn ? 'Semantic search on' : 'Semantic search off'} — click to toggle
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </Tooltip.Provider>
        {/if}
        <div class="flex shrink-0 items-center gap-1">
          {#if query}
            <button
              type="button"
              class="text-text-brand-muted hover:bg-muted-surface hover:text-text-brand flex h-8 w-8 items-center justify-center transition-colors md:h-9 md:w-9"
              aria-label="Clear search"
              title="Clear search"
              onclick={() => {
                query = '';
                queryCursor = 0;
                querySuggestionOpen = true;
                resultsShown = false;
                inputEl?.focus();
              }}
            >
              <X class="size-4" />
            </button>
          {/if}
        </div>
      </div>
      {#if semanticAvailable && !actionsOpen}
        <PreferenceStatus preferenceKey="useSemanticSearch" id="semantic-save-status" />
      {/if}
      <PreferenceStatus preferenceKey="openSearchPanel" />
      <QuerySuggestions
        id={querySuggestionListId}
        floating={false}
        open={querySuggestionsVisible}
        suggestions={querySuggestions}
        activeIndex={querySuggestionKeyboardActive ? querySuggestionIndex : -1}
        loading={querySuggestionFacetsLoading}
        onactivechange={setActiveQuerySuggestion}
        onselect={selectQuerySuggestion}
      />
      {#if activeFilterCount > 0}
        <div
          class="border-border-brand-muted flex flex-wrap items-center gap-2 border-b px-3 py-2 md:px-6"
          role="group"
          aria-label="Active filters"
        >
          {#each activeFilterChips as chip (chip.filter.start)}
            <Button
              variant="outline"
              size="sm"
              class="border-nogon-indigo/40 bg-nogon-indigo/5 text-nogon-indigo font-inter h-auto min-h-7 max-w-full gap-1 border-2 px-2 py-1 text-xs"
              aria-label={`Remove ${chip.label} filter`}
              title={`Remove ${chip.label} filter`}
              onclick={() => removeFilters([chip.filter])}
              onkeydown={(event) => {
                if (event.key !== 'Escape') event.stopPropagation();
              }}
            >
              <span class="min-w-0 truncate">{chip.label}</span>
              <X class="size-3 shrink-0" />
            </Button>
          {/each}
          <Button
            variant="ghost"
            size="sm"
            class="font-inter text-text-brand-muted hover:text-text-brand h-7 px-2 text-xs"
            onclick={clearFilters}
            onkeydown={(event) => {
              if (event.key !== 'Escape') event.stopPropagation();
            }}
          >
            Clear filters
          </Button>
        </div>
      {/if}
    </div>
    {@render connectionNotice('mx-3 my-3 md:mx-6')}

    <div class="flex min-h-0 flex-1 overflow-hidden" bind:this={previewState.container}>
      {#if !previewState.fullscreen || !showPreviewPanel}
        <ScrollArea class="results-scroll min-h-0 min-w-0 flex-1 overflow-hidden">
          <div
            class="results-list w-full max-w-[70em] space-y-3 overflow-x-hidden px-3 py-2 md:px-6"
            class:results-list-panel={showPreviewPanel}
            aria-busy={isSearchLoading}
          >
            {#if deleteError}
              <div
                class="border-nogon-rose bg-nogon-rose/10 text-nogon-rose flex items-center justify-between gap-2 border-[2px] px-3 py-2 text-sm"
              >
                <span class="font-inter">{deleteError}</span>
                <button
                  class="shrink-0 cursor-pointer opacity-60 hover:opacity-100"
                  onclick={() => (deleteError = null)}
                  aria-label="Dismiss"
                >
                  ✕
                </button>
              </div>
            {/if}
            <div
              class="results-toolbar flex min-w-0 flex-wrap items-center justify-between gap-2 px-1 py-2"
            >
              <span class="font-inter text-text-brand-muted min-w-0 text-sm font-medium">
                {#if isSearchLoading}
                  Searching…
                {:else if !searchPending && lastResults?.error}
                  Invalid query
                {:else if !searchPending && lastResults}
                  {resultCount} {resultCount === 1 ? 'result' : 'results'}
                {/if}
              </span>
              <div class="flex min-w-0 flex-wrap items-center justify-end gap-1">
                {#if showFiltersButton}
                  <DropdownMenu.Root bind:open={filtersDropdownOpen}>
                    <DropdownMenu.Trigger>
                      {#snippet child({ props })}
                        <Button
                          {...props}
                          variant="ghost"
                          size="sm"
                          class="font-inter min-h-10 gap-1 px-2 text-xs has-[>svg]:px-2 {filtersDropdownOpen ||
                          activeFilterCount > 0
                            ? 'text-nogon-indigo'
                            : 'text-text-brand-muted hover:text-nogon-indigo'}"
                        >
                          <Filter class="size-3" />
                          Filters
                          {#if activeFilterCount > 0}
                            <span
                              class="bg-nogon-indigo text-background flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-bold"
                            >
                              {activeFilterCount}
                            </span>
                          {/if}
                        </Button>
                      {/snippet}
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content
                      class="border-brutal-border bg-card-surface w-80 rounded-none border-[3px] p-3 shadow-[4px_4px_0_var(--brutal-shadow)]"
                    >
                      <div class="space-y-3">
                        {#snippet facetSection(
                          facet: SearchFacetDefinition,
                          activeFilters: Set<string>,
                          showSeparator: boolean,
                        )}
                          {@const Icon = facetIcons[facet.icon ?? ''] ?? Filter}
                          {#if showSeparator}
                            <Separator class="bg-border-brand-muted" />
                          {/if}
                          <div class="space-y-1.5">
                            <p
                              class="font-inter text-text-brand-muted flex items-center gap-1.5 text-xs font-semibold"
                            >
                              <Icon class="size-3" />
                              {facet.label}
                            </p>
                            <div class="flex flex-wrap gap-1">
                              {#each facetTerms(facet) as { term, count, label } (term)}
                                <button
                                  class="font-inter cursor-pointer rounded-none border-[2px] px-2 py-0.5 text-xs transition-colors {activeFilters.has(
                                    term,
                                  )
                                    ? 'border-nogon-indigo bg-nogon-indigo text-background'
                                    : 'border-border-brand-muted text-text-brand-secondary hover:border-nogon-indigo hover:text-nogon-indigo'}"
                                  onclick={() => toggleQueryToken(facet.queryField, term)}
                                  aria-pressed={activeFilters.has(term)}
                                >
                                  {label ?? term}
                                  <span class="opacity-60">({count})</span>
                                </button>
                              {/each}
                            </div>
                            {#if currentFacets?.terms?.[facet.name]?.other}
                              <button
                                class="font-inter text-text-brand-muted hover:text-nogon-indigo mt-1 cursor-pointer text-xs underline-offset-2 hover:underline"
                                onclick={() => loadMoreFacet(facet.name)}
                              >
                                Load more
                              </button>
                            {/if}
                          </div>
                        {/snippet}
                        {#if facetsLoading}
                          <p class="font-inter text-text-brand-muted text-xs">Loading filters…</p>
                        {:else}
                          {#each visibleTermFacets as facet, index (facet.name)}
                            {@render facetSection(
                              facet,
                              activeFiltersForFacet(facet.name),
                              index > 0,
                            )}
                          {/each}
                          {#snippet customDateInputs()}
                            <details class="group/custom w-full">
                              <summary
                                class="font-inter text-text-brand-muted hover:text-nogon-indigo cursor-pointer list-none text-xs underline-offset-2 hover:underline"
                              >
                                Custom
                              </summary>
                              <div
                                class="mt-1.5 grid grid-cols-[auto_1fr] items-center gap-x-1.5 gap-y-2"
                              >
                                <span class="font-inter text-text-brand-secondary text-xs">
                                  From:
                                </span>
                                <Input
                                  type="date"
                                  value={dateFrom}
                                  oninput={(event) =>
                                    updateCustomDateFilter('from', event.currentTarget.value)}
                                  class="border-border-brand-muted bg-card-surface text-text-brand font-fira focus-visible:border-nogon-indigo h-7 w-auto min-w-0 border-[2px] px-2 text-xs shadow-none focus-visible:ring-0"
                                />
                                <span class="font-inter text-text-brand-secondary text-xs">
                                  To:
                                </span>
                                <Input
                                  type="date"
                                  value={dateTo}
                                  oninput={(event) =>
                                    updateCustomDateFilter('to', event.currentTarget.value)}
                                  class="border-border-brand-muted bg-card-surface text-text-brand font-fira focus-visible:border-nogon-indigo h-7 w-auto min-w-0 border-[2px] px-2 text-xs shadow-none focus-visible:ring-0"
                                />
                              </div>
                            </details>
                          {/snippet}
                          {#if dateFacetDefinition && currentFacets?.date_histogram?.some((b) => b.count > 0)}
                            {@const DateIcon = facetIcons[dateFacetDefinition.icon ?? ''] ?? Filter}
                            {#if visibleTermFacets.length > 0}
                              <Separator class="bg-border-brand-muted" />
                            {/if}
                            <div class="space-y-1.5">
                              <p
                                class="font-inter text-text-brand-muted flex items-center gap-1.5 text-xs font-semibold"
                              >
                                <DateIcon class="size-3" />
                                {dateFacetDefinition.label}
                              </p>
                              <div class="flex flex-col gap-1">
                                {#each currentFacets.date_histogram as { name, count } (name)}
                                  {#if count > 0}
                                    <button
                                      class="font-inter flex cursor-pointer items-center justify-between rounded-none border-[2px] px-2 py-1 text-xs transition-colors {activeDateBucket ===
                                      name
                                        ? 'border-nogon-indigo bg-nogon-indigo text-background'
                                        : 'border-border-brand-muted text-text-brand-secondary hover:border-nogon-indigo hover:text-nogon-indigo'}"
                                      onclick={() => toggleDateBucket(name)}
                                    >
                                      <span>
                                        {dateFacetValues.find((value) => value.facetBucket === name)
                                          ?.label ?? name}
                                      </span>
                                      <span class="opacity-60">{count}</span>
                                    </button>
                                  {/if}
                                {/each}
                              </div>
                              {@render customDateInputs()}
                            </div>
                          {:else if dateFacetDefinition}
                            {@const DateIcon = facetIcons[dateFacetDefinition.icon ?? ''] ?? Filter}
                            <div class="space-y-1.5">
                              <p
                                class="font-inter text-text-brand-muted flex items-center gap-1.5 text-xs font-semibold"
                              >
                                <DateIcon class="size-3" />
                                {dateFacetDefinition.label}
                              </p>
                              {@render customDateInputs()}
                            </div>
                          {/if}
                          {#if !termFacetDefinitions.some((facet) => currentFacets?.terms?.[facet.name]?.terms?.length) && !currentFacets?.date_histogram?.some((bucket) => bucket.count > 0)}
                            <p class="font-inter text-text-brand-muted text-xs">
                              No matching filter values. Remove an active filter to broaden your
                              search.
                            </p>
                          {/if}
                        {/if}
                      </div>
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                {/if}
                {#if sortOptions.length > 1}
                  <DropdownMenu.Root bind:open={sortDropdownOpen}>
                    <DropdownMenu.Trigger>
                      {#snippet child({ props })}
                        <Button
                          {...props}
                          variant="ghost"
                          size="sm"
                          aria-label={`Sort: ${currentSortLabel}`}
                          title={`Sort: ${currentSortLabel}`}
                          class="font-inter min-h-10 gap-1 px-2 text-xs has-[>svg]:px-2 {sortDropdownOpen ||
                          currentSort
                            ? 'text-nogon-indigo'
                            : 'text-text-brand-muted hover:text-nogon-indigo'}"
                        >
                          <ArrowUpDown class="size-3" />
                          <span class="max-w-28 truncate">
                            {currentSort ? currentSortLabel : 'Sort'}
                          </span>
                        </Button>
                      {/snippet}
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content
                      class="border-brutal-border bg-card-surface w-52 rounded-none border-[3px] p-3 shadow-[4px_4px_0_var(--brutal-shadow)]"
                    >
                      <div class="space-y-1.5">
                        <p
                          class="font-inter text-text-brand-muted flex items-center gap-1.5 text-xs font-semibold"
                        >
                          <ArrowUpDown class="size-3" />
                          Sort by
                        </p>
                        <div class="flex flex-col gap-1">
                          {#each sortOptions as { value, label } (value)}
                            <button
                              class="font-inter flex cursor-pointer items-center gap-2 rounded-none border-[2px] px-2 py-1 text-xs transition-colors {currentSort ===
                              value
                                ? 'border-nogon-indigo bg-nogon-indigo text-background'
                                : 'border-border-brand-muted text-text-brand-secondary hover:border-nogon-indigo hover:text-nogon-indigo'}"
                              onclick={() => {
                                setSort(value);
                                sortDropdownOpen = false;
                              }}
                              onkeydown={(event) => {
                                if (event.key !== 'Escape') event.stopPropagation();
                              }}
                            >
                              {label}
                              {#if currentSort === value}
                                <Check class="ml-auto size-3" />
                              {/if}
                            </button>
                          {/each}
                        </div>
                      </div>
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                {/if}
                {#if config.searchUrl}
                  <Button
                    variant="ghost"
                    size="sm"
                    class="font-inter text-text-brand-muted hover:text-nogon-coral min-h-10 gap-1 px-2 text-xs has-[>svg]:px-2"
                    href={getSearchUrl(config.searchUrl, query)}
                    aria-label="Search the web"
                    title="Search the web"
                    onkeydown={(event) => {
                      if (event.key !== 'Escape') event.stopPropagation();
                    }}
                  >
                    <ExternalLink class="size-3" />
                    Web
                  </Button>
                {/if}
                <Popover.Root bind:open={actionsOpen}>
                  <Popover.Trigger>
                    {#snippet child({ props })}
                      <Button
                        {...props}
                        variant="ghost"
                        size="icon"
                        aria-label="Actions"
                        title="Actions"
                        class="font-inter {actionsOpen
                          ? 'text-nogon-indigo'
                          : 'text-text-brand-muted hover:text-nogon-indigo'}"
                      >
                        <Ellipsis class="size-4" />
                      </Button>
                    {/snippet}
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      aria-label="Search actions"
                      sideOffset={4}
                      align="end"
                      class="border-brutal-border bg-card-surface z-50 max-h-(--bits-popover-content-available-height) w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-none border-[3px] p-3 shadow-[4px_4px_0_var(--brutal-shadow)]"
                    >
                      <div class="space-y-3">
                        <PreferenceGroup group="search" />
                        <PreferenceStatus sessionOnly />
                        <a
                          href={resolve('/preferences')}
                          class="font-inter text-nogon-indigo inline-block text-xs font-semibold underline underline-offset-2"
                        >
                          My preferences
                        </a>
                        <Separator class="bg-border-brand-muted" />
                        {#if pinPrefix && query.trim()}
                          <Button
                            variant="ghost"
                            size="sm"
                            class="font-inter text-text-brand-secondary hover:text-nogon-indigo w-full justify-start text-sm"
                            onclick={() => {
                              setSearchPinned(query, !currentSearchPinned);
                              actionsOpen = false;
                            }}
                          >
                            {#if currentSearchPinned}
                              <PinOff class="size-4" /> Unpin search
                            {:else}
                              <Pin class="size-4" /> Pin search
                            {/if}
                          </Button>
                          <Separator class="bg-border-brand-muted" />
                        {/if}
                        {#if hasResults && previewState.isDesktop && !previewState.panelOpen && previewState.available}
                          <Button
                            variant="ghost"
                            size="sm"
                            class="font-inter text-text-brand-secondary hover:text-nogon-indigo w-full justify-start gap-2 text-xs"
                            onclick={() => {
                              previewState.setPanelOpen(true);
                              actionsOpen = false;
                            }}
                          >
                            <Eye class="size-3" />
                            Show preview
                          </Button>
                          <Separator class="bg-border-brand-muted" />
                        {/if}
                        {#if hasResults}
                          <div class="space-y-2">
                            <p
                              class="font-inter text-text-brand-muted flex items-center gap-1.5 text-xs font-semibold"
                            >
                              <Download class="size-3" />
                              {hasMoreToExport
                                ? 'Export results'
                                : `Export ${totalResults} ${totalResults === 1 ? 'result' : 'results'}`}
                            </p>
                            {#if hasMoreToExport}
                              <select
                                aria-label="Export scope"
                                bind:value={exportScope}
                                disabled={!!exportRequest}
                                class="border-border-brand-muted bg-card-surface text-text-brand w-full rounded border px-2 py-1 text-sm"
                              >
                                <option value="loaded">
                                  {totalResults} loaded {totalResults === 1 ? 'result' : 'results'}
                                </option>
                                <option value="all">
                                  {exportTotal === undefined
                                    ? 'All matches'
                                    : `All ${exportTotal} matches`}
                                </option>
                              </select>
                            {/if}
                            <div class="flex flex-wrap gap-2">
                              {#each exportFormats as format}
                                <Button
                                  variant="outline"
                                  size="sm"
                                  class="border-nogon-indigo text-nogon-indigo hover:bg-nogon-indigo/10 h-7 border-[2px] text-xs"
                                  disabled={!!exportRequest}
                                  onclick={() => exportResults(format)}
                                >
                                  {format}
                                </Button>
                              {/each}
                            </div>
                            {#if exportRequest}
                              <p role="status" class="text-text-brand-muted text-xs">
                                Preparing export…
                              </p>
                            {:else if exportError}
                              <p role="alert" class="text-nogon-rose text-xs">{exportError}</p>
                            {/if}
                          </div>
                          {#if config.canWrite}
                            <Separator class="bg-border-brand-muted" />
                            <div class="space-y-2">
                              <p
                                class="font-inter text-nogon-rose flex items-center gap-1.5 text-xs font-semibold"
                              >
                                <Trash2 class="size-3" />
                                Danger Zone
                              </p>
                              <Button
                                variant="outline"
                                size="sm"
                                class="border-nogon-rose text-nogon-rose hover:bg-nogon-rose/10 h-7 w-full border-[2px] text-xs"
                                onclick={() => {
                                  actionsOpen = false;
                                  showDeleteAllConfirm = true;
                                }}
                              >
                                <Trash2 class="size-3" />
                                Delete all matching results
                              </Button>
                            </div>
                          {/if}
                        {/if}
                        {#if !searchPending && lastResults?.search_duration}
                          <p class="font-inter text-text-brand-muted text-xs">
                            Search time: {lastResults.search_duration}
                          </p>
                        {/if}
                      </div>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              </div>
            </div>

            {#if isSearchLoading}
              <SearchLoading />
            {:else if !searchPending && lastResults?.error}
              <section class="px-4 py-8 md:px-12">
                <p role="alert" class="font-inter text-nogon-rose mb-4 break-words">
                  {lastResults.error}
                </p>
                {#if lastResults.query && lastResults.query.text !== query}
                  <p class="font-inter text-text-brand-muted mb-4 text-sm break-words">
                    Expanded query: <code class="font-fira">{lastResults.query.text}</code>
                  </p>
                {/if}
                <a href="help" class="font-inter text-nogon-indigo text-sm underline">
                  Query syntax help
                </a>
              </section>
            {:else if hasResults}
              {#if lastResults?.query && lastResults.query.text.length > query.length}
                <p class="font-inter text-text-brand-muted text-sm">
                  Expanded query: <code
                    class="font-fira bg-muted-surface text-primary px-1.5 py-0.5 text-xs"
                  >
                    {lastResults.query.text}
                  </code>
                </p>
              {/if}

              {#if displayResults.length > 0}
                {#each displayResults as r, i}
                  {@const state = getResultState(r)}
                  {@const snippetExpanded = state.snippetExpanded ?? appliedSnippetDefault}
                  {@const updated = r.updated ?? r.added}
                  <article
                    data-result
                    class="result-card flex w-full scroll-my-[6em] gap-3 transition-colors duration-150"
                    class:result-card-active={i === highlightIdx}
                  >
                    <div class="w-0 min-w-0 flex-1 space-y-0.5">
                      <div class="flex min-w-0 items-start gap-1.5">
                        <a
                          data-result-link={r.url}
                          href={fileResultUrl(r.url, r.id, r.title || '*title*')}
                          class="result-title font-outfit line-clamp-3 min-w-0 flex-1 text-xl leading-tight font-semibold hover:underline md:text-2xl"
                          title={r.title || '*title*'}
                          aria-busy={!resultLinks.target}
                          class:cursor-progress={!resultLinks.target}
                          target={resultLinks.target}
                          rel="noopener"
                          onclick={(e) =>
                            resultLinks.follow(e, () =>
                              recordResultOpen(r.url, r.title || '*title*'),
                            )}
                          onauxclick={(e) => {
                            if (e.button === 1) recordResultOpen(r.url, r.title || '*title*');
                          }}
                        >
                          <ResultFavicon
                            favicon={r.favicon}
                            faviconKey={r.favicon_key}
                            class="float-left mt-1 mr-1.5"
                          />
                          {r.title || '*title*'}
                        </a>
                        {#if r.isPinned || r.isHistoryResult}
                          <span
                            role="img"
                            aria-label={r.isPinned ? 'Pinned result' : 'Prioritized for this query'}
                            title={r.isPinned
                              ? 'Pinned result'
                              : 'Prioritized because you opened it for this query. Use the result menu to forget it for this query.'}
                            class="text-text-brand-muted mt-1 inline-flex h-5 shrink-0 items-center"
                          >
                            {#if r.isPinned}
                              <Pin class="size-3.5" />
                            {:else}
                              <History class="size-3.5" />
                            {/if}
                          </span>
                        {/if}
                      </div>
                      <div
                        class="result-meta flex max-w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
                      >
                        <div
                          class="result-url-line flex max-w-full min-w-0 shrink items-center gap-1.5"
                        >
                          <span
                            class="result-url-text font-inter min-w-0 overflow-hidden text-xs text-ellipsis whitespace-nowrap md:text-sm"
                            title={r.url}
                          >
                            {#if r.domain}<span class="result-domain font-bold">
                                {r.domain}
                              </span>{/if}<span class="result-path">
                              {displayResultPath(r.url, r.domain)}
                            </span>
                          </span>
                          {#if updated && updated > 0}
                            <span
                              aria-hidden="true"
                              class="font-inter text-text-brand-muted/60 shrink-0 text-xs md:text-sm"
                            >
                              ·
                            </span>
                            <time
                              class="font-inter shrink-0 text-xs whitespace-nowrap md:text-sm"
                              datetime={new Date(updated * 1000).toISOString()}
                              title={`updated: ${formatTimestamp(updated)}`}
                            >
                              {formatRelativeTime(updated, true)}
                            </time>
                          {/if}
                          {#if previewState.available}
                            <span
                              aria-hidden="true"
                              class="font-inter text-text-brand-muted/60 shrink-0 text-xs md:text-sm"
                            >
                              ·
                            </span>
                            <Button
                              data-readable
                              variant="link"
                              size="sm"
                              href={buildPreviewUrl(r.url, r.title || '*title*', undefined, r.id)}
                              data-document-id={r.id || ''}
                              class="text-text-brand-muted hover:text-nogon-indigo h-auto shrink-0 cursor-pointer gap-0.5 p-0 text-xs font-medium md:text-sm"
                              onclick={(e) => {
                                highlightIdx = i;
                                openReadable(e, r.url, r.title || '*title*', r.id || '');
                              }}
                            >
                              <Eye class="size-3" /><span>Preview</span>
                            </Button>
                          {/if}
                        </div>
                        {#if state.displayLabel}
                          <div
                            class="result-secondary-meta flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
                          >
                            <Badge
                              variant="secondary"
                              class="result-label bg-muted-surface/60 text-text-brand-secondary min-h-4 max-w-full border-0 px-1.5 py-0"
                              title={state.displayLabel}
                            >
                              <Tag class="mr-0.5 size-2.5 shrink-0" />{state.displayLabel}
                            </Badge>
                          </div>
                        {/if}
                      </div>
                      {#if r.text}
                        <p
                          id={`result-snippet-${i}`}
                          use:measureSnippet={{ state, text: r.text }}
                          class="result-snippet font-inter text-text-brand-secondary text-sm leading-[1.45] md:text-base"
                          class:line-clamp-3={!snippetExpanded}
                        >
                          {@html r.text}
                        </p>
                        {#if state.snippetOverflows}
                          <Button
                            variant="link"
                            size="sm"
                            class="font-inter text-text-brand-muted hover:text-text-brand h-auto px-0 py-1 text-xs"
                            aria-expanded={snippetExpanded}
                            aria-controls={`result-snippet-${i}`}
                            onclick={() => (state.snippetExpanded = !snippetExpanded)}
                            onkeydown={(event) => {
                              if (event.key !== 'Escape') event.stopPropagation();
                            }}
                          >
                            {snippetExpanded ? 'Show less' : 'Show more'}
                          </Button>
                        {/if}
                      {/if}
                    </div>
                    <ResultActionsMenu
                      url={r.url}
                      title={r.title || '*title*'}
                      domain={r.domain}
                      resultState={state}
                      {query}
                      pinned={r.isPinned}
                      historyResult={r.isHistoryResult}
                      canWrite={config.canWrite}
                      onForget={() => sendQuery()}
                      onDelete={!r.id || r.isPinned || !canDeleteByID
                        ? undefined
                        : () => requestDelete(r)}
                      {removeResult}
                      {removeResultsByDomain}
                    />
                  </article>
                {/each}
              {/if}
            {:else if !searchPending && query && lastResults}
              <section class="px-4 py-12 text-center md:px-12">
                <p class="font-inter text-text-brand-secondary mb-4">
                  No results found for "<span class="font-semibold">{query}</span>"
                </p>
                <p class="font-inter text-text-brand-muted mb-4 text-sm">
                  {activeFilterCount > 0
                    ? 'Try removing filters or changing your search terms.'
                    : 'Try different search terms or search the web.'}
                </p>
                <div class="flex flex-wrap items-center justify-center gap-3">
                  {#if activeFilterCount > 0}
                    <Button
                      variant="outline"
                      class="border-nogon-indigo text-nogon-indigo font-inter border-2"
                      onclick={clearFilters}
                      onkeydown={(event) => {
                        if (event.key !== 'Escape') event.stopPropagation();
                      }}
                    >
                      Clear filters
                    </Button>
                  {/if}
                  <Button
                    variant="outline"
                    class="border-nogon-coral text-nogon-coral hover:bg-nogon-coral/10 font-inter border-[3px] font-semibold shadow-[3px_3px_0px_var(--nogon-coral)]"
                    href={getSearchUrl(config.searchUrl, query)}
                  >
                    <ExternalLink class="size-4" />
                    Search the web
                  </Button>
                </div>
              </section>
            {/if}
            {#if !searchPending && hasMore}
              <div bind:this={sentinelEl} class="flex items-center justify-center py-4">
                <span class="font-inter text-text-brand-muted text-sm">Loading more…</span>
              </div>
            {:else if hasResults}
              <div bind:this={sentinelEl}></div>
            {/if}
          </div>
        </ScrollArea>
      {/if}

      <!-- Preview panel: fullscreen (both mobile and desktop) or split-pane (desktop only) -->
      {#if showPreviewPanel}
        {#if previewState.fullscreen}
          <PreviewPanel
            url={previewState.url}
            documentId={previewState.documentId}
            hintTitle={previewState.title}
            searchScore={panelSearchScore}
            fullscreen={true}
            onclose={previewState.close}
            onfullscreentoggle={previewState.isDesktop ? previewState.exitFullscreen : undefined}
            initialViewingVersionId={previewState.versionId}
            onviewingversionchange={previewState.setVersion}
          />
        {:else}
          <!-- Drag handle to resize the split-screen panel -->
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <div
            class="split-resize-handle shrink-0 cursor-col-resize"
            onmousedown={previewState.startResize}
            role="separator"
            aria-label="Resize preview panel"
          ></div>
          <div
            style="width: {previewState.widthPct}%; flex: none;"
            class="preview-shell bg-card-surface relative z-10 flex min-h-0 overflow-hidden"
          >
            <PreviewPanel
              url={previewState.url}
              documentId={previewState.documentId}
              hintTitle={previewState.title}
              searchScore={panelSearchScore}
              fullscreen={false}
              onclose={previewState.close}
              onfullscreentoggle={previewState.enterFullscreen}
              connected={true}
              initialViewingVersionId={previewState.versionId}
              onviewingversionchange={previewState.setVersion}
            />
          </div>
        {/if}
      {/if}
    </div>
  </div>
{:else}
  <div
    class="home-shell relative flex flex-1 flex-col items-center gap-5 overflow-y-auto px-4 py-8 md:gap-8 md:px-12 md:py-12"
  >
    <h1
      bind:this={heroTitleEl}
      class="home-title font-outfit bg-clip-text text-5xl leading-none font-black tracking-[8px] text-transparent uppercase select-none md:text-9xl"
      style="background-image: linear-gradient(90deg, var(--nogon-indigo), var(--nogon-coral), var(--nogon-teal), var(--nogon-indigo)); background-size: 300% 100%; background-position: 0% 50%;"
    >
      {config.title}
    </h1>

    {#if config.subtitle}
      <p class="home-subtitle font-inter text-text-brand-secondary text-center text-sm md:text-lg">
        {@html config.subtitle}
      </p>
    {/if}
    <div
      bind:this={underlineEl}
      class="home-underline h-[3px] w-48"
      style="background: linear-gradient(90deg, var(--nogon-indigo), var(--nogon-coral), var(--nogon-teal)); transform: scaleX(0); transform-origin: left;"
    ></div>

    <div class="relative z-40 w-full max-w-[1100px] shrink-0">
      <div
        bind:this={searchBoxEl}
        class="home-search border-brutal-border bg-card-surface flex h-12 w-full items-center gap-3 border-[3px] px-4 md:h-15 md:px-5"
      >
        <Search aria-hidden="true" class="text-nogon-indigo size-5 shrink-0 md:size-6" />
        <Input
          bind:ref={inputEl}
          bind:value={query}
          type="search"
          aria-label="Search your history"
          aria-autocomplete={showSuggestions ? 'list' : 'none'}
          aria-controls={querySuggestionsVisible ? querySuggestionListId : undefined}
          aria-expanded={querySuggestionsVisible}
          aria-haspopup="listbox"
          aria-activedescendant={activeQuerySuggestionId}
          placeholder="Search..."
          oninput={handleQueryInput}
          oncompositionstart={handleCompositionStart}
          oncompositionend={handleCompositionEnd}
          onfocus={handleQueryFocus}
          onselect={handleQuerySelection}
          onclick={handleQuerySelection}
          onkeydown={handleQueryInputKeydown}
          class="font-inter text-text-brand placeholder:text-text-brand-muted h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-lg font-medium shadow-none focus-visible:ring-0 md:text-2xl"
        />
        <Tooltip.Provider delayDuration={0}>
          <Tooltip.Root>
            <Tooltip.Trigger>
              <button
                type="button"
                class="flex h-8 w-8 items-center justify-center"
                aria-label={connectionStatus.description}
                onclick={() => {
                  if (connectionState === 'disconnected') retryConnection();
                }}
              >
                <span class="h-2.5 w-2.5 shrink-0 {connectionStatus.dotClass}"></span>
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content>
                {connectionStatus.description}{connectionState === 'disconnected'
                  ? '. Click to retry.'
                  : ''}
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        </Tooltip.Provider>
      </div>
    </div>
    {@render connectionNotice('w-full max-w-[1100px]')}

    <div
      class="home-tip font-inter text-text-brand-muted hidden shrink-0 items-center gap-1 text-xs md:flex md:gap-2"
    >
      <span>Tip:</span>
      {#each currentTip as part}
        {#if part.type === 'text'}
          <span>{part.value}</span>
        {:else if part.type === 'kbd'}
          <Kbd
            bind:ref={kbdEl}
            class="bg-muted-surface border-border-brand-muted font-fira text-text-brand-secondary rounded-none border-[2px] px-2 py-0.5 text-xs font-semibold"
          >
            {part.value}
          </Kbd>
        {:else if part.type === 'hotkey'}
          {#if hotkeyByAction[part.action]}
            <Kbd
              bind:ref={kbdEl}
              class="bg-muted-surface border-border-brand-muted font-fira text-text-brand-secondary rounded-none border-[2px] px-2 py-0.5 text-xs font-semibold"
            >
              {hotkeyByAction[part.action]}
            </Kbd>
          {/if}
        {:else if part.type === 'code'}
          <code
            class="bg-muted-surface border-border-brand-muted font-fira text-text-brand-secondary rounded-none border-[2px] px-2 py-0.5 font-semibold"
          >
            {part.value}
          </code>
        {:else if part.type === 'link'}
          <a href={part.href} class="text-nogon-indigo hover:underline">{part.value}</a>
        {/if}
      {/each}
    </div>

    {#snippet homeSearches(searches: string[], pinned: boolean)}
      {#if searches.length > 0}
        {@const title = pinned ? 'Pinned searches' : 'Recent searches'}
        {@const titleId = pinned ? 'pinned-searches-title' : 'recent-searches-title'}
        {@const Icon = pinned ? Pin : History}
        {@const PinAction = pinned ? PinOff : Pin}
        <section
          class="home-recents flex w-full max-w-[900px] shrink-0 flex-col gap-2"
          aria-labelledby={titleId}
        >
          <h2
            id={titleId}
            class="font-inter text-text-brand-secondary flex items-center gap-2 text-sm font-semibold"
          >
            <Icon class="text-nogon-indigo size-4" />
            {title}
          </h2>
          <div class="flex flex-wrap items-center justify-center gap-2">
            {#each searches as search, i (search)}
              {@const chip = chipColors[i % chipColors.length]}
              <div
                class="flex max-w-full min-w-0 items-stretch border-[2px] shadow-[2px_2px_0_var(--brutal-shadow)] {chip.border} {chip.bg}"
              >
                <button
                  type="button"
                  class="font-inter max-w-80 min-w-0 cursor-pointer truncate px-3 py-1.5 text-left text-sm font-semibold transition-colors hover:bg-black/5 dark:hover:bg-white/5 {chip.text}"
                  title={search}
                  onclick={() => clickChip(search)}
                >
                  {search}
                </button>
                <button
                  type="button"
                  aria-label={`${pinned ? 'Unpin' : 'Pin'} search: ${search}`}
                  title={pinned ? 'Unpin search' : 'Pin search'}
                  class="flex w-8 shrink-0 cursor-pointer items-center justify-center border-l border-current/30 hover:bg-black/5 dark:hover:bg-white/5 {chip.text}"
                  onclick={() => setSearchPinned(search, !pinned)}
                >
                  <PinAction class="size-3.5" />
                </button>
              </div>
            {/each}
          </div>
        </section>
      {/if}
    {/snippet}
    {@render homeSearches(pinnedSearches, true)}
    {@render homeSearches(recentUnpinnedSearches, false)}

    {#if statsLoaded && statsAvailable && historyCount === 0 && config.canWrite}
      <section
        class="home-empty-index border-brutal-border bg-card-surface w-full max-w-[900px] shrink-0 border-[3px] shadow-[4px_4px_0_var(--brutal-shadow)]"
        aria-labelledby="empty-index-title"
      >
        <div
          class="border-brutal-border flex flex-col gap-2 border-b-[3px] px-4 py-3 sm:flex-row sm:items-center sm:justify-between md:px-5"
        >
          <div>
            <h2 id="empty-index-title" class="font-outfit text-text-brand text-lg font-extrabold">
              Start building your index
            </h2>
            <p class="font-inter text-text-brand-secondary text-sm">
              Choose how to add your first searchable document.
            </p>
          </div>
          <a
            href="https://nogon.eu/docs/quickstart"
            target="_blank"
            rel="noopener noreferrer"
            class="font-inter text-nogon-indigo flex shrink-0 items-center gap-1 text-sm font-semibold hover:underline"
          >
            <HelpCircle class="size-4" />
            Quickstart
            <ExternalLink class="size-3" />
          </a>
        </div>

        <div class="grid gap-3 p-4 md:grid-cols-3 md:p-5">
          <a
            href="https://nogon.eu/docs/browser-extension"
            target="_blank"
            rel="noopener noreferrer"
            class="empty-index-action border-nogon-indigo bg-nogon-indigo/5 hover:bg-nogon-indigo/10"
          >
            <Globe class="text-nogon-indigo size-5 shrink-0" />
            <span class="min-w-0">
              <span class="font-outfit text-text-brand block font-bold">Install the extension</span>
              <span class="font-inter text-text-brand-muted block text-xs">
                Capture pages as you browse
              </span>
            </span>
            <ExternalLink class="text-text-brand-muted ml-auto size-3.5 shrink-0" />
          </a>

          <a
            href={resolve('/add')}
            class="empty-index-action border-nogon-coral bg-nogon-coral/5 hover:bg-nogon-coral/10"
          >
            <Link2 class="text-nogon-coral size-5 shrink-0" />
            <span class="min-w-0">
              <span class="font-outfit text-text-brand block font-bold">Add manually</span>
              <span class="font-inter text-text-brand-muted block text-xs">
                Save a URL with optional title and content
              </span>
            </span>
          </a>

          <a
            href="https://nogon.eu/docs/import#importing-browser-history"
            target="_blank"
            rel="noopener noreferrer"
            class="empty-index-action border-nogon-teal bg-nogon-teal/5 hover:bg-nogon-teal/10"
          >
            <History class="text-nogon-teal size-5 shrink-0" />
            <span class="min-w-0">
              <span class="font-outfit text-text-brand block font-bold">
                Import browser history
              </span>
              <span class="font-inter text-text-brand-muted block text-xs">
                Bring your previously visited pages
              </span>
            </span>
            <ExternalLink class="text-text-brand-muted ml-auto size-3.5 shrink-0" />
          </a>
        </div>
      </section>
    {/if}
    <div
      bind:this={statsRowEl}
      class="home-stats flex shrink-0 flex-col items-center gap-3 md:flex-row md:gap-4"
      class:hidden={statsLoaded && statsAvailable && historyCount === 0 && config.canWrite}
      aria-live="polite"
      aria-busy={!statsLoaded}
    >
      {#if !statsLoaded}
        {#each Array(!config.public || config.canWrite ? 3 : 1) as _}
          <div class="home-stat-pill" aria-hidden="true">
            <span class="bg-muted-surface size-4"></span>
            <span class="bg-muted-surface h-5 w-10"></span>
            <span class="bg-muted-surface h-3 w-12"></span>
          </div>
        {/each}
      {:else if statsAvailable}
        {@render homeStatChip(
          `${resolve('/')}?q=*`,
          'text-nogon-indigo',
          'Browse all indexed pages',
          History,
          displayHistoryCount,
          'pages',
          '*',
        )}
        {#if fileCount > 0}
          {@render homeStatChip(
            `${resolve('/')}?q=type:file`,
            'text-nogon-amber',
            'Browse all indexed files',
            FileText,
            displayFileCount,
            'files',
            'type:file',
          )}
        {/if}
        {#if !config.public || config.canWrite}
          {@render homeStatChip(
            `${resolve('/rules')}#indexing-rules`,
            'text-nogon-teal',
            'Open indexing rules',
            Shield,
            displayRulesCount,
            'rules',
            null,
          )}
          {@render homeStatChip(
            `${resolve('/rules')}#search-aliases`,
            'text-nogon-coral',
            'Open search aliases',
            Link2,
            displayAliasesCount,
            'aliases',
            null,
          )}
        {/if}
      {:else}
        <p class="font-inter text-text-brand-muted text-sm" role="status">Statistics unavailable</p>
      {/if}
    </div>
  </div>
{/if}

<style>
  .home-search {
    position: relative;
    min-height: 3rem;
    overflow: hidden;
    background: var(--card-surface);
    box-shadow:
      0 1px 0 color-mix(in srgb, white 7%, transparent) inset,
      4px 4px 0 var(--brutal-shadow);
  }

  .home-search:focus-within {
    border-color: var(--nogon-indigo);
    box-shadow:
      0 1px 0 color-mix(in srgb, white 7%, transparent) inset,
      4px 4px 0 var(--nogon-indigo);
  }

  .home-title,
  .home-subtitle,
  .home-underline {
    flex-shrink: 0;
  }

  @media (min-width: 48rem) and (max-height: 48rem) {
    .home-shell {
      gap: clamp(0.75rem, 2vh, 1.25rem);
      padding-top: clamp(1rem, 3vh, 2rem);
      padding-bottom: clamp(1rem, 3vh, 2rem);
    }

    .home-title {
      font-size: clamp(3.5rem, 14vh, 6rem);
    }
  }

  @media (min-width: 48rem) and (max-height: 36rem) {
    .home-shell {
      gap: 0.5rem;
      padding-top: 0.75rem;
      padding-bottom: 0.75rem;
    }

    .home-title {
      font-size: 3rem;
    }

    .home-tip {
      display: none;
    }
  }

  .home-stat-pill {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    overflow: hidden;
    border: 2px solid var(--border-muted-brand);
    background:
      linear-gradient(90deg, color-mix(in srgb, currentColor 8%, transparent), transparent 52%),
      var(--card-surface);
    padding: 0.5rem 0.875rem;
    box-shadow: 2px 2px 0 var(--brutal-shadow);
  }

  .home-stat-link {
    cursor: pointer;
    text-decoration: none;
    transition:
      box-shadow 150ms ease,
      transform 150ms ease;
  }

  .home-stat-link:hover {
    text-decoration: none;
    transform: translate(1px, 1px);
    box-shadow: 1px 1px 0 var(--brutal-shadow);
  }

  .empty-index-action {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 0.75rem;
    border-width: 2px;
    padding: 0.75rem;
    text-decoration: none;
    transition:
      background-color 150ms ease,
      box-shadow 150ms ease,
      transform 150ms ease;
  }

  .empty-index-action:hover {
    text-decoration: none;
    transform: translate(1px, 1px);
    box-shadow: 2px 2px 0 var(--brutal-shadow);
  }

  .home-stat-pill::before {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 3px;
    content: '';
    background: currentColor;
    opacity: 0.65;
  }

  .split-resize-handle {
    position: relative;
    z-index: 2;
    width: 0.375rem;
    border-left: 2px solid var(--border-brand);
    background: var(--card-surface);
    transition: background-color 160ms ease;
  }

  .split-resize-handle::before {
    position: absolute;
    top: 0;
    bottom: 0;
    left: -4px;
    width: 10px;
    content: '';
    background: transparent;
  }

  .split-resize-handle:hover {
    background: color-mix(in srgb, var(--nogon-indigo) 28%, transparent);
  }

  :global(.results-list-panel) {
    box-sizing: border-box;
    max-width: min(70em, 100%);
    padding-right: 0;
    overflow: clip;
    contain: paint;
  }

  :global(.results-scroll),
  :global(.results-scroll [data-slot='scroll-area-viewport']) {
    min-width: 0;
    overflow-x: clip;
    contain: paint;
    background: var(--card-surface);
  }

  :global(.results-toolbar) {
    position: sticky;
    top: 0;
    z-index: 12;
    max-width: 100%;
    overflow: hidden;
    border-bottom: 1px solid var(--border-muted-brand);
    background: color-mix(in srgb, var(--card-surface) 92%, transparent);
    backdrop-filter: blur(8px);
  }

  .result-card {
    position: relative;
    container-type: inline-size;
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    border: 0;
    border-left: 3px solid transparent;
    background: transparent;
    margin-block: 0;
    padding: 0.2rem 0 0.2rem 0.75rem;
    box-shadow: none;
  }

  .result-card + .result-card {
    margin-block-start: 1.5rem;
  }

  .result-card:hover {
    background: color-mix(in srgb, var(--text-primary-brand) 4%, transparent);
  }

  .result-meta {
    color: var(--text-muted-brand);
  }

  .result-card-active {
    border-left-color: var(--nogon-cyan);
    background: color-mix(in srgb, var(--text-primary-brand) 8%, transparent);
  }

  :global(.results-list-panel) .result-card {
    width: calc(100% - 1.5rem);
    max-width: 100%;
    overflow: hidden;
  }

  .result-title {
    color: color-mix(in srgb, var(--nogon-cyan) 82%, var(--text-primary-brand));
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  .result-title:hover {
    color: var(--nogon-cyan);
  }

  .result-snippet {
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  :global(.result-label) {
    overflow-wrap: anywhere;
    word-break: break-word;
    white-space: normal;
  }

  .result-url-text,
  .result-url-text .result-domain,
  .result-url-text .result-path {
    overflow-wrap: normal;
    white-space: nowrap;
    word-break: normal;
  }

  @container (max-width: 360px) {
    .result-meta {
      flex-wrap: wrap;
      overflow: visible;
    }

    .result-url-line {
      flex-basis: 100%;
      width: 100%;
    }

    .result-secondary-meta {
      flex-basis: 100%;
    }
  }

  :global(.result-snippet mark) {
    color: var(--text-primary-brand);
    background: color-mix(in srgb, var(--nogon-amber) 8%, transparent);
    font-weight: 600;
  }

  :global(.dark) .home-search {
    background: var(--card-surface);
    box-shadow:
      0 1px 0 color-mix(in srgb, white 10%, transparent) inset,
      0 0 0 1px color-mix(in srgb, white 3%, transparent),
      3px 3px 0 color-mix(in srgb, var(--nogon-indigo) 16%, var(--brutal-shadow));
  }

  :global(.dark) .home-stat-pill {
    background:
      linear-gradient(90deg, color-mix(in srgb, currentColor 11%, transparent), transparent 54%),
      var(--card-surface);
    box-shadow:
      0 1px 0 color-mix(in srgb, white 8%, transparent) inset,
      2px 2px 0 color-mix(in srgb, white 4%, var(--brutal-shadow));
  }

  :global(.dark) .results-toolbar {
    background: color-mix(in srgb, var(--card-surface) 88%, transparent);
  }

  :global(.dark) .result-title {
    color: color-mix(in srgb, var(--nogon-cyan) 88%, white);
  }
</style>
