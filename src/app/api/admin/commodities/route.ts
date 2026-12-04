import { NextResponse, NextRequest } from "next/server";
import { db } from "../../../../db";
import * as schema from "../../../../db/schema";
import { asc, eq } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const list = await db
      .select({
        id: schema.ampisCommodities.id,
        code: schema.ampisCommodities.code,
        nameNe: schema.ampisCommodities.nameNe,
        nameEn: schema.ampisCommodities.nameEn,
        categoryNe: schema.ampisCommodities.categoryNe,
        canonicalUnit: schema.ampisCommodities.canonicalUnit,
        imageUrl: schema.ampisCommodities.imageUrl,
      })
      .from(schema.ampisCommodities)
      .orderBy(
        asc(schema.ampisCommodities.categoryNe),
        asc(schema.ampisCommodities.code)
      );

    return NextResponse.json({ success: true, data: list });
  } catch (error: unknown) {
    console.error("Failed to fetch commodities for admin:", error);
    return NextResponse.json(
      { success: false, error: "Internal Server Error" },
      { status: 500 }
    );
  }
}

function normalizeSafeImageUrl(rawUrl: unknown): { ok: true; value: string | null } | { ok: false } {
  if (rawUrl === null || rawUrl === undefined || rawUrl === "") {
    return { ok: true, value: null };
  }
  if (typeof rawUrl !== "string") {
    return { ok: false };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return { ok: true, value: trimmed };
  }
  if (trimmed.startsWith("data:image/")) {
    return { ok: true, value: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return { ok: true, value: trimmed };
    }
  } catch {
    return { ok: false };
  }
  return { ok: false };
}

export async function PATCH(request: NextRequest) {
  try {
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null) {
      return NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 });
    }

    const { code, imageUrl } = body as { code?: unknown; imageUrl?: unknown };

    if (typeof code !== "string" || !code.trim()) {
      return NextResponse.json(
        { success: false, error: "Commodity code is required" },
        { status: 400 }
      );
    }

    const normalizedUrl = normalizeSafeImageUrl(imageUrl);
    if (!normalizedUrl.ok) {
      return NextResponse.json(
        { success: false, error: "Invalid image URL" },
        { status: 400 }
      );
    }

    const updated = await db
      .update(schema.ampisCommodities)
      .set({ imageUrl: normalizedUrl.value })
      .where(eq(schema.ampisCommodities.code, code.trim()))
      .returning({
        code: schema.ampisCommodities.code,
        imageUrl: schema.ampisCommodities.imageUrl,
      });

    if (!updated.length) {
      return NextResponse.json(
        { success: false, error: "Commodity not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, updated: updated[0] });
  } catch (error: unknown) {
    console.error("Failed to update image:", error);
    return NextResponse.json(
      { success: false, error: "Internal Server Error" },
      { status: 500 }
    );
  }
}
