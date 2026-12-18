<script lang="ts">
  import { sortConfigs, sort_key } from "./Sorter";
  import { matches, filter_value, searchText } from "./Filter";
  import Sorter from "./Sorter.svelte";
  import { onDestroy, onMount } from "svelte";
  import type { Config } from "../lib/schemas";
  import Filter from "./Filter.svelte";
  import {
    type CloudHits,
    type ConfigManager,
    createConfigManager,
  } from "../lib/configmanager/ConfigManager";
  import { writable } from "svelte/store";
  import ConfigCardBrowser from "./ConfigCardBrowser.svelte";
  import {
    MeltCheckbox,
    MoltenPushButton,
    tooltip,
  } from "@intechstudio/grid-uikit";
  import configuration from "../../Configuration.json";

  let selectedConfigIndex: number | undefined = undefined;

  let configManager: ConfigManager | undefined = undefined;
  let configs: Config[] = [];
  let filteredConfigs: Config[] = [];

  let selectedComponentTypes: string[] = [];

  let isSearchSortingShows = false;

  onMount(async () => {
    configManager = createConfigManager({
      next: (newConfigs) => {
        newConfigs.sort((a, b) => {
          let ai = configs.findIndex((e) => e.id === a.id);
          let bi = configs.findIndex((e) => e.id === b.id);
          return ai - bi;
        });
        configs = newConfigs;
      },
    });
  });

  onDestroy(() => {
    configManager?.cancel();
    configManager = undefined;
  });

  // Cloud configs are searched by the server, once typing pauses.
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  $: {
    const q = searchText($filter_value);
    const manager = configManager;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => manager?.searchCloud(q), 300);
  }
  const noHits = writable<CloudHits | undefined>(undefined);
  $: cloudHitsStore = configManager?.cloudHits ?? noHits;

  $: {
    filteredConfigs = sortConfigs(
      configs.filter((e) => matches(e, $filter_value, $cloudHitsStore)),
      $sort_key,
    );
  }
</script>

<div id="main">
  <div class="filters-row">
    <div class="filter-checkbox">
      <MeltCheckbox
        bind:target={isSearchSortingShows}
        title="Show Filters"
        style="transparent"
      />
    </div>
    {#if isSearchSortingShows}
      <Filter />
      <Sorter />
    {/if}
  </div>

  <div class="configs-grid">
    {#each filteredConfigs as config, index (config.id)}
      <ConfigCardBrowser
        on:click={() => {
          selectedConfigIndex = index;
          // A click fetches the description of a light entry.
          configManager?.complete(config).catch((e) => console.warn(e));
        }}
        isSelected={index === selectedConfigIndex}
        data={{
          ...config,
          selectedComponentTypes: selectedComponentTypes,
        }}
      >
        <svelte:fragment slot="import-config-browser-button">
          <div
            use:tooltip={{
              instant: true,
              text: `Import "${config.name}" into Grid Editor`,
            }}
          >
            <MoltenPushButton
              text="Import"
              style="accept"
              click={() => {
                const configLinkUrl =
                  `${configuration.DEEPLINK_PROTOCOL_NAME}://?config-link=` +
                  config.id;
                window.open(configLinkUrl, "_self");
              }}
            />
          </div>
        </svelte:fragment>
      </ConfigCardBrowser>
    {/each}
  </div>
</div>

<style>
  /* Main container */
  #main {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    position: relative;
    z-index: 0;
    overflow: hidden;
  }

  .filter-checkbox {
    flex-shrink: 0;
    white-space: nowrap;
  }

  /* Filters row */
  .filters-row {
    display: flex;
    flex-direction: row;
    align-items: center;
    width: 100%;
    gap: 0.5rem; /* gap-2 */
  }

  /* Configs grid */
  .configs-grid {
    overflow-y: auto;
    width: 100%;
    height: 100%;
    padding: 0.5rem; /* p-2 */
    display: grid;
    grid-template-columns: repeat(1, 1fr);
    grid-auto-flow: row;
    gap: 1rem; /* gap-4 */
  }

  @container (min-width: 768px) {
    /* md:grid-cols-2 */
    .configs-grid {
      grid-template-columns: repeat(2, 1fr);
    }
  }

  @container (min-width: 1024px) {
    /* lg:py-8 and lg:grid-cols-3 */
    .configs-grid {
      padding-top: 2rem;
      padding-bottom: 2rem;
      grid-template-columns: repeat(3, 1fr);
    }
  }
</style>
