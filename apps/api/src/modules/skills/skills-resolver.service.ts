/**
 * docs/13-skills.md §2.1 启用判定。
 * PR2 中 conversations.service 启动 Pi 前调用 isEnabled 过滤启用清单。
 * 之所以提到单独 service:SkillsService 和 ConversationsService 共用同一逻辑。
 */
import { Injectable } from '@nestjs/common';

export interface SkillLike {
  id: string;
  scope: string; // 'system' | 'workspace'
  workspaceId: string | null;
}

export interface ToggleLike {
  skillId: string;
  userId: string | null;
  workspaceId: string | null;
  enabled: boolean;
}

@Injectable()
export class SkillsResolverService {
  /**
   * 启用判定优先级(规范 §2.1):
   *   user-level override (userId=U, workspaceId=W)
   *   workspace-level default (userId=null, workspaceId=W)
   *   global off (userId=null, workspaceId=null) — 仅适用于 scope=system
   *   scope=system 默认 true
   *   scope=workspace 且 workspaceId 匹配 → 默认 true
   *   否则 false
   */
  isEnabled(
    skill: SkillLike,
    toggles: ReadonlyArray<ToggleLike>,
    userId: string,
    workspaceId: string,
  ): boolean {
    const own = toggles.filter((t) => t.skillId === skill.id);

    const userToggle = own.find((t) => t.userId === userId && t.workspaceId === workspaceId);
    if (userToggle) return userToggle.enabled;

    const workspaceToggle = own.find((t) => t.userId == null && t.workspaceId === workspaceId);
    if (workspaceToggle) return workspaceToggle.enabled;

    const globalOff = own.find((t) => t.userId == null && t.workspaceId == null);
    if (globalOff && !globalOff.enabled) return false;

    if (skill.scope === 'system') return true;
    if (skill.scope === 'workspace' && skill.workspaceId === workspaceId) return true;
    return false;
  }

  /**
   * 给定 user 在 workspace W 内的"等效来源"标签(前端 caption 用):
   *  - 'user' · 用户自己覆盖了
   *  - 'workspace' · 走了 workspace 默认
   *  - 'global' · 走了 global off
   *  - 'default' · 走 scope 默认
   */
  effectiveSource(
    skill: SkillLike,
    toggles: ReadonlyArray<ToggleLike>,
    userId: string,
    workspaceId: string,
  ): 'user' | 'workspace' | 'global' | 'default' {
    const own = toggles.filter((t) => t.skillId === skill.id);
    if (own.find((t) => t.userId === userId && t.workspaceId === workspaceId)) return 'user';
    if (own.find((t) => t.userId == null && t.workspaceId === workspaceId)) return 'workspace';
    if (own.find((t) => t.userId == null && t.workspaceId == null)) return 'global';
    return 'default';
  }
}
