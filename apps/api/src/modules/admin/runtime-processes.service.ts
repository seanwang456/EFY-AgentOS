/**
 * docs/v0.2/21-collaboration.md §4.4 · v0.2.2 M14 PR5
 *
 * Admin 监控当前活跃 Pi 进程(本租户)· 给 PR6 `/settings?tab=runtime` 进程列表用。
 * 数据来源 = Conversation 表 WHERE runtimeStatus IN ('idle','starting','streaming') AND status='active'
 *  · JOIN parentConversationId 拿父子关系(sub-agent 树形展开)
 *  · JOIN user 拿展示名 + JOIN workspace 拿展示名
 *
 * 不接进程池 in-memory state(pid 列等 ManagedPiProcess 字段)· 当前 web UI 只关心 conv 维度状态。
 * Pi pid 留 v0.3 加(需要从 PiProcessManager 内部 ChildProcess 取 · 跨 module 开口子)。
 */
import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../db/prisma.service';
import type { CurrentUser } from '../auth/types';

export interface RuntimeProcessNode {
  id: string;
  title: string;
  userId: string;
  userName: string;
  userEmail: string;
  workspaceId: string;
  workspaceName: string;
  runtime: string;
  runtimeStatus: string;
  agentDepth: number;
  parentConversationId: string | null;
  startedAt: string;
  /** sub-agent children(agentDepth=1 · parentConversationId=this.id · 仅 active) */
  children: RuntimeProcessNode[];
}

@Injectable()
export class RuntimeProcessesService {
  constructor(private readonly prisma: PrismaService) {}

  async listForAdmin(admin: CurrentUser): Promise<RuntimeProcessNode[]> {
    if (admin.systemRole !== 'admin') {
      throw new ForbiddenException('admin only');
    }

    // 拉本租户所有 active conv(idle/starting/streaming 都算活跃)· status='active' 排除 archived/deleted
    const rows = await this.prisma.conversation.findMany({
      where: {
        tenantId: admin.tenantId,
        status: 'active',
        runtimeStatus: { in: ['idle', 'starting', 'streaming'] },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        title: true,
        userId: true,
        workspaceId: true,
        runtime: true,
        runtimeStatus: true,
        agentDepth: true,
        parentConversationId: true,
        lineageReason: true,
        createdAt: true,
        user: { select: { name: true, email: true } },
        workspace: { select: { name: true } },
      },
    });

    // 构造扁平 → 树形(主 agent 为根 · sub-agent 挂在 children · agentDepth=1)
    const nodeMap = new Map<string, RuntimeProcessNode>();
    for (const r of rows) {
      nodeMap.set(r.id, {
        id: r.id,
        title: r.title,
        userId: r.userId,
        userName: r.user.name,
        userEmail: r.user.email,
        workspaceId: r.workspaceId,
        workspaceName: r.workspace.name,
        runtime: r.runtime,
        runtimeStatus: r.runtimeStatus,
        agentDepth: r.agentDepth,
        parentConversationId: r.parentConversationId,
        startedAt: r.createdAt.toISOString(),
        children: [],
      });
    }

    const roots: RuntimeProcessNode[] = [];
    for (const node of nodeMap.values()) {
      if (
        node.agentDepth > 0 &&
        node.parentConversationId &&
        nodeMap.has(node.parentConversationId)
      ) {
        // sub-agent · 挂到父节点 children
        const parent = nodeMap.get(node.parentConversationId);
        parent?.children.push(node);
      } else {
        // 主 agent(或父节点已不在 active 列表 · 也视作 root)
        roots.push(node);
      }
    }

    return roots;
  }
}
