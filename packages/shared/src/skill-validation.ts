// M7 · docs/13-skills.md 校验规则。前后端共享。

/**
 * Skill name 规则:小写字母数字 + 横线,长度 1-64,首尾必须是字母数字。
 * 来自 Agent Skills 标准 + Pi 内部约束(目录名兼容性)。
 */
export const SKILL_NAME_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const SKILL_NAME_MAX_LENGTH = 64;

export const SKILL_DESCRIPTION_MAX_LENGTH = 500;
export const SKILL_BODY_MAX_LENGTH = 100_000;

export const SKILL_SCOPES = ['system', 'workspace'] as const;
export type SkillScope = (typeof SKILL_SCOPES)[number];

export const SKILL_SOURCES = ['efy', 'imported', 'external'] as const;
export type SkillSource = (typeof SKILL_SOURCES)[number];

export const SKILL_TOGGLE_SCOPES = ['workspace', 'user'] as const;
export type SkillToggleScope = (typeof SKILL_TOGGLE_SCOPES)[number];

export function isValidSkillName(name: string): boolean {
  return typeof name === 'string' && name.length > 0 && SKILL_NAME_REGEX.test(name);
}
