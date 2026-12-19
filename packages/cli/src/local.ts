import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import {
  AUDIT_DIFF_COMMIT_LIMIT,
  AUDIT_DIFF_TOTAL_LIMIT,
  budgetAuditDiff,
  capAuditDiff,
  type AuditArtifactInput,
} from '@project-engine/core';
import { HubError } from './client.js';

/**
 * 只属于本机的项目信息：本地路径、本地文档等。
 * 不调用 API，不写数据库，文件权限 600。
 */
export interface LocalDoc {
  path: string;
  title: string;
}

export interface LocalProjectInfo {
  localPath?: string;
  localDocs: LocalDoc[];
}

interface LocalStore {
  projects: Record<string, LocalProjectInfo>;
}

const LOCAL_PATH = join(homedir(), '.rdhub', 'local.json');

export function localFilePath(): string {
  return LOCAL_PATH;
}

function readStore(): LocalStore {
  try {
    const parsed = JSON.parse(readFileSync(LOCAL_PATH, 'utf8')) as Partial<LocalStore> | null;
    if (!parsed || typeof parsed.projects !== 'object' || parsed.projects === null) {
      return { projects: {} };
    }
    return { projects: parsed.projects as Record<string, LocalProjectInfo> };
  } catch {
    return { projects: {} };
  }
}

function writeStore(store: LocalStore): void {
  mkdirSync(dirname(LOCAL_PATH), { recursive: true, mode: 0o700 });
  writeFileSync(LOCAL_PATH, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function blank(): LocalProjectInfo {
  return { localDocs: [] };
}

function fail(message: string): never {
  throw new HubError('USAGE', message);
}

export function getLocalProject(projectId: string): LocalProjectInfo {
  const found = readStore().projects[projectId];
  return {
    localPath: found?.localPath,
    localDocs: (found?.localDocs ?? []).map((doc) => ({ ...doc })),
  };
}

export function setLocalPath(projectId: string, input: string): string {
  const target = resolve(input.trim());
  if (target.length === 0 || !existsSync(target) || !statSync(target).isDirectory()) {
    fail(`本地路径不存在或不是目录：${target}`);
  }
  const store = readStore();
  const entry = store.projects[projectId] ?? blank();
  entry.localPath = target;
  store.projects[projectId] = entry;
  writeStore(store);
  return target;
}

export interface ResolvedRepoUri {
  projectId: string;
  uri: string;
  root: string | null;
  path: string | null;
  exists: boolean;
}

/**
 * 把可移植证据地址 repo://<项目相对路径> 解析到本机仓库根。
 * 根来自 ~/.rdhub/local.json 的 localPath，不写入远端项目。
 */
export function resolveRepoUri(projectId: string, uri: string): ResolvedRepoUri {
  const root = getLocalProject(projectId).localPath ?? null;
  const invalid = (message: string): never => fail(message);
  if (!uri.startsWith('repo://')) invalid(`只支持 repo:// 开头的地址：${uri}`);
  if (!root) invalid('尚未设置本地路径，先运行 rdhub local path <目录>');
  const relative = uri.slice('repo://'.length).replace(/^\/+/, '');
  if (!relative) invalid('repo:// 后不能为空');
  if (/^[A-Za-z]:/.test(relative) || relative.split('/').includes('..')) {
    invalid(`repo:// 只能使用仓库内相对路径：${relative}`);
  }
  const base = resolve(root!);
  const target = resolve(base, relative.split('/').join(sep));
  if (target !== base && !target.startsWith(`${base}${sep}`)) invalid(`repo:// 路径越界：${relative}`);
  return { projectId, uri, root, path: target, exists: existsSync(target) };
}

export function addLocalDoc(projectId: string, input: string, title?: string): LocalDoc {  const target = resolve(input.trim());
  if (!existsSync(target) || !statSync(target).isFile()) {
    fail(`本地文档不存在或不是文件：${target}`);
  }
  const doc: LocalDoc = {
    path: target,
    title: title?.trim() || basename(target, extname(target)),
  };
  const store = readStore();
  const entry = store.projects[projectId] ?? blank();
  entry.localDocs = entry.localDocs.filter((item) => item.path !== doc.path);
  entry.localDocs.push(doc);
  store.projects[projectId] = entry;
  writeStore(store);
  return doc;
}

export function scanMarkdown(input: string): LocalDoc[] {
  const root = resolve(input.trim());
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    fail(`本地文档目录不存在或不是目录：${root}`);
  }
  const found: LocalDoc[] = [];
  const walk = (directory: string, depth: number): void => {
    if (depth > 6) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        found.push({ path: full, title: basename(full, extname(full)) });
      }
    }
  };
  walk(root, 0);
  return found.sort((left, right) => left.path.localeCompare(right.path));
}

