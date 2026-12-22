"use server";

import { revalidatePath } from "next/cache";
import {
  ApiError,
  ApiUnreachableError,
  send,
  skillEntry,
  type InstalledSkillSummary,
  type SkillEntry,
  type SkillSource,
} from "@/lib/api";

type ActionResult<T = null> = { ok: true; data: T } | { ok: false; error: string };

function fail(error: unknown): ActionResult<never> {
  if (error instanceof ApiError || error instanceof ApiUnreachableError) {
    return { ok: false, error: error.message };
  }
  return { ok: false, error: "Request failed" };
}

async function write<T>(work: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    const data = await work();
    revalidatePath("/marketplace");
    return { ok: true, data };
  } catch (error) {
    return fail(error);
  }
}

export async function addSource(url: string, name?: string): Promise<ActionResult> {
  return write(async () => {
    await send<SkillSource>("POST", "/skills/sources", name ? { url, name } : { url });
    return null;
  });
}

export async function refreshSource(sourceId: string): Promise<ActionResult> {
  return write(async () => {
    await send<SkillSource>("POST", `/skills/sources/${encodeURIComponent(sourceId)}/refresh`, {});
    return null;
  });
}

export async function removeSource(sourceId: string): Promise<ActionResult> {
  return write(async () => {
    await send("DELETE", `/skills/sources/${encodeURIComponent(sourceId)}`);
    return null;
  });
}

export async function install(sourceId: string, dir: string, catalogCommit: string): Promise<ActionResult> {
  return write(async () => {
    await send<InstalledSkillSummary>("POST", "/skills/install", { sourceId, dir, catalogCommit });
    return null;
  });
}

export async function installAll(sourceId: string, catalogCommit: string): Promise<ActionResult> {
  return write(async () => {
    await send<InstalledSkillSummary[]>("POST", "/skills/install-all", { sourceId, catalogCommit });
    return null;
  });
}

export async function update(key: string, catalogCommit: string): Promise<ActionResult> {
  return write(async () => {
    await send<InstalledSkillSummary>("POST", `/skills/${encodeURIComponent(key)}/update`, { catalogCommit });
    return null;
  });
}

export async function uninstall(key: string): Promise<ActionResult> {
  return write(async () => {
    await send("DELETE", `/skills/${encodeURIComponent(key)}`);
    return null;
  });
}

export async function loadEntry(sourceId: string, dir: string): Promise<ActionResult<SkillEntry>> {
  try {
    return { ok: true, data: await skillEntry(sourceId, dir) };
  } catch (error) {
    return fail(error);
  }
}
