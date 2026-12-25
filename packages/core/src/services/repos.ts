import { HarnessError } from "../errors.js";
import type { Prisma, Repo } from "../generated/prisma/client.js";
import { DEFAULT_AGENTS } from "../domain/default-agents.js";
import { pathProjectKey, remoteProjectKey } from "../git/project-key.js";
import type { HarnessDeps } from "../harness.js";
import type { Checkout, Machine } from "../machine/types.js";
import {
  parseInput,
  RepoConfigInputSchema,
  RepoConfigPatchSchema,
  type RepoConfigInput,
  type RepoConfigPatch,
} from "../schemas/index.js";
import { assertInstalled, skillKeys } from "./required-skills.js";

export class RepoService {
  constructor(private readonly deps: HarnessDeps) {}

  async init(machine: Machine, repoRoot: string, raw: RepoConfigInput): Promise<Repo> {
    // Validated here too (not only at the tool boundary): repo-supplied regexes must compile and guards stay on.
    const input = parseInput(RepoConfigInputSchema, raw, "repo config");
    const info = await checkout(machine, repoRoot);
    const projectKey = projectKeyOf(info);
    const existing =
      (await this.findRegistered(info)) ?? (await this.deps.prisma.repo.findUnique({ where: { projectKey } }));
    if (existing) throw alreadyRegistered(existing, info);
    const requiredSkills = skillKeys(input.requiredSkills);
    await assertInstalled(this.deps.prisma, requiredSkills);
    try {
      return await this.deps.prisma.$transaction(async (tx) => {
        const repo = await tx.repo.create({
          data: {
            projectKey,
            rootCommit: info.rootCommit,
            name: input.name,
            localPath: info.mainCheckoutPath,
            remoteUrl: info.remoteUrl,
            mainBranch: input.mainBranch ?? null,
            description: input.description ?? null,
            hardConstraints: (input.hardConstraints ?? []) as Prisma.InputJsonValue,
            setupCommand: input.setupCommand ?? null,
            checkCommands: (input.checkCommands ?? []) as Prisma.InputJsonValue,
            shell: input.shell ?? null,
            requiredSkills,
            ...(input.debugPatterns !== undefined ? { debugPatterns: input.debugPatterns as Prisma.InputJsonValue } : {}),
            ...(input.traceGuard !== undefined ? { traceGuard: input.traceGuard as Prisma.InputJsonValue } : {}),
          },
        });
        await tx.repoNotes.create({ data: { repoId: repo.id } });
        await tx.agent.createMany({
          data: DEFAULT_AGENTS.map((a) => ({
            repoId: repo.id,
            key: a.key,
            role: a.role,
            model: a.model ?? null,
            tools: (a.tools ?? []) as Prisma.InputJsonValue,
            instructions: a.instructions,
          })),
        });
        return repo;
      });
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") {
        const winner = await this.deps.prisma.repo.findUnique({ where: { projectKey } });
        if (winner) throw alreadyRegistered(winner, info);
      }
      throw e;
    }
  }

  /**
   * The registered repo this checkout belongs to: the same hosted project, whatever its folder or root
   * commit; else the same folder and root commit (its remote was added or removed). A remote that now
   * names another project is never matched: it may be a new project split from this one.
   */
  private async findRegistered(info: Checkout): Promise<Repo | null> {
    const { prisma } = this.deps;
    const projectKey = remoteProjectKey(info.remoteUrl);
    const sameProject = projectKey ? await prisma.repo.findUnique({ where: { projectKey } }) : null;
    return (
      sameProject ??
      (await prisma.repo.findFirst({
        where: {
          localPath: info.mainCheckoutPath,
          rootCommit: info.rootCommit,
          ...(projectKey ? { projectKey: { startsWith: pathProjectKey("") } } : {}),
        },
        orderBy: { updatedAt: "desc" },
      }))
    );
  }

  /** A repo that is probably this one, but only the user can tell: same folder, or a moved one without a remote. */
  private async findRelinkCandidate(info: Checkout): Promise<Repo | null> {
    const { prisma } = this.deps;
    const orderBy = { updatedAt: "desc" } as const;
    const samePath = await prisma.repo.findFirst({ where: { localPath: info.mainCheckoutPath }, orderBy });
    if (samePath || remoteProjectKey(info.remoteUrl)) return samePath;
    return prisma.repo.findFirst({
      where: { rootCommit: info.rootCommit, projectKey: { startsWith: pathProjectKey("") } },
      orderBy,
    });
  }

  async resolve(
    machine: Machine,
    repoRoot: string,
  ): Promise<{ info: Checkout; repo: Repo | null; relinkCandidate: Repo | null }> {
    const info = await checkout(machine, repoRoot);
    const repo = await this.findRegistered(info);
    if (!repo) return { info, repo: null, relinkCandidate: await this.findRelinkCandidate(info) };

    const projectKey = remoteProjectKey(info.remoteUrl);
    const patch: Prisma.RepoUpdateInput = {};
    if (repo.localPath !== info.mainCheckoutPath) patch.localPath = info.mainCheckoutPath;
    if (repo.rootCommit !== info.rootCommit) patch.rootCommit = info.rootCommit;
    if (info.remoteUrl && repo.remoteUrl !== info.remoteUrl) patch.remoteUrl = info.remoteUrl;
    if (projectKey && repo.projectKey !== projectKey) patch.projectKey = projectKey;
    if (Object.keys(patch).length === 0) return { info, repo, relinkCandidate: null };
    const updated = await this.deps.prisma.repo.update({ where: { id: repo.id }, data: patch });
    return { info, repo: updated, relinkCandidate: null };
  }

  async require(machine: Machine, repoRoot: string): Promise<{ info: Checkout; repo: Repo }> {
    const { info, repo, relinkCandidate } = await this.resolve(machine, repoRoot);
    if (repo) return { info, repo };
    throw notRegistered(info, relinkCandidate);
  }

  async relink(machine: Machine, repoRoot: string): Promise<Repo> {
    const { info, repo, relinkCandidate } = await this.resolve(machine, repoRoot);
    if (repo) return repo;
    if (!relinkCandidate) {
      throw new HarnessError({
        code: "REPO_NOT_REGISTERED",
        error: "No registered repo to relink to this checkout",
        why: `No repo is registered as ${projectKeyOf(info)}, with root commit ${info.rootCommit} or at ${info.mainCheckoutPath}.`,
        fix: "Ask the user whether to register it with harness_init; do not run harness_init without their approval.",
      });
    }
    return this.deps.prisma.repo.update({
      where: { id: relinkCandidate.id },
      data: {
        // Without a hosted remote now, a project the repo was registered as is still its best name.
        projectKey:
          remoteProjectKey(info.remoteUrl) ??
          (isPathKey(relinkCandidate.projectKey) ? projectKeyOf(info) : relinkCandidate.projectKey),
        rootCommit: info.rootCommit,
        localPath: info.mainCheckoutPath,
        remoteUrl: info.remoteUrl ?? relinkCandidate.remoteUrl,
      },
    });
  }

  async updateConfig(repo: Repo, raw: RepoConfigPatch): Promise<Repo> {
    const patch = parseInput(RepoConfigPatchSchema, raw, "repo config patch");
    const data: Prisma.RepoUpdateInput = {};
    if (patch.name !== undefined) data.name = patch.name;
    if (patch.description !== undefined) data.description = patch.description;
    if (patch.hardConstraints !== undefined) data.hardConstraints = patch.hardConstraints as Prisma.InputJsonValue;
    if (patch.setupCommand !== undefined) data.setupCommand = patch.setupCommand;
    if (patch.checkCommands !== undefined) data.checkCommands = patch.checkCommands as Prisma.InputJsonValue;
    if (patch.mainBranch !== undefined) data.mainBranch = patch.mainBranch;
    if (patch.shell !== undefined) data.shell = patch.shell;
    if (patch.debugPatterns !== undefined) data.debugPatterns = patch.debugPatterns as Prisma.InputJsonValue;
    if (patch.traceGuard !== undefined) data.traceGuard = patch.traceGuard as Prisma.InputJsonValue;
    if (patch.requiredSkills !== undefined) {
      const requiredSkills = skillKeys(patch.requiredSkills);
      const stored = skillKeys(repo.requiredSkills);
      await assertInstalled(this.deps.prisma, requiredSkills.filter((k) => !stored.includes(k)));
      data.requiredSkills = requiredSkills;
    }
    return this.deps.prisma.repo.update({ where: { id: repo.id }, data });
  }

  mainBranch(repo: Repo, info: Checkout): Promise<string> {
    return info.machine.ops.detectMainBranch(info.worktreePath, repo.mainBranch);
  }
}

