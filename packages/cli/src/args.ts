export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
  /**
   * 同名 flag 的全部字符串取值，按出现顺序。
   *
   * `flags` 保持旧行为（同名只保留最后一个），这里额外保留全部，
   * 供可重复 flag（如 review record 的 --finding）使用。
   */
  lists: Record<string, string[]>;
}

export function parseArgv(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const lists: Record<string, string[]> = {};

  const record = (key: string, value: string): void => {
    const entries = lists[key] ?? [];
    entries.push(value);
    lists[key] = entries;
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === '--') {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 2) {
        const key = arg.slice(2, eq);
        const value = arg.slice(eq + 1);
        flags[key] = value;
        record(key, value);
        continue;
      }
      const key = arg.slice(2);
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        record(key, next);
        index += 1;
      } else {
        flags[key] = true;
      }
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, flags, lists };
}

export function flagString(flags: ParsedArgs['flags'], key: string): string | undefined {
  const value = flags[key];
  return typeof value === 'string' ? value : undefined;
}

export function flagBool(flags: ParsedArgs['flags'], key: string): boolean {
  return flags[key] === true || flags[key] === 'true';
}

export function flagNumber(flags: ParsedArgs['flags'], key: string): number | undefined {
  const value = flagString(flags, key);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** 同名 flag 的全部字符串取值；没有时为空数组。 */
export function flagList(lists: ParsedArgs['lists'], key: string): string[] {
  return lists[key] ?? [];
}
