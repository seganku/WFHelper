<script lang="ts">
  import { onMount } from "svelte";
  import { invoke, send } from "../lib/ipc.js";
  import ThemedButton from "./ThemedButton.svelte";
  import WfmRivenUnavailable from "./WfmRivenUnavailable.svelte";
  import ThemedInput from "./ThemedInput.svelte";
  import ThemedPanel from "./ThemedPanel.svelte";
  import ThemedSelect from "./ThemedSelect.svelte";
  import RivenPolarityIcon from "./RivenPolarityIcon.svelte";
  import RivenPolaritySelect from "./RivenPolaritySelect.svelte";
  import { isActiveOrderStatus } from "../../config/shared/wfmOrders.js";
  import type { WfmRivenUnavailableDetail } from "../../config/shared/wfmUnavailable.js";
  import {
    SPLICED_WFM_URL_NAMES,
    formatWfmStatValue,
  } from "../../config/shared/wfmRivenVocabulary.js";
  import type { RivenBestAttributes, WfmRivenListing, RivenStatOption } from "../types/ipc.js";
  import { tr, type MessageKey } from "../lib/i18n.js";
  import { rivenNameLabel } from "../lib/rivenLabels.js";
  import { gradeColor } from "../lib/rivenGradeColors.js";
  import {
    RIVEN_FINDER_TYPES,
    matchesRivenFinderType,
    matchesRivenPolarity,
    rivenFinderSlotCounts,
    rivenListingWhisper,
    type RivenFinderType,
  } from "../lib/rivenFinder.js";
  import { rivenStatNames, rivenWeaponLabels } from "../stores/data.js";
  import { addToast } from "../stores/toasts.js";

  interface AttrSlot {
    positive: boolean;
    selectedStat: string;
    required: boolean;
  }

  let weaponNames: string[] = $state([]);
  let statOptions: RivenStatOption[] = $state([]);
  let selectedWeapon = $state("");
  let weaponSearch = $state("");
  let bestAttrs = $state<RivenBestAttributes | null>(null);
  let rawResults: WfmRivenListing[] = $state([]);
  let searching = $state(false);
  let hasSearched = $state(false);
  let unavailableUrl = $state<string | null>(null);
  let unavailableDetail = $state<WfmRivenUnavailableDetail | null>(null);
  let showWeaponDropdown = $state(false);
  let attributeRequest = 0;
  let searchRequest = 0;

  let requireNegative = $state(false);
  let rivenType = $state<RivenFinderType>("");
  let selectedPolarity = $state("");
  let priceMin = $state("");
  let priceMax = $state("");
  let rerollsMin = $state("");
  let rerollsMax = $state("");
  let minSimilarity = $state("");
  let onlineIngameOnly = $state(true);
  let hideOnePlat = $state(false);
  let excludeAuctions = $state(false);

  let attrSlots: AttrSlot[] = $state([
    { positive: true, selectedStat: "", required: false },
    { positive: true, selectedStat: "", required: false },
    { positive: true, selectedStat: "", required: false },
    { positive: false, selectedStat: "", required: false },
  ]);

  const slotCounts = $derived(rivenFinderSlotCounts(rivenType));
  const visibleAttrSlots = $derived.by(() => [
    ...attrSlots.filter((s) => s.positive).slice(0, slotCounts.positives),
    ...attrSlots.filter((s) => !s.positive).slice(0, slotCounts.negatives),
  ]);

  // Spliced traits are always positive and can never roll as a curse.
  const negativeStatOptions = $derived(
    statOptions.filter((opt) => !SPLICED_WFM_URL_NAMES.has(opt.wfmUrlName)),
  );

  // The input shows the game-language name; selectedWeapon stays English for
  // warframe.market and the grader.
  function compactName(value: string): string {
    return value.toLowerCase().replace(/\s+/g, "");
  }

  function weaponLabel(name: string): string {
    return rivenNameLabel(name, $rivenWeaponLabels);
  }
  const selectedWeaponLabel = $derived(selectedWeapon ? weaponLabel(selectedWeapon) : "");

  const filteredWeapons = $derived.by(() => {
    if (!weaponSearch) return weaponNames.slice(0, 50);
    const q = compactName(weaponSearch);
    return weaponNames
      .filter((n) => compactName(n).includes(q) || compactName(weaponLabel(n)).includes(q))
      .slice(0, 50);
  });

  interface ScoredListing {
    listing: WfmRivenListing;
    similarity: number;
  }

  function sellerStatusKey(status: string): MessageKey {
    if (status === "ingame") return "common.inGame";
    if (status === "online") return "common.online";
    if (status === "offline") return "common.offline";
    if (status === "invisible") return "common.invisible";
    return "common.unknown";
  }

  const filteredResults = $derived.by((): ScoredListing[] => {
    const pMin = priceMin ? parseInt(priceMin, 10) : 0;
    const pMax = priceMax ? parseInt(priceMax, 10) : Infinity;
    const rMin = rerollsMin ? parseInt(rerollsMin, 10) : 0;
    const rMax = rerollsMax ? parseInt(rerollsMax, 10) : Infinity;

    const selectedPositive = visibleAttrSlots
      .filter((s) => s.positive && s.selectedStat)
      .map((s) => ({ urlName: s.selectedStat, required: s.required }));
    const selectedNegative = visibleAttrSlots
      .filter((s) => !s.positive && s.selectedStat)
      .map((s) => ({ urlName: s.selectedStat, required: s.required }));
    const totalSelected = selectedPositive.length + selectedNegative.length;

    const requiredPos = selectedPositive.filter((s) => s.required);
    const requiredNeg = selectedNegative.filter((s) => s.required);

    const scored: ScoredListing[] = [];

    for (const r of rawResults) {
      const price = r.buyoutPrice ?? r.startingPrice ?? r.platinum;
      if (price < pMin || price > pMax) continue;
      if (r.rerolls < rMin || r.rerolls > rMax) continue;
      if (requireNegative && !r.stats.some((s) => !s.positive)) continue;
      if (!matchesRivenFinderType(r.stats, rivenType)) continue;
      if (!matchesRivenPolarity(r.polarity, selectedPolarity)) continue;
      if (onlineIngameOnly && !isActiveOrderStatus(r.sellerStatus)) continue;
      if (hideOnePlat && price <= 1) continue;
      if (excludeAuctions && r.isDirectSell === false) continue;

      const listingPosSlugs = new Set(r.stats.filter((s) => s.positive).map((s) => s.urlName));
      const listingNegSlugs = new Set(r.stats.filter((s) => !s.positive).map((s) => s.urlName));

      let failsRequired = false;
      for (const sel of requiredPos) {
        if (!listingPosSlugs.has(sel.urlName)) {
          failsRequired = true;
          break;
        }
      }
      if (!failsRequired) {
        for (const sel of requiredNeg) {
          if (!listingNegSlugs.has(sel.urlName)) {
            failsRequired = true;
            break;
          }
        }
      }
      if (failsRequired) continue;

      // Calculate similarity: % of ALL selected stats (required + optional) present.
      const simMin = minSimilarity ? parseInt(minSimilarity, 10) : 0;
      if (totalSelected === 0) {
        if (100 >= simMin) scored.push({ listing: r, similarity: 100 });
      } else {
        let matches = 0;
        for (const sel of selectedPositive) {
          if (listingPosSlugs.has(sel.urlName)) matches++;
        }
        for (const sel of selectedNegative) {
          if (listingNegSlugs.has(sel.urlName)) matches++;
        }
        const sim = Math.round((matches / totalSelected) * 100);
        if (sim > 0 && sim >= simMin) {
          scored.push({ listing: r, similarity: sim });
        }
      }
    }

    // Sort: similarity desc, then price asc
    scored.sort((a, b) => {
      if (b.similarity !== a.similarity) return b.similarity - a.similarity;
      const pa = a.listing.buyoutPrice ?? a.listing.startingPrice ?? a.listing.platinum;
      const pb = b.listing.buyoutPrice ?? b.listing.startingPrice ?? b.listing.platinum;
      return pa - pb;
    });

    return scored;
  });

  onMount(() => {
    // Separate calls: the weapon list can wait on warframe.market, the stats are local.
    void invoke("getRivenWeaponNames").then((names) => {
      weaponNames = names;
    });
    void invoke("getRivenStatOptions").then((stats) => {
      statOptions = stats;
    });
  });

  async function selectWeapon(name: string) {
    const token = ++attributeRequest;
    searchRequest += 1;
    selectedWeapon = name;
    weaponSearch = weaponLabel(name);
    showWeaponDropdown = false;
    bestAttrs = null;
    rawResults = [];
    hasSearched = false;
    unavailableUrl = null;
    unavailableDetail = null;
    // The bumped searchRequest makes an in-flight search skip its own
    // cleanup, so reset the flag here or the search button stays disabled.
    searching = false;
    try {
      const result = await invoke("getRivenBestAttributes", name);
      if (token !== attributeRequest || selectedWeapon !== name) return;
      bestAttrs = result.attributes;
    } catch {
      if (token === attributeRequest) bestAttrs = null;
    }
  }

  async function doSearch() {
    if (!selectedWeapon) return;
    const weapon = selectedWeapon;
    const token = ++searchRequest;
    searching = true;
    hasSearched = true;
    unavailableUrl = null;
    unavailableDetail = null;
    // Push required stats to WFM so high-volume weapons don't clip past its 100-listing cap.
    const serverPos = visibleAttrSlots
      .filter((s) => s.positive && s.required && s.selectedStat)
      .map((s) => s.selectedStat);
    const reqNeg = visibleAttrSlots
      .filter((s) => !s.positive && s.required && s.selectedStat)
      .map((s) => s.selectedStat);
    const serverNeg = reqNeg.length === 1 ? reqNeg : [];
    try {
      const results = await invoke("searchRivenAuctions", weapon, serverPos, serverNeg, true);
      if (token !== searchRequest || selectedWeapon !== weapon) return;
      if (results.status === "unavailable") {
        rawResults = [];
        unavailableUrl = results.marketUrl;
        unavailableDetail = results.reason
          ? {
              reason: results.reason,
              ...(results.httpStatus !== undefined ? { httpStatus: results.httpStatus } : {}),
              ...(results.retryAfterSec !== undefined
                ? { retryAfterSec: results.retryAfterSec }
                : {}),
            }
          : null;
      } else {
        rawResults = results.listings;
      }
    } catch (err) {
      if (token !== searchRequest) return;
      rawResults = [];
      console.warn("[RivenFinder] WFM auction search failed:", err);
    } finally {
      if (token === searchRequest) searching = false;
    }
  }

  function openAuction(id: string) {
    send("open-external", `https://warframe.market/auction/${id}`);
  }

  async function copyWhisper(whisper: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(whisper);
      addToast({ level: "success", message: $tr("browse.whisperCopied") });
    } catch {
      addToast({ level: "warning", message: $tr("common.failedToCopyWhisper") });
    }
  }

  function handleWeaponFocus() {
    weaponSearch = "";
    showWeaponDropdown = true;
  }

  function handleWeaponInput() {
    if (weaponSearch !== selectedWeaponLabel) {
      selectedWeapon = "";
      bestAttrs = null;
      rawResults = [];
      hasSearched = false;
      unavailableUrl = null;
      unavailableDetail = null;
      searching = false;
      attributeRequest += 1;
      searchRequest += 1;
    }
    showWeaponDropdown = true;
  }
