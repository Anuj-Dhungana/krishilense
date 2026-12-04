const DEVANAGARI_DIGIT_MAP: Record<string, string> = {
  "०": "0", "१": "1", "२": "2", "३": "3", "४": "4",
  "५": "5", "६": "6", "७": "7", "८": "8", "९": "9",
};

/**
 * Converts Devanagari numerals (०-९) to Western Arabic digits (0-9)
 * and strips currency symbols, commas, but PRESERVES the decimal point (.)
 */
export function parseNepaleseNumber(input: string | null | undefined): number | null {
  if (!input) return null;

  // 1. Convert Devanagari numerals
  const converted = input.replace(/[०-९]/g, (char) => DEVANAGARI_DIGIT_MAP[char] || char);

  // 2. Strip currency prefixes (रु, रु., Rs, Rs.), trailing /-, commas, and whitespace
  const sanitized = converted
    .replace(/(?:रु\.?|rs\.?|\/-|,|\s)/gi, "")
    .trim();

  if (!/^-?\d+(?:\.\d+)?$/u.test(sanitized)) {
    return null;
  }

  const parsed = Number(sanitized);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeUnit(rawUnit: string): string {
  const cleaned = rawUnit.trim();
  if (!cleaned) return "";
  const lower = cleaned.toLowerCase();
  if (cleaned.includes("के") || lower === "kg" || lower.includes("kilo")) return "kg";
  if (cleaned.includes("दर्जन") || lower.includes("dozen")) return "dozen";
  if (cleaned.includes("थान") || cleaned.includes("वटा") || cleaned.includes("गोटा") || lower.includes("piece")) return "piece";
  if (cleaned.includes("क्विन्टल") || lower.includes("quintal")) return "quintal";
  if (cleaned.includes("लिटर") || lower.includes("litre") || lower.includes("liter")) return "litre";
  if (cleaned.includes("क्रेट") || lower.includes("crate")) return "crate";
  if (cleaned.includes("बोरा") || lower.includes("bora")) return "bora";
  if (cleaned.includes("ग्राम") || lower === "gm") return "gm";
  return lower;
}