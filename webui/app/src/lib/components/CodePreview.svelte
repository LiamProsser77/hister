<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script module lang="ts">
  import type { HighlighterCore, ThemedToken } from 'shiki/core';

  export interface CodePreviewData {
    text: string;
    syntax?: string;
  }

  export function parseCodePreview(content: string): CodePreviewData {
    const data: unknown = JSON.parse(content);
    if (
      typeof data !== 'object' ||
      data === null ||
      Array.isArray(data) ||
      !('text' in data) ||
      typeof data.text !== 'string' ||
      ('syntax' in data && typeof data.syntax !== 'string')
    )
      throw new Error('Invalid code preview');
    return data as CodePreviewData;
  }

  const syntaxes = [
    { id: 'c', label: 'C', load: () => import('shiki/langs/c.mjs') },
    { id: 'cpp', label: 'C++', load: () => import('shiki/langs/cpp.mjs') },
    { id: 'csharp', label: 'C#', load: () => import('shiki/langs/csharp.mjs') },
    { id: 'css', label: 'CSS', load: () => import('shiki/langs/css.mjs') },
    { id: 'diff', label: 'Diff', load: () => import('shiki/langs/diff.mjs') },
    { id: 'dockerfile', label: 'Dockerfile', load: () => import('shiki/langs/dockerfile.mjs') },
    { id: 'go', label: 'Go', load: () => import('shiki/langs/go.mjs') },
    { id: 'html', label: 'HTML', load: () => import('shiki/langs/html.mjs') },
    { id: 'ini', label: 'INI', load: () => import('shiki/langs/ini.mjs') },
    { id: 'java', label: 'Java', load: () => import('shiki/langs/java.mjs') },
    { id: 'javascript', label: 'JavaScript', load: () => import('shiki/langs/javascript.mjs') },
    { id: 'json', label: 'JSON', load: () => import('shiki/langs/json.mjs') },
    { id: 'jsonc', label: 'JSON with comments', load: () => import('shiki/langs/jsonc.mjs') },
    { id: 'jsx', label: 'JSX', load: () => import('shiki/langs/jsx.mjs') },
    { id: 'lua', label: 'Lua', load: () => import('shiki/langs/lua.mjs') },
    { id: 'makefile', label: 'Makefile', load: () => import('shiki/langs/makefile.mjs') },
    { id: 'markdown', label: 'Markdown', load: () => import('shiki/langs/markdown.mjs') },
    { id: 'nix', label: 'Nix', load: () => import('shiki/langs/nix.mjs') },
    { id: 'php', label: 'PHP', load: () => import('shiki/langs/php.mjs') },
    { id: 'python', label: 'Python', load: () => import('shiki/langs/python.mjs') },
    { id: 'ruby', label: 'Ruby', load: () => import('shiki/langs/ruby.mjs') },
    { id: 'rust', label: 'Rust', load: () => import('shiki/langs/rust.mjs') },
    { id: 'scss', label: 'SCSS', load: () => import('shiki/langs/scss.mjs') },
    { id: 'shellscript', label: 'Shell', load: () => import('shiki/langs/shellscript.mjs') },
    { id: 'sql', label: 'SQL', load: () => import('shiki/langs/sql.mjs') },
    { id: 'toml', label: 'TOML', load: () => import('shiki/langs/toml.mjs') },
    { id: 'tsx', label: 'TSX', load: () => import('shiki/langs/tsx.mjs') },
    { id: 'typescript', label: 'TypeScript', load: () => import('shiki/langs/typescript.mjs') },
    { id: 'xml', label: 'XML', load: () => import('shiki/langs/xml.mjs') },
    { id: 'yaml', label: 'YAML', load: () => import('shiki/langs/yaml.mjs') },
  ];

  let highlighter: Promise<HighlighterCore> | undefined;
  const maxHighlightChars = 128 * 1024;
  const maxCodeLines = 5000;
  const maxLineLength = 10000;

  function getHighlighter() {
    return (highlighter ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')])
      .then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
        createHighlighterCore({
          themes: [
            import('shiki/themes/github-light.mjs'),
            import('shiki/themes/github-dark.mjs').then(({ default: theme }) => ({
              ...theme,
              tokenColors: [
                ...(theme.tokenColors ?? []),
                {
                  scope: ['comment', 'punctuation.definition.comment', 'string.comment'],
                  settings: { foreground: '#9aa4b2' },
                },
              ],
            })),
          ],
          langs: [],
          engine: createJavaScriptRegexEngine(),
        }),
      )
      .catch((error) => {
        highlighter = undefined;
        throw error;
      }));
  }

  async function highlight(text: string, syntax: (typeof syntaxes)[number]) {
    const engine = await getHighlighter();
    await engine.loadLanguage(await syntax.load());
    // Normalize only the tokenization input. Rendering restores the original line endings.
    return engine.codeToTokens(text.replace(/\r\n|\r/g, '\n'), {
      lang: syntax.id,
      themes: { light: 'github-light', dark: 'github-dark' },
      tokenizeTimeLimit: 50,
    }).tokens;
  }
