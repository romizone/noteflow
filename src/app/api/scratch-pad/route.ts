import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { scratchPad } from "@/lib/schema";
import { getCurrentUserId, unauthorized } from "@/lib/auth-helpers";
import { badRequest, readJson } from "@/lib/validation";
import { eq } from "drizzle-orm";

export async function GET() {
  const userId = await getCurrentUserId();
  if (!userId) return unauthorized();

  const [pad] = await db
    .select()
    .from(scratchPad)
    .where(eq(scratchPad.userId, userId));

  return NextResponse.json(pad || { content: "" });
}

const MAX_SCRATCH_PAD_LENGTH = 50_000;

export async function PUT(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) return unauthorized();

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  if (typeof body.content !== "string") {
    return badRequest("Content must be a string");
  }
  if (body.content.length > MAX_SCRATCH_PAD_LENGTH) {
    return badRequest("Content is too long");
  }

  // Single upsert on the unique user_id, so two first-time saves can't collide.
  const [pad] = await db
    .insert(scratchPad)
    .values({ userId, content: body.content })
    .onConflictDoUpdate({
      target: scratchPad.userId,
      set: { content: body.content, updatedAt: new Date() },
    })
    .returning();

  return NextResponse.json(pad);
}
