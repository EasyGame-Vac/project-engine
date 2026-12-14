import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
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
