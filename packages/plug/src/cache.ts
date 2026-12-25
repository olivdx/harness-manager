import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const Named = z.array(z.object({ name: z.string() }).passthrough());
const Snapshot = z.object({ instructions: z.string().optional(), tools: Named, prompts: Named });

/** What the centre tells every client at the start; tools and prompts are kept exactly as it sent them. */
export type Snapshot = z.infer<typeof Snapshot>;

export interface Cache {
  /** Undefined when there is none, or none that can be read. */
  load(): Promise<Snapshot | undefined>;
  save(s: Snapshot): Promise<void>;
}

/** The last snapshot of the centre at `url`, on this machine and outside every repo. */
export function createCache(url: string, home = os.homedir()): Cache {
  const dir = path.join(home, ".harness", "plug");
  const file = path.join(dir, `${createHash("sha256").update(url).digest("hex").slice(0, 16)}.json`);
  return {
    async load() {
      try {
        return Snapshot.parse(JSON.parse(await fs.readFile(file, "utf8")));
      } catch {
        return undefined;
      }
    },
    async save(s) {
      await fs.mkdir(dir, { recursive: true });
      // Several plugs share the file: a reader must never see half of it.
      const tmp = `${file}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(tmp, JSON.stringify(s));
        await fs.rename(tmp, file);
      } catch (e) {
        await fs.rm(tmp, { force: true });
        throw e;
      }
    },
  };
}
