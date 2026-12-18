/**
 * Name and number normalisation, shared by import, matching and display.
 *
 * The point of doing this in one place is that "Rahul", "rahul" and "RAHUL"
 * compare equal, while "Rahul Sharma" and "Rahul Verma" never become the same
 * person just because they share a first name.
 */

/** Digits only, last 10 kept — enough for matching, never used for display. */
export function normaliseDigits(value: string): string {
  const digits = value.replace(/[^\d]/g, '');
  if (digits.length <= 10) return digits;
  return digits.slice(-10);
}

/** Lowercase, accents stripped, punctuation collapsed, single spaces. */
export function normaliseName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The words of a name, ignoring suffixes and single letters. */
export function nameTokens(value: string): string[] {
  return normaliseName(value)
    .split(' ')
    .filter((token) => token.length > 1);
}

export function initialsOf(name: string): string {
  const tokens = nameTokens(name);
  if (tokens.length === 0) return '?';
  if (tokens.length === 1) return tokens[0].slice(0, 2).toUpperCase();
  return `${tokens[0][0]}${tokens[tokens.length - 1][0]}`.toUpperCase();
}

/** Does `haystack` contain `needle` as whole words? Case/punctuation insensitive. */
export function containsWholeWords(haystack: string, needle: string): boolean {
  const normalised = ` ${normaliseName(haystack)} `;
  const target = ` ${normaliseName(needle)} `;
  return target.trim().length > 1 && normalised.includes(target);
}

/** A phone number as people write it back into a note: last 6–10 digits. */
export function containsDigits(haystack: string, digits: string): boolean {
  const normalised = normaliseDigits(haystack.replace(/\D+/g, ' '));
  if (digits.length < 7) return false;
  const haystackDigits = haystack.replace(/\D/g, '');
  return haystackDigits.includes(digits) || normalised.includes(digits);
}
