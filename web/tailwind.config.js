import plugin from 'tailwindcss/plugin.js';
import defaultColors from 'tailwindcss/colors.js';

// One palette for the whole app: stone-to-ink greys with a green cast and one pine, `brand`, and the few hues the screens use for states. Screens use
// these names, never a colour of their own, so the look changes here. brand-600 is the main colour (5.5:1 with white); gray-500 is the
// lightest grey for text (4.8:1 on gray-50).
//
// Every colour is a CSS variable, set below for the light theme (`:root`) and for the dark one (`[data-theme='dark']`, which public/theme.js
// sets from the person's choice or their device). The dark theme is each scale read the other way: a screen that says bg-gray-50 and
// text-gray-900 gets the page's dark and light, bg-brand-50 a dark teal tint, text-brand-600 a lighter teal, bg-red-50 a dark red tint.
// Nothing is written twice, so a screen needs no `dark:` classes.
const brand = {
  50: '#eef6f2', 100: '#d6e9e0', 200: '#aed3c3', 300: '#7fb8a3', 400: '#4f9a80',
  500: '#2f7a63', 600: '#1f4a3d', 700: '#193d32', 800: '#143228', 900: '#0f251e',
};
const gray = {
  50: '#f1f2ee', 100: '#e8eae5', 200: '#dcdfd9', 300: '#c8ccc5', 400: '#9a9f98',
  500: '#646a64', 600: '#4e544f', 700: '#3a403b', 800: '#252b27', 900: '#15221e', 950: '#0b1310',
};

/** For each shade, the light shade it shows in the dark theme. The neutrals mirror around the middle (so gray-500 text, the lightest grey
 *  allowed on the page, becomes the darkest allowed on dark); the state hues put their tints on the darkest end, so a warning is a dark
 *  amber panel with pale text and not a bright one. */
const NEUTRAL = { 50: 900, 100: 800, 200: 700, 300: 600, 400: 500, 500: 400, 600: 300, 700: 200, 800: 100, 900: 50, 950: 50 };
const HUE = { 50: 950, 100: 900, 200: 800, 300: 700, 400: 500, 500: 400, 600: 300, 700: 200, 800: 100, 900: 50, 950: 50 };

const HUES = ['red', 'orange', 'amber', 'yellow', 'green', 'emerald', 'sky', 'indigo', 'purple'];
const scales = {
  brand: [brand, NEUTRAL],
  gray: [gray, NEUTRAL],
  ...Object.fromEntries(HUES.map(h => [h, [defaultColors[h], HUE]])),
};

const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(' ');

const colors = {};
const light = {};
const dark = {};
for (const [name, [scale, mirror]] of Object.entries(scales)) {
  colors[name] = {};
  for (const shade of Object.keys(scale)) {
    const v = `--c-${name}-${shade}`;
    colors[name][shade] = `rgb(var(${v}) / <alpha-value>)`;
    light[v] = channels(scale[shade]);
    dark[v] = channels(scale[mirror[shade]] ?? scale[shade]);
  }
}

// Amber's darkest shades, and the next ones a border takes, are a red-brown, so a warning on the dark page read as an error (the review of
// 2026-11-25): there its tints and borders are an olive brown, which stays a warning. Text on them is amber's pale end, as before.
Object.assign(dark, { '--c-amber-50': channels('#29261a'), '--c-amber-100': channels('#353020'), '--c-amber-200': channels('#5c5226'), '--c-amber-300': channels('#7a6b2c') });

// White is the surface of cards and fields (and the text on a strong button, which is dark when the button is light); `snow` stays white
// for what is dark in both themes: the page viewer, the camera, the handles over a photo.
colors.white = 'rgb(var(--c-white) / <alpha-value>)';
colors.snow = '#ffffff';
light['--c-white'] = '255 255 255';
dark['--c-white'] = '21 31 27';

// The public pages' own colours (the front page, how it works, protection, families), as channels so an opacity applies: a stone ground and
// a near-black pine ink rather than the app's greys, pine as the accent, `surface` for what is drawn as a page, and `honey`, the one warm
// note, used only where a value is marked as on paper with a highlighter. `sheet` is a printed page: white in both themes, as paper is, with
// `sheet-ink` its ink and `brass` the small marks on it. `tint` is a section a shade apart from the ground. `band` is a section dark in both themes.
colors.paper = 'rgb(var(--paper) / <alpha-value>)';
colors.ink = 'rgb(var(--ink) / <alpha-value>)';
colors.accent = { DEFAULT: 'rgb(var(--accent) / <alpha-value>)', light: 'rgb(var(--accent-light) / <alpha-value>)' };
colors.band = 'rgb(var(--band) / <alpha-value>)';
colors.surface = 'rgb(var(--surface) / <alpha-value>)';
colors.honey = 'rgb(var(--honey) / <alpha-value>)';
colors['band-fg'] = 'rgb(var(--band-fg) / <alpha-value>)';
colors.tint = 'rgb(var(--tint) / <alpha-value>)';
colors.sheet = 'rgb(var(--sheet) / <alpha-value>)';
colors['sheet-ink'] = 'rgb(var(--sheet-ink) / <alpha-value>)';
colors.brass = 'rgb(var(--brass) / <alpha-value>)';
colors['accent-stamp'] = 'rgb(var(--stamp) / <alpha-value>)';
Object.assign(light, { '--paper': '241 242 238', '--surface': '253 253 251', '--tint': '229 233 227', '--ink': '21 34 30', '--accent': '31 74 61', '--accent-light': '143 201 180', '--honey': '243 211 124', '--band': '21 34 30', '--band-fg': '238 244 241', '--sheet': '253 253 251', '--sheet-ink': '21 34 30', '--brass': '138 95 38', '--stamp': '31 74 61' });
Object.assign(dark, { '--paper': '15 22 19', '--surface': '21 31 27', '--tint': '21 31 27', '--ink': '233 240 236', '--accent': '143 201 180', '--accent-light': '143 201 180', '--honey': '227 190 96', '--band': '9 14 12', '--band-fg': '233 240 236', '--sheet': '253 253 251', '--sheet-ink': '21 34 30', '--brass': '138 95 38', '--stamp': '31 74 61' });

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors,
      fontFamily: {
        sans: ['"Inter Variable"', 'ui-sans-serif', 'system-ui', 'sans-serif', '"Apple Color Emoji"', '"Segoe UI Emoji"'],
        display: ['Literata', 'Georgia', 'serif'],
      },
    },
  },
  plugins: [
    plugin(({ addBase }) => addBase({
      ':root': { 'color-scheme': 'light', ...light },
      "[data-theme='dark']": { 'color-scheme': 'dark', ...dark },
    })),
  ],
};
