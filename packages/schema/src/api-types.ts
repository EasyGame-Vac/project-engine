/**
 * HTTP 响应 DTO：CLI 与前端共用同一份定义，避免两端各写一份导致字段漂移。
 * 这里只定义数据形状，不含 fetch、鉴权或错误处理——那些仍由各端自己决定。
 */

export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
  role: 'owner' | 'editor' | 'viewer';
  type: 'user' | 'agent';
}

export interface ProjectListItem {
  id: string;
  name: string;
  revision: number;
  updatedAt: string;
  nodeCount: number;
}

export interface UserListItem {
  id: string;
  username: string;
  displayName: string;
  role: 'owner' | 'editor' | 'viewer';
}

export interface DevDoc {
  id: string;
  projectId: string;
  title: string;
  kind: 'local' | 'remote';
  content: string;
  url: string;
  sortOrder: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DevDocInput {
  title: string;
  kind: 'local' | 'remote';
  content?: string;
  url?: string;
}

export interface ScannedDoc {
  path: string;
  title: string;
}

export interface ImportFolderResult {
  imported: number;
  skipped: number;
  docs: DevDoc[];
}

/** 项目数据结构的一个字段定义。 */
export interface DataStructureField {
  name: string;
  type: string;
  note: string;
}

/** 项目数据结构：配置表、存档、运行时数据等结构定义，按项目隔离。 */
export interface DataStructure {
  id: string;
  projectId: string;
  category: string;
  name: string;
  location: string;
  description: string;
  fields: DataStructureField[];
  sortOrder: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DataStructureInput {
  category: string;
  name: string;
  location?: string;
  description?: string;
  fields: DataStructureField[];
}

/** 版本体验场景：某个版本里用户能完成的实际操作与业务流程。 */
export interface ExperienceScenario {
  id: string;
  projectId: string;
  versionId: string;
  title: string;
  description: string;
  steps: string[];
  goalRef: string;
  /** 关联的真实目标 id（应用层校验，不建数据库外键）。兼容单目标场景。 */
  goalId: string | null;
  /** 关联的目标 id 列表：场景与目标多对多。 */
  goalIds: string[];
  /** 关联的系统 id 列表。 */
  systemIds: string[];
  /** true 表示 systemIds 已由人显式维护（含空列表），不再自动推导。 */
  systemIdsExplicit: boolean;
  sortOrder: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExperienceScenarioInput {
  versionId: string;
  title: string;
  description?: string;
  steps: string[];
  goalRef?: string;
  goalId?: string | null;
  goalIds?: string[];
  systemIds?: string[];
}

/** 版本 Q&A：一条疑问及其结论，用于沉淀讨论上下文和决策依据。 */
export interface VersionQa {
  id: string;
  projectId: string;
  versionId: string;
  question: string;
  answer: string;
  /** 关联目标或事项标号（如 G1 或事项名），空串表示未关联。 */
  relatedRef: string;
  /** 是否已确认：false 表示讨论中，不应被当作既定结论。 */
  confirmed: boolean;
  sortOrder: number;
  createdBy: string;
  updatedBy: string;
  confirmedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VersionQaInput {
  versionId: string;
  question: string;
  answer?: string;
  relatedRef?: string;
  confirmed?: boolean;
}

export interface CommandEvent {
  eventId: string;
  nodeId: string | null;
  type: string;
  projectRevision: number;
}

export interface CommandResult {
  revision: number;
  events: CommandEvent[];
}
