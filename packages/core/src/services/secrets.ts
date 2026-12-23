import { HarnessError } from "../errors.js";
import type { Secret } from "../generated/prisma/client.js";
import type { HarnessDeps } from "../harness.js";
import { parseInput, SecretInputSchema, SecretPatchSchema, type SecretInput, type SecretPatch } from "../schemas/index.js";
import type { SecretCipher } from "../secrets/cipher.js";
import { isMissingRow, isUniqueViolation } from "./db-errors.js";

/** A secret as lists show it: never its value. */
export interface SecretView {
  name: string;
  description: string;
  /** False when it was sealed with a key this machine no longer has: the value must be entered again. */
  readable: boolean;
  lastUsedAt: Date | null;
  /** Repo name, or the folder of an unregistered repo. */
  lastUsedIn: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RevealedSecret {
  name: string;
  description: string;
  value: string;
}

/** Machine-wide secrets for agents. The only code that decrypts them. */
export class SecretService {
  constructor(
    private readonly deps: HarnessDeps,
    private readonly cipher: SecretCipher,
  ) {}

  async list(): Promise<SecretView[]> {
    const [rows, keyId] = await Promise.all([this.rows(), this.cipher.currentKeyId()]);
    return rows.map((r) => view(r, keyId));
  }

  async create(raw: SecretInput): Promise<SecretView> {
    const { name, description, value } = parseInput(SecretInputSchema, raw, "secret");
    const sealed = await this.cipher.seal(name, value);
    try {
      return view(await this.deps.prisma.secret.create({ data: { name, description, ...sealed } }), sealed.keyId);
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      throw new HarnessError({
        code: "INVALID_STATE",
        error: `Secret "${name}" already exists`,
        why: "Each secret has its own name.",
        fix: "Edit the existing secret, or choose another name.",
      });
    }
  }

  /** Changes only the given fields; without `value` the stored value is kept. */
  async update(name: string, raw: SecretPatch): Promise<SecretView> {
    const { description, value } = parseInput(SecretPatchSchema, raw, "secret");
    await this.find(name);
    const sealed = value === undefined ? {} : await this.cipher.seal(name, value);
    try {
      const row = await this.deps.prisma.secret.update({
        where: { name },
        data: { ...(description === undefined ? {} : { description }), ...sealed },
      });
      return view(row, await this.cipher.currentKeyId());
    } catch (e) {
      if (isMissingRow(e)) throw await this.unknown(name); // deleted meanwhile
      throw e;
    }
  }

  async remove(name: string): Promise<void> {
    const { count } = await this.deps.prisma.secret.deleteMany({ where: { name } });
    if (count === 0) throw await this.unknown(name);
  }

  /** The value, for an agent. Records when and where it was used. */
  async reveal(name: string, usedIn: string | null): Promise<RevealedSecret> {
    const row = await this.find(name);
    const value = await this.cipher.open(name, row);
    if (value === null) {
      throw new HarnessError({
        code: "INVALID_STATE",
        error: `Secret "${name}" cannot be read`,
        why: "It was saved with a key this machine does not have, or its stored data was changed.",
        fix: "Ask the user to enter its value again on the dashboard's Secrets page.",
      });
    }
    // Using a secret is not an edit: updatedAt keeps its value. When the secret was edited or deleted
    // meanwhile, nothing matches and this use is not recorded.
    await this.deps.prisma.secret.updateMany({
      where: { name, updatedAt: row.updatedAt },
      data: { lastUsedAt: this.deps.now(), lastUsedIn: usedIn, updatedAt: row.updatedAt },
    });
    return { name, description: row.description, value };
  }

  /** Every readable value, to mask them in stored output. Does not count as a use. */
  async values(): Promise<Array<{ name: string; value: string }>> {
    const opened = await Promise.all(
      (await this.rows()).map(async (r) => ({ name: r.name, value: await this.cipher.open(r.name, r) })),
    );
    return opened.filter((s): s is { name: string; value: string } => s.value !== null);
  }

  /** In name code-unit order (not the database collation). */
  private async rows(): Promise<Secret[]> {
    const rows = await this.deps.prisma.secret.findMany();
    return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  private async find(name: string): Promise<Secret> {
    const row = await this.deps.prisma.secret.findUnique({ where: { name } });
    if (!row) throw await this.unknown(name);
    return row;
  }

  private async unknown(name: string): Promise<HarnessError> {
    const names = (await this.rows()).map((r) => r.name);
    return new HarnessError({
      code: "NOT_FOUND",
      error: `No secret named "${name}"`,
      why: "The harness has no secret with that name.",
      fix: names.length
        ? `Use one of: ${names.join(", ")}; or ask the user to add it on the dashboard's Secrets page.`
        : "Ask the user to add it on the dashboard's Secrets page.",
    });
  }
}

function view(r: Secret, currentKeyId: string | null): SecretView {
  return {
    name: r.name,
    description: r.description,
    readable: r.keyId === currentKeyId,
    lastUsedAt: r.lastUsedAt,
    lastUsedIn: r.lastUsedIn,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}
