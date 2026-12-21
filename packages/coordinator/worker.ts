// Worker-side claim worktrees (C6 part 2, PLAN 5.4): one manager per PC and
// slot. It creates a fresh worktree when a claim is granted and removes the
// worktree when the claim ends or its lease expires, by reconciling the slot's
// worktree directory against the claims that are still active.

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  assertSafeName,
  createClaimWorktree,
  defaultWorktreeGit,
  listWorktrees,
  removeClaimWorktree,
  worktreePathForClaim,
  type ClaimWorktree,
  type GitWorktreeRunner,
} from './worktrees';

export interface ActiveClaimRef {
  claimId: number;
  /** When set, only this epoch of the claim counts as active. */
  epoch?: number;
}

export interface WorkerWorktreeOptions {
  /** Canonical or worker checkout that owns the git worktree metadata. */
  repoDir: string;
  /** Worktree root, for example `<repo>/.worktrees`. */
  root: string;
  pc: string;
  slotId: string;
  git?: GitWorktreeRunner;
}

export interface WorkerClaimInput {
  claimId: number;
  cardId: string;
  epoch: number;
  /** Claim branch from the coordinator (`card/<ID>-<slot>[-q<epoch>]`). */
  branch: string;
  /** Claimed base commit (40-character SHA from the claim view). */
  baseSha: string;
}

export interface TrackedWorktree {
  path: string;
  claimId: number;
  epoch: number;
  cardId: string;
}

const CLAIM_DIR_RE = /^(.+)-e(\d+)-c(\d+)$/;

/** Parse a claim worktree directory name `<card>-e<epoch>-c<claimId>`. */
export function parseClaimWorktreeName(dirName: string): { cardId: string; epoch: number; claimId: number } | null {
  const match = CLAIM_DIR_RE.exec(dirName);
  if (!match) return null;
  const cardId = match[1]!;
  const epoch = Number(match[2]);
  const claimId = Number(match[3]);
  if (!Number.isInteger(epoch) || epoch < 1 || !Number.isInteger(claimId) || claimId < 1) return null;
  return { cardId, epoch, claimId };
}

function isActive(refs: readonly ActiveClaimRef[], claimId: number, epoch: number): boolean {
  return refs.some((ref) => ref.claimId === claimId && (ref.epoch === undefined || ref.epoch === epoch));
}

export class WorkerWorktrees {
  readonly repoDir: string;
  readonly root: string;
  readonly pc: string;
  readonly slotId: string;
  private readonly git: GitWorktreeRunner;
  private readonly trackedByPath = new Map<string, TrackedWorktree>();

  constructor(options: WorkerWorktreeOptions) {
    this.repoDir = path.resolve(options.repoDir);
    this.root = path.resolve(options.root);
    this.pc = assertSafeName(options.pc, 'pc id');
    this.slotId = assertSafeName(options.slotId, 'slot id');
    this.git = options.git ?? defaultWorktreeGit;
  }

  /** Directory that holds this PC/slot worktrees; always inside the root. */
  slotDir(): string {
    const target = path.resolve(this.root, this.pc, this.slotId);
    const relative = path.relative(this.root, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('slot worktree directory escapes the worktree root');
    }
    return target;
  }

  /** Worktrees prepared by this manager that still exist on disk. */
  tracked(): TrackedWorktree[] {
    for (const entry of [...this.trackedByPath.values()]) {
      if (!existsSync(entry.path)) this.trackedByPath.delete(entry.path);
    }
    return [...this.trackedByPath.values()];
  }

