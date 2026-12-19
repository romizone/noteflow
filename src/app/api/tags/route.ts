import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { tags, noteTags } from "@/lib/schema";
import { getCurrentUserId, unauthorized } from "@/lib/auth-helpers";
import {
  badRequest,
  escapeLikePattern,
  isUuid,
  readJson,
} from "@/lib/validation";
import { eq, and, count, ilike } from "drizzle-orm";

const MAX_NAME_LENGTH = 100;

export async function GET() {
  const userId = await getCurrentUserId();
  if (!userId) return unauthorized();

  const results = await db
    .select({
      id: tags.id,
      name: tags.name,
      createdAt: tags.createdAt,
      noteCount: count(noteTags.noteId),
    })
    .from(tags)
    .leftJoin(noteTags, eq(tags.id, noteTags.tagId))
    .where(eq(tags.userId, userId))
    .groupBy(tags.id)
    .orderBy(tags.name);

  return NextResponse.json(results);
}

export async function POST(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) return unauthorized();

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  if (typeof body.name !== "string" || !body.name.trim()) {
    return badRequest("Name is required");
  }

  const trimmedName = body.name.trim();

  if (trimmedName.length > MAX_NAME_LENGTH) {
    return badRequest("Name is too long");
  }

  // Check for duplicate tag name (case-insensitive). The name is escaped so
  // "%" and "_" in it are compared literally, not as wildcards.
  const [existing] = await db
    .select({ id: tags.id })
    .from(tags)
    .where(
      and(
        eq(tags.userId, userId),
        ilike(tags.name, escapeLikePattern(trimmedName))
      )
    );

  if (existing) {
    return NextResponse.json({ error: "Tag already exists" }, { status: 409 });
  }

  const [tag] = await db
    .insert(tags)
    .values({ userId, name: trimmedName })
    .returning();

  return NextResponse.json(tag, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) return unauthorized();

  const id = req.nextUrl.searchParams.get("id");
  if (!id) return badRequest("Tag ID required");
  if (!isUuid(id)) {
    return NextResponse.json({ error: "Tag not found" }, { status: 404 });
  }

  const [deleted] = await db
    .delete(tags)
    .where(and(eq(tags.id, id), eq(tags.userId, userId)))
    .returning({ id: tags.id });

  if (!deleted) {
    return NextResponse.json({ error: "Tag not found" }, { status: 404 });
  }

  return NextResponse.json({ success: true });
}
