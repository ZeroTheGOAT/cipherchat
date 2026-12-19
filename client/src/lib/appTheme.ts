/**
 * App-wide color theme (presets + custom accent) and light/dark/system mode.
 * Persisted in localStorage under `cc_app_theme_v1` and applied as CSS custom
 * properties on <html> so the whole app (including the inbox sidebar) follows it.
 */

export type AppThemePreset = 'violet' | 'ocean' | 'forest' | 'midnight' | 'amber' | 'neutral' | 'custom';
export type ColorMode = 'system' | 'light' | 'dark';

export interface AppThemeSettings {
  preset: AppThemePreset;
  customColor: string;
  mode: ColorMode;
}

export interface PresetInfo {
  id: AppThemePreset;
  name: string;
  description: string;
  /** Preview dots: [accent, secondary, sidebar tint] */
  dots: [string, string, string];
}

export const APP_THEME_PRESETS: PresetInfo[] = [
  { id: 'violet', name: 'Violet & Coral', description: 'Blush cream & warm plum with violet-to-coral buttons', dots: ['#7c3aed', '#c2542a', '#f6e3ee'] },
  { id: 'ocean', name: 'Ocean Teal', description: 'Cool ice & deep slate-teal with teal-to-sky accents', dots: ['#0f766e', '#0ea5e9', '#dceef0'] },
  { id: 'forest', name: 'Forest Emerald', description: 'Warm ivory & charcoal pine with emerald accents', dots: ['#1f6b45', '#5b8c5a', '#e3ecdf'] },
  { id: 'midnight', name: 'Midnight Blue', description: 'Crisp snow & deep navy with cobalt accents', dots: ['#1d4ed8', '#3b82f6', '#e2e9f7'] },
  { id: 'amber', name: 'Warm Amber', description: 'Warm cream & espresso with amber-terracotta accents', dots: ['#b45309', '#c2410c', '#f5e6cf'] },
  { id: 'neutral', name: 'Classic Neutral', description: 'Minimal monochrome look', dots: ['#3f3f46', '#71717a', '#ececee'] },
];

export const APP_THEME_KEY = 'cc_app_theme_v1';
export const DEFAULT_APP_THEME: AppThemeSettings = { preset: 'violet', customColor: '#7c3aed', mode: 'system' };

const PRESET_IDS = new Set<string>([...APP_THEME_PRESETS.map((p) => p.id), 'custom']);
const MODES = new Set<string>(['system', 'light', 'dark']);
const HEX_RE = /^#[0-9a-f]{6}$/i;

export function loadAppTheme(): AppThemeSettings {
  try {
    const raw = localStorage.getItem(APP_THEME_KEY);
    if (!raw) return { ...DEFAULT_APP_THEME };
    const parsed = JSON.parse(raw) as Partial<AppThemeSettings>;
    return {
      preset: PRESET_IDS.has(parsed.preset ?? '') ? (parsed.preset as AppThemePreset) : 'violet',
      customColor: HEX_RE.test(parsed.customColor ?? '') ? parsed.customColor!.toLowerCase() : DEFAULT_APP_THEME.customColor,
      mode: MODES.has(parsed.mode ?? '') ? (parsed.mode as ColorMode) : 'system',
    };
  } catch {
    return { ...DEFAULT_APP_THEME };
  }
}

export function saveAppTheme(settings: AppThemeSettings): void {
  try {
    // Also store the derived custom palette so the inline boot script in
    // index.html can apply it before any CSS/JS bundle loads (no flash).
    const stored =
      settings.preset === 'custom' ? { ...settings, vars: deriveCustomPalette(settings.customColor) } : settings;
    localStorage.setItem(APP_THEME_KEY, JSON.stringify(stored));
  } catch {
    // ignore
  }
  current = settings;
  applyAppTheme(settings);
  listeners.forEach((l) => l());
}

/* ---------------- color helpers ---------------- */
type RGB = [number, number, number];

