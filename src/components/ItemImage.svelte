<script lang="ts">
  import { buildItemImageCandidates } from "../lib/inventory/cardImage.js";
  import { clearPlaceholderIcon, reportPlaceholderIcon } from "../stores/devMode.js";
  import { tr } from "../lib/i18n.js";
  import { deImageFallbacks, wikiImageFallbacks } from "../lib/deImageFallback.js";

  export let src: string | null = null;
  export let alt = "";
  // The dev icon audit joins on English names; alt follows the game language.
  export let auditKey: string | null = null;
  export let cls = "item-img";
  // Second-chance source (e.g. DE artwork when the mirrored WFM thumb 404s).
  export let fallbackSrc: string | null = null;

  let lastPrimaryKey: string | null = null;
  let candidateIndex = 0;
  let failed = false;

  const imageBase = "h-auto w-auto object-contain [image-rendering:auto]";
  const placeholderBase = "flex h-12 w-12 items-center justify-center text-text-muted opacity-30";
  const placeholderIconBase = "h-full w-full";

  $: primaryKey = `${src ?? ""}\0${fallbackSrc ?? ""}\0${auditKey ?? ""}\0${alt}`;
  $: if (primaryKey !== lastPrimaryKey) {
    // eslint-disable-next-line no-useless-assignment -- guard: lastPrimaryKey prevents resetting until the item changes
    lastPrimaryKey = primaryKey;
    candidateIndex = 0;
    failed = false;
  }
  $: candidates = buildItemImageCandidates({
    src,
    fallbackSrc,
    alt,
    auditKey,
    deFallbacks: $deImageFallbacks,
    wikiFallbacks: $wikiImageFallbacks,
  });
  $: if (failed && candidates.length > candidateIndex + 1) {
    candidateIndex += 1;
    failed = false;
    const key = auditKey || alt;
    if (key) clearPlaceholderIcon(key);
  }
  $: effectiveSrc = !failed ? (candidates[candidateIndex] ?? null) : null;

  $: mergedImageClass = `${imageBase} ${cls}`.trim();
  $: mergedPlaceholderClass = `${placeholderBase} ${cls}`.trim();

  function onError(): void {
    if (candidateIndex + 1 < candidates.length) {
      candidateIndex += 1;
      return;
    }

    failed = true;
    const key = auditKey || alt;
    if (key) reportPlaceholderIcon(key);
  }
</script>

{#if effectiveSrc && !failed}
  <img class={mergedImageClass} src={effectiveSrc} {alt} loading="lazy" on:error={onError} />
{:else}
  <div class={mergedPlaceholderClass} title={$tr("common.noImageAvailable")}>
    <svg
      class={placeholderIconBase}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1"
    >
      <rect x="4" y="4" width="16" height="16" rx="3" stroke-dasharray="3 2.5" />
      <path d="M9.6 9.9a2.4 2.4 0 1 1 3.3 2.2c-.6.25-.9.6-.9 1.2v.45" />
      <circle cx="12" cy="16.4" r="0.4" fill="currentColor" />
    </svg>
  </div>
{/if}
