/**
 * 系统初始化:清除所有测试 / 开发痕迹,达到"全新部署同款体验"。
 *
 * Demo reset entrypoint for local development and deployment smoke tests.
 *
 * 使用:
 *   pnpm reset:demo            交互确认
 *   pnpm reset:demo --yes      跳 confirm
 *   pnpm reset:demo --keep-audit  保留 audit_logs(默认全删)
 *
 * 保留:
 *   - Tenant + admin User(passwordHash 不变,首登仍走原密码)
 *   - private Workspace + owner WorkspaceMembership
 *   - RuntimeConfig + TenantLlmConfig
 *   - system Skill(scope='system' AND source='efy',如 web-search)+ 物理 SKILL.md
 *
 * 删除:
 *   - 所有 Conversation/Message/AgentEvent/RuntimeLog
 *   - 所有 ScheduledTask/TaskExecution
 *   - 所有 FileObject + 物理 files/* + scratch/*
 *   - workspace 级 Skill + 系统级非 efy Skill + SkillToggle
 *   - 所有 Memory + AGENTS.md(workspace 根 + .pi 备份)
 *   - 非 admin User(及其 AuthSession / Invitation)
 *   - 非 private Workspace + 非 owner WorkspaceMembership
 *   - 所有 trash/{sessions,files,skills}
 *   - audit_logs(默认 · `--keep-audit` 保留)
 *
 * 红线:
 *   - 物理路径 100% 从 DB(Workspace.rootPath / RuntimeConfig.sessionRoot)反查,绝不硬编码
 *   - rootPath 必须 startsWith(HOME) 且至少 4 段,防 rm -rf /
 *   - DB transaction 失败回滚;物理删独立阶段
 *   - 末尾落 1 条 system.reset_to_demo AuditLog(metadata.deletedCounts · 即便 keep-audit 也保留 = 起点标记)
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import * as dotenv from 'dotenv';

const MONOREPO_ROOT = path.resolve(__dirname, '..', '..', '..');
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env.local') });
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env') });

import { prisma } from '@efy/db';

const HOME = os.homedir();

function expand(v: string | undefined): string | undefined {
  if (v == null) return v;
  return v.replace(/\$\{(\w+)\}|\$(\w+)/g, (_m, a: string | undefined, b: string | undefined) => {
    const key = a ?? b ?? '';
    if (key === 'HOME') return HOME;
    return process.env[key] ?? '';
  });
}

const RUNTIME_ROOT =
  expand(process.env.EFY_RUNTIME_ROOT) ?? path.join(HOME, 'EFY-AgentOS', 'runtime');
const TRASH_ROOT = expand(process.env.EFY_TRASH_ROOT) ?? path.join(RUNTIME_ROOT, 'trash');

type Counts = {
  conversations: number;
  messages: number;
  agentEvents: number;
  taskExecutions: number;
  scheduledTasks: number;
  files: number;
  runtimeLogs: number;
  skillsWorkspace: number;
  skillsSystemNonEfy: number;
  skillToggles: number;
  memories: number;
  invitations: number;
  authSessions: number;
  auditLogs: number;
  usersNonAdmin: number;
  workspaceMembershipsNonOwner: number;
  workspacesNonPrivate: number;
};

type Opts = { yes: boolean; keepAudit: boolean };

function parseArgs(argv: string[]): Opts {
  const yes = argv.includes('--yes') || argv.includes('-y');
  const keepAudit = argv.includes('--keep-audit');
  return { yes, keepAudit };
}

/** 校验路径足够"深"且在 HOME 之内,防 rm -rf / 这种灾难。 */
function isSafeToWipe(p: string): boolean {
  if (!p) return false;
  const abs = path.resolve(p);
  if (!abs.startsWith(HOME + path.sep) && abs !== HOME) return false;
  if (abs === HOME) return false;
  // 至少 4 段(/Users/<name>/<dir1>/<dir2>),防只到 ~/EFY-AgentOS
  const segs = abs.split(path.sep).filter(Boolean);
  return segs.length >= 4;
}