</script>

<script lang="ts">
  import { Button } from '@nogon/components/ui/button';
  import { Check, Copy } from '@lucide/svelte';
  import { getPreferences } from '#lib/preferences.svelte.js';
  import PreferenceField from './PreferenceField.svelte';

  let { data, documentKey }: { data: CodePreviewData; documentKey: string } = $props();

  const preferences = getPreferences();
  const highlightCode = preferences.observeValue('highlightCode');
  const wrapCodeLines = preferences.observeValue('wrapCodeLines');
  const showLineNumbers = preferences.observeValue('showLineNumbers');
  let selected = $state('auto');
  let tokens = $state<ThemedToken[][] | null>(null);
  let failed = $state(false);
  let copyState = $state<'idle' | 'copying' | 'copied' | 'error'>('idle');
  const languageKey = $derived(`hister-code-language:${documentKey}`);
  const detected = $derived(syntaxes.find((syntax) => syntax.id === data.syntax));
  const active = $derived(
    selected === 'auto' ? detected : syntaxes.find((syntax) => syntax.id === selected),
  );
  const lines = $derived(
    data.text.length <= maxHighlightChars ? data.text.split(/\r\n|\r|\n/, maxCodeLines + 1) : [],
  );
  const large = $derived(
    data.text.length > maxHighlightChars ||
      lines.length > maxCodeLines ||
      lines.some((line) => line.length > maxLineLength),
  );
  const endings = $derived(large ? [] : (data.text.match(/\r\n|\r|\n/g) ?? []));
  const numbered = $derived(!large && showLineNumbers() === true);

  function selectLanguage(value: string) {
    selected = value;
    try {
      if (value === 'auto') localStorage.removeItem(languageKey);
      else localStorage.setItem(languageKey, value);
    } catch {
      // Keep the selected language for this preview when storage is unavailable.
    }
  }

  async function copyCode() {
    copyState = 'copying';
    try {
      await navigator.clipboard.writeText(data.text);
      copyState = 'copied';
    } catch {
      copyState = 'error';
    }
  }

  $effect(() => {
    if (copyState !== 'copied') return;
    const timer = setTimeout(() => {
      copyState = 'idle';
    }, 2000);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    const key = languageKey;
    try {
      const saved = localStorage.getItem(key) ?? 'auto';
      selected =
        saved === 'plaintext' || syntaxes.some((syntax) => syntax.id === saved) ? saved : 'auto';
    } catch {
      selected = 'auto';
    }
  });

  $effect(() => {
    const text = data.text;
    const syntax = active;
    tokens = null;
    failed = false;
    let cancelled = false;
    if (syntax && !large && highlightCode()) {
      highlight(text, syntax)
        .then((result) => {
          if (!cancelled) tokens = result;
        })
        .catch(() => {
          if (!cancelled) failed = true;
        });
    }
    return () => {
      cancelled = true;
    };
  });
