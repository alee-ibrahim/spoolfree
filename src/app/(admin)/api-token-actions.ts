"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createApiToken, revokeApiToken } from "@/lib/inventory/service";
import { TOKEN_DESCRIPTION_MAX, TOKEN_NAME_MAX } from "@/lib/inventory/tokens";
import { requireAdmin } from "@/lib/session";

/** API tokens (0.9.7): admin-only server actions behind the API tokens page. Both write audit rows. */

/** ok: the plain token, shown once by the page and never stored. */
export type CreateApiTokenResult = { ok: true; token: string; name: string } | { ok: false; error: string };

const CreateInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(TOKEN_NAME_MAX),
  description: z.string().trim().max(TOKEN_DESCRIPTION_MAX).optional(),
});

export async function createApiTokenAction(_prev: CreateApiTokenResult | null, fd: FormData): Promise<CreateApiTokenResult> {
  const admin = await requireAdmin();
  const parsed = CreateInput.safeParse({ name: fd.get("name") ?? "", description: fd.get("description") ?? undefined });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const r = await createApiToken(admin.email, parsed.data);
  if (!r.ok) return r;
  revalidatePath("/api-tokens");
  revalidatePath("/audit");
  return { ok: true, token: r.token, name: r.row.name };
}

export async function revokeApiTokenAction(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const admin = await requireAdmin();
  if (!z.string().uuid().safeParse(id).success) return { ok: false, error: "Token not found" };
  const done = await revokeApiToken(admin.email, id);
  revalidatePath("/api-tokens");
  revalidatePath("/audit");
  return done ? { ok: true } : { ok: false, error: "Token not found or already revoked" };
}
