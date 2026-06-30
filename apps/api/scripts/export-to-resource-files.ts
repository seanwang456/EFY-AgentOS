/**
 * v0.2.1 M17 PR1 · Resource-as-File 一次性导出脚本
 *
 * 用途:把现有 DB 中的 ScheduledTask / Memory 反写成 workspace 内的 `.efy/*.md` 文件。
 *
 * 跑法:
 *   pnpm --filter @efy/api run export-to-resource-files            # 真跑
 *   pnpm --filter @efy/api run export-to-resource-files -- --dry   # dry-run · 不写文件 / DB
 *
 * 设计:
 * - 遍历所有 workspace
 * - 每个 workspace 在 rootPath 下建 `.efy/{tasks,calendar,memories/{user,workspace}}` 骨架
 * - ScheduledTask 反写:
 *   · cronExpression='@calendar' → .efy/calendar/<YYYY-MM-DD>-<slug>.md(type: event)
 *   · cronExpression='@once' → .efy/tasks/<slug>.md(type: task · kind: once)
 *   · 其他 cron 表达式 → .efy/tasks/<slug>.md(type: task · kind: cron)
 * - Memory 反写:
 *   · scope='workspace' + userId=null → .efy/memories/workspace/<slug>.md
 *   · scope='workspace' + userId≠null → .efy/memories/user/<slug>.md
 *   · scope='global' → .efy/memories/tenant/<slug>.md(目前无数据)
 * - 写 frontmatter.id = 现有 DB id(稳定 cuid · BullMQ 不需重建)
 * - 写 filePath 字段回 DB · syncStatus='ok'
 *
 * 幂等性:
 * - 同名文件存在则跳过(不覆盖用户手编)· 打 [skip] 日志
 * - filePath 字段已填则跳过(已导出过)· 打 [skip] 日志
 * - --force 覆盖所有(仅 dev)
 */
