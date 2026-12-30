<script lang="ts">
  import { itemLabel } from "../../lib/itemLabel.js";
  import { itemMarksFor, sharedPartMasteryResolver } from "../../lib/parentMastery.js";
  import { masteryData } from "../../stores/mastery.js";
  import {
    showMasteredBadges,
    showOwnedParentBadges,
    showVaultedBadges,
  } from "../../stores/preferences.js";
  import { activeComponent, openItemCraftingTree, openRelicDetailed } from "../../stores/modals.js";
  import { relicDb } from "../../stores/relics.js";
  import { itemDb, componentOwnership, inventoryData, foundryData } from "../../stores/data.js";
  import { enrichComponents } from "../../lib/componentResolution.js";
  import { buildParsedItemFromDb } from "../../lib/parsedItemFromDb.js";
  import { detailedRelicFor } from "../../lib/relic/relicView.js";
  import { resolveDrops } from "../../lib/resolveDrops.js";
  import DropsList from "../DropsList.svelte";
  import RelicViewSwitch from "../../modals/RelicViewSwitch.svelte";
  import ArchonShardPips from "../archon/ArchonShardPips.svelte";
  import PetGenetics from "./PetGenetics.svelte";
  import BaroLastSeen from "../world/BaroLastSeen.svelte";
  import { baroLastSeen, loadBaroHistory } from "../../stores/baro.js";
  import { worldData } from "../../stores/world.js";
  import {
    archonShardColorKey,
    archonShardDisplaySlots,
    archonShardUpgradeLabel,
  } from "../../lib/inventory/archonShards.js";
  import { archonShardsBySuit } from "../../stores/archonShards.js";
  import { isUnownedRow } from "../../lib/inventory/modCollection.js";
  import { formatModEquippable } from "../../lib/inventory/modEquippable.js";
  import { parsePetGenetics } from "../../lib/inventory/petGenetics.js";
  import {
    inventorySafetyVerdicts,
    showsSafetyBadge,
    verdictFor,
  } from "../../stores/inventorySafety.js";
  import { componentUniqueNameAliases } from "../../../config/shared/componentNames.js";
  import { fallbackNameFromUniqueName } from "../../../config/shared/displayName.js";
  import { locale, tr } from "../../lib/i18n.js";
  import type { SafetyClaim } from "../../lib/inventory/safetyRules.js";
  import type { InventoryViewItem } from "../../lib/inventoryMarket.js";
  import type { ItemDbEntry, ParsedItem } from "../../types/inventory.js";

  export let item: InventoryViewItem;
  export let parsedItem: ParsedItem | null = null;
  export let onOpenParentItem: (() => void) | null = null;

  $: itemKey =
    parsedItem?.uniqueName || parsedItem?.internalName || item.uniqueName || item.internalName;
  $: dbEntry = itemKey ? ($itemDb || {})[itemKey] : null;
  $: unowned = isUnownedRow(item);
  $: partMastery = sharedPartMasteryResolver($itemDb, $masteryData, $foundryData);
  $: marks = itemMarksFor(parsedItem ? { ...parsedItem, ...partMastery(parsedItem) } : item);

  $: if (itemKey) void loadBaroHistory();
  $: voidTrader = $worldData?.voidTrader;
  $: voidTraderActivation = Date.parse(voidTrader?.activation ?? "");
  $: hasBaroRecord =
    !!itemKey &&
    ($baroLastSeen.has(itemKey) ||
      (voidTrader?.inventory?.some((entry) => entry.uniqueName === itemKey) === true &&
        Number.isFinite(voidTraderActivation) &&
        voidTraderActivation > 0 &&
        voidTraderActivation <= Date.now()));

  $: parentUniqueName = dbEntry?.isBuildComponent ? dbEntry.componentOf || null : null;
  $: parentEntry = parentUniqueName ? ($itemDb || {})[parentUniqueName] || null : null;

  $: treeRootKey = dbEntry?.recipe
    ? itemKey
    : dbEntry?.buildsProduct && ($itemDb || {})[dbEntry.buildsProduct]?.recipe
      ? dbEntry.buildsProduct
      : null;
  $: hasCraftingTree = !!treeRootKey;
  $: relicGroup = detailedRelicFor($relicDb, itemKey);

  $: itemDrops = resolveDrops(
    { ...(parsedItem?.drops ? { drops: parsedItem.drops } : {}), uniqueName: itemKey },
    $itemDb || {},
    $relicDb,
  );
  $: components = enrichComponents(
    parsedItem?.components || [],
    $componentOwnership,
    $itemDb || {},
    itemKey,
  );

  $: safetyTarget = parsedItem ?? item;
  $: safetyVerdict = !unowned ? verdictFor(safetyTarget, $inventorySafetyVerdicts) : null;
  $: reservations =
    safetyVerdict && showsSafetyBadge(safetyTarget, safetyVerdict)
      ? safetyVerdict.reservations.filter((reservation) => reservation.rule !== "equipped")
      : [];

  $: shardCopies = itemKey ? ($archonShardsBySuit.get(itemKey) ?? []) : [];
  $: petGenetics = parsePetGenetics($inventoryData);
  $: petSpecies = itemKey ? (petGenetics.bySpecies.get(itemKey) ?? []) : [];
  $: petPrints = itemKey ? (petGenetics.printsBySpecies.get(itemKey) ?? []) : [];

  $: isMod =
    item.inventoryGroup === "mods" || dbEntry?.category === "Mod" || dbEntry?.category === "Mods";
  $: isArcane =
    item.inventoryGroup === "arcanes" ||
    dbEntry?.category === "Arcane" ||
    dbEntry?.category === "Arcanes";
  $: isModOrArcane = isMod || isArcane;
  $: maxRankStats = dbEntry?.maxRankStats ?? [];
  $: equippableLabel = isMod ? formatModEquippable(dbEntry) : null;
  $: isPrime = parsedItem?.isPrime ?? item.isPrime;
  $: isVaulted = parsedItem?.vaulted ?? item.vaulted;
  $: status = parsedItem?.status ?? "";
  $: description = parsedItem?.description || dbEntry?.description || "";
  $: categoryLabel = parsedItem?.categoryLabel || item.categoryLabel || parsedItem?.category || "";
  $: displayName = parsedItem?.name ?? item.name;
  $: modularParts = parsedItem?.modularParts ?? [];

  function chainLabel(claim: SafetyClaim, db: Record<string, ItemDbEntry>): string {
    return claim.chain
      .map((uniqueName) => {
        for (const alias of componentUniqueNameAliases(uniqueName)) {
          const label = itemLabel(db[alias]);
          if (label) return label;
        }
        return fallbackNameFromUniqueName(uniqueName);
      })
      .join(" > ");
  }

  function openCraftingTreeModal(): void {
    const resolved =
      parsedItem ?? (dbEntry ? buildParsedItemFromDb(itemKey, dbEntry, $componentOwnership) : null);
    if (!resolved) return;
    openItemCraftingTree(resolved);
  }
