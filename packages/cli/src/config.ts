import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface CliConfig {
  apiUrl: string;
  /** Bearer token（AI / 脚本首选） */
  token?: string;
  /** 登录后的会话 Cookie（人类用） */
  cookie?: string;
  currentProject?: string;
}

const CONFIG_PATH = join(homedir(), '.rdhub', 'config.json');

export function configPath(): string {
  return CONFIG_PATH;
}

/** 只读磁盘上的配置，不合并环境变量——用于「保存时不要把环境里的密钥写进文件」。 */
export function readConfigFile(): Partial<CliConfig> {
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as Partial<CliConfig>;
  } catch {
    return {};
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): CliConfig {
  const file = readConfigFile();
  return {
    apiUrl: (env['RDHUB_API_URL'] ?? file.apiUrl ?? 'http://127.0.0.1:8091').replace(/\/$/, ''),
    token: env['RDHUB_TOKEN'] ?? file.token,
    cookie: env['RDHUB_COOKIE'] ?? file.cookie,
    currentProject: file.currentProject,
  };
}

export function saveConfig(config: CliConfig): void {
  mkdirSync(dirname(CONFIG_PATH), { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}
