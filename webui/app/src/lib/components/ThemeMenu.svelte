<script lang="ts">
  import * as DropdownMenu from '@nogon/components/ui/dropdown-menu';
  import { Monitor, Moon, Sun } from '@lucide/svelte';
  import { getPreferences } from '#lib/preferences.svelte.js';
  import { preferenceFields, preferenceValueLabel } from '#lib/preferences.js';
  import PreferenceStatus from './PreferenceStatus.svelte';

  const preferences = getPreferences();
  const theme = $derived(preferences.read('theme'));
  const themeIcons = { system: Monitor, light: Sun, dark: Moon };

  const themeMenuItem =
    'font-space text-text-brand-muted focus:bg-muted-surface focus:text-text-brand cursor-pointer rounded-none py-2 text-xs font-semibold tracking-wider uppercase';
</script>

<DropdownMenu.Label
  class="font-space text-text-brand-muted px-3 pt-2 pb-1 text-[10px] font-bold tracking-widest uppercase"
>
  Appearance
</DropdownMenu.Label>
<DropdownMenu.RadioGroup
  aria-label="Appearance"
  value={theme.overridden ? theme.value : ''}
  onValueChange={(value) => preferences.select('theme', value)}
>
  <DropdownMenu.RadioItem class={themeMenuItem} value="" disabled={!preferences.editable}>
    Use instance default ({preferenceValueLabel('theme', theme.defaultValue)})
  </DropdownMenu.RadioItem>
  {#each preferenceFields.theme.options as option (option.value)}
    {@const Icon = themeIcons[option.value]}
    <DropdownMenu.RadioItem
      class={themeMenuItem}
      value={option.value}
      disabled={!preferences.editable}
    >
      <Icon class="size-4" />
      {option.label}
    </DropdownMenu.RadioItem>
  {/each}
</DropdownMenu.RadioGroup>
<PreferenceStatus preferenceKey={theme.saveStatus ? 'theme' : undefined} />