export function addLocalDocs(projectId: string, docs: readonly LocalDoc[]): number {
  if (docs.length === 0) return 0;
  const store = readStore();
  const entry = store.projects[projectId] ?? blank();
  const seen = new Set(entry.localDocs.map((doc) => doc.path));
  let added = 0;
  for (const doc of docs) {
    if (seen.has(doc.path)) continue;
    entry.localDocs.push({ ...doc });
    seen.add(doc.path);
    added += 1;
  }
  if (added > 0) {
    store.projects[projectId] = entry;
    writeStore(store);
  }
  return added;
}

export function removeLocalDoc(projectId: string, input: string): boolean {
  const target = resolve(input.trim());
  const store = readStore();
  const entry = store.projects[projectId] ?? blank();
  const before = entry.localDocs.length;
  entry.localDocs = entry.localDocs.filter((item) => item.path !== target);
  const changed = entry.localDocs.length !== before;
  if (changed) {
    store.projects[projectId] = entry;
    writeStore(store);
  }
  return changed;
}

/** git 采集到的单个文件改动；增删行数未知（二进制 / 无行数）时为 null，不伪装 0。 */
export interface GitChangeFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number | null;
  deletions: number | null;
}

/**
 * git 采集结果：只暴露「commit + 标题 + 文件 + 统计」，
 * 具体 git 命令与输出格式留在本模块，core 不认识 git。
 */
export interface GitChange {
  commit: string;
  title: string;
  files: GitChangeFile[];
  stats: { files: number; additions: number | null; deletions: number | null };
}

interface GitOutput {
  ok: boolean;
  stdout: string;
  stderr: string;
}

/** 在 root 下执行 git；spawn 失败（如找不到 git）直接 fail fast。 */
function runGit(root: string, args: readonly string[]): GitOutput {
  const result = spawnSync('git', [...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const error = result.error as NodeJS.ErrnoException | undefined;
  if (error !== undefined) {
    fail(
      error.code === 'ENOENT'
        ? '找不到 git 可执行文件'
        : `无法执行 git：${error.message}`,
    );
  }
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? '',
    stderr: (result.stderr ?? '').trim(),
  };
}

function gitOrFail(root: string, args: readonly string[]): string {
  const result = runGit(root, args);
  if (!result.ok) {
    fail(result.stderr.length > 0 ? result.stderr : `git ${args.join(' ')} 失败`);
  }
  return result.stdout;
}

function changeStatusOf(code: string): GitChangeFile['status'] {
  switch (code) {
    case 'A':
    case 'C':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    default:
      return 'modified';
  }
}

/**
 * 解析 `git show --name-status -z` 输出（固定输出可测）。
 * 重命名 / 复制取新路径；状态码只映射到协议允许的四种。
 */
export function parseGitNameStatus(output: string): Array<{
  status: GitChangeFile['status'];
  path: string;
}> {
  const tokens = output.split('\0');
  if (tokens[tokens.length - 1] === '') tokens.pop();
  const entries: Array<{ status: GitChangeFile['status']; path: string }> = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const code = tokens[index]!;
    const letter = code[0] ?? '';
    if (letter === 'R' || letter === 'C') {
      const oldPath = tokens[index + 1];
      const newPath = tokens[index + 2];
      index += 2;
      if (oldPath === undefined || newPath === undefined) {
        fail(`git name-status 输出不完整：${code}`);
      }
      entries.push({ status: changeStatusOf(letter), path: newPath });
    } else {
      const path = tokens[index + 1];
      index += 1;
      if (path === undefined) fail(`git name-status 输出不完整：${code}`);
      entries.push({ status: changeStatusOf(letter), path });
    }
  }
  return entries;
}

function lineCountOf(value: string): number | null {
  if (value === '-') return null;
  if (!/^\d+$/.test(value)) fail(`git numstat 行数非法：${value}`);
  return Number(value);
}

/**
 * 解析 `git show --numstat -z` 输出（固定输出可测）。
 * `-` 表示二进制 / 无行数，返回 null；重命名记录的多余路径字段被跳过。
 */
