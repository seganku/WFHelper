<script lang="ts">
  import type { RewardMark } from "../../lib/relic/rewardNeed.js";

  /** "held" draws the solid green box, "notNeeded" the dashed one, null the plain one. */
  export let mark: RewardMark = null;
  /** Emphasizes a uniquely matched reward in the search results using warning styling. */
  export let highlighted = false;
  /** "icon" wraps a reward image on a relic card; "key" is the empty chip in the legend. */
  export let size: "icon" | "key" = "icon";
  export let cls = "";
  export let title: string | undefined = undefined;
</script>

<!-- The one place these marks are styled: the relic cards and the planner's key both
     render it, so the key cannot drift from the icons it explains. -->
<span
  class="reward-mark {cls}"
  class:key={size === "key"}
  class:owned={mark === "held"}
  class:notNeeded={mark === "notNeeded"}
  class:highlighted
  data-reward-mark={mark ?? undefined}
  data-reward-highlighted={highlighted ? "true" : undefined}
  {title}
  aria-hidden={size === "key" ? "true" : undefined}
>
  <slot />
</span>

<style>
  .reward-mark {
    display: inline-flex;
    min-height: 2rem;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--ui-control-border);
    border-radius: var(--radius-md);
    background: color-mix(in oklab, var(--bg-raised) 86%, var(--bg-base));
    padding: 0.25rem;
  }
  .reward-mark.key {
    box-sizing: border-box;
    width: 1.25rem;
    min-height: 0;
    height: 1.25rem;
    flex-shrink: 0;
    padding: 0;
  }

  .reward-mark.owned {
    border-color: color-mix(in oklab, var(--success) 56%, transparent);
    background: color-mix(in oklab, var(--success) 18%, var(--bg-raised));
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--success) 24%, transparent);
  }
  /* Same green, fainter and dashed: covered by a built or mastered item, not held. */
  .reward-mark.notNeeded {
    border-style: dashed;
    border-color: color-mix(in oklab, var(--success) 46%, transparent);
    background: color-mix(in oklab, var(--success) 7%, var(--bg-raised));
  }
  .reward-mark.notNeeded :global(img) {
    opacity: 0.72;
  }
  .reward-mark.highlighted {
    outline: 2px solid var(--warning);
    outline-offset: 1px;
  }
</style>
