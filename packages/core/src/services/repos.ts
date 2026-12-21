import { HarnessError } from "../errors.js";
import type { Prisma, Repo } from "../generated/prisma/client.js";
import { DEFAULT_AGENTS } from "../domain/default-agents.js";
import { detectMainBranch, inspectWorktree, type WorktreeInfo } from "../git/inspect.js";
import type { HarnessDeps } from "../harness.js";
import {
  parseInput,
  RepoConfigInputSchema,
  RepoConfigPatchSchema,
  type RepoConfigInput,
  type RepoConfigPatch,
} from "../schemas/index.js";

export class RepoService {
  constructor(private readonly deps: HarnessDeps) {}

  async init(repoRoot: string, raw: RepoConfigInput): Promise<Repo> {
    // Validated here too (not only at the tool boundary): repo-supplied regexes must compile and guards stay on.
    const input = parseInput(RepoConfigInputSchema, raw, "repo config");
    const info = await inspectWorktree(repoRoot);
    const existing = await this.deps.prisma.repo.findUnique({ where: { rootCommit: info.rootCommit } });
    if (existing) throw alreadyRegistered(existing);
    try {
      return await this.deps.prisma.$transaction(async (tx) => {
        const repo = await tx.repo.create({
          data: {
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
        const winner = await this.deps.prisma.repo.findUnique({ where: { rootCommit: info.rootCommit } });
        if (winner) throw alreadyRegistered(winner);
      }
      throw e;
    }
  }

  async resolve(
    repoRoot: string,
  ): Promise<{ info: WorktreeInfo; repo: Repo | null; relinkCandidate: Repo | null }> {
    const info = await inspectWorktree(repoRoot);
    const { prisma } = this.deps;
    let repo = await prisma.repo.findUnique({ where: { rootCommit: info.rootCommit } });
    if (repo) {
      const patch: Prisma.RepoUpdateInput = {};
      if (repo.localPath !== info.mainCheckoutPath) patch.localPath = info.mainCheckoutPath;
      if (info.remoteUrl && repo.remoteUrl !== info.remoteUrl) patch.remoteUrl = info.remoteUrl;
      if (Object.keys(patch).length > 0) repo = await prisma.repo.update({ where: { id: repo.id }, data: patch });
      return { info, repo, relinkCandidate: null };
    }
    const relinkCandidate = await prisma.repo.findFirst({ where: { localPath: info.mainCheckoutPath } });
    return { info, repo: null, relinkCandidate };
  }

  async require(repoRoot: string): Promise<{ info: WorktreeInfo; repo: Repo }> {
    const { info, repo, relinkCandidate } = await this.resolve(repoRoot);
    if (repo) return { info, repo };
    throw notRegistered(info, relinkCandidate);
  }

  async relink(repoRoot: string): Promise<Repo> {
    const { info, repo, relinkCandidate } = await this.resolve(repoRoot);
    if (repo) return repo;
    if (!relinkCandidate) {
      throw new HarnessError({
        code: "REPO_NOT_REGISTERED",
        error: "No registered repo to relink to this checkout",
        why: `No repo is registered with root commit ${info.rootCommit} or at ${info.mainCheckoutPath}.`,
        fix: "Ask the user whether to register it with harness_init; do not run harness_init without their approval.",
      });
    }
    return this.deps.prisma.repo.update({
      where: { id: relinkCandidate.id },
      data: { rootCommit: info.rootCommit, remoteUrl: info.remoteUrl ?? relinkCandidate.remoteUrl },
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
    return this.deps.prisma.repo.update({ where: { id: repo.id }, data });
  }

  mainBranch(repo: Repo, info: WorktreeInfo): Promise<string> {
    return detectMainBranch(info.worktreePath, repo.mainBranch);
  }
}

function alreadyRegistered(repo: Repo): HarnessError {
  return new HarnessError({
    code: "ALREADY_REGISTERED",
    error: `Repo "${repo.name}" is already registered`,
    why: `A repo with the same root commit exists (id ${repo.id}).`,
    fix: "Use harness_update_config to change its configuration.",
  });
}

function notRegistered(info: WorktreeInfo, candidate: Repo | null): HarnessError {
  return new HarnessError({
    code: "REPO_NOT_REGISTERED",
    error: "This repo is not registered with the harness",
    why: candidate
      ? `No repo matches root commit ${info.rootCommit}, but "${candidate.name}" is registered at ${candidate.localPath} (history was probably rewritten).`
      : `No repo is registered with root commit ${info.rootCommit}.`,
    fix: candidate
      ? `Ask the user whether to relink "${candidate.name}" to this history, then call harness_relink.`
      : "Ask the user whether to register this repo, then call harness_init.",
  });
}
