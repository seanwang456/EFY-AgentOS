/**
 * 一次性修复:给已注册但没 private workspace 的 user 补 baseline(workspace +
 * RuntimeConfig + membership + 目录)。
 *
 * 原因:M6 PR3 初版 auth.service.register 没自动创建 baseline,新注册用户登录后
 * POST /api/conversations 报 400("no owner workspace")。bug 修复后,已注册的
 * 历史 user 还在裸状态,本脚本补齐。
 *
 *   pnpm --filter @efy/api run repair-user-baseline
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as dotenv from 'dotenv';

const MONOREPO_ROOT = path.resolve(__dirname, '..', '..', '..');
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env.local') });
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env') });

import { prisma } from '@efy/db';
import { DEFAULT_ALLOWED_TOOLS } from '@efy/shared';

const HOME = os.homedir();
function expand(v: string | undefined): string | undefined {
  if (v == null) return v;
  return v.replace(/\$\{(\w+)\}|\$(\w+)/g, (_m, a: string | undefined, b: string | undefined) => {
    const key = a ?? b ?? '';
    if (key === 'HOME') return HOME;
    return process.env[key] ?? '';
  });
}
const WORKSPACE_ROOT = expand(process.env.EFY_WORKSPACE_ROOT) ?? path.join(HOME, 'EFY-AgentOS', 'runtime', 'workspaces');
const PI_SESSION_ROOT = expand(process.env.EFY_PI_SESSION_ROOT) ?? path.join(HOME, 'EFY-AgentOS', 'runtime', 'pi-sessions');

async function main() {
  const users = await prisma.user.findMany({
    where: { workspaces: { none: { type: 'private' } } },
    include: { tenant: { select: { slug: true } } },
  });

  if (users.length === 0) {
    // eslint-disable-next-line no-console
    console.log('[repair-user-baseline] no users need baseline');
    return;
  }

  // eslint-disable-next-line no-console
  console.log(`[repair-user-baseline] 修复 ${users.length} 个 user:\n`);

  for (const u of users) {
    const userSlug = u.email.replace(/[^a-zA-Z0-9_-]/g, '_');
    const workspaceRoot = path.join(WORKSPACE_ROOT, u.tenant.slug, 'users', userSlug, 'private');
    const sessionDir = path.join(PI_SESSION_ROOT, userSlug);

    await prisma.$transaction(async (tx) => {
      const ws = await tx.workspace.create({
        data: {
          tenantId: u.tenantId,
          userId: u.id,
          name: 'private',
          type: 'private',
          scope: 'user',
          rootPath: workspaceRoot,
        },
      });
      await tx.workspaceMembership.upsert({
        where: { userId_workspaceId: { userId: u.id, workspaceId: ws.id } },
        update: { role: 'owner' },
        create: { userId: u.id, workspaceId: ws.id, role: 'owner' },
      });
      await tx.runtimeConfig.upsert({
        where: { tenantId_userId: { tenantId: u.tenantId, userId: u.id } },
        update: { workspaceRoot, sessionRoot: sessionDir },
        create: {
          tenantId: u.tenantId,
          userId: u.id,
          workspaceRoot,
          sessionRoot: sessionDir,
          allowedTools: [...DEFAULT_ALLOWED_TOOLS],
          disabledTools: ['bash'],
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: u.tenantId,
          userId: u.id,
          action: 'user.baseline.repair',
          targetType: 'User',
          targetId: u.id,
          after: { workspaceId: ws.id, workspaceRoot, sessionDir },
        },
      });
    });

    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(path.join(workspaceRoot, 'files'), { recursive: true });
    await mkdir(path.join(workspaceRoot, 'scratch'), { recursive: true });
    await mkdir(sessionDir, { recursive: true });

    // eslint-disable-next-line no-console
    console.log(`  ✓ ${u.email} → ${workspaceRoot}`);
  }
}

main()
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[repair-user-baseline] FAILED', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
