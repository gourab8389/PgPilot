/** Colors for the Monaco theme, read from the live CSS variables (theme and accent). */
export interface MonacoPalette {
  dark: boolean;
  background: string;
  foreground: string;
  muted: string;
  primary: string;
  selection: string;
  lineHighlight: string;
  widget: string;
  /** Token colors, hex without '#'. */
  keyword: string;
  string: string;
  number: string;
  comment: string;
}

let canvas: CanvasRenderingContext2D | null = null;

/** Any CSS color (including oklch and color-mix results) to #rrggbb or #rrggbbaa. */
export function cssColorToHex(color: string): string {
  canvas ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!canvas) return '#000000';
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = '#000000';
  canvas.fillStyle = color;
  canvas.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 255] = canvas.getImageData(0, 0, 1, 1).data;
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}${a < 255 ? hex(a) : ''}`;
}

/** Resolves a CSS variable to a computed color by letting the browser compute it. */
function variable(name: string): string {
  const probe = document.createElement('span');
  probe.style.color = `var(${name})`;
  probe.style.display = 'none';
  document.body.appendChild(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return cssColorToHex(value);
}

const bare = (hex: string) => hex.slice(1, 7);

export function readMonacoTheme(): MonacoPalette {
  const dark = document.documentElement.classList.contains('dark');
  const primary = variable('--primary');
  return {
    dark,
    background: variable('--card'),
    foreground: variable('--foreground'),
    muted: variable('--muted-foreground'),
    primary,
    selection: `${primary.slice(0, 7)}33`,
    lineHighlight: variable('--accent'),
    widget: variable('--popover'),
    keyword: bare(primary),
    string: dark ? '6ee7b7' : '047857',
    number: dark ? 'fcd34d' : 'b45309',
    comment: bare(variable('--foreground')), // italic; full contrast on the highlighted line
  };
}