async function gatherCounts(opts: Opts): Promise<Counts> {
  const [
    conversations,
    messages,
    agentEvents,
    taskExecutions,
    scheduledTasks,
    files,
    runtimeLogs,
    skillsWorkspace,
    skillsSystemNonEfy,
    skillToggles,
    memories,
    invitations,
    authSessions,
    auditLogs,
    usersNonAdmin,
    workspaceMembershipsNonOwner,
    workspacesNonPrivate,
  ] = await Promise.all([
    prisma.conversation.count(),
    prisma.message.count(),
    prisma.agentEvent.count(),
    prisma.taskExecution.count(),
    prisma.scheduledTask.count(),
    prisma.fileObject.count(),
    prisma.runtimeLog.count(),
    prisma.skill.count({ where: { scope: 'workspace' } }),
    prisma.skill.count({ where: { scope: 'system', source: { not: 'efy' } } }),
    prisma.skillToggle.count(),
    prisma.memory.count(),
    prisma.invitation.count(),
    prisma.authSession.count(),
    opts.keepAudit ? Promise.resolve(0) : prisma.auditLog.count(),
    prisma.user.count({ where: { systemRole: { not: 'admin' } } }),
    prisma.workspaceMembership.count({ where: { role: { not: 'owner' } } }),
    prisma.workspace.count({ where: { type: { not: 'private' } } }),
  ]);
  return {
    conversations,
    messages,
    agentEvents,
    taskExecutions,
    scheduledTasks,
    files,
    runtimeLogs,
    skillsWorkspace,
    skillsSystemNonEfy,
    skillToggles,
    memories,
    invitations,
    authSessions,
    auditLogs,
    usersNonAdmin,
    workspaceMembershipsNonOwner,
    workspacesNonPrivate,
  };
}

async function deleteDbInTransaction(opts: Opts): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // 顺序:从子表删到父表,避开 Restrict FK
    await tx.authSession.deleteMany({});
    await tx.message.deleteMany({});
    await tx.agentEvent.deleteMany({});
    await tx.taskExecution.deleteMany({});
    await tx.scheduledTask.deleteMany({});
    await tx.conversation.deleteMany({});
    await tx.fileObject.deleteMany({});
    await tx.skillToggle.deleteMany({});
    await tx.skill.deleteMany({
      where: {
        OR: [{ scope: 'workspace' }, { scope: 'system', source: { not: 'efy' } }],
      },
    });
    await tx.memory.deleteMany({});
    await tx.runtimeLog.deleteMany({});
    if (!opts.keepAudit) await tx.auditLog.deleteMany({});
    await tx.invitation.deleteMany({});

    // 非 admin user 的依赖必须先清(membership + workspace · FK Restrict)
    const nonAdmins = await tx.user.findMany({
      where: { systemRole: { not: 'admin' } },
      select: { id: true },
    });
    const nonAdminIds = nonAdmins.map((u) => u.id);
    if (nonAdminIds.length > 0) {
      // 这些用户的所有 membership(含 owner · 在他们自己的 private 上)
      await tx.workspaceMembership.deleteMany({
        where: { userId: { in: nonAdminIds } },
      });
      // 这些用户拥有的所有 workspace(主要是各自的 private)
      await tx.workspace.deleteMany({ where: { userId: { in: nonAdminIds } } });
    }

    // 删 admin 的非 owner membership + 非 private workspace(admin 一般只有 1 private + 1 owner)
    await tx.workspaceMembership.deleteMany({ where: { role: { not: 'owner' } } });
    await tx.workspace.deleteMany({ where: { type: { not: 'private' } } });

    // 现在可以删非 admin User(他们的 workspace/membership 已清)
    await tx.user.deleteMany({ where: { id: { in: nonAdminIds } } });
  });
}

async function cleanWorkspaceFiles(): Promise<{ wiped: string[]; skipped: string[] }> {
  const wiped: string[] = [];
  const skipped: string[] = [];
  const workspaces = await prisma.workspace.findMany({ select: { id: true, rootPath: true } });
  for (const ws of workspaces) {
    if (!isSafeToWipe(ws.rootPath)) {
      skipped.push(`workspace[${ws.id}].rootPath=${ws.rootPath}`);
      continue;
    }
    // files/ + scratch/ 清空 + 重建
    for (const sub of ['files', 'scratch']) {
      const dir = path.join(ws.rootPath, sub);
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
    }
    // AGENTS.md 删
    await rm(path.join(ws.rootPath, 'AGENTS.md'), { force: true });
    // .pi/AGENTS.md.user-backup-*.md 全删
    const piDir = path.join(ws.rootPath, '.pi');
    if (existsSync(piDir)) {
      try {
        const entries = await readdir(piDir);
        for (const e of entries) {
          if (e.startsWith('AGENTS.md.user-backup-')) {
            await rm(path.join(piDir, e), { force: true });
          }
        }
      } catch {
        // .pi 不存在或读不到 · 忽略
      }
    }
    wiped.push(ws.rootPath);
  }
  return { wiped, skipped };
}

