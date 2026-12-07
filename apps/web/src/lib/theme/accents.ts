/** Accent color themes. CSS for each lives in src/styles/accents.css. */
export const ACCENTS = ['violet', 'blue', 'emerald', 'orange', 'rose', 'cyan'] as const;
export type Accent = (typeof ACCENTS)[number];

export const DEFAULT_ACCENT: Accent = 'violet';
/** Read by the server so the first paint already has the right accent. */
export const ACCENT_COOKIE = 'spx_accent';
export const ACCENT_STORAGE_KEY = 'spx-accent';
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

export const ACCENT_LABELS: Record<Accent, string> = {
  violet: 'Violet',
  blue: 'Blue',
  emerald: 'Emerald',
  orange: 'Orange',
  rose: 'Rose',
  cyan: 'Cyan',
};

/** Swatch color shown in the picker: each accent's light-mode primary. */
export const ACCENT_SWATCHES: Record<Accent, string> = {
  violet: 'oklch(0.541 0.281 293.009)',
  blue: 'oklch(0.546 0.245 262.881)',
  emerald: 'oklch(0.508 0.118 165.612)',
  orange: 'oklch(0.553 0.195 38.402)',
  rose: 'oklch(0.514 0.222 16.935)',
  cyan: 'oklch(0.52 0.105 223.128)',
};

export function isAccent(value: unknown): value is Accent {
  return typeof value === 'string' && (ACCENTS as readonly string[]).includes(value);
}

export function resolveAccent(value: unknown): Accent {
  return isAccent(value) ? value : DEFAULT_ACCENT;
}

export function accentCookie(accent: Accent, secure: boolean): string {
  return `${ACCENT_COOKIE}=${accent}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/**
 * Runs before first paint (inlined in <head>). Static pages start with the default accent;
 * restore a validated cookie or localStorage value before hydration.
 */
export const ACCENT_RESTORE_SCRIPT = `(function(){try{
var c=document.cookie.split('; ').find(function(c){return c.indexOf('${ACCENT_COOKIE}=')===0});
var a=c?decodeURIComponent(c.substring('${ACCENT_COOKIE}='.length)):null;
if(${JSON.stringify(ACCENTS)}.indexOf(a)<0)a=localStorage.getItem('${ACCENT_STORAGE_KEY}');
if(${JSON.stringify(ACCENTS)}.indexOf(a)<0)return;
document.documentElement.setAttribute('data-accent',a);
document.cookie='${ACCENT_COOKIE}='+a+'; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'');
}catch(e){}})();`;