/** The only place that ties a worktree to its machine. */
async function checkout(machine: Machine, repoRoot: string): Promise<Checkout> {
  return { ...(await machine.ops.inspectWorktree(repoRoot)), machine };
}

function projectKeyOf(info: Checkout): string {
  return remoteProjectKey(info.remoteUrl) ?? pathProjectKey(info.mainCheckoutPath);
}

function isPathKey(projectKey: string): boolean {
  return projectKey.startsWith(pathProjectKey(""));
}

function alreadyRegistered(repo: Repo, info: Checkout): HarnessError {
  return new HarnessError({
    code: "ALREADY_REGISTERED",
    error: `Repo "${repo.name}" is already registered`,
    why: `This project is already registered as ${repo.projectKey} (id ${repo.id}).`,
    fix:
      isPathKey(repo.projectKey) && repo.rootCommit !== info.rootCommit
        ? `Its git history differs from the registered one. Ask the user whether to relink "${repo.name}", then call harness_relink; use harness_update_config to change its configuration.`
        : "Use harness_update_config to change its configuration.",
  });
}

function notRegistered(info: Checkout, candidate: Repo | null): HarnessError {
  return new HarnessError({
    code: "REPO_NOT_REGISTERED",
    error: "This repo is not registered with the harness",
    why: candidate
      ? `No repo matches ${projectKeyOf(info)} with root commit ${info.rootCommit}, but "${candidate.name}" is registered at ${candidate.localPath} (its remote changed, its history was rewritten, or its folder moved).`
      : `No repo is registered as ${projectKeyOf(info)} (root commit ${info.rootCommit}).`,
    fix: candidate
      ? `Ask the user whether to relink "${candidate.name}" to this checkout, then call harness_relink.`
      : "Ask the user whether to register this repo, then call harness_init.",
  });
}
