/**
 * docs/13-skills.md §2.2 / §4.2 路径计算 + SKILL.md 序列化 / 解析。
 *
 * 文件存储约定:
 *   system   `~/.pi/agent/skills/<tenant-slug>__<name>/SKILL.md`(物理前缀做租户隔离)
 *   workspace `<workspace.rootPath>/.pi/skills/<name>/SKILL.md`
 *   trash    `<runtimeRoot>/trash/skills/<YYYY-MM-DD>/<name>/`(整目录 move)
 */
import os from 'node:os';
import path from 'node:path';
import { mkdir, copyFile, readdir } from 'node:fs/promises';

export interface SkillFrontmatter {
  name: string;
  description: string;
  'allowed-tools'?: string[] | null;
  'disable-model-invocation'?: boolean;
}

export function systemSkillDir(tenantSlug: string, skillName: string): string {
  // ~/.pi/agent/skills/<tenant-slug>__<name>
  return path.join(os.homedir(), '.pi', 'agent', 'skills', `${tenantSlug}__${skillName}`);
}

export function workspaceSkillDir(workspaceRoot: string, skillName: string): string {
  return path.join(workspaceRoot, '.pi', 'skills', skillName);
}

export function workspaceSkillsRoot(workspaceRoot: string): string {
  return path.join(workspaceRoot, '.pi', 'skills');
}

export function systemSkillsRoot(): string {
  return path.join(os.homedir(), '.pi', 'agent', 'skills');
}

export function skillTrashDir(trashRoot: string, dateStr: string, skillName: string): string {
  return path.join(trashRoot, 'skills', dateStr, skillName);
}

/**
 * v0.2 M14 PR-B · Skill 市场 · 租户共享 catalog 物理路径。
 * `<runtime>/tenant-shared/<slug>/skills/<skillId>/SKILL.md` · 由 init-local-user 一次性建。
 */
export function catalogSkillDir(runtimeRoot: string, tenantSlug: string, skillId: string): string {
  return path.join(runtimeRoot, 'tenant-shared', tenantSlug, 'skills', skillId);
}

/**
 * v0.2 M14 PR-B · 递归复制目录(publish 和 install 双向用)。
 * SKILL.md + 子文件 + 子目录 · 不递归 symlink(防御性 · skill 目录正常无 symlink)。
 */
export async function copyDirRecursive(src: string, dst: string): Promise<void> {
  await mkdir(dst, { recursive: true });
  const entries = await readdir(src, { withFileTypes: true });
  for (const e of entries) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) {
      await copyDirRecursive(s, d);
    } else if (e.isFile()) {
      await copyFile(s, d);
    }
    // symlink / fifo / device · skip
  }
}

/**
 * v0.2 M14 PR-B · 检测 allowed-tools 是否含危险权限。
 * UI 在发布 / 安装 modal 显示警告(红线 39)· 不阻断流程 · 仅强行展示给用户。
 */
const DANGEROUS_ALLOWED_TOOLS: ReadonlyArray<string> = ['bash', 'write', 'edit'];

export function hasDangerousAllowedTool(tools: string[] | null | undefined): boolean {
  if (!tools || tools.length === 0) return false;
  return tools.some((t) => DANGEROUS_ALLOWED_TOOLS.includes(t));
}

export function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 组装 SKILL.md(frontmatter + 空行 + body)。
 * 数组用 JSON 风格输出(YAML 兼容,Pi 实测能识别)。
 */
export function composeSkillMd(fm: SkillFrontmatter, body: string): string {
  const lines = ['---'];
  lines.push(`name: ${fm.name}`);
  lines.push(`description: ${escapeYamlValue(fm.description)}`);
  if (fm['allowed-tools'] != null) {
    lines.push(`allowed-tools: ${JSON.stringify(fm['allowed-tools'])}`);
  }
  if (fm['disable-model-invocation'] === true) {
    lines.push(`disable-model-invocation: true`);
  }
  lines.push('---');
  return lines.join('\n') + '\n\n' + (body ?? '').trimEnd() + '\n';
}

function escapeYamlValue(v: string): string {
  // 含特殊字符就用双引号包,否则纯文本
  if (/[:#\n"\\]/.test(v)) return JSON.stringify(v);
  return v;
}

export interface ParsedSkillMd {
  frontmatter: Partial<SkillFrontmatter> & { [k: string]: unknown };
  body: string;
}

/**
 * 宽松解析 SKILL.md(scan 用)。
 * - 头部 `---\n...---\n` 是 frontmatter
 * - 每行 `key: value`,value 是 JSON 就 try-parse,'true'/'false' 转 bool
 * - frontmatter 之后(去掉空行前缀)是 body
 */
export function parseSkillMd(content: string): ParsedSkillMd {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') {
    return { frontmatter: {}, body: content };
  }
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) {
    return { frontmatter: {}, body: content };
  }
  const fmLines = lines.slice(1, endIdx);
  const fm: Record<string, unknown> = {};
  for (const raw of fmLines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon < 0) continue;
    const key = trimmed.slice(0, colon).trim();
    const rawValue = trimmed.slice(colon + 1).trim();
    fm[key] = parseScalar(rawValue);
  }
  const body = lines.slice(endIdx + 1).join('\n').replace(/^\n+/, '');
  return { frontmatter: fm as ParsedSkillMd['frontmatter'], body };
}

function parseScalar(v: string): unknown {
  if (v === '') return null;
  if (v === 'true' || v === 'True') return true;
  if (v === 'false' || v === 'False') return false;
  if (v === 'null' || v === '~') return null;
  if (v.startsWith('[') || v.startsWith('"')) {
    try {
      return JSON.parse(v);
    } catch {
      // YAML 数组兜底:['a', 'b'] → 替换单引号再试
      try {
        return JSON.parse(v.replace(/'/g, '"'));
      } catch {
        return v;
      }
    }
  }
  return v;
}
