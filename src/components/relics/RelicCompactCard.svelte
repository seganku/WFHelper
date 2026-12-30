<script lang="ts">
  import { showMasteredBadges, showOwnedParentBadges } from "../../stores/preferences.js";
  import { itemLabel } from "../../lib/itemLabel.js";
  import ItemImage from "../ItemImage.svelte";
  import MarketMetricStrip from "../MarketMetricStrip.svelte";
  import RewardMarkSwatch from "./RewardMarkSwatch.svelte";
  import {
    fissureTierClass,
    QUALITY_MODES,
    RELIC_ICON_PATHS,
    RELIC_QUALITY_SHORT_KEY,
  } from "../../lib/relic.js";
  import { itemMarksFor, sharedPartMasteryResolver } from "../../lib/parentMastery.js";
  import { itemDb, foundryData } from "../../stores/data.js";
  import { masteryData } from "../../stores/mastery.js";
  import { tr, type MessageKey } from "../../lib/i18n.js";
  import type { RelicGroup, RelicQuality, RelicReward } from "../../types/relics.js";
  import type { RelicQualityMode } from "../../stores/relics.js";
  import type { RewardMark } from "../../lib/relic/rewardNeed.js";

  import type { RelicNeedLevel } from "../../../config/shared/relicNeed.js";
  import { formatNeedChance } from "../../lib/relic/relicNeed.js";
  import { relicVarziaHint } from "../../lib/relic/relicDropLocations.js";
  import { relicSearchRewardKey } from "../../../config/shared/relicSearch.js";

  interface RowEvData {
    plat: number | null;
    ducat: number | null;
    ratio: number | null;
    cls: "has-value" | "loading" | "no-data";
  }

  export let group: RelicGroup;
  export let qualityMode: RelicQualityMode;
  export let selectedOwned: RelicQuality | null;
  export let selected: RowEvData;
  export let needLevel: RelicNeedLevel | null;
  export let chance: number | null;
  /** The gold part's price, passed only while the list is sorted by it, so the
   *  number the order follows is on the card. */
  export let goldPlat: number | null = null;
  export let showGoldPlat = false;
  export let squadSize: number;
  export let varziaStockKnown = true;
  /** Varzia sells this relic this week. */
  export let varzia = false;
  export let rewardIcons: RelicReward[] = [];
  export let highlightedRewardKey: string | null = null;
  export let plain = false;
  export let ownedCount: (group: RelicGroup, quality: RelicQuality) => number;
  export let rewardMark: (reward: RelicReward) => RewardMark;
  export let rewardIconSrc: (reward: RelicReward) => string | null;
  export let rewardTooltip: (reward: RelicReward) => string;
  export let setOwnedQuality: (group: RelicGroup, quality: RelicQuality) => void;
  export let openRelic: (group: RelicGroup) => void;

  const RELIC_QUALITY_COLUMNS = QUALITY_MODES;
  const RELIC_QUALITY_LABEL_KEY: Record<RelicQuality, MessageKey> = {
    intact: "relics.quality.intact",
    exceptional: "relics.quality.exceptional",
    flawless: "relics.quality.flawless",
    radiant: "relics.quality.radiant",
  };
  $: varziaHint = relicVarziaHint(group, varzia, $tr);
  $: RELIC_QUALITY_LABEL = {
    intact: $tr(RELIC_QUALITY_LABEL_KEY.intact),
    exceptional: $tr(RELIC_QUALITY_LABEL_KEY.exceptional),
    flawless: $tr(RELIC_QUALITY_LABEL_KEY.flawless),
    radiant: $tr(RELIC_QUALITY_LABEL_KEY.radiant),
  };
  $: RELIC_QUALITY_SHORT = {
    intact: $tr(RELIC_QUALITY_SHORT_KEY.intact),
    exceptional: $tr(RELIC_QUALITY_SHORT_KEY.exceptional),
    flawless: $tr(RELIC_QUALITY_SHORT_KEY.flawless),
    radiant: $tr(RELIC_QUALITY_SHORT_KEY.radiant),
  };

  $: rewardMarks = rewardIcons.map((reward) => rewardMark(reward));
  $: partMastery = sharedPartMasteryResolver($itemDb, $masteryData, $foundryData);
  // Keep $tr in this reactive statement so tooltip marks follow language changes.
  $: rewardTitles = rewardIcons.map((reward) => {
    const marks = itemMarksFor(partMastery({ name: reward.name }));
    const mark = rewardMark(reward);
    return [
      rewardTooltip(reward),
      ...(mark === "held" ? [$tr("relics.rewardHeld")] : []),
      ...(mark === "notNeeded" ? [$tr("relics.rewardNotNeeded")] : []),
      ...($showMasteredBadges && marks.mastered ? [$tr("common.mastered")] : []),
      ...($showOwnedParentBadges && marks.crafted ? [$tr("common.parentItemOwned")] : []),
    ].join(" · ");
  });

  $: tierClass = fissureTierClass(group.tier);
  $: iconSrc = group.imageUrl || RELIC_ICON_PATHS[tierClass] || RELIC_ICON_PATHS.default;

  $: qualityHeader =
    qualityMode === "owned"
      ? selectedOwned
        ? $tr("relics.selectedEv", { quality: RELIC_QUALITY_LABEL[selectedOwned] })
        : $tr("relics.selectedEvOwned")
      : $tr("relics.selectedEv", { quality: RELIC_QUALITY_LABEL[qualityMode] });

  function fallbackIconForTier(): string {
    return RELIC_ICON_PATHS[tierClass] || RELIC_ICON_PATHS.default;
  }

  function onRelicIconError(event: Event): void {
    const img = event.currentTarget as HTMLImageElement | null;
    if (!img) return;
    const fallback = fallbackIconForTier();
    if (!img.src.endsWith(fallback)) {
      img.src = fallback;
    }
  }
