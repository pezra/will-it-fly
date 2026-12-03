import type { KeyValueStore } from "../core/keyValueStore";

/** How speeds, heights and distances are shown: mph, ft and mi, or km/h, m and km. */
export const UNIT_SYSTEMS = ["imperial", "metric"] as const;
export type UnitSystem = (typeof UNIT_SYSTEMS)[number];

export function isUnitSystem(value: unknown): value is UnitSystem {
  return (UNIT_SYSTEMS as readonly unknown[]).includes(value);
}

/** The `localStorage` key the chosen units are stored under. */
export const UNIT_SETTINGS_KEY = "willItFly.units.v1";

/** The regions whose people use miles and feet. */
const IMPERIAL_REGIONS: ReadonlySet<string> = new Set(["US", "LR", "MM"]);

/**
 * The units for a device language tag such as "en-US" or "de-CH": imperial in the US, Liberia and
 * Myanmar, else metric. A tag with no region takes its language's likely one ("en" is the US), and a
 * missing or invalid tag is imperial.
 */
export function localeUnits(languageTag: string | undefined): UnitSystem {
  if (languageTag === undefined) return "imperial";
  try {
    const region = new Intl.Locale(languageTag).maximize().region;
    return region === undefined || IMPERIAL_REGIONS.has(region) ? "imperial" : "metric";
  } catch {
    return "imperial";
  }
}

/**
 * The units chosen with the units control, else `localeUnits(languageTag)` when nothing valid is
 * saved. Never throws.
 */
export function loadUnits(store: KeyValueStore, languageTag: string | undefined): UnitSystem {
  try {
    const text = store.get(UNIT_SETTINGS_KEY);
    if (text !== undefined) {
      const value: unknown = JSON.parse(text);
      if (isUnitSystem(value)) return value;
    }
  } catch (error) {
    console.warn("Could not read the units", error);
  }
  return localeUnits(languageTag);
}

/** Stores the chosen units. A failed write is logged, not thrown. */
export function saveUnits(store: KeyValueStore, units: UnitSystem): void {
  try {
    store.set(UNIT_SETTINGS_KEY, JSON.stringify(units));
  } catch (error) {
    console.warn("Could not save the units", error);
  }
}
