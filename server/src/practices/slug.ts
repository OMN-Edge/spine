import { randomBytes } from 'node:crypto';

/** A practice's address: ten lower-case letters and digits, random. */
export const newSlug = () => {
  const alphabet = 'abcdefghijkmnopqrstuvwxyz23456789';
  return Array.from(randomBytes(10), b => alphabet[b % alphabet.length]).join('');
};
