import { NextResponse, NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "../../../../db";
import * as schema from "../../../../db/schema";
import {
  applyAdminSecurityHeaders,
  requireAdminSession,
  verifySameOrigin,
} from "../../../../lib/admin-auth";
import { adminCommodityPatchSchema } from "../../../../lib/admin-validation";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await requireAdminSession(request);
  if (!auth.ok) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    );
  }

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

    return applyAdminSecurityHeaders(NextResponse.json({ success: true, data: list }));
  } catch (error: unknown) {
    console.error(
      "Failed to fetch commodities for admin:",
      error instanceof Error ? error.message : "Unknown error"
    );
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 })
    );
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireAdminSession(request);
  if (!auth.ok) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    );
  }

  if (!verifySameOrigin(request)) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    );
  }

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return applyAdminSecurityHeaders(
        NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 })
      );
    }

    const parsed = adminCommodityPatchSchema.safeParse(body);
    if (!parsed.success) {
      return applyAdminSecurityHeaders(
        NextResponse.json(
          {
            success: false,
            error: parsed.error.issues[0]?.message || "Invalid commodity image update",
          },
          { status: 400 }
        )
      );
    }

    const { code, imageUrl } = parsed.data;

    const updated = await db
      .update(schema.ampisCommodities)
      .set({ imageUrl })
      .where(eq(schema.ampisCommodities.code, code))
      .returning({
        code: schema.ampisCommodities.code,
        imageUrl: schema.ampisCommodities.imageUrl,
      });

    if (!updated.length) {
      return applyAdminSecurityHeaders(
        NextResponse.json({ success: false, error: "Commodity not found" }, { status: 404 })
      );
    }

    return applyAdminSecurityHeaders(
      NextResponse.json({ success: true, updated: updated[0] })
    );
  } catch (error: unknown) {
    console.error(
      "Failed to update commodity image:",
      error instanceof Error ? error.message : "Unknown error"
    );
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 })
    );
  }
}