async function cleanSessionDirs(): Promise<{ wiped: string[]; skipped: string[] }> {
  const wiped: string[] = [];
  const skipped: string[] = [];
  const cfgs = await prisma.runtimeConfig.findMany({
    select: { id: true, sessionRoot: true },
  });
  for (const c of cfgs) {
    if (!c.sessionRoot || !isSafeToWipe(c.sessionRoot)) {
      skipped.push(`runtimeConfig[${c.id}].sessionRoot=${c.sessionRoot}`);
      continue;
    }
    if (!existsSync(c.sessionRoot)) {
      wiped.push(c.sessionRoot + ' (not exist · skipped)');
      continue;
    }
    const entries = await readdir(c.sessionRoot);
    for (const e of entries) {
      if (e.endsWith('.jsonl')) {
        await rm(path.join(c.sessionRoot, e), { force: true });
      }
    }
    wiped.push(c.sessionRoot);
  }
  return { wiped, skipped };
}

async function cleanTrashRoot(): Promise<{ wiped: string[]; skipped: string[] }> {
  const wiped: string[] = [];
  const skipped: string[] = [];
  if (!isSafeToWipe(TRASH_ROOT)) {
    skipped.push(`TRASH_ROOT=${TRASH_ROOT}`);
    return { wiped, skipped };
  }
  for (const sub of ['sessions', 'files', 'skills']) {
    const dir = path.join(TRASH_ROOT, sub);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    wiped.push(dir);
  }
  return { wiped, skipped };
}

async function verifyRetained(): Promise<{ ok: boolean; warnings: string[] }> {
  const warnings: string[] = [];
  const [admins, tenants, sysSkills, runtimeConfigs, llmConfigs, privateWorkspaces] = await Promise.all([
    prisma.user.count({ where: { systemRole: 'admin' } }),
    prisma.tenant.count(),
    prisma.skill.count({ where: { scope: 'system', source: 'efy' } }),
    prisma.runtimeConfig.count(),
    prisma.tenantLlmConfig.count(),
    prisma.workspace.count({ where: { type: 'private' } }),
  ]);
  if (admins === 0) return { ok: false, warnings: ['FATAL: 没有 admin User 留存 · 数据不可恢复 · 联系开发'] };
  if (tenants === 0) return { ok: false, warnings: ['FATAL: 没有 Tenant 留存'] };
  if (privateWorkspaces === 0) warnings.push('WARN: 没有 private Workspace · admin 首登需重建');
  if (sysSkills === 0) warnings.push('WARN: 没有 system efy skill · web-search 缺失 · 重跑 init-tenant 可补');
  if (runtimeConfigs === 0) warnings.push('WARN: 没有 RuntimeConfig · admin 首登需重建');
  if (llmConfigs === 0) warnings.push('INFO: 没有 TenantLlmConfig · 上线前需在 admin 设置页配 LLM + Tavily key');
  return { ok: true, warnings };
}

async function writeStartMarker(counts: Counts, opts: Opts): Promise<void> {
  const tenant = await prisma.tenant.findFirst({ select: { id: true } });
  if (!tenant) return;
  await prisma.auditLog.create({
    data: {
      tenantId: tenant.id,
      userId: null,
      action: 'system.reset_to_demo',
      targetType: 'system',
      metadata: { deletedCounts: counts, keepAudit: opts.keepAudit, version: 'v0.1' },
    },
  });
}

