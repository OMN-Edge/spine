import defaultColors from 'tailwindcss/colors.js';

// Every colour of the screens, in both themes, as CSS variables: `light` is set on :root and `dark` on [data-theme='dark'] (public/theme.js
// sets it from the person's choice or their device). tailwind.config.js turns each name into a class; a screen names a class, never a colour,
// so the look changes here and a screen needs no `dark:` class. The few places that cannot read a variable (the mails, the browser's bar, the
// mail's mark) copy a value from here, and palette.test.ts holds each copy to it.
//
// The light theme: stone-to-ink greys with a green cast and one pine, `brand`, and the few hues the screens use for states. brand-600 is the
// main colour (5.5:1 with white); gray-500 is the lightest grey for text (4.8:1 on gray-50).
//
// The dark theme is Gruvbox's colours on its hard ground (the owner, 2026-11-27): a warm charcoal, cream words, and Gruvbox's aqua in place of
// the pine, so Spine stays green. Each name keeps its job: gray-50 is the page, white a card, gray-900 the words, brand-600 the main colour.
const brand = {
  50: '#eef6f2', 100: '#d6e9e0', 200: '#aed3c3', 300: '#7fb8a3', 400: '#4f9a80',
  500: '#2f7a63', 600: '#1f4a3d', 700: '#193d32', 800: '#143228', 900: '#0f251e',
};
const gray = {
  50: '#f1f2ee', 100: '#e8eae5', 200: '#dcdfd9', 300: '#c8ccc5', 400: '#9a9f98',
  500: '#646a64', 600: '#4e544f', 700: '#3a403b', 800: '#252b27', 900: '#15221e', 950: '#0b1310',
};

export const HUES = ['red', 'orange', 'amber', 'yellow', 'green', 'emerald', 'sky', 'indigo', 'purple'];
const scales = { brand, gray, ...Object.fromEntries(HUES.map(h => [h, defaultColors[h]])) };

const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const channels = h => rgb(h).join(' ');
const mix = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * t).toString(16).padStart(2, '0')).join('');

