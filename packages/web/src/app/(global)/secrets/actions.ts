"use server";

import { revalidatePath } from "next/cache";
import { ApiError, ApiUnreachableError, send, type SecretView } from "@/lib/api";

type ActionResult = { ok: true; data: null } | { ok: false; error: string };

async function write(work: () => Promise<unknown>): Promise<ActionResult> {
  try {
    await work();
    revalidatePath("/secrets");
    return { ok: true, data: null };
  } catch (error) {
    if (error instanceof ApiError || error instanceof ApiUnreachableError) return { ok: false, error: error.message };
    return { ok: false, error: "Request failed" };
  }
}

export async function addSecret(input: { name: string; description: string; value: string }): Promise<ActionResult> {
  return write(() => send<SecretView>("POST", "/secrets", input));
}

/** Without `value` the stored value is kept. */
export async function updateSecret(
  name: string,
  input: { description: string; value?: string },
): Promise<ActionResult> {
  return write(() => send<SecretView>("POST", `/secrets/${encodeURIComponent(name)}`, input));
}

export async function removeSecret(name: string): Promise<ActionResult> {
  return write(() => send("DELETE", `/secrets/${encodeURIComponent(name)}`));
}