async function confirm(counts: Counts, opts: Opts): Promise<boolean> {
  /* eslint-disable no-console */
  console.log('\n╭─ reset:demo · 将要清除的内容 ────────────────────────');
  console.log('│  对话 / 消息 / 事件:');
  console.log(`│    conversations  = ${counts.conversations}`);
  console.log(`│    messages       = ${counts.messages}`);
  console.log(`│    agentEvents    = ${counts.agentEvents}`);
  console.log('│  任务 / 执行:');
  console.log(`│    scheduledTasks = ${counts.scheduledTasks}`);
  console.log(`│    taskExecutions = ${counts.taskExecutions}`);
  console.log('│  文件 / 日志:');
  console.log(`│    fileObjects    = ${counts.files}`);
  console.log(`│    runtimeLogs    = ${counts.runtimeLogs}`);
  console.log('│  技能 / 记忆 / 切换:');
  console.log(`│    skills(workspace)     = ${counts.skillsWorkspace}`);
  console.log(`│    skills(system non-efy)= ${counts.skillsSystemNonEfy}`);
  console.log(`│    skillToggles          = ${counts.skillToggles}`);
  console.log(`│    memories              = ${counts.memories}`);
  console.log('│  用户 / 会话 / 邀请:');
  console.log(`│    usersNonAdmin    = ${counts.usersNonAdmin}`);
  console.log(`│    authSessions     = ${counts.authSessions}  (含 admin 现有登录 · 强制重新登录)`);
  console.log(`│    invitations      = ${counts.invitations}`);
  console.log(`│    membershipsNonOwner = ${counts.workspaceMembershipsNonOwner}`);
  console.log(`│    workspacesNonPrivate = ${counts.workspacesNonPrivate}`);
  console.log(`│  审计:`);
  console.log(`│    auditLogs       = ${opts.keepAudit ? '保留(--keep-audit)' : counts.auditLogs + ' · 全删'}`);
  console.log('├──────────────────────────────────────────────────');
  console.log('│  保留:Tenant + admin User + private Workspace + RuntimeConfig + TenantLlmConfig + system efy skills');
  console.log('╰──────────────────────────────────────────────────\n');
  /* eslint-enable no-console */
  if (opts.yes) {
    console.log('  --yes 指定 · 跳过确认 · 开始执行\n');
    return true;
  }
  const rl = readline.createInterface({ input, output });
  try {
    const ans = await rl.question('  输入 "yes" 继续,其他键中止: ');
    return ans.trim().toLowerCase() === 'yes';
  } finally {
    rl.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log('[reset:demo] 开始 · 模式:', opts);

  const counts = await gatherCounts(opts);
  const confirmed = await confirm(counts, opts);
  if (!confirmed) {
    console.log('\n[reset:demo] 已中止');
    return;
  }

  console.log('\n[reset:demo] 阶段 2/5 · DB transaction …');
  await deleteDbInTransaction(opts);
  console.log('  ✓ DB 清理完成');

  console.log('\n[reset:demo] 阶段 3/5 · 物理文件清理 …');
  const ws = await cleanWorkspaceFiles();
  console.log(`  ✓ workspace files/scratch 清:${ws.wiped.length} 个 · 跳过:${ws.skipped.length} 个`);
  for (const w of ws.wiped) console.log(`    - ${w}`);
  for (const s of ws.skipped) console.warn(`    ! 跳过(不安全):${s}`);
  const ss = await cleanSessionDirs();
  console.log(`  ✓ Pi session JSONL 清:${ss.wiped.length} · 跳过:${ss.skipped.length}`);
  for (const w of ss.wiped) console.log(`    - ${w}`);
  for (const s of ss.skipped) console.warn(`    ! 跳过:${s}`);
  const tr = await cleanTrashRoot();
  console.log(`  ✓ TRASH_ROOT 子目录清:${tr.wiped.length}`);
  for (const w of tr.wiped) console.log(`    - ${w}`);
  for (const s of tr.skipped) console.warn(`    ! 跳过:${s}`);

  console.log('\n[reset:demo] 阶段 4/5 · 校验保留物 …');
  const v = await verifyRetained();
  for (const w of v.warnings) console.warn('  ' + w);
  if (!v.ok) {
    console.error('\n[reset:demo] FATAL · 保留校验失败 · 不写起点 AuditLog');
    process.exit(2);
  }

  console.log('\n[reset:demo] 阶段 5/5 · 写起点 AuditLog …');
  await writeStartMarker(counts, opts);
  console.log('  ✓ system.reset_to_demo 已记录');

  console.log('\n[reset:demo] ✓ 全部完成 · v0.1 起点就绪');
  console.log('  下一步:');
  console.log('   1. 登录后改 admin 密码(`/settings?tab=profile`)');
  console.log('   2. 配 LLM / Tavily API key(`/settings?tab=integrations` + `tab=llm`)');
  console.log('   3. 改 .env.production 全部密钥(参 `docs/17` §4.1)');
  console.log('   4. 启 cloudflare tunnel(`cloudflared tunnel run efy`)');
}

main()
  .catch((err) => {
    console.error('[reset:demo] FAILED', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