</script>

<section aria-label="Code preview" class="not-prose min-w-0 space-y-3">
  <div
    role="group"
    aria-label="Code display options"
    class="bg-card-surface border-border-brand-muted text-text-brand-secondary sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 border-b py-2 text-xs"
  >
    <label class="max-w-full min-w-0">
      <span class="sr-only">Code language</span>
      <select
        aria-label="Code language"
        title="Code language"
        value={selected}
        disabled={large}
        onchange={(event) => selectLanguage(event.currentTarget.value)}
        class="bg-card-surface border-border-brand-muted max-w-full border px-2 py-1"
      >
        <option value="auto">Automatic ({detected?.label ?? 'Plain text'})</option>
        <option value="plaintext">Plain text</option>
        {#each syntaxes as syntax}
          <option value={syntax.id}>{syntax.label}</option>
        {/each}
      </select>
    </label>
    <PreferenceField preferenceKey="highlightCode" compact disabled={large} />
    <PreferenceField preferenceKey="wrapCodeLines" compact />
    <PreferenceField preferenceKey="showLineNumbers" compact disabled={large} />
    <Button
      variant="ghost"
      size="sm"
      class="ml-auto h-7 gap-1.5 px-2 text-xs"
      aria-label="Copy code"
      title="Copy original code"
      disabled={copyState === 'copying'}
      onclick={copyCode}
    >
      {#if copyState === 'copied'}<Check class="size-3.5" />{:else}<Copy class="size-3.5" />{/if}
      {copyState === 'copied' ? 'Copied' : copyState === 'copying' ? 'Copying…' : 'Copy'}
    </Button>
    <span aria-live="polite" class="sr-only">{copyState === 'copied' ? 'Code copied.' : ''}</span>
    {#if copyState === 'error'}
      <p role="alert" class="w-full">Could not copy. Select the code and copy it manually.</p>
    {/if}
  </div>
  {#if large}<p role="status" class="text-text-brand-muted text-xs">
      Large file. Showing plain text.
    </p>
  {:else if failed}<p role="status" class="text-text-brand-muted text-xs">
      Highlighting unavailable. Showing plain text.
    </p>{/if}
  <pre
    class="border-border-brand-muted text-text-brand font-fira dark:bg-page-bg m-0 max-w-full overflow-x-auto border bg-white p-3 text-xs leading-normal"
    class:no-wrap={wrapCodeLines() === false}
    class:numbered
    style:--gutter-width={`${String(lines.length).length + 2}ch`}><code
      >{#if !large && (tokens || numbered)}{#each lines as line, index}<span
            class="code-line"
            data-line-number={numbered ? index + 1 : undefined}
            >{#if tokens}{#each tokens[index] as token}<span
                  class="code-token"
                  style:--code-light={token.htmlStyle?.color}
                  style:--code-dark={token.htmlStyle?.['--shiki-dark']}>{token.content}</span
                >{/each}{:else}{line}{/if}{endings[index] ?? ''}</span
          >{/each}{:else}{data.text}{/if}</code
    ></pre>
</section>

<style>
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    tab-size: 4;
  }
  pre.no-wrap {
    white-space: pre;
    overflow-wrap: normal;
  }
  code {
    display: block;
    padding: 0;
    background: transparent;
    font: inherit;
  }
  .no-wrap code {
    width: max-content;
    min-width: 100%;
  }
  .code-line {
    display: block;
    position: relative;
    min-height: 1lh;
  }
  .numbered .code-line {
    padding-left: var(--gutter-width);
  }
  .numbered .code-line::before {
    content: attr(data-line-number);
    position: absolute;
    left: 0;
    width: calc(var(--gutter-width) - 1ch);
    text-align: right;
    user-select: none;
    color: var(--color-text-brand-muted);
  }
  .code-token {
    color: var(--code-light);
  }
  :global(.dark) .code-token {
    color: var(--code-dark);
  }
</style>