  /**
   * Create the fresh worktree for a newly granted claim. Calling it again for
   * the same claim returns the existing worktree. A different claim always
   * gets a fresh worktree at its own claimed base commit.
   */
  prepare(claim: WorkerClaimInput): ClaimWorktree {
    const target = worktreePathForClaim({
      root: this.root,
      pc: this.pc,
      slotId: this.slotId,
      cardId: claim.cardId,
      epoch: claim.epoch,
      claimId: claim.claimId,
    });
    const baseSha = String(claim.baseSha).toLowerCase();
    if (this.trackedByPath.has(target) && existsSync(target)) {
      const tracked = this.trackedByPath.get(target)!;
      if (tracked.claimId === claim.claimId && tracked.epoch === claim.epoch) {
        return { path: target, branch: claim.branch, base_sha: baseSha };
      }
    }
    const created = createClaimWorktree({
      repoDir: this.repoDir,
      root: this.root,
      pc: this.pc,
      slotId: this.slotId,
      cardId: claim.cardId,
      epoch: claim.epoch,
      claimId: claim.claimId,
      branch: claim.branch,
      baseSha,
      git: this.git,
    });
    this.trackedByPath.set(created.path, { path: created.path, claimId: claim.claimId, epoch: claim.epoch, cardId: claim.cardId });
    return created;
  }

  /** Claim worktrees currently on disk in this slot's directory. */
  pending(): TrackedWorktree[] {
    const slotDir = this.slotDir();
    if (!existsSync(slotDir)) return [];
    const entries: TrackedWorktree[] = [];
    for (const entry of readdirSync(slotDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const parsed = parseClaimWorktreeName(entry.name);
      if (!parsed) continue;
      entries.push({ path: path.join(slotDir, entry.name), ...parsed });
    }
    return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /** Remove only the worktrees whose directory name carries this claim id. */
  removeClaim(claimId: number): { removed: string[] } {
    const onDisk = this.pending();
    if (!onDisk.some((entry) => entry.claimId === claimId)) return { removed: [] };
    const keep: ActiveClaimRef[] = onDisk
      .filter((entry) => entry.claimId !== claimId)
      .map((entry) => ({ claimId: entry.claimId, epoch: entry.epoch }));
    return this.reconcile(keep);
  }

  /** Remove the worktree for one claim (claim submitted, released or expired). */
  finish(claimId: number, epoch?: number): { removed: boolean } {
    let removed = false;
    const active = new Set<string>();
    // List what is on disk in this slot directory, then remove matching claims.
    const candidates = new Set<string>();
    for (const entry of this.trackedByPath.values()) {
      if (entry.claimId === claimId && (epoch === undefined || entry.epoch === epoch)) candidates.add(entry.path);
    }
    for (const candidate of candidates) {
      const result = removeClaimWorktree({ repoDir: this.repoDir, root: this.root, path: candidate, git: this.git });
      removed = result.removed || removed;
      this.trackedByPath.delete(candidate);
      active.add(candidate);
    }
    return { removed };
  }

  /**
   * Reconcile this slot's worktrees against the claims that are still active.
   * Any claim worktree (tracked or left behind on disk) whose claim ended or
   * whose lease expired is removed. Worktrees of other slots and other paths
   * are never touched.
   */
  reconcile(activeClaims: readonly ActiveClaimRef[]): { removed: string[] } {
    const slotDir = this.slotDir();
    const removed: string[] = [];
    const seen = new Set<string>();
    const candidates: Array<{ path: string; claimId: number; epoch: number }> = [];

    const consider = (candidatePath: string, name: string): void => {
      const resolved = path.resolve(candidatePath);
      const relative = path.relative(slotDir, resolved);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || relative.includes(path.sep)) return;
      if (seen.has(resolved)) return;
      seen.add(resolved);
      const parsed = parseClaimWorktreeName(name);
      if (parsed) candidates.push({ path: resolved, claimId: parsed.claimId, epoch: parsed.epoch });
    };

    if (existsSync(slotDir)) {
      for (const entry of readdirSync(slotDir, { withFileTypes: true })) {
        if (entry.isDirectory()) consider(path.join(slotDir, entry.name), entry.name);
      }
    }
    for (const registered of listWorktrees(this.repoDir, this.git)) {
      consider(registered, path.basename(registered));
    }

    for (const candidate of candidates) {
      if (isActive(activeClaims, candidate.claimId, candidate.epoch)) continue;
      this.trackedByPath.delete(candidate.path);
      removeClaimWorktree({ repoDir: this.repoDir, root: this.root, path: candidate.path, git: this.git });
      removed.push(candidate.path);
    }
    return { removed };
  }
}
