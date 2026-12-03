// The types of palette.js, which stays plain JavaScript so tailwind.config.js and the scripts read it without a build.
export const HUES: string[];
export const SCALES: Record<string, string[]>;
export const TOKENS: Record<string, string>;
export const light: Record<string, string>;
export const dark: Record<string, string>;
export function hex(theme: 'light' | 'dark', variable: string): string;
export function contrast(a: string, b: string): number;
