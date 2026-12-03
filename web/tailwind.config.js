import plugin from 'tailwindcss/plugin.js';
import { SCALES, TOKENS, light, dark } from './palette.js';

// The colours are in palette.js, both themes, as CSS variables; here each becomes a class (bg-gray-50, text-accent, ...), with room for an
// opacity, and the variables are set on the page.
const colors = {};
for (const [name, shades] of Object.entries(SCALES)) {
  colors[name] = Object.fromEntries(shades.map(shade => [shade, `rgb(var(--c-${name}-${shade}) / <alpha-value>)`]));
}
colors.white = 'rgb(var(--c-white) / <alpha-value>)';
colors.snow = '#ffffff';
for (const [name, v] of Object.entries(TOKENS)) colors[name] = `rgb(var(${v}) / <alpha-value>)`;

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