/** WCAG contrast of two #rrggbb colours. */
export function contrast(a, b) {
  const lum = h => {
    const [r, g, bl] = rgb(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// Gruvbox's dark colours, by its own names; each hue as [its plain one, its bright one].
const GRUVBOX = {
  bg0h: '#1d2021', bg0: '#282828', bg0s: '#32302f', bg1: '#3c3836', bg2: '#504945', bg4: '#7c6f64',
  fg4: '#a89984', fg3: '#bdae93', fg2: '#d5c4a1', fg1: '#ebdbb2', fg0: '#fbf1c7',
  red: ['#cc241d', '#fb4934'], orange: ['#d65d0e', '#fe8019'], yellow: ['#d79921', '#fabd2f'], green: ['#98971a', '#b8bb26'],
  aqua: ['#689d6a', '#8ec07c'], blue: ['#458588', '#83a598'], purple: ['#b16286', '#d3869b'],
};
const GROUND = GRUVBOX.bg0h;
const CARD = GRUVBOX.bg0;

/** The dark greys: Gruvbox's backgrounds for the ground and the lines, its foregrounds for the words. */
const darkGray = {
  50: GROUND, 100: GRUVBOX.bg0s, 200: GRUVBOX.bg1, 300: GRUVBOX.bg2, 400: GRUVBOX.bg4, 500: GRUVBOX.fg4,
  600: GRUVBOX.fg3, 700: GRUVBOX.fg2, 800: mix(GRUVBOX.fg2, GRUVBOX.fg1, 0.5), 900: GRUVBOX.fg1, 950: GRUVBOX.fg0,
};

/** A dark hue from Gruvbox's two: tints and their borders (50 to 300) are the plain one mixed into the ground, 400 the plain one, 600 the
 *  bright one, and the words on a tint (700 to 900) the bright one towards cream. The bright one is first lightened until it reads on a card
 *  (only the red needs it). */
function darkHue([plain, bright]) {
  let words = bright;
  for (let t = 0.05; contrast(words, CARD) < 4.6 && t < 1; t += 0.05) words = mix(bright, GRUVBOX.fg0, t);
  const pale = t => mix(words, GRUVBOX.fg0, t);
  return {
    50: mix(GROUND, plain, 0.14), 100: mix(GROUND, plain, 0.22), 200: mix(GROUND, plain, 0.38), 300: mix(GROUND, plain, 0.55), 400: plain,
    500: mix(plain, words, 0.5), 600: words, 700: pale(0.25), 800: pale(0.5), 900: pale(0.7), 950: pale(0.7),
  };
}
// Gruvbox has one blue and the screens use two (a lab result's label is sky, a consultation's indigo): indigo is halfway from blue to purple.
const slate = [mix(GRUVBOX.blue[0], GRUVBOX.purple[0], 0.5), mix(GRUVBOX.blue[1], GRUVBOX.purple[1], 0.5)];
const darkScales = {
  brand: darkHue(GRUVBOX.aqua), gray: darkGray,
  red: darkHue(GRUVBOX.red), orange: darkHue(GRUVBOX.orange), amber: darkHue(GRUVBOX.yellow), yellow: darkHue(GRUVBOX.yellow),
  green: darkHue(GRUVBOX.green), emerald: darkHue(GRUVBOX.green), sky: darkHue(GRUVBOX.blue), indigo: darkHue(slate), purple: darkHue(GRUVBOX.purple),
};

/** The scales and their shades, for tailwind.config.js: { brand: ['50', ...], ... }. Each shade is the variable --c-<scale>-<shade>. */
export const SCALES = {};
export const light = {};
export const dark = {};
for (const [name, scale] of Object.entries(scales)) {
  SCALES[name] = Object.keys(scale);
  for (const shade of Object.keys(scale)) {
    light[`--c-${name}-${shade}`] = channels(scale[shade]);
    dark[`--c-${name}-${shade}`] = channels(darkScales[name][shade]);
  }
}

// White is the surface of cards and fields (and the text on a strong button, which is dark when the button is light); `snow` stays white
// for what is dark in both themes: the page viewer, the camera, the handles over a photo.
light['--c-white'] = '255 255 255';
dark['--c-white'] = channels(CARD);

// The public pages' own colours (the front page, how it works, protection, families), as channels so an opacity applies: a stone ground and
// a near-black pine ink rather than the app's greys, pine as the accent, `surface` for what is drawn as a page, and `honey`, the one warm
// note, used only where a value is marked as on paper with a highlighter. `sheet` is a printed page, with `sheet-ink` its ink and `brass` the
// small marks on it: white in the light theme and Gruvbox's cream in the dark one, where white glares. `tint` is a section a shade apart from
// the ground. `band` is a section dark in both themes.
/** Each public name and its variable. */
export const TOKENS = {
  paper: '--paper', ink: '--ink', accent: '--accent', 'accent-light': '--accent-light', band: '--band', surface: '--surface', honey: '--honey',
  'band-fg': '--band-fg', tint: '--tint', sheet: '--sheet', 'sheet-ink': '--sheet-ink', brass: '--brass', 'accent-stamp': '--stamp',
};
Object.assign(light, { '--paper': '241 242 238', '--surface': '253 253 251', '--tint': '229 233 227', '--ink': '21 34 30', '--accent': '31 74 61', '--accent-light': '143 201 180', '--honey': '243 211 124', '--band': '21 34 30', '--band-fg': '238 244 241', '--sheet': '253 253 251', '--sheet-ink': '21 34 30', '--brass': '138 95 38', '--stamp': '31 74 61' });
Object.assign(dark, {
  '--paper': channels(GROUND), '--surface': channels(CARD), '--tint': channels(CARD), '--ink': channels(GRUVBOX.fg1),
  '--accent': channels(GRUVBOX.aqua[1]), '--accent-light': channels(GRUVBOX.aqua[1]), '--honey': channels(GRUVBOX.yellow[1]),
  '--band': channels('#141617'), '--band-fg': channels(GRUVBOX.fg1),
  '--sheet': channels('#f9f5d7'), '--sheet-ink': channels(GRUVBOX.bg0), '--brass': '138 95 38', '--stamp': '31 74 61',
});

// The timeline's vertebrae (components/SpineLog.tsx): a body and its edge, drawn in SVG, so read as variables and not as classes. On the dark
// ground a quiet body with a lighter edge, as on the light one, not a bright one.
Object.assign(light, { '--vertebra': '31 74 61', '--vertebra-line': '47 122 99' });
Object.assign(dark, { '--vertebra': dark['--c-brand-300'], '--vertebra-line': dark['--c-brand-400'] });

/** A variable's colour in a theme as #rrggbb: hex('dark', '--c-gray-50'). */
export function hex(theme, variable) {
  const value = (theme === 'dark' ? dark : light)[variable];
  if (!value) throw new Error(`no ${variable} in the ${theme} theme`);
  return '#' + value.split(' ').map(v => (+v).toString(16).padStart(2, '0')).join('');
}
