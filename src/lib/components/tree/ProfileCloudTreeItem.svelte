<script lang="ts" context="module">
  export interface ProfileCloudCardData {
    type: string;
    name: string;
    syncStatus: "synced" | "local" | "cloud";
    modifiedAt: Date;
  }
</script>

<script lang="ts">
  import {
    type AbstractItemData,
    type AbstractTreeNode,
  } from "./TreeNode.svelte";
  import { createEventDispatcher } from "svelte";

  import {
    SvgIcon,
    contextTarget,
    type ContextMenuOptions,
  } from "@intechstudio/grid-uikit";
  const dispatch = createEventDispatcher();

  export let selected: boolean;
  export let compatible: boolean;
  export let expanded: boolean;
  export let item: AbstractTreeNode<WithProfileCloudData>;
  export let itemProps: any;
  export let itemFunction: any;
  export let ctxOptions: ContextMenuOptions = { items: [] };
  export let editing: boolean = false;

  type WithProfileCloudData<T = unknown> = T & ProfileCloudCardData;

  let data: ProfileCloudCardData;
  $: data = ($item.data as AbstractItemData<WithProfileCloudData>).item;
  $: inCloud = data.syncStatus === "cloud" || data.syncStatus === "synced";
  $: onComputer = data.syncStatus === "local" || data.syncStatus === "synced";

  function handleDragStart(e: DragEvent) {
    dispatch("drag-start");
  }

  function handleDragEnd(e: DragEvent) {
    dispatch("drag-end");
  }

  function handleClick(e: MouseEvent) {
    dispatch("click");
  }

  function handleContextMenu(e: MouseEvent) {
    dispatch("contextmenu");
  }
</script>

<svelte:element
  this={editing ? "div" : "button"}
  id={$item.id}
  data-testid="config-item"
  data-config-id={$item.id}
  class="{selected ? 'border-selected' : 'border-unselected'} button"
  draggable={editing ? "false" : "true"}
  use:contextTarget={editing ? { items: [] } : ctxOptions}
  on:click={editing ? undefined : handleClick}
  on:contextmenu={editing ? undefined : handleContextMenu}
  on:dragstart={editing ? undefined : handleDragStart}
  on:dragend={editing ? undefined : handleDragEnd}
>
  <div class="status-indicator">
    <div
      data-testid="indicator-cloud"
      data-lit={inCloud}
      class={inCloud ? "status-cloud" : "status-inactive"}
    />
    <div
      data-testid="indicator-local"
      data-lit={onComputer}
      class={onComputer ? "status-local" : "status-inactive"}
    />
  </div>
  <SvgIcon
    fill="var(--foreground-muted)"
    iconPath={$item.children.length > 0 ? "overlay_02" : "overlay_03"}
  />
  <div class="button-content" class:expanded>
    {#if editing}
      <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
      <div class="edit-content" on:keydown|stopPropagation>
        <slot name="edit-content" />
      </div>
    {:else}
      <span class="button-label" class:label-incompatible={compatible}>
        <slot name="button-label">
          {data.name}
        </slot>
      </span>
      <span class="modified-date">{data.modifiedAt.toLocaleDateString()}</span>
      <div
        class="type-label
          {compatible ? 'type-compatible' : 'type-incompatible'}"
      >
        <slot name="type-label">{data.type}</slot>
      </div>
    {/if}
    {#if $item.children.length > 0}
      <div
        class="trigger-container"
        use:itemFunction
        {...itemProps}
        on:click|stopPropagation
      >
        <svg
          width="14"
          height="11"
          class:collapsed={!expanded}
          viewBox="0 0 14 11"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path d="M6.99968 11L0.9375 0.5L13.0619 0.500001L6.99968 11Z" />
        </svg>
      </div>
    {/if}
  </div>
</svelte:element>

<style>
  .button {
    container-type: inline-size;
    display: flex;
    flex-direction: row;
    gap: 0.5rem;
    align-items: center;
    width: 100%;
    border-width: 1px;
    min-height: 2em;
    padding: 0;
    background-color: transparent;
  }
  .button-content {
    color: var(--foreground-muted);
  }
  .button-content.expanded {
    font-weight: bolder;
    color: var(--foreground);
  }

  .button:hover {
    background-color: var(--background);
  }

  .border-selected {
    background-color: var(--background);
    font-weight: bolder;
    border-color: #10b981;
  }

  .border-selected > .button-content {
    color: var(--foreground);
  }
  .border-unselected {
    border-color: transparent;
  }

  .status-indicator {
    width: 0.25rem;
    height: 100%;
    display: grid;
    grid-template-rows: repeat(2, 1fr);
  }

  .status-cloud {
    background-color: #6ee7b7;
    width: 100%;
    height: 100%;
  }

  .status-local {
    background-color: #10b981;
    width: 100%;
    height: 100%;
  }

  .status-inactive {
    background-color: rgba(16, 185, 129, 0.1);
    width: 100%;
    height: 100%;
  }

  .button-content {
    padding-left: 0.5rem;
    padding-top: 0.25rem;
    padding-bottom: 0.25rem;
    display: grid;
    grid-template-columns: 1fr auto auto auto;
    gap: 0.25rem;
    width: 100%;
    align-items: center;
  }

  .button-label {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: left;
  }

  .edit-content {
    grid-column: 1 / span 3;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }

  .label-incompatible {
    opacity: 0.75;
  }

  .type-label {
    color: var(--foreground-muted);
    font-size: inherit;
    padding: 0.125rem 0.5rem;
    border-width: 1px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .type-compatible {
    opacity: 1;
    border-color: rgba(255, 255, 255, 0.1);
    background-color: rgba(255, 255, 255, 0.1);
  }

  .type-incompatible {
    opacity: 0.75;
    border-color: transparent;
    text-decoration: line-through;
  }

  .modified-date {
    color: var(--foreground-muted);
    font-size: 0.75rem;
    white-space: nowrap;
  }

  @container (max-width: 400px) {
    .modified-date {
      display: none;
    }
  }

  .trigger-container {
    margin-right: 0.5rem;
  }

  svg.collapsed {
    transform: rotate(-90deg);
  }

  .trigger-container {
    fill: var(--foreground-muted);
  }
  .trigger-container:hover {
    fill: var(--foreground);
  }
</style>
