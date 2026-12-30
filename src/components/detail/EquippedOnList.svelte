<script lang="ts">
  import { itemLabel } from "../../lib/itemLabel.js";
  import { tr, type MessageKey } from "../../lib/i18n.js";
  import { itemDb } from "../../stores/data.js";
  import { describeEquippedOn, type GearUse } from "../../lib/inventory/equippedOn.js";

  const EQUIPPED_ON_KEYS = {
    warframes: "mastery.category.warframes",
    weapons: "syndicates.category.weapons",
    companions: "mastery.category.companions",
    other: "syndicates.category.other",
  } as const satisfies Record<string, MessageKey>;

  export let equippedOn: readonly GearUse[] = [];
  export let equippedRank: number | null = null;

  $: equippedOnGroups = describeEquippedOn(equippedOn, $itemDb || {});
</script>

<div data-equipped-on>
  {#if equippedRank !== null}
    <div class="mb-2 text-xs text-text-muted" data-equipped-on-rank={equippedRank}>
      {$tr("common.rank")}
      {equippedRank}
    </div>
  {/if}
  {#each equippedOnGroups as group (group.kind)}
    <div class="detail-section" data-equipped-on-group={group.kind}>
      <h3>{$tr(EQUIPPED_ON_KEYS[group.kind])}</h3>
      <ul class="m-0 list-none p-0 text-sm text-text-secondary">
        {#each group.rows as row}
          <li
            class="flex items-center justify-between gap-2 border-b border-dashed border-border-subtle py-1.5 last:border-b-0"
          >
            <span>{itemLabel(row)}</span>
            <span class="comp-count" title={$tr("detail.equippedOnBuilds")}>{row.configs}</span>
          </li>
        {/each}
      </ul>
    </div>
  {/each}
</div>