export function parseGitNumstat(output: string): Array<{
  additions: number | null;
  deletions: number | null;
}> {
  const tokens = output.split('\0');
  if (tokens[tokens.length - 1] === '') tokens.pop();
  const entries: Array<{ additions: number | null; deletions: number | null }> = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const first = token.indexOf('\t');
    const second = token.indexOf('\t', first + 1);
    if (first < 0 || second < 0) fail(`git numstat 输出非法：${token}`);
    const additions = lineCountOf(token.slice(0, first));
    const deletions = lineCountOf(token.slice(first + 1, second));
    if (token.slice(second + 1) === '') index += 2; // rename/copy：旧路径与新路径各占一个字段
    entries.push({ additions, deletions });
  }
  return entries;
}

function sumOf(values: readonly (number | null)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return total;
}

/** 校验本地根是目录且位于 git 工作树内，返回绝对路径。 */
function gitRootOf(inputRoot: string): string {
  const root = resolve(inputRoot.trim());
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    fail(`本地路径不存在或不是目录：${root}`);
  }
  const inside = runGit(root, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    fail(`不是 git 仓库：${root}`);
  }
  return root;
}

/** 把 revision 解析成 commit sha；未知 revision 直接 fail fast。 */
function resolveGitRevision(root: string, revision: string): string {
  const resolved = runGit(root, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]);
  if (!resolved.ok || resolved.stdout.trim().length === 0) {
    fail(`未知 revision：${revision}`);
  }
  return resolved.stdout.trim();
}

/** 采集单个 commit 的改动；没有改动时返回 null（范围读取可跳过空提交）。 */
function collectGitChange(root: string, commit: string, title: string): GitChange | null {
  const nameStatus = parseGitNameStatus(
    gitOrFail(root, ['show', '--format=', '--name-status', '-z', '-m', '--first-parent', commit]),
  );
  if (nameStatus.length === 0) return null;
  const numstat = parseGitNumstat(
    gitOrFail(root, ['show', '--format=', '--numstat', '-z', '-m', '--first-parent', commit]),
  );
  if (numstat.length !== nameStatus.length) {
    fail(
      `git 输出不一致：name-status ${nameStatus.length} 条，numstat ${numstat.length} 条`,
    );
  }
  const files: GitChangeFile[] = nameStatus.map((entry, index) => ({
    path: entry.path,
    status: entry.status,
    additions: numstat[index]!.additions,
    deletions: numstat[index]!.deletions,
  }));
  return {
    commit,
    title,
    files,
    stats: {
      files: files.length,
      additions: sumOf(files.map((file) => file.additions)),
      deletions: sumOf(files.map((file) => file.deletions)),
    },
  };
}

/**
 * 从本地仓库采集一次改动的第一手事实。
 * rev 缺省 HEAD；非 git 仓库、未知 revision、空改动都明确报错。
 * merge 提交按第一父提交取差异，保证有可解释的改动集。
 */
export function readGitChange(inputRoot: string, rev?: string): GitChange {
  const root = gitRootOf(inputRoot);
  const target = rev?.trim() ?? '';
  if (target.startsWith('-')) fail(`未知 revision：${target}`);
  const revision = target.length === 0 ? 'HEAD' : target;
  const commit = resolveGitRevision(root, revision);
  const title = gitOrFail(root, ['show', '-s', '--format=%s', commit]).trim();
  const change = collectGitChange(root, commit, title);
  if (change === null) fail(`该 revision 没有改动：${revision}`);
  return change;
}

/** reality git 默认最多读取的提交数。 */
export const GIT_CHANGE_COMMIT_LIMIT = 50;

export interface ReadGitChangesOptions {
  /** 范围起点（不含），读取 `<from>..HEAD`；缺省只读 HEAD。 */
  from?: string;
  /** 最多读取的提交数；默认 GIT_CHANGE_COMMIT_LIMIT，只在 --from 范围里生效。 */
  limit?: number;
}

/**
 * 按 revision 范围读取多次提交（只读）。
 *
 * 复用单提交的 name-status / numstat 解析；跳过 merge 与空提交，避免同一改动
 * 在合并提交里重复归属。结果按时间顺序（老的在前），便于草案顺序应用。
 * git 只在 CLI 本地执行，core 不认识 git。
 */
