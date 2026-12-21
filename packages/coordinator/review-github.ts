// Read-only GitHub reader for the coordinator review packet (C7). Uses the
// coordinator's installation-token HTTP port; reviewer slots never call GitHub
// directly. Every read is a single request per review packet field.

import { parseCardDefinition } from './cards';
import type { GitHubHttp } from './github-api';

const MAX_PAGES = 10;

export interface ReviewDiffFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
}

export interface ReviewDiffResult {
  available: boolean;
  files: ReviewDiffFile[];
  truncated?: boolean;
  error?: string;
}

export interface ReviewCardDefinitionResult {
  available: boolean;
  title?: string;
  acceptance?: string[];
  write_paths?: string[];
  body?: string;
  error?: string;
}

export interface ReviewCheckRun {
  id?: number;
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
}

export interface ReviewChecksResult {
  available: boolean;
  check_runs: ReviewCheckRun[];
  truncated?: boolean;
  error?: string;
}

/** Read-only packet inputs fetched from GitHub by the coordinator. */
export interface ReviewPacketReader {
  readDiff(input: { prNumber: number | null; headSha: string }): Promise<ReviewDiffResult>;
  readCardDefinition(input: { cardId: string; baseBranch: string }): Promise<ReviewCardDefinitionResult>;
  readChecks(input: { headSha: string }): Promise<ReviewChecksResult>;
}

export function createGitHubReviewReader(options: {
  repo: string;
  http: GitHubHttp;
  baseUrl?: string;
}): ReviewPacketReader {
  const repo = options.repo;
  const baseUrl = (options.baseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const http = options.http;

  async function getJson(apiPath: string): Promise<{ status: number; data: any }> {
    const response = await http({ url: `${baseUrl}${apiPath}`, method: 'GET' });
    let data: any = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    return { status: response.status, data };
  }

  return {
    async readDiff({ prNumber, headSha }) {
      if (!prNumber) return { available: false, files: [], error: 'pull request is not open yet' };
      if (!headSha) return { available: false, files: [], error: 'review head SHA is missing' };
      // Pin the diff to the reviewed head; if the PR moved, fail closed.
      const pr = await getJson(`/repos/${repo}/pulls/${prNumber}`);
      if (pr.status !== 200 || !pr.data || typeof pr.data !== 'object') {
        return { available: false, files: [], error: `pull request read failed with HTTP ${pr.status}` };
      }
      const actualHead = String(pr.data?.head?.sha ?? '').toLowerCase();
      if (actualHead !== String(headSha).toLowerCase()) {
        return { available: false, files: [], error: 'pull request head does not match the review head SHA' };
      }
      const files: ReviewDiffFile[] = [];
      let truncated = false;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const result = await getJson(`/repos/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`);
        if (result.status !== 200 || !Array.isArray(result.data)) {
          return { available: false, files: [], error: `pull request files failed with HTTP ${result.status}` };
        }
        for (const raw of result.data) {
          if (!raw || typeof raw !== 'object') continue;
          const filename = typeof raw.filename === 'string' ? raw.filename : '';
          if (!filename) continue;
          const file: ReviewDiffFile = {
            filename,
            status: typeof raw.status === 'string' ? raw.status : 'modified',
            additions: Number.isFinite(Number(raw.additions)) ? Number(raw.additions) : 0,
            deletions: Number.isFinite(Number(raw.deletions)) ? Number(raw.deletions) : 0,
            changes: Number.isFinite(Number(raw.changes)) ? Number(raw.changes) : 0,
          };
          if (typeof raw.patch === 'string') file.patch = raw.patch;
          files.push(file);
        }
        if (result.data.length < 100) break;
        if (page === MAX_PAGES) truncated = true;
      }
      return { available: true, files, truncated };
    },

    async readCardDefinition({ cardId, baseBranch }) {
      const ref = encodeURIComponent(baseBranch || 'main');
      const result = await getJson(`/repos/${repo}/contents/docs/backlog/${encodeURIComponent(cardId)}.md?ref=${ref}`);
      if (result.status === 404) {
        return { available: false, error: `card definition not found on ${baseBranch || 'main'}` };
      }
      if (result.status !== 200 || !result.data || typeof result.data.content !== 'string') {
        return { available: false, error: `card definition read failed with HTTP ${result.status}` };
      }
      const text =
        result.data.encoding === 'base64'
          ? Buffer.from(result.data.content.replace(/\s+/g, ''), 'base64').toString('utf8')
          : String(result.data.content);
      try {
        const card = parseCardDefinition(text, `${cardId}.md`);
        return {
          available: true,
          title: card.title,
          acceptance: card.acceptance,
          write_paths: card.writePaths,
          body: card.body,
        };
      } catch {
        return { available: false, error: 'card definition could not be parsed' };
      }
    },

    async readChecks({ headSha }) {
      if (!headSha) return { available: false, check_runs: [], error: 'head SHA is missing' };
      const runs: ReviewCheckRun[] = [];
      let total: number | null = null;
      let truncated = false;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const result = await getJson(
          `/repos/${repo}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100&page=${page}`,
        );
        if (result.status !== 200 || !Array.isArray(result.data?.check_runs)) {
          return { available: false, check_runs: [], error: `check runs read failed with HTTP ${result.status}` };
        }
        if (Number.isFinite(Number(result.data.total_count))) total = Number(result.data.total_count);
        for (const raw of result.data.check_runs) {
          if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || raw.name.length === 0) continue;
          const id = Number(raw.id);
          runs.push({
            ...(Number.isFinite(id) && id > 0 ? { id } : {}),
            name: raw.name,
            status: typeof raw.status === 'string' ? raw.status : 'unknown',
            conclusion: typeof raw.conclusion === 'string' ? raw.conclusion : null,
            url:
              typeof raw.details_url === 'string'
                ? raw.details_url
                : typeof raw.html_url === 'string'
                  ? raw.html_url
                  : null,
          });
        }
        if (result.data.check_runs.length < 100) break;
        if (total != null && runs.length >= total) break;
        if (page === MAX_PAGES) truncated = true;
      }
      if (total != null && runs.length < total) truncated = true;
      // Highest check-run id is the newest run for a re-run check name.
      runs.sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
      return { available: true, check_runs: runs, truncated };
    },
  };
}
