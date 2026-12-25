import os from "node:os";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createHarness } from "../harness.js";
import { createTestDb, type TestDb } from "../testing/index.js";
import { nameLocalMachine } from "./local-machine.js";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
}, 120_000);
afterAll(async () => {
  await db.dispose();
});
beforeEach(async () => {
  await db.prisma.machine.deleteMany({ where: { id: { not: "local" } } });
  await db.prisma.machine.update({ where: { id: "local" }, data: { name: "This machine" } });
});
const stored = async () => (await db.prisma.machine.findUniqueOrThrow({ where: { id: "local" } })).name;

it("takes the host name once", async () => {
  expect(await nameLocalMachine(db.prisma, "desk")).toBe("desk");
  expect(await nameLocalMachine(db.prisma, "renamed-host")).toBe("desk");
  expect(await stored()).toBe("desk");
});

it("adds a number when the name is taken", async () => {
  await db.prisma.machine.createMany({ data: [{ name: "desk" }] });
  expect(await nameLocalMachine(db.prisma, "desk")).toBe("desk (2)");
  await db.prisma.machine.update({ where: { id: "local" }, data: { name: "This machine" } });
  await db.prisma.machine.createMany({ data: [{ name: "desk (2)" }] });
  expect(await nameLocalMachine(db.prisma, "desk")).toBe("desk (3)");
});

it("harness.nameLocalMachine also names the machine this process uses", async () => {
  const h = createHarness({ prisma: db.prisma, databaseUrl: db.url });
  expect(h.localMachine.name).toBe("This machine");
  await h.nameLocalMachine();
  expect(h.localMachine.name).toBe(os.hostname());
  expect(await stored()).toBe(os.hostname());
});