</script>

<div class="relic-compact-card" class:plain>
  <button
    type="button"
    class="relic-compact-head flex min-w-0 flex-nowrap items-center gap-1.5 w-full border-0 p-0 m-0 bg-transparent text-inherit text-left cursor-pointer"
    on:click={() => openRelic(group)}
  >
    <span class="inline-flex items-center justify-center w-10 shrink-0">
      <span
        class="relic-icon"
        class:lith={tierClass === "lith"}
        class:meso={tierClass === "meso"}
        class:neo={tierClass === "neo"}
        class:axi={tierClass === "axi"}
        class:requiem={tierClass === "requiem"}
      >
        <img
          class="relic-icon-img"
          src={iconSrc}
          alt={group.name}
          loading="lazy"
          on:error={onRelicIconError}
        />
      </span>
    </span>

    <!-- No min-w-0: it let this column fall under the vaulted tag's own width,
         and the tag then overflowed right into the price. The name's ellipsis
         yields instead. -->
    <span class="flex flex-1 basis-24 flex-col gap-1">
      <span
        class="relic-row-name overflow-hidden text-ellipsis whitespace-nowrap font-display text-xl font-semibold tracking-[0.01em]"
        >{group.name}</span
      >
      <span class="flex flex-wrap items-center gap-1">
        <span class="relic-status-tag" class:vaulted={group.vaulted}>
          {group.vaulted ? $tr("common.vaulted") : $tr("common.unvaulted")}
        </span>
        {#if varziaHint}
          <span class="relic-varzia-tag" title={varziaHint} data-relic-varzia>
            {$tr("relics.card.varzia")}
          </span>
        {/if}
      </span>
    </span>

    <!-- shrink-0 keeps the nowrap strip inside this column; min-w-0 let it
         shrink underneath and the numbers spilled left onto the tag. -->
    <span class="ml-auto flex shrink-0 flex-col items-end gap-0.5">
      <span
        class="relic-compact-block-label max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-right font-display text-[0.65rem] tracking-[0.06em] uppercase text-text-secondary"
        >{qualityHeader}</span
      >
      <MarketMetricStrip
        platinum={selected.plat != null ? selected.plat.toFixed(1) : null}
        ducats={selected.ducat != null ? selected.ducat.toFixed(1) : null}
        ratio={selected.ratio != null ? selected.ratio.toFixed(1) : null}
        state={selected.cls}
        size="compact"
        wrap={false}
        justify="end"
      />
    </span>
  </button>

  {#if showGoldPlat}
    <span class="relic-status-tag" data-relic-gold-plat>
      {goldPlat != null
        ? $tr("relics.goldPartValue", { plat: goldPlat.toFixed(0) })
        : $tr("relics.goldPartNoPrice")}
    </span>
  {/if}

  {#if needLevel && chance != null}
    {@const tooltip = $tr("relics.need.tooltip", { n: squadSize })}
    <span
      class="relic-status-tag"
      title={varziaStockKnown ? tooltip : `${tooltip} ${$tr("relics.need.varziaUnknown")}`}
    >
      {$tr(`relics.need.${needLevel}`)} · {formatNeedChance(chance)}
    </span>
  {/if}

  <span class="relic-reward-preview-row grid grid-cols-6 gap-1">
    {#each rewardIcons as reward, rewardIndex}
      <RewardMarkSwatch
        mark={rewardMarks[rewardIndex]}
        highlighted={highlightedRewardKey !== null &&
          relicSearchRewardKey(reward) === highlightedRewardKey}
        cls="relic-reward-preview-icon"
        title={rewardTitles[rewardIndex]}
      >
        <ItemImage
          src={rewardIconSrc(reward)}
          alt={itemLabel(reward)}
          cls="relic-reward-preview-img"
        />
      </RewardMarkSwatch>
    {/each}
  </span>

  <span
    data-tour="relic-tiers"
    class="relic-quality-inline-counts ml-0 inline-grid grid-cols-4 w-full min-w-0 justify-stretch gap-0.5"
  >
    {#each RELIC_QUALITY_COLUMNS as quality}
      {@const count = ownedCount(group, quality)}
      <button
        type="button"
        class="relic-quality-inline-pill inline-flex w-full min-w-0 cursor-pointer appearance-none flex-row items-center justify-center gap-1 whitespace-nowrap rounded-[var(--radius-md)] border border-[color-mix(in_oklab,var(--info)_36%,transparent)] bg-[color-mix(in_oklab,var(--info)_14%,var(--bg-base))] px-1 py-0.5 font-display text-xs font-bold tracking-[0.02em] text-[color-mix(in_oklab,var(--text-secondary)_88%,white)]"
        class:emptyCount={count === 0}
        class:notSelectable={qualityMode !== "owned" || count === 0}
        class:active={qualityMode === "owned" && selectedOwned === quality}
        on:click|stopPropagation={() => {
          if (qualityMode === "owned" && count > 0) {
            setOwnedQuality(group, quality);
          }
        }}
      >
        <span class="leading-none normal-case opacity-95">{RELIC_QUALITY_SHORT[quality]}:</span>
        <span
          class="relic-quality-inline-value text-xs leading-none tracking-[0.02em] text-[color-mix(in_oklab,var(--info)_76%,white)]"
          class:emptyCount={count === 0}>{count}</span
        >
      </button>
    {/each}
  </span>
</div>

<style>
  .relic-compact-card {
    width: 100%;
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-xl);
    background:
      radial-gradient(
        circle at 14% 30%,
        color-mix(in oklab, var(--accent) 20%, transparent) 0%,
        transparent 52%
      ),
      linear-gradient(
        180deg,
        color-mix(in oklab, var(--bg-surface) 88%, black) 0%,
        color-mix(in oklab, var(--bg-base) 94%, black) 100%
      );
    padding: 0.6rem;
    cursor: default;
    text-align: left;
    color: var(--text-primary);
    font: inherit;
    transition:
      border-color 0.14s ease,
      background 0.14s ease,
      transform 0.14s ease;
  }
  .relic-compact-card:hover {
    border-color: var(--border-strong);
    background:
      radial-gradient(
        circle at 14% 30%,
        color-mix(in oklab, var(--accent) 30%, transparent) 0%,
        transparent 56%
      ),
      linear-gradient(
        180deg,
        color-mix(in oklab, var(--bg-raised) 86%, black) 0%,
        color-mix(in oklab, var(--bg-base) 92%, black) 100%
      );
    transform: translateY(-1px);
  }
  .relic-compact-card.plain {
    background: var(--ui-panel-bg);
  }
  .relic-compact-card.plain:hover {
    background: var(--bg-hover);
  }
  .relic-compact-card :global(.relic-icon) {
    width: 1.85rem;
    height: 1.85rem;
  }
  .relic-compact-card :global(.relic-icon-img) {
    transform: scale(1.06);
  }

  /* Info-blue, not success-green: owned reward icons already use --success. */
  .relic-status-tag {
    width: fit-content;
    border: 1px solid color-mix(in oklab, var(--info) 44%, transparent);
    border-radius: var(--radius-sm);
    background: color-mix(in oklab, var(--info) 14%, transparent);
    color: color-mix(in oklab, var(--info) 84%, white);
    padding: 0.08rem 0.32rem;
    font-family: var(--font-display);
    font-size: 0.62rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    line-height: 1.2;
  }
  .relic-varzia-tag {
    width: fit-content;
    border: 1px solid color-mix(in oklab, var(--success) 40%, transparent);
    border-radius: var(--radius-sm);
    background: color-mix(in oklab, var(--success) 13%, transparent);
    color: color-mix(in oklab, var(--success) 82%, white);
    padding: 0.08rem 0.32rem;
    font-family: var(--font-display);
    font-size: 0.62rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    line-height: 1.2;
    cursor: help;
  }
  .relic-status-tag.vaulted {
    border-color: color-mix(in oklab, var(--danger) 38%, transparent);
    background: color-mix(in oklab, var(--danger) 13%, transparent);
    color: color-mix(in oklab, var(--danger) 82%, white);
  }

  .relic-quality-inline-pill.active {
    border-color: color-mix(in oklab, var(--accent) 62%, transparent);
    background: color-mix(in oklab, var(--accent) 22%, var(--bg-base));
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--accent) 28%, transparent);
  }
  .relic-quality-inline-pill.emptyCount {
    color: var(--text-muted);
    opacity: 0.9;
  }
  .relic-quality-inline-pill.notSelectable {
    cursor: default;
    opacity: 0.86;
  }
  .relic-quality-inline-value.emptyCount {
    color: var(--text-muted);
  }

  @media (max-width: 800px) {
    .relic-row-name {
      font-size: 0.94rem;
    }
    .relic-reward-preview-row {
      gap: 0.22rem;
    }
    .relic-quality-inline-counts {
      margin-left: 0;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      justify-content: stretch;
    }
  }
</style>
