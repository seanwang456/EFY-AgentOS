/**
 * 初始化本地默认 tenant / admin user / workspace / RuntimeConfig。
 * 与 docs/07 §3 + docs/12 §2.3 对齐。
 *
 * M6 起改名 init-tenant,保留 init-local-user 作为 alias(M7 起删 alias)。
 *   pnpm --filter @efy/api run init-tenant         (推荐)
 *   pnpm --filter @efy/api run init-local-user     (alias)
 *
 * 注意:此脚本会真实落库,也会真实创建本地目录。
 *      不允许伪造任何字段。
 *
 * M4.5 起:不再预填 AGENTS.md / .pi/skills,用户首次启动 Pi 时按需生成。
 * M6 起:bootstrap admin 自动落 bcrypt(EFY_INIT_ADMIN_PASSWORD)。
 *        二次运行不覆盖已有 passwordHash(幂等)。
 */
import { mkdir, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as dotenv from 'dotenv';
import bcrypt from 'bcrypt';

const MONOREPO_ROOT = path.resolve(__dirname, '..', '..', '..');
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env.local') });
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env') });

import { prisma } from '@efy/db';
import { DEFAULT_ALLOWED_TOOLS_NEW_TENANT } from '@efy/shared';

const HOME = os.homedir();

function expand(v: string | undefined): string | undefined {
  if (v == null) return v;
  return v.replace(/\$\{(\w+)\}|\$(\w+)/g, (_m, a: string | undefined, b: string | undefined) => {
    const key = a ?? b ?? '';
    if (key === 'HOME') return HOME;
    return process.env[key] ?? '';
  });
}

const RUNTIME_ROOT = expand(process.env.EFY_RUNTIME_ROOT) ?? path.join(HOME, 'EFY-AgentOS', 'runtime');
const WORKSPACE_ROOT = expand(process.env.EFY_WORKSPACE_ROOT) ?? path.join(RUNTIME_ROOT, 'workspaces');
const PI_SESSION_ROOT = expand(process.env.EFY_PI_SESSION_ROOT) ?? path.join(RUNTIME_ROOT, 'pi-sessions');
const TRASH_ROOT = expand(process.env.EFY_TRASH_ROOT) ?? path.join(RUNTIME_ROOT, 'trash');
const LOGS_ROOT = expand(process.env.EFY_LOGS_ROOT) ?? path.join(RUNTIME_ROOT, 'logs');

const TENANT_SLUG = process.env.EFY_DEFAULT_TENANT_SLUG ?? 'tenant-local';
// 新 env 优先,兼容旧 EFY_DEFAULT_USER_*
const USER_EMAIL =
  process.env.EFY_INIT_ADMIN_EMAIL ?? process.env.EFY_DEFAULT_USER_EMAIL ?? 'admin@example.local';
const USER_NAME =
  process.env.EFY_INIT_ADMIN_NAME ?? process.env.EFY_DEFAULT_USER_NAME ?? 'Admin';
const ADMIN_PASSWORD =
  process.env.EFY_INIT_ADMIN_PASSWORD ??
  process.env.EFY_DEFAULT_USER_PASSWORD ??
  'change-me-local-admin';
const BCRYPT_COST = Number(process.env.EFY_BCRYPT_COST ?? '12');

async function ensureDir(p: string) {
  await mkdir(p, { recursive: true });
}

/**
 * v0.2 M14 PR-A · 在 workspace 根挂软链接到 tenant-shared 物理目录。
 *  _shared → <runtime>/tenant-shared/<slug>/readonly
 *  _collab → <runtime>/tenant-shared/<slug>/collab
 * 幂等:链接已存在 / 是文件均跳过(只在缺失时新建)。
 * Windows 需要管理员或 Developer Mode · 错误 console.warn 不阻塞 init。
 */
async function ensureSharedSymlinks(workspaceRoot: string, tenantSlug: string): Promise<void> {
  const sharedRoot = path.join(RUNTIME_ROOT, 'tenant-shared', tenantSlug);
  const targets: Record<string, string> = {
    _shared: path.join(sharedRoot, 'readonly'),
    _collab: path.join(sharedRoot, 'collab'),
  };
  for (const [name, target] of Object.entries(targets)) {
    const link = path.join(workspaceRoot, name);
    if (existsSync(link)) continue; // 幂等
    try {
      await symlink(target, link, 'dir');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      // eslint-disable-next-line no-console
      console.warn(`[init] symlink ${link} → ${target} failed: ${(err as Error).message}`);
    }
  }
}

async function main() {
  // 1. tenant
  const tenant = await prisma.tenant.upsert({
    where: { slug: TENANT_SLUG },
    update: {},
    create: { slug: TENANT_SLUG, name: 'Local Tenant' },
  });

  // 2. admin user(幂等:已有 passwordHash 不覆盖,允许首次设置)
  const existing = await prisma.user.findUnique({
    where: { email: USER_EMAIL },
    select: { passwordHash: true },
  });
  const passwordHash =
    existing?.passwordHash ?? (await bcrypt.hash(ADMIN_PASSWORD, BCRYPT_COST));
  const passwordSetThisRun = !existing?.passwordHash;

  const user = await prisma.user.upsert({
    where: { email: USER_EMAIL },
    update: { name: USER_NAME, systemRole: 'admin', status: 'active', passwordHash },
    create: {
      email: USER_EMAIL,
      name: USER_NAME,
      tenantId: tenant.id,
      role: 'local_admin',
      systemRole: 'admin',
      status: 'active',
      passwordHash,
    },
  });

  // 2. 本地目录
  const userSlug = user.email.replace(/[^a-zA-Z0-9_-]/g, '_');
  const workspaceRoot = path.join(WORKSPACE_ROOT, TENANT_SLUG, 'users', userSlug, 'private');
  const sessionDir = path.join(PI_SESSION_ROOT, userSlug);

  // v0.2 M14 PR-A · tenant-shared 物理目录(tenant 级 · 一次性 · 幂等)
  //  · readonly/  → workspace 根的 _shared 软链接 · 仅 admin 可写
  //  · collab/    → workspace 根的 _collab 软链接 · member+ 可写
  //  · skills/    → PR-B catalog skill 物理存放点(发布时复制到这)
  const tenantSharedRoot = path.join(RUNTIME_ROOT, 'tenant-shared', TENANT_SLUG);

  for (const dir of [
    RUNTIME_ROOT,
    WORKSPACE_ROOT,
    PI_SESSION_ROOT,
    TRASH_ROOT,
    LOGS_ROOT,
    path.join(TRASH_ROOT, 'sessions'),
    path.join(TRASH_ROOT, 'files'),
    workspaceRoot,
    path.join(workspaceRoot, 'files'),
    path.join(workspaceRoot, 'scratch'),
    // v0.2.1 PR6 · Resource-as-File 骨架(合并 tasks+calendar → schedule)
    path.join(workspaceRoot, '.efy', 'schedule'),
    path.join(workspaceRoot, '.efy', 'memories', 'user'),
    path.join(workspaceRoot, '.efy', 'memories', 'workspace'),
    path.join(workspaceRoot, '.efy', 'memories', 'tenant'),
    path.join(workspaceRoot, '.efy', '.trash'),
    sessionDir,
    // v0.2 M14 PR-A · tenant-shared
    path.join(tenantSharedRoot, 'readonly'),
    path.join(tenantSharedRoot, 'collab'),
    path.join(tenantSharedRoot, 'skills'),
  ]) {
    await ensureDir(dir);
  }

  // v0.2 M14 PR-A · 挂软链接 _shared / _collab(workspace 创建/复用后均执行 · 幂等)
  await ensureSharedSymlinks(workspaceRoot, TENANT_SLUG);

  // 3. workspace 记录
  let workspace = await prisma.workspace.findFirst({
    where: { tenantId: tenant.id, userId: user.id, type: 'private' },
  });
  if (!workspace) {
    workspace = await prisma.workspace.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        name: 'private',
        type: 'private',
        scope: 'user',
        rootPath: workspaceRoot,
      },
    });
  } else if (workspace.rootPath !== workspaceRoot) {
    workspace = await prisma.workspace.update({
      where: { id: workspace.id },
      data: { rootPath: workspaceRoot },
    });
  }

  // 3.5 owner membership (docs/11 §2.3)
  await prisma.workspaceMembership.upsert({
    where: { userId_workspaceId: { userId: user.id, workspaceId: workspace.id } },
    update: { role: 'owner' },
    create: { userId: user.id, workspaceId: workspace.id, role: 'owner' },
  });

  // 4. RuntimeConfig
  await prisma.runtimeConfig.upsert({
    where: { tenantId_userId: { tenantId: tenant.id, userId: user.id } },
    update: {
      workspaceRoot,
      sessionRoot: sessionDir,
    },
    create: {
      tenantId: tenant.id,
      userId: user.id,
      workspaceRoot,
      sessionRoot: sessionDir,
      // v0.2 M12 PR4 起 · 新 tenant 默认 allowedTools 含 bash(沙箱 efy-bash-guard 保护)
      allowedTools: [...DEFAULT_ALLOWED_TOOLS_NEW_TENANT],
      disabledTools: [],
    },
  });

  // v0.2 M14 PR-A · 扫描该 tenant 所有 workspace 补 _shared / _collab 软链接(幂等)
  //  · 修复设计盲点:旧 workspace 不能自动获得 PR-A 引入的共享挂载
  //  · 每次 init-tenant 都跑一遍 · 已有软链接跳过 · 缺失就建
  const allTenantWorkspaces = await prisma.workspace.findMany({
    where: { tenantId: tenant.id },
    select: { id: true, name: true, rootPath: true },
  });
  let symlinkAddedCount = 0;
  for (const ws of allTenantWorkspaces) {
    if (!ws.rootPath || !existsSync(ws.rootPath)) continue;
    const before = ['_shared', '_collab'].filter((n) =>
      existsSync(path.join(ws.rootPath, n)),
    ).length;
    await ensureSharedSymlinks(ws.rootPath, TENANT_SLUG);
    const after = ['_shared', '_collab'].filter((n) =>
      existsSync(path.join(ws.rootPath, n)),
    ).length;
    symlinkAddedCount += after - before;
  }
  if (symlinkAddedCount > 0) {
    // eslint-disable-next-line no-console
    console.log(
      `  ✓ 共享文件夹软链接已补 ${symlinkAddedCount} 个 · 覆盖 ${allTenantWorkspaces.length} 个 workspace`,
    );
  }

  // M10.5 · 给新 tenant 自动安装系统级 web-search skill(已存在则刷新 SKILL.md)
  const { installSystemWebSearchSkill } = await import(
    '../src/modules/integrations/web-search-installer'
  );
  try {
    const r = await installSystemWebSearchSkill(prisma, tenant.id);
    // eslint-disable-next-line no-console
    console.log(
      `\n  ✓ web-search skill ${r.created ? '已安装' : '已刷新'} · ${r.skillMdPath}\n  ℹ 需在 admin 设置页配 Tavily API key 后才能用 · /admin/settings?tab=integrations`,
    );
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `\n  ⚠ web-search skill 安装失败(不阻塞 init):${(err as Error).message}`,
    );
  }

  // eslint-disable-next-line no-console
  console.log(`[init-tenant] OK
  tenant   = ${tenant.slug} (${tenant.id})
  admin    = ${user.email} (${user.id})
  workspace= ${workspaceRoot}
  sessions = ${sessionDir}`);
  if (passwordSetThisRun) {
    // eslint-disable-next-line no-console
    console.log(
      `\n  ✓ 已为 ${user.email} 设置初始密码:${ADMIN_PASSWORD}\n  ✓ 登录页:http://localhost:3000/login\n  ⚠ 首次登录后请修改密码`,
    );
  } else {
    // eslint-disable-next-line no-console
    console.log(`\n  · ${user.email} 已有密码,本次未覆盖(幂等)`);
  }
}

main()
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[init-tenant] FAILED', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
