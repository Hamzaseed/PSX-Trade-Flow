export type Settings = {
  minAvgVolume: number;
  minPrice: number;
  capital: number;
  riskPct: number;
  lotSize: number;
  longOnly: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  minAvgVolume: 0,
  minPrice: 0,
  capital: 1_000_000,
  riskPct: 1,
  lotSize: 1,
  longOnly: true,
};

const KEY = "psx-swing-settings";

export function loadSettings(): Settings {
  if (typeof localStorage === "undefined") return { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const next = sanitizeSettings({ ...DEFAULT_SETTINGS, ...parsed });
    if (next.minAvgVolume === 100_000 && next.minPrice === 1) {
      const opened = { ...next, minAvgVolume: 0, minPrice: 0 };
      localStorage.setItem(KEY, JSON.stringify(opened));
      return opened;
    }
    return next;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: Settings) {
  localStorage.setItem(KEY, JSON.stringify(sanitizeSettings(settings)));
}

export function sanitizeSettings(input: Settings): Settings {
  const minAvgVolume = Number(input.minAvgVolume);
  const minPrice = Number(input.minPrice);
  const capital = Number(input.capital);
  const riskPct = Number(input.riskPct);
  const lotSize = Number(input.lotSize);
  return {
    minAvgVolume: Number.isFinite(minAvgVolume) && minAvgVolume >= 0 ? minAvgVolume : DEFAULT_SETTINGS.minAvgVolume,
    minPrice: Number.isFinite(minPrice) && minPrice >= 0 ? minPrice : DEFAULT_SETTINGS.minPrice,
    capital: Number.isFinite(capital) && capital > 0 ? capital : DEFAULT_SETTINGS.capital,
    riskPct: Number.isFinite(riskPct) && riskPct > 0 && riskPct <= 100 ? riskPct : DEFAULT_SETTINGS.riskPct,
    lotSize: Number.isFinite(lotSize) && lotSize >= 1 ? Math.floor(lotSize) : DEFAULT_SETTINGS.lotSize,
    longOnly: Boolean(input.longOnly),
  };
}
