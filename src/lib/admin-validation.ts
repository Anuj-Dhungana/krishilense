import { z } from "zod";

export const MAX_IMAGE_URL_LENGTH = 2048;
export const MAX_PRICE_VALUE = 1_000_000;

export function isValidSafeHttpImageUrl(value: string): boolean {
  if (value.length > MAX_IMAGE_URL_LENGTH) return false;
  if (/[\s\u0000-\u001f\u007f]/u.test(value)) return false;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return false;
  }
  if (!parsed.hostname) {
    return false;
  }

  return true;
}

export const adminCommodityPatchSchema = z.object({
  code: z
    .string({ error: "Commodity code is required" })
    .trim()
    .min(1, "Commodity code is required")
    .max(64, "Commodity code is too long"),
  imageUrl: z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => {
      if (val === undefined || val === null) return null;
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine((val) => val === null || isValidSafeHttpImageUrl(val), {
      message: "Image URL must be a valid http:// or https:// URL (max 2048 chars)",
    }),
});

const strictFinitePrice = z.preprocess(
  (val) => {
    if (typeof val === "number") return val;
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (!trimmed || !/^-?\d+(?:\.\d+)?$/u.test(trimmed)) return NaN;
      return Number(trimmed);
    }
    return NaN;
  },
  z
    .number({ error: "Price must be a valid finite number" })
    .finite("Price must be finite")
    .min(0, "Price cannot be negative")
    .max(MAX_PRICE_VALUE, "Price exceeds allowed maximum")
);

export const adminPriceCreateSchema = z
  .object({
    marketSlug: z
      .string({ error: "Market slug is required" })
      .trim()
      .min(1, "Market slug is required")
      .max(64, "Market slug is too long"),
    commodityCode: z
      .string({ error: "Commodity code is required" })
      .trim()
      .min(1, "Commodity code is required")
      .max(64, "Commodity code is too long"),
    sourceLabel: z
      .union([z.string(), z.null()])
      .optional()
      .transform((val) => {
        if (val === undefined || val === null) return null;
        const trimmed = val.trim();
        return trimmed === "" ? null : trimmed;
      })
      .refine((val) => val === null || val.length <= 120, {
        message: "Source label must be 120 characters or fewer",
      }),
    minPrice: strictFinitePrice,
    maxPrice: strictFinitePrice,
    representativePrice: strictFinitePrice,
  })
  .refine((data) => data.maxPrice >= data.minPrice, {
    message: "Maximum price must be greater than or equal to minimum price",
    path: ["maxPrice"],
  })
  .refine(
    (data) =>
      data.representativePrice >= data.minPrice &&
      data.representativePrice <= data.maxPrice,
    {
      message: "Representative price must be between minimum and maximum prices",
      path: ["representativePrice"],
    }
  );
