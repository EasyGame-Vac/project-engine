import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

interface LocalEntry {
  localPath?: string;
  localDocs?: { path: string; title: string }[];
}

const runFile = promisify(execFile);
const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI_ENTRY = fileURLToPath(new URL('../../packages/cli/dist/main.js', import.meta.url));

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    request.on('data', (chunk) => { text += String(chunk); });
    request.on('end', () => resolve(text));
    request.on('error', reject);
  });
}

/** 写操作调用 CLI，与命令行共用同一份本机记录逻辑；不走 /v1 API，也不写数据库。 */
async function runLocalCli(args: string[]): Promise<Record<string, unknown>> {
  const { stdout } = await runFile(process.execPath, [CLI_ENTRY, ...args], {
    cwd: PROJECT_ROOT,
    timeout: 15000,
    env: { ...process.env, RDHUB_TOKEN: '', RDHUB_COOKIE: '' },
  });
  const start = stdout.indexOf('{');
  return JSON.parse(start >= 0 ? stdout.slice(start) : '{}') as Record<string, unknown>;
}

/** 只读本机记录：~/.rdhub/local.json，不经过后端 API，也不写数据库。 */
function readLocalEntry(project: string): LocalEntry {
  try {
    const store = JSON.parse(readFileSync(join(homedir(), '.rdhub', 'local.json'), 'utf8')) as {
      projects?: Record<string, LocalEntry>;
    };
    return store.projects?.[project] ?? {};
  } catch {
    return {};
  }
}

function localInfoPlugin(): Plugin {
  return {
    name: 'rdhub-local-info',
    configureServer(server) {
      server.middlewares.use('/local-info.json', (request, response) => {
        // Connect 挂载后 req.url 已去掉挂载前缀，只保留查询串。
        const project = new URL(request.url ?? '/', 'http://localhost').searchParams.get('project') ?? '';
        const entry = readLocalEntry(project);
        const localPath = typeof entry.localPath === 'string' && entry.localPath ? entry.localPath : null;
        const localDocs = Array.isArray(entry.localDocs)
          ? entry.localDocs.filter((doc) => typeof doc?.path === 'string' && typeof doc?.title === 'string')
          : [];
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.end(JSON.stringify({ localPath, localDocs }));
      });

      server.middlewares.use('/local-doc-content.json', (request, response) => {
        const params = new URL(request.url ?? '/', 'http://localhost').searchParams;
        const project = params.get('project') ?? '';
        const path = params.get('path') ?? '';
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        const registered = readLocalEntry(project).localDocs?.some((doc) => doc.path === path);
        if (!registered || !path) {
          response.statusCode = 404;
          response.end(JSON.stringify({ error: '本地文档未登记' }));
          return;
        }
        try {
          response.end(JSON.stringify({ content: readFileSync(path, 'utf8') }));
        } catch {
          response.statusCode = 404;
          response.end(JSON.stringify({ error: '本地文件不存在' }));
        }
      });

      server.middlewares.use('/local-doc-action.json', async (request, response) => {
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        if (request.method !== 'POST') {
          response.statusCode = 405;
          response.end(JSON.stringify({ ok: false, error: '仅支持 POST' }));
          return;
        }
        try {
          const body = JSON.parse(await readBody(request)) as {
            action?: string;
            project?: string;
            path?: string;
            title?: string;
            dir?: string;
          };
          const project = ['--project', body.project ?? ''];
          let result: Record<string, unknown>;
          switch (body.action) {
            case 'add':
              result = await runLocalCli([
                'local', 'docs', 'add', body.path ?? '', ...project, '--title', body.title ?? '',
              ]);
              break;
            case 'rm':
              result = await runLocalCli(['local', 'docs', 'rm', body.path ?? '', ...project]);
              break;
            case 'import':
              result = await runLocalCli(['local', 'docs', 'import', body.dir ?? '', ...project]);
              break;
            case 'scan':
              result = await runLocalCli(['local', 'docs', 'scan', body.dir ?? '']);
              break;
            default:
              response.statusCode = 400;
              response.end(JSON.stringify({ ok: false, error: '未知操作' }));
              return;
          }
          response.end(JSON.stringify({ ok: true, result }));
        } catch (caught) {
          response.statusCode = 400;
          response.end(JSON.stringify({ ok: false, error: String(caught) }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), localInfoPlugin()],
  server: {
    port: 5173,
    strictPort: true,
    // 前端用同源 /api 访问后端，Cookie（SameSite=Lax）才能正常带上
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8091',
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
});
