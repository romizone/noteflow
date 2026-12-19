import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { notes, noteTags, tags, notebooks } from "@/lib/schema";
import { getCurrentUserId, unauthorized } from "@/lib/auth-helpers";
import { badRequest, isUuid, isUuidArray, readJson } from "@/lib/validation";
import { eq, and, desc, inArray } from "drizzle-orm";

const MAX_TITLE_LENGTH = 500;
const MAX_CONTENT_LENGTH = 500_000; // ~500KB

const ALLOWED_NOTE_FIELDS = new Set([
  "title",
  "content",
  "plainText",
  "notebookId",
  "isPinned",
  "isFavorite",
  "isTrashed",
  "trashedAt",
]);

const BOOLEAN_NOTE_FIELDS = ["isPinned", "isFavorite", "isTrashed"] as const;

function pickAllowed(obj: Record<string, unknown>) {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (ALLOWED_NOTE_FIELDS.has(key)) result[key] = obj[key];
  }
  return result;
}

/** Returns an error message for bad title/content/plainText, else null. */
function validateText(fields: Record<string, unknown>): string | null {
  const { title, content, plainText } = fields;
  if (title !== undefined && title !== null) {
    if (typeof title !== "string") return "Title must be a string";
    if (title.length > MAX_TITLE_LENGTH) return "Title is too long";
  }
  if (content !== undefined && content !== null) {
    if (typeof content !== "string") return "Content must be a string";
    if (content.length > MAX_CONTENT_LENGTH) return "Content is too long";
  }
  if (plainText !== undefined && plainText !== null) {
    if (typeof plainText !== "string") return "Plain text must be a string";
    if (plainText.length > MAX_CONTENT_LENGTH) return "Content is too long";
  }
  return null;
}

async function validateNotebookOwnership(notebookId: string, userId: string) {
  const [nb] = await db
    .select({ id: notebooks.id })
    .from(notebooks)
    .where(and(eq(notebooks.id, notebookId), eq(notebooks.userId, userId)));
  return !!nb;
}

async function validateTagOwnership(tagIds: string[], userId: string) {
  if (!tagIds.length) return true;
  const owned = await db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.userId, userId), inArray(tags.id, tagIds)));
  return owned.length === tagIds.length;
}

export async function GET(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) return unauthorized();

  const notebookId = req.nextUrl.searchParams.get("notebookId");
  const tagId = req.nextUrl.searchParams.get("tagId");
  const trashed = req.nextUrl.searchParams.get("trashed") === "true";

  if (notebookId && !isUuid(notebookId)) return badRequest("Invalid notebook ID");
  if (tagId && !isUuid(tagId)) return badRequest("Invalid tag ID");

  const conditions = [eq(notes.userId, userId)];

  if (trashed) {
    conditions.push(eq(notes.isTrashed, true));
  } else {
    conditions.push(eq(notes.isTrashed, false));
  }

  if (notebookId) {
    if (!(await validateNotebookOwnership(notebookId, userId))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    conditions.push(eq(notes.notebookId, notebookId));
  }

  let results;

  if (tagId) {
    results = await db
      .select({
        id: notes.id,
        title: notes.title,
        content: notes.content,
        plainText: notes.plainText,
        notebookId: notes.notebookId,
        isPinned: notes.isPinned,
        isFavorite: notes.isFavorite,
        isTrashed: notes.isTrashed,
        createdAt: notes.createdAt,
        updatedAt: notes.updatedAt,
      })
      .from(notes)
      .innerJoin(noteTags, eq(notes.id, noteTags.noteId))
      .where(and(...conditions, eq(noteTags.tagId, tagId)))
      .orderBy(desc(notes.isPinned), desc(notes.updatedAt));
  } else {
    results = await db
      .select()
      .from(notes)
      .where(and(...conditions))
      .orderBy(desc(notes.isPinned), desc(notes.updatedAt));
  }

  return NextResponse.json(results);
}

