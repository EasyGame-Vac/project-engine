import type { IconName } from './components/Icon';

export type PageKey =
  | 'overview'
  | 'project'
  | 'projectSettings'
  | 'versions'
  | 'mission'
  | 'inbox'
  | 'caseSession'
  | 'memory'
  | 'ask'
  | 'goalDetail'
  | 'evolution'
  | 'development'
  | 'items'
  | 'itemDetail'
  | 'brief'
  | 'work'
  | 'planReview'
  | 'systemDetail'
  | 'systems'
  | 'defects'
  | 'logs'
  | 'devdocs'
  | 'datastruct'
  | 'manual'
  | 'reports'
  | 'settings';

export interface PageMeta {
  key: PageKey;
  label: string;
  icon: IconName;
  title: string;
  subtitle: string;
  /** 侧边栏图标的主色，与截图里每个模块一个色调一致 */
  tint: string;
  /** 侧边栏分组；不填则不进侧边栏 */
  group?: 'work' | 'execute' | 'reference';
  /** 隐藏的页面仍可通过项目菜单等入口进入，但不占侧栏位置 */
  hidden?: boolean;
}

export const PAGES: readonly PageMeta[] = [
  {
    key: 'overview',
    label: '概览',
    icon: 'overview',
    title: '概览',
    subtitle: '项目进度、已完成事项与待完成缺口',
    tint: '#34c48a',
    group: 'work',
  },
  {
    key: 'project',
    label: '项目信息',
    icon: 'project',
    title: '项目信息',
    subtitle: '项目介绍、Git 地址、相关链接与基本信息',
    tint: '#0ea5e9',
    hidden: true,
  },
  {
    key: 'versions',
    label: '版本',
    icon: 'version',
    title: '版本管理',
    subtitle: '版本交付、目标与验收',
    tint: '#9a7bff',
    group: 'work',
  },
  {
    key: 'mission',
    label: '任务台',
    icon: 'version',
    title: '版本任务台',
    subtitle: '版本交付、期望、对齐发现与任务台变更集，与 CLI mission 同源',
    tint: '#9a7bff',
    group: 'work',
  },
  {
    key: 'inbox',
    label: '判断台',
    icon: 'card',
    title: '判断台',
    subtitle: '跨版本待判断事实：按严重度分组，只读聚合',
    tint: '#b45309',
    group: 'work',
  },
  {
    key: 'caseSession',
    label: '判断会话',
    icon: 'card',
    title: '判断会话',
    subtitle: '一次一个案件：同源于 case/v1，处理完自动前进',
    tint: '#b45309',
    group: 'work',
  },
  {
    key: 'memory',
    label: '项目记忆',
    icon: 'card',
    title: '项目记忆',
    subtitle: '只读结论账本：来源、状态与取代链，与 CLI memory 同源',
    tint: '#0e7490',
    group: 'work',
  },
  {
    key: 'ask',
    label: '问项目',
    icon: 'search',
    title: '问项目',
    subtitle: '问题 → ask-context/v1 事实包；粘贴回答草案校验引用并记录提案',
    tint: '#0e7490',
    group: 'work',
  },
  {
    key: 'goalDetail',
    label: '目标详情',
    icon: 'version',
    title: '目标详情',
    subtitle: '目标内容、进度、关联事项与跟进状态',
    tint: '#9a7bff',
    hidden: true,
  },
  {
    key: 'evolution',
    label: '演化推进',
    icon: 'requirement',
    title: '演化推进',
    subtitle: '目标、活跃事项、结构化推进记录与版本预期',
    tint: '#d97706',
    hidden: true,
  },
  {
    key: 'development',
    label: '开发进度',
    icon: 'development',
    title: '开发进度',
    subtitle: '每个系统已实现、进行中与未开始的事项',
    tint: '#16a085',
    hidden: true,
  },
  {
    key: 'items',
    label: '事项',
    icon: 'requirement',
    title: '开发事项',
    subtitle: '跨系统查看全部事项，按状态、系统、优先级筛选',
    tint: '#3fc98a',
    group: 'execute',
  },
  {
    key: 'brief',
    label: '开工包',
    icon: 'card',
    title: '开工包审阅',
    subtitle: '选择事项或版本，查看与 CLI 同源的开工包并复制 Markdown',
    tint: '#0e7490',
    group: 'execute',
  },
  {
    key: 'work',
    label: '工作回合',
    icon: 'card',
    title: '工作回合审阅',
    subtitle: '选择事项与 --since，查看与 CLI 同源的契约、变更、验收审查与裁决',
    tint: '#0e7490',
    group: 'execute',
  },
  {
    key: 'planReview',
    label: '变更审阅',
    icon: 'card',
    title: '变更集审阅',
    subtitle: '粘贴或上传 AI 生成的计划，预览后原子应用',
    tint: '#0e7490',
    group: 'execute',
  },
  {
    key: 'itemDetail',
    label: '事项详情',
    icon: 'requirement',
    title: '事项详情',
    subtitle: '事项概览、挂载目标与推进记录',
    tint: '#8a73ff',
    hidden: true,
  },
  {
    key: 'systemDetail',
    label: '系统详情',
    icon: 'project',
    title: '系统详情',
    subtitle: '系统说明、关联事项、系统关系与进度',
    tint: '#0ea5e9',
    hidden: true,
  },
  {
    key: 'systems',
    label: '系统',
    icon: 'project',
    title: '开发系统',
    subtitle: '系统 / 模块列表，以及每个系统关联的事项与进度',
    tint: '#0ea5e9',
    group: 'execute',
  },
  {
    key: 'defects',
    label: '缺陷',
    icon: 'defect',
    title: '缺陷管理',
    subtitle: '记录、指派并追踪测试发现的问题',
    tint: '#f0759f',
    group: 'execute',
  },
  {
    key: 'logs',
    label: '日志中心',
    icon: 'log',
    title: '日志中心',
    subtitle: '只追加的操作历史，可追溯到人',
    tint: '#5b6b8c',
    hidden: true,
  },
  {
    key: 'devdocs',
    label: '文档',
    icon: 'doc',
    title: '开发文档',
    subtitle: '项目设计、开发记录与本地 md 文档链接',
    tint: '#7f8c3a',
    group: 'reference',
  },
  {
    key: 'datastruct',
    label: '数据结构',
    icon: 'database',
    title: '数据结构',
    subtitle: '领域事实、派生、命令、数据库表与导出协议',
    tint: '#0e7490',
    hidden: true,
  },
  {
    key: 'manual',
    label: '使用手册',
    icon: 'manual',
    title: '使用手册',
    subtitle: '数据口径、状态机与导入导出说明',
    tint: '#5bb8f0',
    hidden: true,
  },
  {
    key: 'reports',
    label: '汇报',
    icon: 'report',
    title: '汇报系统',
    subtitle: '从事实与事件生成的本期汇报',
    tint: '#7f8c3a',
    group: 'work',
  },
  {
    key: 'projectSettings',
    label: '项目设置',
    icon: 'settings',
    title: '项目设置',
    subtitle: '项目名称、介绍、链接与危险操作',
    tint: '#6b74ff',
    hidden: true,
  },
  {
    key: 'settings',
    label: '设置',
    icon: 'settings',
    title: '设置',
    subtitle: '界面偏好与工具配置',
    tint: '#6b74ff',
    hidden: true,
  },
];

export function pageMeta(key: PageKey): PageMeta {
  const found = PAGES.find((page) => page.key === key);
  if (!found) throw new Error(`未知页面：${key}`);
  return found;
}
