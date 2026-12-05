import type { Role } from "../types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9]{8,15}$/;

export const ROLES: readonly Role[] = ["owner", "accountant", "sales_manager", "rep", "warehouse", "viewer"];

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}

/** A trimmed, non-empty string of at most `max` characters, or null. */
export function str(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : null;
}

export type Identifier = { email: string | null; phone: string | null };

/** Normalises a login identifier: lower-case email, or digits-only phone. */
export function identifier(raw: unknown): Identifier | null {
  const v = str(raw, 254);
  if (!v) return null;
  if (EMAIL_RE.test(v)) return { email: v.toLowerCase(), phone: null };
  const p = v.replace(/[\s-]/g, "");
  if (PHONE_RE.test(p)) return { email: null, phone: p };
  return null;
}

export async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
