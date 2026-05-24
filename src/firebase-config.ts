import { initializeApp } from "firebase/app";
import { getRemoteConfig, fetchAndActivate, getValue } from "firebase/remote-config";
import { DEFAULT_CFG, DEFAULT_SLABS, DEFAULT_BUSINESS_WHATSAPP, type Cfg, type Slab } from "./defaults";

const firebaseConfig = {
  apiKey: "AIzaSyAeGXWixfbWHyMKbcNBNlvXRIAIEqPpQTQ",
  authDomain: "gv-solar-configs.firebaseapp.com",
  projectId: "gv-solar-configs",
  storageBucket: "gv-solar-configs.firebasestorage.app",
  messagingSenderId: "578814047377",
  appId: "1:578814047377:web:be3015ba6f209b38f13b30",
  measurementId: "G-8N1EFMRW68",
};

const app = initializeApp(firebaseConfig);
const remoteConfig = getRemoteConfig(app);

remoteConfig.settings.minimumFetchIntervalMillis = 3600 * 1000; // 1 hour
remoteConfig.defaultConfig = {
  solar_defaults: JSON.stringify({ cfg: DEFAULT_CFG, slabs: DEFAULT_SLABS, businessWhatsapp: DEFAULT_BUSINESS_WHATSAPP }),
};

export type SolarDefaults = { cfg: Cfg; slabs: Slab[]; businessWhatsapp: string };

async function readActiveDefaults(source: "remote" | "cached" | "baked"): Promise<{ data: SolarDefaults; source: "remote" | "cached" | "baked" }> {
  const raw = getValue(remoteConfig, "solar_defaults").asString();
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.cfg && Array.isArray(parsed?.slabs)) {
      return { data: { ...parsed, businessWhatsapp: parsed.businessWhatsapp || "" } as SolarDefaults, source };
    }
  } catch (e) {
    console.warn("Remote Config JSON parse failed, using baked defaults:", e);
  }
  return { data: { cfg: DEFAULT_CFG, slabs: DEFAULT_SLABS, businessWhatsapp: DEFAULT_BUSINESS_WHATSAPP }, source: "baked" };
}

export async function fetchSolarDefaults(): Promise<{ data: SolarDefaults; source: "remote" | "cached" | "baked" }> {
  let source: "remote" | "cached" | "baked" = "cached";
  try {
    const activated = await fetchAndActivate(remoteConfig);
    source = activated ? "remote" : "cached";
  } catch (e) {
    console.warn("Remote Config fetch failed, using cached/baked values:", e);
    source = "baked";
  }
  return readActiveDefaults(source);
}

// Force-fetch bypassing the minimumFetchIntervalMillis throttle. Used by the manual refresh button.
export async function refreshSolarDefaults(): Promise<{ data: SolarDefaults; source: "remote" | "cached" | "baked"; updated: boolean }> {
  const original = remoteConfig.settings.minimumFetchIntervalMillis;
  remoteConfig.settings.minimumFetchIntervalMillis = 0;
  let updated = false;
  let source: "remote" | "cached" | "baked" = "cached";
  try {
    updated = await fetchAndActivate(remoteConfig);
    source = updated ? "remote" : "cached";
  } catch (e) {
    console.warn("Remote Config force-refresh failed:", e);
    source = "baked";
  } finally {
    remoteConfig.settings.minimumFetchIntervalMillis = original;
  }
  const result = await readActiveDefaults(source);
  return { ...result, updated };
}