</script>

<div class="flex flex-col gap-2" data-inspector-details>
  <div class="flex flex-wrap items-center gap-1.5">
    {#if isPrime}<span class="detail-tag prime">{$tr("common.prime")}</span>{/if}
    {#if $showVaultedBadges && isVaulted}<span class="detail-tag vaulted"
        >{$tr("common.vaulted")}</span
      >{/if}
    {#if $showMasteredBadges && (marks.mastered || status === "mastered")}
      <span class="detail-tag mastered" data-item-mark="mastered" title={$tr("common.mastered")}
        >{$tr("common.mastered")}</span
      >
    {/if}
    {#if $showOwnedParentBadges && marks.crafted}
      <span
        class="detail-tag crafted"
        data-item-mark="crafted"
        title={$tr("common.parentItemOwned")}>{$tr("common.parentOwned")}</span
      >
    {/if}
    {#if status === "progress"}<span class="detail-tag progress">{$tr("common.inProgress")}</span
      >{/if}
    {#if status === "missing"}<span class="detail-tag missing">{$tr("common.missing")}</span>{/if}
    {#if categoryLabel}
      <span class="detail-meta-inline" data-detail-category={parsedItem?.category || undefined}
        >{categoryLabel}</span
      >
    {/if}
    {#if parentEntry?.name && onOpenParentItem}
      <button
        type="button"
        class="cursor-pointer rounded border border-border-subtle bg-transparent px-1.5 py-0.5 text-xs text-text-secondary transition-colors duration-150 hover:border-accent hover:text-accent"
        title={$tr("common.open", { name: itemLabel(parentEntry) })}
        on:click={onOpenParentItem}
      >
        {$tr("common.partOf", { name: itemLabel(parentEntry) })}
      </button>
    {/if}
  </div>

  {#if hasCraftingTree || relicGroup}
    <div class="flex flex-wrap items-center gap-1.5">
      {#if hasCraftingTree}
        <button
          type="button"
          class="btn-secondary btn-sm whitespace-nowrap"
          data-inspector-crafting-tree
          on:click={openCraftingTreeModal}
        >
          {$tr("detail.craftingTree")}
        </button>
      {/if}
      {#if relicGroup}
        <RelicViewSwitch view="simple" onSwitch={() => openRelicDetailed(relicGroup)} />
      {/if}
    </div>
  {/if}

  {#if hasBaroRecord}
    <div
      class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-bg-soft px-2 py-1.5"
    >
      <span class="text-xs text-text-muted">{$tr("marketAlerts.kindBaro")}:</span>
      <BaroLastSeen uniqueName={itemKey} />
    </div>
  {/if}

  {#if isModOrArcane}
    {#if equippableLabel}
      <div
        class="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-bg-soft px-2.5 py-1.5 text-xs"
        data-inspector-equippable
      >
        <span class="text-text-muted">{$tr("detail.equippableOn")}:</span>
        <span class="font-display font-semibold text-text-primary">{equippableLabel}</span>
      </div>
    {/if}
    {#if maxRankStats.length > 0}
      <div class="detail-desc leading-relaxed" data-inspector-effect>
        <div class="mb-1 text-[11px] font-semibold uppercase tracking-wide text-text-muted">
          {$tr("detail.maxRankEffect")}
        </div>
        <ul class="m-0 list-none space-y-1 p-0 text-text-primary">
          {#each maxRankStats as line}
            <li>{line}</li>
          {/each}
        </ul>
      </div>
    {/if}
  {:else if description}
    <div class="detail-desc leading-relaxed" data-inspector-description>
      {description}
    </div>
  {/if}

  {#if components.length > 0}
    <div class="detail-section !mt-1">
      <h3>{$tr("detail.components")}</h3>
      <div class="detail-components flex flex-col">
        {#each components as comp}
          {@const needed = comp.itemCount || 1}
          {@const ownedCount = comp.built ?? comp.ownedCount ?? 0}
          {@const countClass =
            ownedCount >= needed
              ? "text-success"
              : ownedCount > 0 || comp.blueprintHeld
                ? "text-warning"
                : "text-danger"}
          <button
            type="button"
            class="-mx-1 flex w-full cursor-pointer appearance-none items-center justify-between gap-2 border-0 border-b border-dashed border-border-subtle bg-transparent px-1 py-1.5 text-left font-inherit text-sm text-text-secondary last:border-b-0 hover:rounded-[var(--radius-sm)] hover:bg-surface-hover hover:text-text-primary"
            on:click={() => activeComponent.set({ comp, parentName: displayName })}
          >
            <span class="min-w-0 truncate">{itemLabel(comp) || $tr("common.unknown")}</span>
            <span
              class="shrink-0 font-display text-xs font-semibold {countClass}"
              title={comp.blueprintHeld ? $tr("common.blueprintOwnedNotBuilt") : undefined}
              >{ownedCount}/{needed}</span
            >
          </button>
        {/each}
      </div>
    </div>
  {/if}

  {#if reservations.length > 0}
    <div class="detail-section !mt-1" data-reserved-section>
      <h3>{$tr("inventory.safety.reservedTitle")}</h3>
      <ul class="m-0 list-none p-0 text-sm text-text-secondary">
        {#each reservations as reservation}
          <li
            class="border-b border-dashed border-border-subtle py-1.5 last:border-b-0"
            data-safety-rule={reservation.rule}
          >
            <span class="flex items-center justify-between gap-2">
              <span>{$tr(reservation.reasonKey, reservation.params)}</span>
              <span class="shrink-0 font-display text-xs font-semibold text-warning"
                >{reservation.quantity}</span
              >
            </span>
            {#each reservation.claims || [] as claim}
              <span
                class="block text-xs text-text-muted"
                data-safety-claim={claim.chain.join(" > ")}
              >
                {$tr("inventory.safety.claim", {
                  chain: chainLabel(claim, $itemDb || {}),
                  count: claim.copies,
                })}
              </span>
            {/each}
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  {#if !unowned && shardCopies.length > 0}
    <div class="detail-section !mt-1" data-archon-slots>
      <h3>{$tr("archon.title")}</h3>
      {#each shardCopies as copy, copyIndex (copy.instanceId ?? copyIndex)}
        {#if shardCopies.length > 1}
          <div class="mt-1.5 text-xs font-semibold text-text-muted">
            {$tr("archon.copyLabel", { index: copyIndex + 1 })}
          </div>
        {/if}
        <ul class="m-0 list-none p-0 text-sm text-text-secondary">
          {#each archonShardDisplaySlots(copy.slots) as slot (slot.index)}
            <li
              class="flex items-center gap-2 border-b border-dashed border-border-subtle py-1.5 last:border-b-0"
            >
              <ArchonShardPips slots={[slot]} showEmpty size="md" />
              <span class="w-28 shrink-0 text-xs">
                {#if slot.color}
                  {slot.tauforged
                    ? `${$tr(archonShardColorKey(slot.color))} · ${$tr("archon.tauforged")}`
                    : $tr(archonShardColorKey(slot.color))}
                {:else if slot.filled}
                  {$tr("common.unknown")}
                {:else}
                  <span class="text-text-muted">{$tr("common.none")}</span>
                {/if}
              </span>
              <span class="min-w-0 truncate text-xs text-text-muted">
                {archonShardUpgradeLabel(slot.upgradeType)}
              </span>
            </li>
          {/each}
        </ul>
      {/each}
    </div>
  {/if}

  {#if !unowned && (petSpecies.length > 0 || petPrints.length > 0)}
    <div class="detail-section !mt-1" data-pet-genetics data-pet-species={itemKey}>
      <h3>{$tr("pet.title")}</h3>
      <PetGenetics pets={petSpecies} prints={petPrints} locale={$locale} />
    </div>
  {/if}

  {#if modularParts.length > 0}
    <div class="detail-section !mt-1">
      <h3>{$tr("detail.components")}</h3>
      <ul class="m-0 list-none p-0 text-sm text-text-secondary">
        {#each modularParts as part}
          <li class="border-b border-dashed border-border-subtle py-1.5 last:border-b-0">
            {part}
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  <DropsList drops={itemDrops} />
</div>
