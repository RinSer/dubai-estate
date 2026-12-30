/**
 * The register writes every name in capitals ("AL FURJAN"). This makes them
 * readable on screen only; the stored name is never changed.
 *
 * Names that already have lower-case letters are left alone. Inside a
 * capitalised name these stay capital: words without a vowel (DMCC, MBR),
 * words with a digit (B2B), roman numerals, and the initialisms listed here.
 */
const KEEP = new Set(["DIFC", "DIP", "DAMAC", "IMPZ", "UAE", "DIAC", "ICD", "AYKON", "MAG"]);
const ROMAN = /^(?:X{0,3})(?:IX|IV|V?I{0,3})$/;

function word(w: string): string {
  if (KEEP.has(w) || ROMAN.test(w) || /\d/.test(w)) return w;
  if (w.length > 1 && !/[AEIOUY]/.test(w)) return w;
  return w.charAt(0) + w.slice(1).toLowerCase();
}

export function displayName(name: string | null | undefined): string {
  if (!name) return "";
  if (/\p{Ll}/u.test(name)) return name;
  return name.replace(/[\p{L}\d]+(?:['’]\p{L}+)?/gu, word);
}