</script>

<div class="grid grid-cols-[1fr_1.4fr] max-[650px]:grid-cols-1 gap-5 mb-4">
  <!-- Left panel: Weapon info + best attributes -->
  <div class="flex flex-col gap-3">
    <div class="grid grid-cols-[minmax(0,1fr)_auto_auto] max-[520px]:grid-cols-1 gap-2 items-end">
      <div class="flex flex-col gap-1.5 min-w-0">
        <span class="font-display text-xs uppercase tracking-[0.06em] text-text-muted"
          >{$tr("rivens.finder.weapon")}</span
        >
        <div class="relative">
          <ThemedInput
            type="text"
            placeholder={$tr("rivens.finder.weaponPlaceholder")}
            bind:value={weaponSearch}
            onFocus={handleWeaponFocus}
            onInput={handleWeaponInput}
            className="w-full h-9 py-1.5 text-sm"
            searchFocusTarget
          />
          {#if showWeaponDropdown && weaponSearch !== selectedWeaponLabel && filteredWeapons.length > 0}
            <div
              class="absolute top-full left-0 right-0 min-w-[200px] max-h-[220px] overflow-y-auto bg-bg-raised border border-border-strong rounded-b-[0.375rem] z-50"
            >
              {#each filteredWeapons as name}
                <button
                  class="block w-full py-1.5 px-2.5 border-0 bg-transparent text-text-primary font-body text-sm text-left cursor-pointer hover:bg-bg-hover hover:text-accent"
                  onclick={() => selectWeapon(name)}>{weaponLabel(name)}</button
                >
              {/each}
            </div>
          {/if}
        </div>
      </div>

      <label class="flex flex-col gap-1.5">
        <span class="font-display text-xs uppercase tracking-[0.06em] text-text-muted"
          >{$tr("rivens.finder.rivenType")}</span
        >
        <ThemedSelect bind:value={rivenType} className="h-9 px-2 text-sm">
          {#each RIVEN_FINDER_TYPES as typeOption (typeOption)}
            <option value={typeOption}>{typeOption || $tr("filters.any")}</option>
          {/each}
        </ThemedSelect>
      </label>

      <div class="flex flex-col gap-1.5">
        <span class="font-display text-xs uppercase tracking-[0.06em] text-text-muted"
          >{$tr("marketAlerts.polarity")}</span
        >
        <RivenPolaritySelect bind:value={selectedPolarity} />
      </div>
    </div>

    {#if bestAttrs}
      <div class="flex flex-col gap-1.5">
        <span class="font-display text-xs uppercase tracking-[0.06em] text-text-muted"
          >{$tr("rivens.finder.bestPositives")}</span
        >
        <div class="flex flex-wrap gap-1">
          {#each bestAttrs.positives as attr}
            <span
              class="py-1 px-2 rounded font-display text-xs font-semibold bg-success-bg text-success border border-success-dim"
              >{attr}</span
            >
          {/each}
        </div>
      </div>

      <div class="flex flex-col gap-1.5">
        <span class="font-display text-xs uppercase tracking-[0.06em] text-text-muted"
          >{$tr("rivens.finder.bestNegatives")}</span
        >
        <div class="flex flex-wrap gap-1">
          {#each bestAttrs.negatives as attr}
            <span
              class="py-1 px-2 rounded font-display text-xs font-semibold bg-danger-bg text-danger border border-danger-dim"
              >{attr}</span
            >
          {/each}
        </div>
      </div>
    {/if}
  </div>

  <!-- Right panel: Attribute filters + search -->
  <div class="flex flex-col gap-3">
    <div class="flex flex-col gap-1.5">
      <span class="font-display text-xs uppercase tracking-[0.06em] text-text-muted"
        >{$tr("common.attributes")}</span
      >
      <div class="flex flex-col gap-1.5">
        {#each visibleAttrSlots as slot}
          <div
            class="flex items-center gap-1.5 py-1.5 px-2 rounded-md {slot.positive
              ? 'bg-success-bg border border-success-dim'
              : 'bg-danger-bg border border-danger-dim'}"
          >
            <span
              class="font-display text-sm font-bold w-4 text-center shrink-0 {slot.positive
                ? 'text-success'
                : 'text-danger'}">{slot.positive ? "+" : "−"}</span
            >
            <ThemedSelect bind:value={slot.selectedStat} className="flex-1 min-w-0">
              <option value=""
                >{slot.positive
                  ? $tr("rivens.finder.anyPositive")
                  : $tr("rivens.finder.anyNegative")}</option
              >
              {#each slot.positive ? statOptions : negativeStatOptions as opt}
                <option value={opt.wfmUrlName}
                  >{rivenNameLabel(opt.displayName, $rivenStatNames)}</option
                >
              {/each}
            </ThemedSelect>
            <label
              class="flex items-center gap-1 font-display text-xs text-text-muted cursor-pointer shrink-0 select-none"
            >
              <input type="checkbox" bind:checked={slot.required} />
              <span>{$tr("rivens.finder.req")}</span>
            </label>
          </div>
        {/each}
      </div>
    </div>

    <div class="flex flex-col gap-1.5">
      <span class="font-display text-xs uppercase tracking-[0.06em] text-text-muted"
        >{$tr("common.filters")}</span
      >
      <div class="flex flex-wrap items-start gap-x-6 gap-y-2">
        <div class="flex flex-col gap-1.5">
          <div class="flex items-center gap-1.5">
            <span class="font-display text-xs text-text-secondary min-w-14 shrink-0"
              >{$tr("common.price")}</span
            >
            <ThemedInput
              type="number"
              className="w-20 py-1 text-xs"
              placeholder={$tr("common.min")}
              bind:value={priceMin}
              min="0"
            />
            <span class="text-text-muted text-xs">-</span>
            <ThemedInput
              type="number"
              className="w-20 py-1 text-xs"
              placeholder={$tr("common.max")}
              bind:value={priceMax}
              min="0"
            />
          </div>
          <div class="flex items-center gap-1.5">
            <span class="font-display text-xs text-text-secondary min-w-14 shrink-0"
              >{$tr("common.rerolls")}</span
            >
            <ThemedInput
              type="number"
              className="w-20 py-1 text-xs"
              placeholder={$tr("common.min")}
              bind:value={rerollsMin}
              min="0"
            />
            <span class="text-text-muted text-xs">-</span>
            <ThemedInput
              type="number"
              className="w-20 py-1 text-xs"
              placeholder={$tr("common.max")}
              bind:value={rerollsMax}
              min="0"
            />
          </div>
          <div class="flex items-center gap-1.5">
            <span class="font-display text-xs text-text-secondary min-w-14 shrink-0"
              >{$tr("rivens.finder.similarity")}</span
            >
            <ThemedInput
              type="number"
              className="w-20 py-1 text-xs"
              placeholder={$tr("rivens.finder.minPercent")}
              bind:value={minSimilarity}
              min="0"
              max="100"
            />
            <span class="text-text-muted text-xs">%</span>
          </div>
        </div>
        <div class="flex flex-col gap-1.5 pt-0.5">
          <label
            class="flex items-center gap-1.5 font-display text-xs text-text-secondary cursor-pointer select-none"
          >
            <input type="checkbox" bind:checked={requireNegative} />
            <span>{$tr("rivens.finder.requireNegative")}</span>
          </label>
          <label
            class="flex items-center gap-1.5 font-display text-xs text-text-secondary cursor-pointer select-none"
          >
            <input type="checkbox" bind:checked={onlineIngameOnly} />
            <span>{$tr("common.onlineInGameOnly")}</span>
          </label>
          <label
            class="flex items-center gap-1.5 font-display text-xs text-text-secondary cursor-pointer select-none"
          >
            <input type="checkbox" bind:checked={hideOnePlat} />
            <span>{$tr("rivens.finder.hideOnePlat")}</span>
          </label>
          <label
            class="flex items-center gap-1.5 font-display text-xs text-text-secondary cursor-pointer select-none"
          >
            <input type="checkbox" bind:checked={excludeAuctions} />
            <span>{$tr("rivens.finder.excludeAuctions")}</span>
          </label>
        </div>
      </div>
    </div>

    <ThemedButton
      active={true}
      disabled={!selectedWeapon || searching}
      className="self-start px-6 py-2 text-sm"
      onClick={doSearch}
      >{searching ? $tr("common.searching") : $tr("rivens.finder.searchWfm")}</ThemedButton
    >
  </div>
</div>

<!-- Results -->
{#if searching}
  <div class="text-center py-8 text-sm text-text-muted">{$tr("rivens.finder.searchingWfm")}</div>
{:else if unavailableUrl}
  <WfmRivenUnavailable
    marketUrl={unavailableUrl}
    reason={unavailableDetail?.reason}
    httpStatus={unavailableDetail?.httpStatus}
    retryAfterSec={unavailableDetail?.retryAfterSec}
  />
{:else if hasSearched && filteredResults.length === 0}
  <div class="text-center py-8 text-sm text-text-muted">
    {rawResults.length > 0
      ? $tr("rivens.finder.noAuctionsFiltered")
      : $tr("rivens.finder.noAuctions")}
  </div>
{:else if filteredResults.length > 0}
  <div class="flex items-baseline gap-3 mb-2">
    <span class="font-display text-sm font-semibold text-text-secondary"
      >{$tr("rivens.finder.similarRivens")}</span
    >
    <span class="text-xs text-text-muted"
      >{$tr("rivens.finder.resultsCount", { count: filteredResults.length })}</span
    >
  </div>
  <div
    class="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-2.5 max-h-[600px] overflow-y-auto"
  >
    {#each filteredResults as { listing, similarity }}
      {@const whisper = rivenListingWhisper(listing, selectedWeapon)}
      <ThemedPanel
        className="flex flex-col gap-1.5 px-3 py-2.5 transition-[border-color] duration-150 hover:border-border-strong"
      >
        <div class="flex items-center gap-1.5 font-display text-xs">
          <span class="font-bold text-text-muted text-xs min-w-9">{similarity}%</span>
          <span class="font-bold text-accent-bright"
            >{listing.buyoutPrice ?? listing.startingPrice ?? listing.platinum}p</span
          >
          <button
            type="button"
            class="ml-auto py-0.5 px-1.5 border border-border rounded bg-bg-raised text-text-secondary font-display text-xs font-semibold cursor-pointer transition-all duration-150 whitespace-nowrap hover:text-accent hover:border-accent-dim disabled:opacity-45 disabled:cursor-not-allowed"
            data-riven-finder-copy-whisper
            disabled={!whisper}
            title={whisper ?? $tr("common.auction")}
            onclick={() => whisper && void copyWhisper(whisper)}
          >
            {$tr("browse.copyWhisper")}
          </button>
        </div>
        {#if listing.sellerStatus}
          <div class="flex items-center gap-1.5">
            <span class="font-display text-xs uppercase tracking-[0.04em] text-text-muted"
              >{$tr(sellerStatusKey(listing.sellerStatus))}</span
            >
          </div>
        {/if}
        <div class="flex flex-col gap-0.5">
          {#each listing.stats as s}
            {@const statText = `${formatWfmStatValue(s.urlName, s.value, s.positive)} ${rivenNameLabel(s.name, $rivenStatNames)}`}
            <div class="flex items-baseline justify-between gap-2 font-display text-xs">
              <span
                class="min-w-0 truncate {s.positive ? 'text-success' : 'text-danger'}"
                title={statText}
              >
                {statText}
              </span>
              {#if s.grade && s.grade !== "?"}
                <span
                  class="shrink-0 font-bold"
                  style="color: {gradeColor(s.grade)}"
                  data-riven-stat-grade={s.grade}>{s.grade}</span
                >
              {/if}
            </div>
          {/each}
        </div>
        <div class="flex items-center justify-between gap-1.5 mt-auto">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="font-display text-xs text-text-muted whitespace-nowrap">
              {listing.rerolls} rolls{#if listing.modRank != null}
                · r{listing.modRank}{/if}
            </span>
            <RivenPolarityIcon
              polarity={listing.polarity}
              size={14}
              className="shrink-0 object-contain"
            />
          </div>
          <button
            class="py-1 px-1.5 border border-border rounded bg-bg-raised text-accent-bright font-display text-xs font-bold cursor-pointer transition-all duration-150 text-center uppercase tracking-[0.03em] whitespace-nowrap hover:bg-accent-bright hover:text-bg-base hover:border-accent-bright"
            onclick={() => openAuction(listing.id)}
          >
            {$tr("rivens.finder.openOnWfm")}
          </button>
        </div>
      </ThemedPanel>
    {/each}
  </div>
{/if}
