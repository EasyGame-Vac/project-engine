import { describe, expect, it } from 'vitest';
import { flagBool, flagNumber, flagString, parseArgv } from '../src/args.js';

describe('参数解析', () => {
  it('区分位置参数与带值参数', () => {
    const args = parseArgv(['add', '技能', '--weight', '3', '--owner', 'u1']);
    expect(args.positionals).toEqual(['add', '技能']);
    expect(flagNumber(args.flags, 'weight')).toBe(3);
    expect(flagString(args.flags, 'owner')).toBe('u1');
  });

  it('支持 --key=value 与布尔开关', () => {
    const args = parseArgv(['tree', '--json', '--depth=2']);
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagNumber(args.flags, 'depth')).toBe(2);
  });

  it('-- 之后全部当位置参数', () => {
    const args = parseArgv(['add', '--', '--name-with-dashes']);
    expect(args.positionals).toEqual(['add', '--name-with-dashes']);
  });

  it('--help 这类无值参数不会被当成下一个参数的值', () => {
    const args = parseArgv(['--project', 'p1', '--json']);
    expect(flagString(args.flags, 'project')).toBe('p1');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });
});
