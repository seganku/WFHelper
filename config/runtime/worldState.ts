export const WORLD_STATE_CONFIG = Object.freeze({
  // Keep the old DE path as a cheap fallback.
  fetchUrls: Object.freeze([
    "https://api.warframe.com/cdn/worldState.php",
    "https://content.warframe.com/dynamic/worldState.php",
  ]),
  oracleWorldStateUrl: "https://oracle.browse.wf/worldState.json",
  oracleBountyCycleUrl: "https://oracle.browse.wf/bounty-cycle",
  warframestatBaseUrl: "https://api.warframestat.us/pc",
  fetchTimeoutMs: 20_000,
  cycleFetchTimeoutMs: 4_000,
  vallisEpochIso: "November 10, 2018 08:13:48 UTC",
  vallisPeriodMs: 1_600_000,
  vallisWarmMs: 400_000,
  poeNightMs: 3_000_000,
  duviriMoodPeriodMs: 7_200_000,
  duviriMoods: Object.freeze(["Sorrow", "Fear", "Joy", "Anger", "Envy"]),
});