function hexToRgb(hex: string): RGB {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function rgbToHex([r, g, b]: RGB): string {
  return '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}
function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
export function contrastRatio(a: string, b: string): number {
  const la = luminance(hexToRgb(a));
  const lb = luminance(hexToRgb(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
/** Darken (toward black) until the color has >= `target` contrast with white. */
function darkenForWhiteText(color: RGB, target = 4.6): RGB {
  let c = color;
  for (let i = 0; i < 40 && contrastRatio(rgbToHex(c), '#ffffff') < target; i++) c = mix(c, [0, 0, 0], 0.06);
  return c;
}
/** Lighten (toward white) until the color has >= `target` contrast against a dark surface. */
function lightenForDarkBg(color: RGB, bg: RGB, target = 4.6): RGB {
  let c = color;
  for (let i = 0; i < 40 && contrastRatio(rgbToHex(c), rgbToHex(bg)) < target; i++) c = mix(c, [255, 255, 255], 0.06);
  return c;
}
function darkenForLightBg(color: RGB, bg: RGB, target = 4.6): RGB {
  let c = color;
  for (let i = 0; i < 40 && contrastRatio(rgbToHex(c), rgbToHex(bg)) < target; i++) c = mix(c, [0, 0, 0], 0.06);
  return c;
}

const ld = (light: RGB | string, dark: RGB | string) =>
  `light-dark(${typeof light === 'string' ? light : rgbToHex(light)}, ${typeof dark === 'string' ? dark : rgbToHex(dark)})`;

/** Derive a harmonious full palette from a single custom accent color. */
export function deriveCustomPalette(hex: string): Record<string, string> {
  const base = hexToRgb(HEX_RE.test(hex) ? hex : DEFAULT_APP_THEME.customColor);
  const white: RGB = [255, 255, 255];
  const black: RGB = [0, 0, 0];

  // Light surfaces: near-white tinted with the accent
  const bodyL = mix(white, base, 0.06);
  const sidebarL = mix(white, base, 0.12);
  const mutedL = mix(white, base, 0.1);
  const grayL = mix(white, base, 0.18);
  const borderL = mix(white, base, 0.2);
  const borderEmpL = mix(white, base, 0.3);

  // Dark surfaces: near-black tinted with the accent
  const darkBase: RGB = [16, 16, 18];
  const bodyD = mix(darkBase, base, 0.1);
  const sidebarD = mix(darkBase, base, 0.2);
  const surfaceD = mix(darkBase, base, 0.16);
  const popoverD = mix(darkBase, base, 0.2);
  const grayD = mix(darkBase, base, 0.3);
  const borderD = mix(darkBase, base, 0.28);
  const borderEmpD = mix(darkBase, base, 0.4);

  const accentL = darkenForWhiteText(base);
  const accentLHex = rgbToHex(accentL);
  const accentD = rgbToHex(mix(base, white, 0.12));
  const accentMutedL = mix(white, base, 0.22);
  const accentMutedD = mix(darkBase, base, 0.38);
  const textAccentL = rgbToHex(darkenForLightBg(base, sidebarL));
  const textAccentD = rgbToHex(lightenForDarkBg(base, sidebarD));

  const bubbleL = darkenForWhiteText(mix(base, black, 0.12));
  const bubbleD = darkenForWhiteText(mix(base, black, 0.45));
  const gradEnd = mix(base, white, 0.18);
  const selectedL = mix(white, base, 0.2);
  const selectedD = mix(darkBase, base, 0.32);
  const [ar, ag, ab] = accentL.map(Math.round);

  return {
    '--color-background-body': ld(bodyL, bodyD),
    '--cc-sidebar-bg': ld(sidebarL, sidebarD),
    '--color-background-muted': ld(mutedL, surfaceD),
    '--color-background-surface': ld(white, surfaceD),
    '--color-background-card': ld(white, surfaceD),
    '--color-background-popover': ld(white, popoverD),
    '--color-background-gray': ld(grayL, grayD),
    '--color-border': ld(borderL, borderD),
    '--color-border-emphasized': ld(borderEmpL, borderEmpD),
    '--color-border-gray': ld(borderL, borderD),
    '--color-neutral': ld(mutedL, grayD),
    '--color-accent': ld(accentLHex, accentD),
    '--color-accent-muted': ld(accentMutedL, accentMutedD),
    '--color-on-accent': '#ffffff',
    '--color-text-accent': ld(textAccentL, textAccentD),
    '--color-icon-accent': ld(textAccentL, textAccentD),
    '--brand-gradient': `linear-gradient(135deg, ${accentLHex} 0%, ${rgbToHex(gradEnd)} 100%)`,
    '--brand-gradient-button': `linear-gradient(95deg, ${accentLHex} 0%, ${rgbToHex(mix(accentL, gradEnd, 0.7))} 100%)`,
    '--bubble-out-bg': ld(bubbleL, bubbleD),
    '--bubble-out-ink': '#ffffff',
    '--cc-tab-active': ld(textAccentL, textAccentD),
    '--cc-tab-indicator': ld(accentLHex, textAccentD),
    '--cc-selected-bg': ld(selectedL, selectedD),
    '--cc-selected-bar': ld(accentLHex, textAccentD),
    '--cc-badge-bg': ld(accentLHex, rgbToHex(darkenForWhiteText(base, 4.6))),
    '--cc-logo': ld(accentLHex, textAccentD),
    '--cc-focus': ld(accentLHex, textAccentD),
    '--cc-fab-shadow': `0 6px 16px rgba(${ar}, ${ag}, ${ab}, 0.32)`,
  };
}

const CUSTOM_VARS_FALLBACK = Object.keys(deriveCustomPalette('#7c3aed'));

export function applyAppTheme(settings: AppThemeSettings): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-app-theme', settings.preset);
  for (const v of CUSTOM_VARS_FALLBACK) root.style.removeProperty(v);
  if (settings.preset === 'custom') {
    const palette = deriveCustomPalette(settings.customColor);
    for (const [k, val] of Object.entries(palette)) root.style.setProperty(k, val);
  }
  if (settings.mode === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', settings.mode);
}

/* ------------- tiny external store for React ------------- */
let current: AppThemeSettings | null = null;
const listeners = new Set<() => void>();

export function getAppTheme(): AppThemeSettings {
  if (!current) current = loadAppTheme();
  return current;
}
export function subscribeAppTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function updateAppTheme(patch: Partial<AppThemeSettings>): void {
  saveAppTheme({ ...getAppTheme(), ...patch });
}

/** Apply the saved theme immediately (call before React mounts to avoid a flash). */
export function bootAppTheme(): void {
  current = loadAppTheme();
  applyAppTheme(current);
}
