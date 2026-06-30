// 与 docs/05 §4 的 DTO 草案对齐。后续按真实 API 演进。

export type ConversationStatus = 'active' | 'archived' | 'deleted' | 'broken';
export type RuntimeStatus = 'idle' | 'starting' | 'streaming' | 'error' | 'stopped';
export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';
export type MessageStatus =
  | 'pending'
  | 'streaming'
  | 'completed'
  | 'interrupted'
  | 'error';
export type FileKind = 'file' | 'directory';
export type FileStatus = 'active' | 'deleted' | 'missing';

export interface ConversationDto {
  id: string;
  title: string;
  workspace: { id: string; name: string };
  status: ConversationStatus;
  messageCount: number;
  piSessionFile?: string;
  runtimeStatus: RuntimeStatus;
  createdAt: string;
  updatedAt: string;
}

export interface FileObjectDto {
  id: string;
  name: string;
  relativePath: string;
  kind: FileKind;
  mimeType?: string;
  extension?: string;
  size: number;
  checksumMd5?: string;
  checksumSha256?: string;
  createdAt: string;
  updatedAt: string;
  status: FileStatus;
}

/**
 * GET /api/files 的列表项。来源是磁盘扫描(红线 1),DB FileObject 有匹配 row 时
 * 用 id / mimeType / checksum 丰富;disk-only(终端 mkdir/touch)的也照样展示但无 id。
 */
export interface FileEntryDto {
  /** DB FileObject id,仅当有 DB row 时存在(用于 download/preview/delete by id) */
  id?: string;
  name: string;
  relativePath: string;
  kind: FileKind;
  mimeType?: string;
  extension?: string;
  size: number;
  checksumMd5?: string;
  checksumSha256?: string;
  /** 磁盘 mtime,ISO 字符串 */
  modifiedAt: string;
  status: FileStatus;
}

export interface UploadResponseDto extends FileObjectDto {}

/* ---------- 用户级 SSE channel /api/stream/user ---------- */

export type FsChangeOp = 'create' | 'modify' | 'delete';

export interface FsChangedEvent {
  type: 'fs.changed';
  workspaceId: string;
  /** 相对 workspaceRoot 的 POSIX 路径 */
  path: string;
  op: FsChangeOp;
}

/** M9 心跳/定时任务触发的对话变更(留口,M5 不实现) */
export interface SessionChangedEvent {
  type: 'session.changed';
  conversationId: string;
  change: 'started' | 'completed' | 'failed';
}

/** v0.2 M14 PR-A · 租户共享文件夹事件(docs/v0.2/21 §6.2)*/
export type TenantSharedKind = 'readonly' | 'collab';

export interface TenantSharedFileAddedEvent {
  type: 'tenant.shared_file.added';
  /** workspace 视角下的 posix 路径(以 _shared/ 或 _collab/ 开头) */
  path: string;
  kind: TenantSharedKind;
  uploaderUserId: string | null;
  uploaderName: string | null;
  uploadedAt: string;
}

export interface TenantSharedFileRemovedEvent {
  type: 'tenant.shared_file.removed';
  path: string;
  kind: TenantSharedKind;
}

/** chokidar 检测到 readonly 越权写入 · 仅推送给同 tenant 的 admin */
export interface TenantUnauthorizedWriteEvent {
  type: 'tenant.unauthorized_write';
  path: string;
  attemptedAt: string;
}

/** v0.2 M14 PR-B · Skill 市场 · skill 发布到租户库 · 推送给同 tenant 所有在线 user */
export interface TenantSkillPublishedEvent {
  type: 'tenant.skill_published';
  skillId: string;
  publisherUserId: string;
  publishedAt: string;
}

/** v0.2 M14 PR-B · skill 被安装次数更新 · 仅推送给发布者(reorg catalog 排序 / badge 显示)*/
export interface TenantSkillInstalledCountEvent {
  type: 'tenant.skill_installed_count';
  skillId: string;
  installCount: number;
}

/** v0.2.2 M14 PR5 · sub-agent spawned · 推送给主 conv owner · UI 刷新 ToolCard */
export interface SubagentSpawnedEvent {
  type: 'subagent.spawned';
  parentConvId: string;
  childConvId: string;
  task: string;
  startedAt: string;
}

/** v0.2.2 M14 PR5 · sub-agent 自然完成 · 推送给主 conv owner */
export interface SubagentCompletedEvent {
  type: 'subagent.completed';
  parentConvId: string;
  childConvId: string;
  durationMs: number;
  finalTextLength?: number;
}

/** v0.2.2 M14 PR5 · sub-agent 失败 / killed · 推送给主 conv owner · 包含 reason 文本 */
export interface SubagentFailedEvent {
  type: 'subagent.failed';
  parentConvId: string;
  childConvId: string;
  error: string;
}

export type UserStreamEvent =
  | FsChangedEvent
  | SessionChangedEvent
  | TenantSharedFileAddedEvent
  | TenantSharedFileRemovedEvent
  | TenantUnauthorizedWriteEvent
  | TenantSkillPublishedEvent
  | TenantSkillInstalledCountEvent
  | SubagentSpawnedEvent
  | SubagentCompletedEvent
  | SubagentFailedEvent;

export interface RuntimeHealthDto {
  connected: boolean;
  piPath: string | null;
  version: string | null;
  activeSessionCount: number;
  workspaceRoot: string;
  sessionRoot: string;
  fileStorageAvailableBytes: number | null;
  checkedAt: string;
  error?: string;
}

// SSE 事件协议 (docs/05 §5)
export type PlatformAgentEvent =
  | { type: 'runtime.ready'; conversationId: string; sessionFile?: string }
  | { type: 'message.user.created'; messageId: string; content: string }
  | {
      type: 'message.system.created';
      messageId: string;
      content: string;
      /** raw payload(EFY 自有 system message),含 kind/compact 等元信息 */
      raw?: Record<string, unknown>;
    }
  | { type: 'message.assistant.started'; messageId: string }
  | { type: 'message.assistant.delta'; messageId: string; delta: string }
  | { type: 'message.assistant.completed'; messageId: string; content: string }
  | { type: 'tool.started'; toolCallId: string; name: string; args?: unknown }
  | { type: 'tool.updated'; toolCallId: string; args?: unknown; partialJson?: string }
  | { type: 'tool.completed'; toolCallId: string; name?: string; isError?: boolean; result?: string }
  | { type: 'thinking.delta'; messageId: string; delta: string }
  | { type: 'thinking.completed'; messageId: string; content: string }
  | { type: 'turn.usage'; messageId: string; totalTokens?: number; inputTokens?: number; outputTokens?: number; costUsd?: number }
  | { type: 'runtime.state'; state: RuntimeStatus }
  | { type: 'runtime.error'; message: string; raw?: unknown };