export function readGitChanges(
  inputRoot: string,
  options: ReadGitChangesOptions = {},
): GitChange[] {
  const root = gitRootOf(inputRoot);
  const limit = options.limit ?? GIT_CHANGE_COMMIT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    fail(`--limit 必须是正整数：${String(options.limit)}`);
  }
  const fromRaw = options.from?.trim() ?? '';
  if (fromRaw.startsWith('-')) fail(`未知 revision：${fromRaw}`);

  let commits: string[];
  if (fromRaw.length === 0) {
    commits = [resolveGitRevision(root, 'HEAD')];
  } else {
    resolveGitRevision(root, 'HEAD');
    const from = resolveGitRevision(root, fromRaw);
    commits = gitOrFail(root, [
      'rev-list',
      `--max-count=${limit}`,
      '--no-merges',
      `${from}..HEAD`,
    ])
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .reverse();
  }

  const changes: GitChange[] = [];
  for (const commit of commits) {
    const title = gitOrFail(root, ['show', '-s', '--format=%s', commit]).trim();
    const change = collectGitChange(root, commit, title);
    if (change !== null) changes.push(change);
  }
  if (changes.length === 0) {
    fail(`该范围没有可归属的改动：${fromRaw.length === 0 ? 'HEAD' : `${fromRaw}..HEAD`}`);
  }
  return changes;
}

/**
 * 读取某个 commit 的 diff 工件（只读）。
 *
 * 非 git 仓库、未知 commit、git show 失败都返回不可用原因而不是抛错，
 * 让 audit context 仍然可用（工件不可用是显式事实，不是上下文失败）。
 * 输出经 capAuditDiff 截断到每提交上限（默认 AUDIT_DIFF_COMMIT_LIMIT）；
 * 跨提交的总量预算由 core 的 buildAuditContext 统一分配。
 * git 只在 CLI 本地执行，core 不认识 git。
 */
export function readGitDiff(
  inputRoot: string,
  commit: string,
  limit: number = AUDIT_DIFF_COMMIT_LIMIT,
): AuditArtifactInput {
  const root = resolve(inputRoot.trim());
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return { unavailable: `本地路径不存在或不是目录：${root}` };
  }
  const inside = runGit(root, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    return { unavailable: `不是 git 仓库：${root}` };
  }
  const target = commit.trim();
  if (target.length === 0 || target.startsWith('-')) {
    return { unavailable: `未知 commit：${commit}` };
  }
  const shown = runGit(root, [
    'show',
    '--format=',
    '--no-ext-diff',
    '--no-color',
    '--unified=3',
    target,
  ]);
  if (!shown.ok) {
    return {
      unavailable:
        shown.stderr.length > 0 ? `无法读取 ${target} 的 diff：${shown.stderr}` : `未知 commit：${target}`,
    };
  }
  return capAuditDiff(shown.stdout, limit);
}

export interface ReadGitDiffsOptions {
  /** 每个 commit 的上限；默认 AUDIT_DIFF_COMMIT_LIMIT。 */
  commitLimit?: number;
  /** 所有 commit 合计的上限；默认 AUDIT_DIFF_TOTAL_LIMIT。 */
  totalLimit?: number;
}

/**
 * 读取多个 commit 的 diff 工件，并在它们之间共享总量预算（只读）。
 *
 * 顺序按传入 commits；不可用工件不消耗预算；每个工件显式带
 * truncated / originalLength / keptLength。重复 commit 只读一次。
 */
export function readGitDiffs(
  inputRoot: string,
  commits: readonly string[],
  options: ReadGitDiffsOptions = {},
): Record<string, AuditArtifactInput> {
  const commitLimit = options.commitLimit ?? AUDIT_DIFF_COMMIT_LIMIT;
  const totalLimit = options.totalLimit ?? AUDIT_DIFF_TOTAL_LIMIT;
  if (!Number.isInteger(commitLimit) || commitLimit < 1) {
    fail(`每提交 diff 上限必须是正整数：${String(commitLimit)}`);
  }
  if (!Number.isInteger(totalLimit) || totalLimit < 1) {
    fail(`diff 总量上限必须是正整数：${String(totalLimit)}`);
  }
  let remaining = totalLimit;
  const artifacts: Record<string, AuditArtifactInput> = {};
  for (const commit of commits) {
    if (commit in artifacts) continue;
    const budgeted = budgetAuditDiff(
      readGitDiff(inputRoot, commit, commitLimit),
      commitLimit,
      remaining,
    );
    artifacts[commit] = budgeted.artifact;
    remaining -= budgeted.keptLength;
  }
  return artifacts;
}