export async function POST(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) return unauthorized();

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const textError = validateText(body);
  if (textError) return badRequest(textError);

  // Validate notebookId ownership
  if (body.notebookId) {
    if (
      !isUuid(body.notebookId) ||
      !(await validateNotebookOwnership(body.notebookId, userId))
    ) {
      return badRequest("Invalid notebook");
    }
  }

  // Validate tagIds shape and ownership
  let tagIds: string[] = [];
  if (body.tagIds !== undefined && body.tagIds !== null) {
    if (!isUuidArray(body.tagIds)) return badRequest("Invalid tag IDs");
    tagIds = [...new Set<string>(body.tagIds)];
    if (!(await validateTagOwnership(tagIds, userId))) {
      return badRequest("Invalid tag IDs");
    }
  }

  const [note] = await db
    .insert(notes)
    .values({
      userId,
      title: body.title || "Untitled",
      content: body.content || "",
      plainText: body.plainText || "",
      notebookId: body.notebookId || null,
    })
    .returning();

  if (tagIds.length) {
    await db.insert(noteTags).values(
      tagIds.map((tagId) => ({
        noteId: note.id,
        tagId,
      }))
    );
  }

  return NextResponse.json(note, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) return unauthorized();

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const { id, tagIds: rawTagIds, ...rawUpdates } = body;

  if (!id) return badRequest("Note ID required");
  if (!isUuid(id)) {
    return NextResponse.json({ error: "Note not found" }, { status: 404 });
  }

  // Allow-list: only permit known safe fields
  const updates = pickAllowed(rawUpdates);

  // Validate field types
  const textError = validateText(updates);
  if (textError) return badRequest(textError);
  if (updates.title === null) return badRequest("Title must be a string");

  for (const field of BOOLEAN_NOTE_FIELDS) {
    if (updates[field] !== undefined && typeof updates[field] !== "boolean") {
      return badRequest(`${field} must be a boolean`);
    }
  }

  // Convert date strings to Date objects for Drizzle
  if (updates.trashedAt !== undefined && updates.trashedAt !== null) {
    const parsed =
      typeof updates.trashedAt === "string"
        ? new Date(updates.trashedAt)
        : null;
    if (!parsed || isNaN(parsed.getTime())) {
      return badRequest("Invalid date");
    }
    updates.trashedAt = parsed;
  }
  updates.updatedAt = new Date();

  // Validate notebookId ownership if being changed (allow null to remove from notebook)
  if (updates.notebookId !== undefined && updates.notebookId !== null) {
    if (!isUuid(updates.notebookId)) return badRequest("Invalid notebook ID");
    if (!(await validateNotebookOwnership(updates.notebookId, userId))) {
      return badRequest("Invalid notebook");
    }
  }

  // Validate tagIds before touching the note, so a bad list changes nothing.
  let tagIds: string[] | undefined;
  if (rawTagIds !== undefined) {
    if (!isUuidArray(rawTagIds)) return badRequest("Invalid tag IDs");
    tagIds = [...new Set<string>(rawTagIds)];
    if (!(await validateTagOwnership(tagIds, userId))) {
      return badRequest("Invalid tag IDs");
    }
  }

  const [note] = await db
    .update(notes)
    .set(updates)
    .where(and(eq(notes.id, id), eq(notes.userId, userId)))
    .returning();

  if (!note) {
    return NextResponse.json({ error: "Note not found" }, { status: 404 });
  }

  if (tagIds !== undefined) {
    await db.delete(noteTags).where(eq(noteTags.noteId, id));
    if (tagIds.length) {
      await db
        .insert(noteTags)
        .values(tagIds.map((tagId) => ({ noteId: id, tagId })));
    }
  }

  return NextResponse.json(note);
}

export async function DELETE(req: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) return unauthorized();

  const id = req.nextUrl.searchParams.get("id");
  if (!id) return badRequest("Note ID required");
  if (!isUuid(id)) {
    return NextResponse.json({ error: "Note not found" }, { status: 404 });
  }

  const [deleted] = await db
    .delete(notes)
    .where(and(eq(notes.id, id), eq(notes.userId, userId)))
    .returning({ id: notes.id });

  if (!deleted) {
    return NextResponse.json({ error: "Note not found" }, { status: 404 });
  }

  return NextResponse.json({ success: true });
}
