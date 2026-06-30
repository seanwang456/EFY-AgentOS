/**
 * docs/13-skills.md §3 / §4 — 系统级 + workspace 级 skill 的 CRUD + 启用 + 磁盘扫描。
 *
 * 红线:
 *  19. SKILL.md 路径必经 PathGuard(system → assertNotInForbiddenRoot,
 *      workspace → assertInsideAnyWorkspace)
 *  20. 跨租户隔离:system skill 走 <tenantSlug>__<name> 物理前缀 + 所有 DB 查询显式 tenantId
 *  21. allowed-tools ⊆ RuntimeConfig.allowedTools(超出即 400)
 *  22. viewer 不可写(scope=workspace 时 membership.role=viewer → 403)
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { Prisma, type Skill, type SkillToggle, type Workspace } from '@efy/db';
import {
  isValidSkillName,
  SKILL_BODY_MAX_LENGTH,
  SKILL_DESCRIPTION_MAX_LENGTH,
  SKILL_NAME_MAX_LENGTH,
  type SkillScope,
} from '@efy/shared';
import { assertInsideAnyWorkspace, assertNotInForbiddenRoot } from '@efy/storage';
import { PrismaService } from '../db/prisma.service';
import { UserStreamService } from '../stream/user-stream.service';
import { env } from '../../config/env';
import type { CurrentUser } from '../auth/types';
import {
  catalogSkillDir,
  composeSkillMd,
  copyDirRecursive,
  hasDangerousAllowedTool,
  parseSkillMd,
  skillTrashDir,
  systemSkillDir,
  systemSkillsRoot,
  todayStr,
  workspaceSkillDir,
  workspaceSkillsRoot,
  type SkillFrontmatter,
} from './skill-paths';
import { SkillsResolverService } from './skills-resolver.service';

export interface CreateSkillInput {
  scope: SkillScope;
  workspaceId?: string;
  name: string;
  description: string;
  allowedTools?: string[] | null;
  disableModelInvocation?: boolean;
  body: string;
}

export interface PatchSkillInput {
  description?: string;
  allowedTools?: string[] | null;
  disableModelInvocation?: boolean;
  body?: string;
}

export interface ToggleSkillInput {
  scope: 'workspace' | 'user';
  workspaceId: string;
  enabled: boolean;
}

export interface SkillListItem {
  id: string;
  scope: string;
  workspaceId: string | null;
  workspaceName: string | null;
  name: string;
  description: string;
  allowedTools: string[] | null;
  disableModelInvocation: boolean;
  source: string;
  path: string;
  enabled: boolean;
  effectiveSource: 'user' | 'workspace' | 'global' | 'default';
  /** v0.2 M14 PR-B · 用于前端发布按钮的"createdBy === me" 权限判断 */
  createdByUserId: string | null;
  /** v0.2 M14 PR-B · 发布到租户库的时间戳 · null = 未发布 */
  publishedToTenantAt: string | null;
  /** v0.2 M14 PR-B · 被安装次数 · 用于发布者徽章显示 */
  installCount: number;
  /** v0.2 M14 PR-B · 安装来源 · 非 null 表示"来自租户库"(filter tab 用)*/
  sourceCatalogSkillId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** v0.2 M14 PR-B · /skills/catalog 端点返回的 DTO(精简 · 不含本地 path / enabled / toggles)*/
export interface CatalogSkillDto {
  id: string;
  name: string;
  description: string;
  allowedTools: string[] | null;
  installCount: number;
  publishedToTenantAt: string;
  publisherUserId: string | null;
  publisherName: string | null;
  hasDangerousTool: boolean;
}

