"use server";

import { revalidatePath } from "next/cache";
import { ApiError, ApiUnreachableError, send, type IssuedMachineKey } from "@/lib/api";
import type { ActionResult, NewKey } from "@/components/machines/Machines";

async function write<T>(work: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    const data = await work();
    revalidatePath("/machines");
    return { ok: true, data };
  } catch (error) {
    if (error instanceof ApiError || error instanceof ApiUnreachableError) return { ok: false, error: error.message };
    return { ok: false, error: "Request failed" };
  }
}

async function issue(path: string, body?: unknown): Promise<NewKey> {
  const { machine, key } = (await send<IssuedMachineKey>("POST", path, body))!;
  return { name: machine.name, key };
}

export async function addMachine(name: string): Promise<ActionResult<NewKey>> {
  return write(() => issue("/machines", { name }));
}

/** The old key stops working. */
export async function replaceKey(id: string): Promise<ActionResult<NewKey>> {
  return write(() => issue(`/machines/${encodeURIComponent(id)}/key`));
}

export async function revokeMachine(id: string): Promise<ActionResult<null>> {
  return write(async () => {
    await send("DELETE", `/machines/${encodeURIComponent(id)}`);
    return null;
  });
}