import { mkdir, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as dotenv from 'dotenv';
import matter from 'gray-matter';

const MONOREPO_ROOT = path.resolve(__dirname, '..', '..', '..');
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env.local') });
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env') });

import { prisma } from '@efy/db';

const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry');
const FORCE = args.has('--force');

interface Stats {
  workspacesScanned: number;
  tasksExported: number;
  eventsExported: number;
  memoriesExported: number;
  skipped: number;
  errors: number;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

function slugify(name: string): string {
  // 保留中文 + 字母数字 + 连字符 · 其他替换为 -
  return name
    .trim()
    .replace(/[^一-龥a-zA-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 80) || 'untitled';
}

async function ensureSkeleton(workspaceRoot: string): Promise<void> {
  // v0.2.1 PR6 · 合并 tasks + calendar → schedule(统一目录)
  const dirs = [
    '.efy/schedule',
    '.efy/memories/user',
    '.efy/memories/workspace',
    '.efy/memories/tenant',
    '.efy/.trash',
  ];
  for (const d of dirs) {
    const p = path.join(workspaceRoot, d);
    if (!DRY) await mkdir(p, { recursive: true });
  }
}

interface TaskRow {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  cronExpression: string;
  scheduledAt: Date | null;
  promptTemplate: string;
  conversationMode: string;
  continueConvId: string | null;
  thinkingLevel: string;
  timezone: string;
  enabled: boolean;
  maxConcurrency: number;
  retryAttempts: number;
  autoArchiveAfterRun: boolean;
  filePath: string | null;
}

interface MemoryRow {
  id: string;
  workspaceId: string | null;
  scope: string;
  userId: string | null;
  category: string;
  title: string;
  content: string;
  weight: number;
  enabled: boolean;
  filePath: string | null;
}

async function exportTasks(
  workspaceRoot: string,
  workspaceId: string,
  stats: Stats,
): Promise<void> {
  const tasks: TaskRow[] = await prisma.scheduledTask.findMany({
    where: { workspaceId, deletedAt: null },
    select: {
      id: true,
      workspaceId: true,
      name: true,
      description: true,
      cronExpression: true,
      scheduledAt: true,
      promptTemplate: true,
      conversationMode: true,
      continueConvId: true,
      thinkingLevel: true,
      timezone: true,
      enabled: true,
      maxConcurrency: true,
      retryAttempts: true,
      autoArchiveAfterRun: true,
      filePath: true,
    },
  });

  for (const t of tasks) {
    if (t.filePath && !FORCE) {
      console.log(`  [skip] ${t.name} · 已有 filePath ${t.filePath}`);
      stats.skipped += 1;
      continue;
    }

    const slug = slugify(t.name);
    // v0.2.1 PR6 · 合并目录 + 三 kind
    const isEvent = t.cronExpression === '@event' || t.cronExpression === '@calendar';
    const isOnce = t.cronExpression === '@once';
    const kind: 'cron' | 'once' | 'event' = isEvent ? 'event' : isOnce ? 'once' : 'cron';

    const datePrefix =
      kind !== 'cron' && t.scheduledAt
        ? `${t.scheduledAt.toISOString().slice(0, 10)}-`
        : '';
    const filename = `${datePrefix}${slug}.md`;
    const rel = `.efy/schedule/${filename}`;
    const abs = path.join(workspaceRoot, rel);

    if (await fileExists(abs)) {
      if (!FORCE) {
        console.log(`  [skip] ${t.name} · 文件已存在 ${rel}`);
        stats.skipped += 1;
        continue;
      }
    }

    const frontmatter: Record<string, unknown> = {
      type: 'schedule',
      id: t.id,
      kind,
      ...(kind === 'cron' ? { cron: t.cronExpression } : {}),
      ...(kind !== 'cron' && t.scheduledAt ? { at: t.scheduledAt.toISOString() } : {}),
      enabled: t.enabled,
      timezone: t.timezone,
      thinkingLevel: t.thinkingLevel,
      conversationMode: t.conversationMode,
      ...(t.continueConvId ? { continueConvId: t.continueConvId } : {}),
      maxConcurrency: t.maxConcurrency,
      retryAttempts: t.retryAttempts,
      autoArchiveAfterRun: t.autoArchiveAfterRun,
      ...(t.description ? { description: t.description } : {}),
    };

    const body = (t.promptTemplate ?? '').trim() || '(空 prompt)';
    const stringified = matter.stringify(body, frontmatter);

    if (DRY) {
      console.log(`  [dry] ${rel}`);
    } else {
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, stringified, 'utf8');
      await prisma.scheduledTask.update({
        where: { id: t.id },
        data: { filePath: rel, syncStatus: 'ok', syncError: null },
      });
      console.log(`  [ok] ${rel}`);
    }

    if (kind === 'event') stats.eventsExported += 1;
    else stats.tasksExported += 1;
  }
}

async function exportMemories(
  workspaceRoot: string,
  workspaceId: string,
  stats: Stats,
): Promise<void> {
  const memories: MemoryRow[] = await prisma.memory.findMany({
    where: { workspaceId, archivedAt: null },
    select: {
      id: true,
      workspaceId: true,
      scope: true,
      userId: true,
      category: true,
      title: true,
      content: true,
      weight: true,
      enabled: true,
      filePath: true,
    },
  });

  for (const m of memories) {
    if (m.filePath && !FORCE) {
      console.log(`  [skip] memory:${m.title} · 已有 filePath ${m.filePath}`);
      stats.skipped += 1;
      continue;
    }

    const slug = slugify(m.title);
    // scope='workspace' + userId=null → memories/workspace
    // scope='workspace' + userId≠null → memories/user
    // scope='global' → memories/tenant
    const subdir =
      m.scope === 'global' ? 'tenant' : m.userId ? 'user' : 'workspace';
    const frontmatterScope =
      m.scope === 'global' ? 'tenant' : m.userId ? 'user' : 'workspace';

    const rel = `.efy/memories/${subdir}/${slug}.md`;
    const abs = path.join(workspaceRoot, rel);

    if (await fileExists(abs)) {
      if (!FORCE) {
        console.log(`  [skip] memory:${m.title} · 文件已存在 ${rel}`);
        stats.skipped += 1;
        continue;
      }
    }

    const frontmatter = {
      type: 'memory',
      id: m.id,
      scope: frontmatterScope,
      category: m.category,
      weight: m.weight,
      enabled: m.enabled,
    };

    const body = (m.content ?? '').trim();
    const stringified = matter.stringify(body, frontmatter);

    if (DRY) {
      console.log(`  [dry] ${rel}`);
    } else {
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, stringified, 'utf8');
      await prisma.memory.update({
        where: { id: m.id },
        data: { filePath: rel, syncStatus: 'ok', syncError: null },
      });
      console.log(`  [ok] ${rel}`);
    }

    stats.memoriesExported += 1;
  }
}

async function main(): Promise<void> {
  const mode = DRY ? '[DRY-RUN]' : FORCE ? '[FORCE]' : '[REAL]';
  console.log(`${mode} v0.2.1 M17 · Resource-as-File 一次性导出脚本启动`);

  const stats: Stats = {
    workspacesScanned: 0,
    tasksExported: 0,
    eventsExported: 0,
    memoriesExported: 0,
    skipped: 0,
    errors: 0,
  };

  const workspaces = await prisma.workspace.findMany({
    select: { id: true, name: true, rootPath: true, tenantId: true },
  });

  for (const ws of workspaces) {
    console.log(`\n→ workspace ${ws.name} (${ws.id}) · ${ws.rootPath}`);
    stats.workspacesScanned += 1;
    try {
      await ensureSkeleton(ws.rootPath);
      await exportTasks(ws.rootPath, ws.id, stats);
      await exportMemories(ws.rootPath, ws.id, stats);
    } catch (err) {
      console.error(`  [error] ${ws.name}: ${(err as Error).message}`);
      stats.errors += 1;
    }
  }

  console.log(`\n${mode} 完成:`);
  console.log(`  workspaces  : ${stats.workspacesScanned}`);
  console.log(`  tasks       : ${stats.tasksExported}`);
  console.log(`  events      : ${stats.eventsExported}`);
  console.log(`  memories    : ${stats.memoriesExported}`);
  console.log(`  skipped     : ${stats.skipped}`);
  console.log(`  errors      : ${stats.errors}`);

  await prisma.$disconnect();
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('export-to-resource-files failed:', err);
    process.exit(1);
  });