@Injectable()
export class SkillsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly resolver: SkillsResolverService,
    private readonly userStream: UserStreamService,
  ) {}

  /**
   * 列出该 user 在该 tenant 内可见的 skills:
   *  - 所有 system skills(租户范围)
   *  - 该 user 有 membership 的所有 workspace 内的 workspace skills
   * 若传 workspaceId,则:
   *  - 仍列全部 system skills(可让 user 看到全租户系统级)
   *  - 仅列该 workspaceId 的 workspace skills(不列其他 workspace 的)
   *  - enabled 一律相对该 workspace 计算
   */
  async list(user: CurrentUser, focusWorkspaceId?: string): Promise<SkillListItem[]> {
    const visibleWorkspaceIds = user.workspaces.map((w) => w.id);
    const workspaceIds = focusWorkspaceId
      ? visibleWorkspaceIds.filter((id) => id === focusWorkspaceId)
      : visibleWorkspaceIds;

    // 若 focusWorkspaceId 给了但不在 user.workspaces → 404(跨租户/无权限统一)
    if (focusWorkspaceId && workspaceIds.length === 0) {
      throw new NotFoundException();
    }

    const skills = await this.prisma.skill.findMany({
      where: {
        tenantId: user.tenantId,
        deletedAt: null,
        OR: [
          { scope: 'system' },
          ...(workspaceIds.length > 0
            ? [{ scope: 'workspace', workspaceId: { in: workspaceIds } }]
            : []),
        ],
      },
      orderBy: [{ scope: 'asc' }, { name: 'asc' }],
    });

    const skillIds = skills.map((s) => s.id);
    const toggles = skillIds.length
      ? await this.prisma.skillToggle.findMany({
          where: {
            skillId: { in: skillIds },
            OR: [
              { userId: user.id },
              { userId: null },
            ],
          },
        })
      : [];

    const wsIds = Array.from(new Set(skills.map((s) => s.workspaceId).filter((x): x is string => !!x)));
    const wsMap = new Map<string, Workspace>();
    if (wsIds.length > 0) {
      const wsRows = await this.prisma.workspace.findMany({
        where: { id: { in: wsIds }, tenantId: user.tenantId },
      });
      for (const w of wsRows) wsMap.set(w.id, w);
    }

    // enabled 计算需要一个上下文 workspaceId · system skill 没绑定 workspace 时,默认以
    // focusWorkspaceId(若有)或用户第一个 workspace 算
    const ctxWorkspaceId = focusWorkspaceId ?? visibleWorkspaceIds[0] ?? '';

    return skills.map((s) => {
      const targetWsId = s.scope === 'workspace' ? s.workspaceId ?? '' : ctxWorkspaceId;
      const enabled = targetWsId
        ? this.resolver.isEnabled(
            { id: s.id, scope: s.scope, workspaceId: s.workspaceId },
            toggles,
            user.id,
            targetWsId,
          )
        : false;
      const effectiveSource = targetWsId
        ? this.resolver.effectiveSource(
            { id: s.id, scope: s.scope, workspaceId: s.workspaceId },
            toggles,
            user.id,
            targetWsId,
          )
        : 'default';
      return {
        id: s.id,
        scope: s.scope,
        workspaceId: s.workspaceId,
        workspaceName: s.workspaceId ? (wsMap.get(s.workspaceId)?.name ?? null) : null,
        name: s.name,
        description: s.description,
        allowedTools: (s.allowedTools as string[] | null | undefined) ?? null,
        disableModelInvocation: s.disableModelInvocation,
        source: s.source,
        path: s.path,
        enabled,
        effectiveSource,
        createdByUserId: s.createdByUserId,
        publishedToTenantAt: s.publishedToTenantAt?.toISOString() ?? null,
        installCount: s.installCount,
        sourceCatalogSkillId: s.sourceCatalogSkillId,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      };
    });
  }

  async create(user: CurrentUser, input: CreateSkillInput): Promise<SkillListItem> {
    this.validateInput(input);

    let workspace: Workspace | null = null;
    if (input.scope === 'system') {
      if (user.systemRole !== 'admin') {
        throw new ForbiddenException('only admin can manage system skills');
      }
    } else {
      workspace = await this.requireWritableWorkspace(user, input.workspaceId);
    }

    await this.assertAllowedToolsSubset(user, input.allowedTools);

    const dir = input.scope === 'system'
      ? systemSkillDir(user.tenantSlug, input.name)
      : workspaceSkillDir(workspace!.rootPath, input.name);

    // 红线 19
    if (input.scope === 'workspace') {
      assertInsideAnyWorkspace([workspace!.rootPath], dir);
    } else {
      assertNotInForbiddenRoot(dir);
    }

    // 同名冲突预检 — 物理路径已存在但 DB 没有也算冲突(避免覆盖用户手放的 external)
    try {
      const st = await stat(dir);
      if (st.isDirectory()) {
        const existingDb = await this.prisma.skill.findFirst({
          where: {
            tenantId: user.tenantId,
            scope: input.scope,
            workspaceId: input.scope === 'workspace' ? workspace!.id : null,
            name: input.name,
          },
        });
        if (!existingDb) {
          throw new ConflictException(
            `path already exists on disk but not in DB; run scan first: ${dir}`,
          );
        }
        // DB 也有 → 走唯一约束 throw(下面 prisma.create 会报)
      }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && !(e instanceof ConflictException)) throw e;
      if (e instanceof ConflictException) throw e;
    }

    await mkdir(dir, { recursive: true });
    const fm: SkillFrontmatter = {
      name: input.name,
      description: input.description,
      'allowed-tools': input.allowedTools ?? null,
      'disable-model-invocation': input.disableModelInvocation ?? false,
    };
    const md = composeSkillMd(fm, input.body);
    await writeFile(path.join(dir, 'SKILL.md'), md, 'utf-8');

    let skill: Skill;
    try {
      skill = await this.prisma.skill.create({
        data: {
          tenantId: user.tenantId,
          scope: input.scope,
          workspaceId: input.scope === 'workspace' ? workspace!.id : null,
          name: input.name,
          description: input.description,
          allowedTools: input.allowedTools == null ? Prisma.JsonNull : input.allowedTools,
          disableModelInvocation: input.disableModelInvocation ?? false,
          path: dir,
          source: 'efy',
          raw: fm as unknown as Prisma.InputJsonValue,
          createdByUserId: user.id,
        },
      });
    } catch (e) {
      const err = e as { code?: string };
      if (err.code === 'P2002') {
        throw new ConflictException(`skill ${input.name} already exists in this scope`);
      }
      throw e;
    }

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'skill.create',
        targetType: 'Skill',
        targetId: skill.id,
        after: { scope: input.scope, name: input.name, workspaceId: skill.workspaceId },
      },
    });

    return this.toListItem(skill, workspace, [], user.id);
  }

  async patch(user: CurrentUser, id: string, input: PatchSkillInput): Promise<SkillListItem> {
    const skill = await this.prisma.skill.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: null },
    });
    if (!skill) throw new NotFoundException();
    if (skill.source === 'external') {
      throw new BadRequestException('external skill is not editable via API; remove the directory or unlink first');
    }

    let workspace: Workspace | null = null;
    if (skill.scope === 'system') {
      if (user.systemRole !== 'admin') throw new ForbiddenException('only admin can manage system skills');
    } else {
      workspace = await this.requireWritableWorkspace(user, skill.workspaceId ?? undefined);
    }

    const before = {
      description: skill.description,
      allowedTools: skill.allowedTools,
      disableModelInvocation: skill.disableModelInvocation,
    };

    if (input.allowedTools !== undefined) {
      await this.assertAllowedToolsSubset(user, input.allowedTools);
    }
    if (input.description != null && input.description.length > SKILL_DESCRIPTION_MAX_LENGTH) {
      throw new BadRequestException('description too long');
    }
    if (input.body != null && input.body.length > SKILL_BODY_MAX_LENGTH) {
      throw new BadRequestException('body too long');
    }

    // 重新写 SKILL.md(需要读出现有 body 若 input.body 未给)
    let existingBody = '';
    try {
      const raw = await readFile(path.join(skill.path, 'SKILL.md'), 'utf-8');
      existingBody = parseSkillMd(raw).body;
    } catch {
      // 文件丢了也允许(M7 不强校,M10 加 status=missing 检查)
    }
    const newDescription = input.description ?? skill.description;
    const newAllowedTools =
      input.allowedTools !== undefined
        ? input.allowedTools
        : (skill.allowedTools as string[] | null | undefined) ?? null;
    const newDisableMI =
      input.disableModelInvocation !== undefined ? input.disableModelInvocation : skill.disableModelInvocation;
    const newBody = input.body ?? existingBody;

    const fm: SkillFrontmatter = {
      name: skill.name,
      description: newDescription,
      'allowed-tools': newAllowedTools,
      'disable-model-invocation': newDisableMI,
    };
    await mkdir(skill.path, { recursive: true });
    await writeFile(path.join(skill.path, 'SKILL.md'), composeSkillMd(fm, newBody), 'utf-8');

    const updated = await this.prisma.skill.update({
      where: { id: skill.id },
      data: {
        description: newDescription,
        allowedTools: newAllowedTools == null ? Prisma.JsonNull : newAllowedTools,
        disableModelInvocation: newDisableMI,
        raw: fm as unknown as Prisma.InputJsonValue,
      },
    });

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'skill.update',
        targetType: 'Skill',
        targetId: skill.id,
        before,
        after: {
          description: updated.description,
          allowedTools: updated.allowedTools,
          disableModelInvocation: updated.disableModelInvocation,
        },
      },
    });

    return this.toListItem(updated, workspace, [], user.id);
  }

  async delete(user: CurrentUser, id: string): Promise<void> {
    const skill = await this.prisma.skill.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: null },
    });
    if (!skill) throw new NotFoundException();

    if (skill.scope === 'system') {
      if (user.systemRole !== 'admin') throw new ForbiddenException('only admin can manage system skills');
    } else {
      await this.requireWritableWorkspace(user, skill.workspaceId ?? undefined);
    }

    // 移到 trash · 红线 4 双层持久化精神
    const trashTarget = skillTrashDir(env.trashRoot, todayStr(), skill.name);
    await mkdir(path.dirname(trashTarget), { recursive: true });
    let finalTrashPath: string | null = trashTarget;
    try {
      await rename(skill.path, trashTarget);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        // 物理目录已不存在,允许 soft delete 继续(无文件可恢复)
        finalTrashPath = null;
      } else if (code === 'EXDEV') {
        await rm(skill.path, { recursive: true, force: true });
        finalTrashPath = null;
      } else {
        throw e;
      }
    }

    await this.prisma.skill.update({
      where: { id: skill.id },
      data: { deletedAt: new Date(), trashPath: finalTrashPath },
    });
    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'skill.delete',
        targetType: 'Skill',
        targetId: skill.id,
        before: { scope: skill.scope, name: skill.name, workspaceId: skill.workspaceId },
        metadata: { trashPath: finalTrashPath },
      },
    });
  }

  // ---------- download ----------

  /** 下载 SKILL.md 内容(单文件)。返回 { content, filename } */
  async downloadMd(user: CurrentUser, id: string): Promise<{ content: string; filename: string }> {
    const skill = await this.prisma.skill.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: null },
    });
    if (!skill) throw new NotFoundException();
    const content = await readFile(path.join(skill.path, 'SKILL.md'), 'utf-8');
    return { content, filename: `${skill.name}.SKILL.md` };
  }

  /** 下载整 skill 目录为 zip。返回 stream + filename */
  async downloadZip(user: CurrentUser, id: string): Promise<{ stream: NodeJS.ReadableStream; filename: string }> {
    const skill = await this.prisma.skill.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: null },
    });
    if (!skill) throw new NotFoundException();

    const zip = new JSZip();
    await this.addDirToZip(zip, skill.path, skill.name);
    const stream = zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true });
    return { stream, filename: `${skill.name}.zip` };
  }

  private async addDirToZip(zip: JSZip, srcDir: string, baseInZip: string): Promise<void> {
    const entries = await readdir(srcDir, { withFileTypes: true });
    for (const ent of entries) {
      const abs = path.join(srcDir, ent.name);
      const rel = `${baseInZip}/${ent.name}`;
      if (ent.isDirectory()) {
        await this.addDirToZip(zip, abs, rel);
      } else if (ent.isFile()) {
        zip.file(rel, createReadStream(abs) as unknown as NodeJS.ReadableStream);
      }
    }
  }

  // ---------- import ----------

  /**
   * 上传文件导入 skill。
   * - .md / .SKILL.md → parseSkillMd 后走 create 流程
   * - .zip → 解压后找 SKILL.md(允许在顶层或单层目录下),parse + 写盘 + DB 落
   */
  async importFromUpload(
    user: CurrentUser,
    opts: { filename: string; buffer: Buffer; scope: 'system' | 'workspace'; workspaceId?: string; name?: string },
  ): Promise<SkillListItem> {
    const lower = opts.filename.toLowerCase();
    if (lower.endsWith('.zip')) {
      return this.importFromZip(user, opts);
    }
    if (lower.endsWith('.md')) {
      return this.importFromMd(user, opts);
    }
    throw new BadRequestException('only .md or .zip files are accepted');
  }

  private async importFromMd(
    user: CurrentUser,
    opts: { filename: string; buffer: Buffer; scope: 'system' | 'workspace'; workspaceId?: string; name?: string },
  ): Promise<SkillListItem> {
    const content = opts.buffer.toString('utf-8');
    const parsed = parseSkillMd(content);
    const fm = parsed.frontmatter;
    const skillName = opts.name ?? (typeof fm.name === 'string' ? fm.name : null);
    if (!skillName || !isValidSkillName(skillName)) {
      throw new BadRequestException('skill name 缺失或非法(frontmatter.name 必须为合法 slug);可显式传 name');
    }
    const description = typeof fm.description === 'string' ? fm.description : skillName;
    const allowedTools = Array.isArray(fm['allowed-tools'])
      ? (fm['allowed-tools'] as unknown[]).filter((v): v is string => typeof v === 'string')
      : null;
    const disableMI = fm['disable-model-invocation'] === true;

    return this.create(user, {
      scope: opts.scope,
      workspaceId: opts.workspaceId,
      name: skillName,
      description,
      allowedTools,
      disableModelInvocation: disableMI,
      body: parsed.body,
    });
  }

  private async importFromZip(
    user: CurrentUser,
    opts: { filename: string; buffer: Buffer; scope: 'system' | 'workspace'; workspaceId?: string; name?: string },
  ): Promise<SkillListItem> {
    const zip = await JSZip.loadAsync(opts.buffer);
    // 找 SKILL.md(允许在顶层或单层目录下)
    let skillMdEntry: JSZip.JSZipObject | null = null;
    let basePrefix = '';
    for (const [zipPath, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const norm = zipPath.replace(/\\/g, '/');
      if (norm.endsWith('SKILL.md') || norm.endsWith('skill.md')) {
        const segments = norm.split('/').filter(Boolean);
        // 顶层 SKILL.md or 单层目录下 SKILL.md
        if (segments.length === 1 || segments.length === 2) {
          skillMdEntry = entry;
          basePrefix = segments.length === 2 ? segments[0] + '/' : '';
          break;
        }
      }
    }
    if (!skillMdEntry) {
      throw new BadRequestException('SKILL.md not found in zip (must be at top level or inside one folder)');
    }

    // 先走 create 流程(写 SKILL.md + 落 DB)
    const mdContent = await skillMdEntry.async('string');
    const parsed = parseSkillMd(mdContent);
    const fm = parsed.frontmatter;
    const skillName = opts.name ?? (typeof fm.name === 'string' ? fm.name : null);
    if (!skillName || !isValidSkillName(skillName)) {
      throw new BadRequestException('skill name 缺失或非法(frontmatter.name 必须为合法 slug)');
    }
    const description = typeof fm.description === 'string' ? fm.description : skillName;
    const allowedTools = Array.isArray(fm['allowed-tools'])
      ? (fm['allowed-tools'] as unknown[]).filter((v): v is string => typeof v === 'string')
      : null;
    const disableMI = fm['disable-model-invocation'] === true;

    const created = await this.create(user, {
      scope: opts.scope,
      workspaceId: opts.workspaceId,
      name: skillName,
      description,
      allowedTools,
      disableModelInvocation: disableMI,
      body: parsed.body,
    });

    // 解压其他文件到目标目录(防 zip-slip)
    const targetDir = created.path;
    for (const [zipPath, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const norm = zipPath.replace(/\\/g, '/');
      if (basePrefix && !norm.startsWith(basePrefix)) continue;
      const relInZip = basePrefix ? norm.slice(basePrefix.length) : norm;
      if (!relInZip || relInZip === 'SKILL.md' || relInZip === 'skill.md') continue;
      // 防 zip-slip
      if (relInZip.includes('..') || relInZip.startsWith('/')) {
        throw new BadRequestException(`unsafe zip entry: ${zipPath}`);
      }
      const absTarget = path.join(targetDir, relInZip);
      const resolved = path.resolve(absTarget);
      if (!resolved.startsWith(path.resolve(targetDir) + path.sep)) {
        throw new BadRequestException(`zip-slip detected: ${zipPath}`);
      }
      await mkdir(path.dirname(resolved), { recursive: true });
      const data = await entry.async('nodebuffer');
      await writeFile(resolved, data);
    }

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'skill.import',
        targetType: 'Skill',
        targetId: created.id,
        after: { scope: opts.scope, name: skillName, fromZip: true },
      },
    });
    return created;
  }

  // ---------- trash ----------

  async listTrash(user: CurrentUser): Promise<SkillListItem[]> {
    const visibleWorkspaceIds = user.workspaces.map((w) => w.id);
    const skills = await this.prisma.skill.findMany({
      where: {
        tenantId: user.tenantId,
        deletedAt: { not: null },
        OR: [
          { scope: 'system' },
          ...(visibleWorkspaceIds.length > 0
            ? [{ scope: 'workspace', workspaceId: { in: visibleWorkspaceIds } }]
            : []),
        ],
      },
      orderBy: { deletedAt: 'desc' },
    });
    const wsIds = Array.from(new Set(skills.map((s) => s.workspaceId).filter((x): x is string => !!x)));
    const wsMap = new Map<string, Workspace>();
    if (wsIds.length > 0) {
      const wsRows = await this.prisma.workspace.findMany({
        where: { id: { in: wsIds }, tenantId: user.tenantId },
      });
      for (const w of wsRows) wsMap.set(w.id, w);
    }
    return skills.map((s) => ({
      id: s.id,
      scope: s.scope,
      workspaceId: s.workspaceId,
      workspaceName: s.workspaceId ? (wsMap.get(s.workspaceId)?.name ?? null) : null,
      name: s.name,
      description: s.description,
      allowedTools: (s.allowedTools as string[] | null | undefined) ?? null,
      disableModelInvocation: s.disableModelInvocation,
      source: s.source,
      path: s.trashPath ?? s.path,
      enabled: false,
      effectiveSource: 'default' as const,
      createdByUserId: s.createdByUserId,
      publishedToTenantAt: s.publishedToTenantAt?.toISOString() ?? null,
      installCount: s.installCount,
      sourceCatalogSkillId: s.sourceCatalogSkillId,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    }));
  }

  async restoreFromTrash(user: CurrentUser, id: string): Promise<SkillListItem> {
    const skill = await this.prisma.skill.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: { not: null } },
    });
    if (!skill) throw new NotFoundException();

    let workspace: Workspace | null = null;
    if (skill.scope === 'system') {
      if (user.systemRole !== 'admin') throw new ForbiddenException('only admin can restore system skills');
    } else {
      workspace = await this.requireWritableWorkspace(user, skill.workspaceId ?? undefined);
    }

    // 重名冲突检查 — 同 scope/name 已被新建占用
    const conflict = await this.prisma.skill.findFirst({
      where: {
        tenantId: user.tenantId,
        scope: skill.scope,
        workspaceId: skill.workspaceId,
        name: skill.name,
        deletedAt: null,
      },
    });
    if (conflict) {
      throw new ConflictException(`skill "${skill.name}" 已被新建占用,无法恢复(请先重命名或删除当前同名 skill)`);
    }

    // 物理目录从 trash 移回
    if (skill.trashPath) {
      await mkdir(path.dirname(skill.path), { recursive: true });
      try {
        await rename(skill.trashPath, skill.path);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT') throw e;
        // trash 文件丢了:仍然恢复 DB 记录,但 SKILL.md 用户需要手动重建或重新 patch
      }
    }

    const restored = await this.prisma.skill.update({
      where: { id: skill.id },
      data: { deletedAt: null, trashPath: null },
    });

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'skill.restore',
        targetType: 'Skill',
        targetId: skill.id,
        after: { scope: skill.scope, name: skill.name },
      },
    });

    return this.toListItem(restored, workspace, [], user.id);
  }

  async purgeFromTrash(user: CurrentUser, id: string): Promise<void> {
    const skill = await this.prisma.skill.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: { not: null } },
    });
    if (!skill) throw new NotFoundException();

    if (skill.scope === 'system') {
      if (user.systemRole !== 'admin') throw new ForbiddenException('only admin can purge system skills');
    } else {
      await this.requireWritableWorkspace(user, skill.workspaceId ?? undefined);
    }

    if (skill.trashPath) {
      await rm(skill.trashPath, { recursive: true, force: true });
    }
    await this.prisma.skill.delete({ where: { id: skill.id } });

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'skill.purge',
        targetType: 'Skill',
        targetId: skill.id,
        before: { scope: skill.scope, name: skill.name },
      },
    });
  }

  async toggle(user: CurrentUser, id: string, input: ToggleSkillInput): Promise<SkillToggle> {
    const skill = await this.prisma.skill.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: null },
    });
    if (!skill) throw new NotFoundException();

    // 校 user 在 target workspace 有 membership
    const ws = user.workspaces.find((w) => w.id === input.workspaceId);
    if (!ws) throw new NotFoundException();

    if (input.scope === 'workspace') {
      // 设置 workspace 默认 → 必须 owner(viewer 红线 22 不能 toggle workspace 默认)
      if (ws.role !== 'owner') throw new ForbiddenException('only workspace owner can set workspace default toggle');
    }
    // scope=user → 任何 membership 都允许设自己的 override(viewer 也能改个人 toggle?
    // docs/13 §3.5 没明说;红线 22 说"viewer 不能修改 skills",这里取保守:viewer 也不能 toggle)
    if (ws.role === 'viewer') {
      throw new ForbiddenException('viewer cannot toggle skills');
    }

    const userIdForToggle = input.scope === 'user' ? user.id : null;
    // 注:Prisma + Postgres 唯一约束遇到 nullable 列时 upsert 行为不稳,改写为 find+create/update
    const before = await this.prisma.skillToggle.findFirst({
      where: {
        skillId: skill.id,
        userId: userIdForToggle,
        workspaceId: input.workspaceId,
      },
    });
    const toggle = before
      ? await this.prisma.skillToggle.update({
          where: { id: before.id },
          data: { enabled: input.enabled },
        })
      : await this.prisma.skillToggle.create({
          data: {
            skillId: skill.id,
            userId: userIdForToggle,
            workspaceId: input.workspaceId,
            enabled: input.enabled,
          },
        });

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'skill.toggle',
        targetType: 'Skill',
        targetId: skill.id,
        before: before
          ? { enabled: before.enabled, scope: input.scope }
          : Prisma.JsonNull,
        after: { enabled: input.enabled, scope: input.scope, workspaceId: input.workspaceId },
      },
    });

    return toggle;
  }

  /** admin only · 扫磁盘补 external skills */
  async scan(user: CurrentUser): Promise<{ added: number; existed: number; scanned: number }> {
    if (user.systemRole !== 'admin') throw new ForbiddenException('admin only');

    let added = 0;
    let existed = 0;
    let scanned = 0;

    // 1. system skills:`~/.pi/agent/skills/<tenantSlug>__*`
    const sysRoot = systemSkillsRoot();
    try {
      const entries = await readdir(sysRoot, { withFileTypes: true });
      const prefix = `${user.tenantSlug}__`;
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        if (!ent.name.startsWith(prefix)) continue;
        const skillName = ent.name.slice(prefix.length);
        if (!isValidSkillName(skillName)) continue;
        const dir = path.join(sysRoot, ent.name);
        scanned++;
        const found = await this.upsertExternalSkill(user.tenantId, 'system', null, skillName, dir);
        if (found === 'added') added++;
        else existed++;
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }

    // 2. workspace skills:遍历 tenant 内全部 workspace 的 `.pi/skills/*`
    const workspaces = await this.prisma.workspace.findMany({
      where: { tenantId: user.tenantId },
      select: { id: true, rootPath: true },
    });
    for (const ws of workspaces) {
      const wsSkillsRoot = workspaceSkillsRoot(ws.rootPath);
      try {
        const entries = await readdir(wsSkillsRoot, { withFileTypes: true });
        for (const ent of entries) {
          if (!ent.isDirectory()) continue;
          if (!isValidSkillName(ent.name)) continue;
          const dir = path.join(wsSkillsRoot, ent.name);
          scanned++;
          const found = await this.upsertExternalSkill(user.tenantId, 'workspace', ws.id, ent.name, dir);
          if (found === 'added') added++;
          else existed++;
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') continue;
      }
    }

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'skill.scan',
        targetType: 'Skill',
        targetId: null,
        after: { added, existed, scanned },
      },
    });

    return { added, existed, scanned };
  }

  // ---------- helpers ----------

  private async upsertExternalSkill(
    tenantId: string,
    scope: 'system' | 'workspace',
    workspaceId: string | null,
    skillName: string,
    dir: string,
  ): Promise<'added' | 'existed'> {
    const existing = await this.prisma.skill.findFirst({
      where: { tenantId, scope, workspaceId, name: skillName },
    });
    if (existing) return 'existed';

    // 读 SKILL.md 提取 frontmatter
    let parsed: { description: string; allowedTools: unknown; disableMI: boolean; raw: unknown };
    try {
      const content = await readFile(path.join(dir, 'SKILL.md'), 'utf-8');
      const md = parseSkillMd(content);
      parsed = {
        description: typeof md.frontmatter.description === 'string' ? md.frontmatter.description : skillName,
        allowedTools: md.frontmatter['allowed-tools'] ?? null,
        disableMI: md.frontmatter['disable-model-invocation'] === true,
        raw: md.frontmatter,
      };
    } catch {
      parsed = { description: skillName, allowedTools: null, disableMI: false, raw: {} };
    }

    await this.prisma.skill.create({
      data: {
        tenantId,
        scope,
        workspaceId,
        name: skillName,
        description: parsed.description,
        allowedTools:
          parsed.allowedTools == null
            ? Prisma.JsonNull
            : (parsed.allowedTools as Prisma.InputJsonValue),
        disableModelInvocation: parsed.disableMI,
        path: dir,
        source: 'external',
        raw: (parsed.raw ?? {}) as Prisma.InputJsonValue,
        createdByUserId: null,
      },
    });
    return 'added';
  }

  private validateInput(input: CreateSkillInput): void {
    if (!isValidSkillName(input.name) || input.name.length > SKILL_NAME_MAX_LENGTH) {
      throw new BadRequestException('invalid skill name (lowercase letters/numbers/hyphen, 1-64 chars)');
    }
    if (!input.description || input.description.length > SKILL_DESCRIPTION_MAX_LENGTH) {
      throw new BadRequestException('description must be 1-500 chars');
    }
    if (input.body && input.body.length > SKILL_BODY_MAX_LENGTH) {
      throw new BadRequestException('body too long');
    }
    if (input.scope === 'workspace' && !input.workspaceId) {
      throw new BadRequestException('workspaceId is required when scope=workspace');
    }
  }

  /** 红线 22 · scope=workspace 时校 membership.role,viewer 拒 */
  private async requireWritableWorkspace(user: CurrentUser, workspaceId?: string): Promise<Workspace> {
    if (!workspaceId) throw new BadRequestException('workspaceId is required');
    const ws = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, tenantId: user.tenantId },
    });
    if (!ws) throw new NotFoundException(); // 跨租户/不存在 → 统一 404(红线 15)
    const role = user.workspaces.find((w) => w.id === workspaceId)?.role;
    if (!role || role === 'viewer') {
      throw new ForbiddenException('only owner/member can manage workspace skills');
    }
    return ws;
  }

  /** 红线 21 · allowed-tools ⊆ RuntimeConfig.allowedTools */
  private async assertAllowedToolsSubset(user: CurrentUser, tools: string[] | null | undefined): Promise<void> {
    if (tools == null || tools.length === 0) return; // null = 允许全部,直接放行
    const cfg = await this.prisma.runtimeConfig.findUnique({
      where: { tenantId_userId: { tenantId: user.tenantId, userId: user.id } },
    });
    if (!cfg) {
      throw new BadRequestException('runtime config missing; cannot validate allowed-tools');
    }
    const allowed = new Set<string>(cfg.allowedTools);
    const missing = tools.filter((t) => !allowed.has(t));
    if (missing.length > 0) {
      throw new BadRequestException({
        code: 'ALLOWED_TOOLS_NOT_SUBSET',
        missingTools: missing,
        currentAllowed: cfg.allowedTools,
        message: `该 skill 需要 [${missing.join(', ')}] 工具,但你的工具白名单只含 [${cfg.allowedTools.join(', ')}]。请联系 admin 在 /settings?tab=tools 为你启用对应工具后重试。`,
      });
    }
  }

  private toListItem(
    s: Skill,
    workspace: Workspace | null,
    toggles: ReadonlyArray<SkillToggle>,
    userId: string,
  ): SkillListItem {
    const targetWsId = s.scope === 'workspace' ? s.workspaceId ?? '' : workspace?.id ?? '';
    const enabled = targetWsId
      ? this.resolver.isEnabled(
          { id: s.id, scope: s.scope, workspaceId: s.workspaceId },
          toggles,
          userId,
          targetWsId,
        )
      : s.scope === 'system';
    const effectiveSource = targetWsId
      ? this.resolver.effectiveSource(
          { id: s.id, scope: s.scope, workspaceId: s.workspaceId },
          toggles,
          userId,
          targetWsId,
        )
      : 'default';
    return {
      id: s.id,
      scope: s.scope,
      workspaceId: s.workspaceId,
      workspaceName: workspace?.name ?? null,
      name: s.name,
      description: s.description,
      allowedTools: (s.allowedTools as string[] | null | undefined) ?? null,
      disableModelInvocation: s.disableModelInvocation,
      source: s.source,
      path: s.path,
      enabled,
      effectiveSource,
      createdByUserId: s.createdByUserId,
      publishedToTenantAt: s.publishedToTenantAt?.toISOString() ?? null,
      installCount: s.installCount,
      sourceCatalogSkillId: s.sourceCatalogSkillId,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    };
  }

  /* ---------- v0.2 M14 PR-B · Skill 市场 ---------- */

  /**
   * 发布 skill 到租户库(docs/v0.2/21 §3.1):
   *  - 仅 creator(createdByUserId === user.id)或 admin 可发布
   *  - 复制 skill 目录 → <runtime>/tenant-shared/<slug>/skills/<id>/
   *  - 设置 publishedToTenantAt · 落 AuditLog · 广播 tenant.skill_published
   */
  async publishToCatalog(user: CurrentUser, skillId: string): Promise<SkillListItem> {
    const skill = await this.prisma.skill.findFirst({
      where: { id: skillId, tenantId: user.tenantId, deletedAt: null },
    });
    if (!skill) throw new NotFoundException();
    if (skill.createdByUserId !== user.id && user.systemRole !== 'admin') {
      throw new ForbiddenException('only skill creator or admin can publish');
    }
    if (skill.source === 'imported' && skill.sourceCatalogSkillId) {
      throw new BadRequestException('cannot re-publish a skill installed from catalog');
    }

    // 复制 skill 目录 → catalog 物理路径
    //  · 兼容老数据:Skill.path 可能存 SKILL.md 文件 · 取 dirname 确保是目录
    const srcStat = await stat(skill.path);
    const srcDir = srcStat.isDirectory() ? skill.path : path.dirname(skill.path);
    const dstDir = catalogSkillDir(env.runtimeRoot, user.tenantSlug, skill.id);
    await copyDirRecursive(srcDir, dstDir);

    const updated = await this.prisma.skill.update({
      where: { id: skill.id },
      data: { publishedToTenantAt: new Date() },
    });

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: 'skill.published_to_tenant',
          targetType: 'Skill',
          targetId: skill.id,
          metadata: {
            name: skill.name,
            allowedTools: skill.allowedTools as Prisma.InputJsonValue,
          } as Prisma.InputJsonObject,
        },
      })
      .catch(() => undefined); // 红线 27 风格 · 审计失败不阻断主流程

    // 广播给同 tenant 所有在线 user(StreamModule 是 @Global)
    await this.userStream.broadcastToTenant(user.tenantId, {
      type: 'tenant.skill_published',
      skillId: skill.id,
      publisherUserId: user.id,
      publishedAt: updated.publishedToTenantAt!.toISOString(),
    });

    // 返回更新后的 SkillListItem(让前端立即拿到 publishedToTenantAt)
    const workspace = updated.workspaceId
      ? await this.prisma.workspace.findUnique({ where: { id: updated.workspaceId } })
      : null;
    return this.toListItem(updated, workspace, [], user.id);
  }

  /**
   * 从租户库安装 skill 到目标 workspace(docs/v0.2/21 §3.3):
   *  - viewer 拒绝(assertCanWriteWorkspace)· admin / member 放行
   *  - 红线 21 · assertAllowedToolsSubset 再校验 ⊆ RuntimeConfig.allowedTools
   *  - 复制 catalog skill 目录 → <workspace>/.pi/skills/<name>/
   *  - 落本地 Skill 行 · enabled=true · sourceCatalogSkillId 指针
   *  - catalog 源 installCount + 1 · 推 tenant.skill_installed_count 给发布者
   */
  async installFromCatalog(
    user: CurrentUser,
    catalogSkillId: string,
    targetWorkspaceId: string,
  ): Promise<SkillListItem> {
    const ws = await this.assertCanWriteWorkspace(user, targetWorkspaceId);

    const catalogSkill = await this.prisma.skill.findFirst({
      where: {
        id: catalogSkillId,
        tenantId: user.tenantId,
        publishedToTenantAt: { not: null },
        deletedAt: null,
      },
    });
    if (!catalogSkill) throw new NotFoundException();

    // 红线 21 · 安装时再校验 allowed-tools
    await this.assertAllowedToolsSubset(user, catalogSkill.allowedTools as string[] | null);

    // 同名冲突(workspace 内已有同名 skill)
    const conflict = await this.prisma.skill.findFirst({
      where: {
        tenantId: user.tenantId,
        scope: 'workspace',
        workspaceId: ws.id,
        name: catalogSkill.name,
        deletedAt: null,
      },
    });
    if (conflict) {
      throw new ConflictException(`skill "${catalogSkill.name}" already exists in workspace`);
    }

    // 复制 catalog 目录 → 用户 workspace · 经 PathGuard(红线 19)
    const dstDir = workspaceSkillDir(ws.rootPath, catalogSkill.name);
    assertInsideAnyWorkspace([ws.rootPath], dstDir);
    await copyDirRecursive(
      catalogSkillDir(env.runtimeRoot, user.tenantSlug, catalogSkill.id),
      dstDir,
    );

    // 落本地 Skill 行
    const local = await this.prisma.skill.create({
      data: {
        tenantId: user.tenantId,
        scope: 'workspace',
        workspaceId: ws.id,
        name: catalogSkill.name,
        description: catalogSkill.description,
        allowedTools: catalogSkill.allowedTools as Prisma.InputJsonValue,
        disableModelInvocation: catalogSkill.disableModelInvocation,
        path: dstDir,
        source: 'imported',
        raw: catalogSkill.raw as Prisma.InputJsonValue,
        sourceCatalogSkillId: catalogSkill.id,
        createdByUserId: user.id,
      },
    });

    // catalog 源 installCount + 1
    const updated = await this.prisma.skill.update({
      where: { id: catalogSkill.id },
      data: { installCount: { increment: 1 } },
    });

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: 'skill.installed_from_catalog',
          targetType: 'Skill',
          targetId: catalogSkill.id,
          metadata: {
            targetWorkspaceId: ws.id,
            catalogSkillName: catalogSkill.name,
          } as Prisma.InputJsonObject,
        },
      })
      .catch(() => undefined);

    // 推 install_count 给发布者(单 user 推 · 不广播)
    if (catalogSkill.createdByUserId) {
      this.userStream.publishToUser(catalogSkill.createdByUserId, {
        type: 'tenant.skill_installed_count',
        skillId: catalogSkill.id,
        installCount: updated.installCount,
      });
    }

    return this.toListItem(local, ws, [], user.id);
  }

  /**
   * 列出本 tenant 内已发布到租户库的 skill(全 user 可见 · viewer 也能看)。
   * 按 installCount DESC · publishedAt DESC 排序。
   */
  async listCatalog(user: CurrentUser): Promise<CatalogSkillDto[]> {
    const rows = await this.prisma.skill.findMany({
      where: {
        tenantId: user.tenantId,
        publishedToTenantAt: { not: null },
        deletedAt: null,
      },
      include: { createdByUser: { select: { id: true, name: true } } },
      orderBy: [{ installCount: 'desc' }, { publishedToTenantAt: 'desc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      allowedTools: (r.allowedTools as string[] | null | undefined) ?? null,
      installCount: r.installCount,
      publishedToTenantAt: r.publishedToTenantAt!.toISOString(),
      publisherUserId: r.createdByUserId,
      publisherName: r.createdByUser?.name ?? null,
      hasDangerousTool: hasDangerousAllowedTool(r.allowedTools as string[] | null),
    }));
  }

  /** v0.2 M14 PR-B · 安装时的 workspace 写权限校验(admin / member · viewer 403)*/
  private async assertCanWriteWorkspace(
    user: CurrentUser,
    workspaceId: string,
  ): Promise<Workspace> {
    const membership = user.workspaces.find((w) => w.id === workspaceId);
    if (!membership && user.systemRole !== 'admin') {
      throw new ForbiddenException(`no access to workspace ${workspaceId}`);
    }
    if (membership?.role === 'viewer') {
      throw new ForbiddenException(`viewer cannot install skills to workspace ${workspaceId}`);
    }
    const ws = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, tenantId: user.tenantId },
    });
    if (!ws) throw new NotFoundException(`workspace ${workspaceId} not found`);
    return ws;
  }
}
