import { derived } from "svelte/store";

import { indexEquippedOn } from "../lib/inventory/equippedOn.js";
import { inventoryData } from "./data.js";

export const equippedOnByMod = derived(inventoryData, ($inv) => indexEquippedOn($inv));
