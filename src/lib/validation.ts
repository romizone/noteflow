import { NextRequest, NextResponse } from "next/server";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True only for a well-formed UUID string (what every `id` column holds). */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** True for an array made up only of well-formed UUID strings. */
export function isUuidArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isUuid);
}

/**
 * Parse a JSON request body. Returns null when the body is missing,
 * malformed, or not a plain object, so callers can answer 400 instead of 500.
 */
export async function readJson(req: NextRequest) {
  try {
    const body = await req.json();
    return body && typeof body === "object" && !Array.isArray(body)
      ? body
      : null;
  } catch {
    return null;
  }
}

export function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

/** Escape LIKE/ILIKE wildcards so user text is matched literally. */
export function escapeLikePattern(str: string): string {
  return str.replace(/[%_\\]/g, (ch) => `\\${ch}`);
}
