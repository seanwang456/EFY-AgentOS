// M8 · docs/14-memory.md 校验规则。前后端共享。

/** M8 阶段只允许 scope=workspace;'global' 留 schema 但 service 拒。M9 评估开放。 */
export const MEMORY_SCOPES = ['workspace'] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export const MEMORY_KINDS = ['manual', 'auto'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const MEMORY_CATEGORIES = ['general', 'task', 'preference', 'context', 'decision'] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export const MEMORY_SOURCES = ['user_input', 'extension_auto', 'imported'] as const;
export type MemorySource = (typeof MEMORY_SOURCES)[number];

export const MEMORY_TITLE_MAX_LENGTH = 200;
export const MEMORY_CONTENT_MAX_LENGTH = 8000;
export const MEMORY_WEIGHT_MIN = 0;
export const MEMORY_WEIGHT_MAX = 100;
export const MEMORY_WEIGHT_DEFAULT = 50;

/**
 * effectiveSource(用于 UI 标记一条 memory 在合成 AGENTS.md 时的角色):
 *  - shared    · scope=workspace + userId=null,出现在 workspace AGENTS.md
 *  - personal  · scope=workspace + userId!=null,extension 拼到 systemPrompt
 *  - auto      · kind=auto(M9 启用 LLM 后填充)
 */
export const MEMORY_EFFECTIVE_SOURCES = ['shared', 'personal', 'auto'] as const;
export type MemoryEffectiveSource = (typeof MEMORY_EFFECTIVE_SOURCES)[number];

export function isValidMemoryCategory(category: string): category is MemoryCategory {
  return (MEMORY_CATEGORIES as readonly string[]).includes(category);
}

export function isValidMemoryKind(kind: string): kind is MemoryKind {
  return (MEMORY_KINDS as readonly string[]).includes(kind);
}

export function isValidMemoryWeight(weight: number): boolean {
  return Number.isInteger(weight) && weight >= MEMORY_WEIGHT_MIN && weight <= MEMORY_WEIGHT_MAX;
}
