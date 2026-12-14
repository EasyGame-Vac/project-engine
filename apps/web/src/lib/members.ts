export interface Member {
  id: string;
  name: string;
  color: string;
  role: string;
}

// 调色板统一取中深色阶，保证白色首字在任意底色上都有足够对比度（WCAG AA）。
const PALETTE = [
  '#4f46e5', // indigo
  '#7c3aed', // violet
  '#c2410c', // orange
  '#be185d', // pink
  '#15803d', // green
  '#0e7490', // cyan
  '#6d28d9', // purple
  '#a16207', // amber
];

/**
 * 成员解析：登录用户通过 registerMember 注册；未注册的 id（比如历史数据的 owner）
 * 回退成 id 前缀 + 稳定颜色，而不是显示「未指派」——审计和列表都要能区分是谁。
 */
const registry = new Map<string, Member>();

export function registerMember(member: Member): void {
  registry.set(member.id, member);
}

export function memberOf(id: string | null | undefined): Member {
  if (!id) return { id: '', name: '未指派', color: '#98a2b3', role: '' };
  const known = registry.get(id);
  if (known) return known;
  if (id === 'automation') return { id, name: '自动化', color: '#6b7280', role: 'agent' };
  return { id, name: id.slice(0, 12), color: colorFor(id), role: '' };
}

export function colorFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return PALETTE[hash % PALETTE.length] as string;
}

/**
 * 根据背景色亮度选择前景色：浅底用深色字，深底用白字。
 * 调色板目前都是深色，正常返回白字；保留此函数是为了兼容旧数据或自定义浅色。
 */
export function textColorFor(background: string): string {
  const hex = background.replace('#', '');
  if (hex.length !== 6) return '#ffffff';
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? '#10131a' : '#ffffff';
}
