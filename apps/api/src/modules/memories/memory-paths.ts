/**
 * docs/14-memory.md §4 · AGENTS.md 路径 + EFY-MANAGED marker 工具。
 * 红线 23(PathGuard 必经)在调用方校验,本文件只做字符串/路径计算。
 */
import path from 'node:path';

/** workspace 根 → AGENTS.md 绝对路径 */
export function agentsMdPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, 'AGENTS.md');
}

/** 用户原始 AGENTS.md 备份路径(首次合成前用) */
export function agentsMdBackupPath(workspaceRoot: string, isoTimestamp: string): string {
  // ISO 时间戳含 ':',不能直接当文件名(macOS/Windows 不兼容);替成 '-'
  const safeStamp = isoTimestamp.replace(/[:.]/g, '-');
  return path.join(workspaceRoot, '.pi', `AGENTS.md.user-backup-${safeStamp}.md`);
}

/** EFY-MANAGED 段开始 marker(精确字符串,合成 + 替换都用) */
export const EFY_MANAGED_START_TAG = '<!-- EFY-MANAGED:';
export const EFY_MANAGED_END_TAG = '<!-- EFY-MANAGED-END -->';

/**
 * 整段正则 · 匹配 `<!-- EFY-MANAGED: ... -->` 到 `<!-- EFY-MANAGED-END -->`(含)
 * 跨行 + 非贪婪;用 [\s\S] 兼容所有换行风格。
 */
export const EFY_MANAGED_BLOCK_RE = /<!-- EFY-MANAGED:[\s\S]*?<!-- EFY-MANAGED-END -->/;

export interface MemoryForCompose {
  category: string;
  title: string;
  content: string;
  weight: number;
}

/**
 * 把 enabled + 排序好的共享 memory 渲染为 EFY-MANAGED 段(纯函数,易测)。
 * 输出形如:
 *   <!-- EFY-MANAGED: workspace=<id> · ... -->
 *   <!-- generated at <ISO> -->
 *
 *   ## <category> · <title>
 *
 *   <content>
 *   ...
 *   <!-- EFY-MANAGED-END -->
 */
export function composeManagedSection(
  memories: readonly MemoryForCompose[],
  workspaceId: string,
  generatedAt: Date = new Date(),
): string {
  const headerLine = `${EFY_MANAGED_START_TAG} workspace=${workspaceId} · do not edit manually below this line · use /workspace/${workspaceId}/memories -->`;
  const stampLine = `<!-- generated at ${generatedAt.toISOString()} -->`;
  const lines: string[] = [headerLine, stampLine, ''];
  if (memories.length === 0) {
    lines.push('_(no shared memory yet)_');
  } else {
    for (const m of memories) {
      lines.push(`## ${m.category} · ${m.title}`);
      lines.push('');
      lines.push(m.content.trimEnd());
      lines.push('');
    }
  }
  lines.push(EFY_MANAGED_END_TAG);
  return lines.join('\n');
}

/**
 * v0.2.1 M17 PR4 · Resource-as-File 段(EFY-MANAGED:resources)。
 *
 * 仅在 workspace 内 `.efy/` 目录存在时由 AgentsMdSynthesizer 注入(空 workspace 0 token 成本)。
 * 内容遵循 docs/v0.2/25-resource-as-file.md §7.2 模板。
 */
export const EFY_MANAGED_RESOURCES_START_TAG = '<!-- EFY-MANAGED:resources';
export const EFY_MANAGED_RESOURCES_END_TAG = '<!-- EFY-MANAGED:resources-END -->';
export const EFY_MANAGED_RESOURCES_BLOCK_RE =
  /<!-- EFY-MANAGED:resources[\s\S]*?<!-- EFY-MANAGED:resources-END -->/;

export function composeResourcesSection(): string {
  return `${EFY_MANAGED_RESOURCES_START_TAG} · do not edit manually below this line -->
## EFY 资源系统(workspace 内本地化)

本 workspace 启用了 EFY Agent OS 资源管理。tasks / calendar / memories 以
markdown 文件形式存在 \`.efy/\` 目录,你可以用 read / write / edit / ls / find 自由 CRUD。

### 目录约定
- \`.efy/tasks/<slug>.md\` — 定时任务(\`kind: cron | once | calendar\`)
- \`.efy/calendar/<YYYY-MM-DD>-<slug>.md\` — 日历事件(\`type: event\`)
- \`.efy/memories/<scope>/<slug>.md\` — 长期记忆(\`scope: user | workspace | tenant\`)
- \`.efy/.trash/\` — 删除文件的回收站(TTL 7 天)
- \`.efy/.errors.md\` — 同步错误(EFY 自动维护)

### frontmatter 模板

#### tasks
\`\`\`yaml
---
type: task
id:                                # 留空 · EFY 自动填
kind: cron                         # cron | once | calendar
cron: "0 9 * * *"                  # kind=cron 必填 · 5 字段
at: 2026-05-22T18:00:00+08:00      # kind=once / calendar 必填
enabled: true
timezone: Asia/Shanghai
thinkingLevel: medium
conversationMode: new
---
Prompt body
\`\`\`

#### calendar
\`\`\`yaml
---
type: event
id:
at: 2026-05-22T18:00:00+08:00
duration: 60                       # 分钟 · 可选
location: ""                       # 可选
---
事件备注
\`\`\`

#### memory
\`\`\`yaml
---
type: memory
id:
scope: user                        # user | workspace | tenant
category: preference               # general | task | preference | context | decision
weight: 50
---
记忆内容
\`\`\`

### 常用动作

| 你要做的 | 怎么做 |
|---|---|
| 列今天的任务 | \`ls .efy/tasks/\` + \`read\` 看 frontmatter \`at:\` 字段 |
| 列下个月的日历 | \`ls .efy/calendar/2026-06-*.md\` |
| 新建每日 cron 任务 | \`write .efy/tasks/<slug>.md\`(frontmatter \`kind: cron\`)|
| 改时间 | \`edit\` md 文件 frontmatter \`at:\` 或 \`cron:\` 字段 |
| 取消任务 | 删除文件(进 .trash · 7 天内可恢复) |
| 搜索特定主题的 memory | \`grep -r '关键词' .efy/memories/\` |

### 重要规则

1. \`id:\` 字段由 EFY 自动维护 · **不要手动改**(改 id 会断 BullMQ 关联)
2. cron 必须是标准 5 字段(\`0 9 * * *\`)· 不会写就问用户
3. \`at:\` 必须含时区(\`+08:00\` 等)· 不要默认 UTC
4. 写完文件 EFY 1-2 秒内自动同步 DB · 出错会写到 \`.efy/.errors.md\` · 留意此文件
5. 不要直接修改 \`.efy/.errors.md\` / \`.efy/.meta.json\` / \`.efy/.trash/\` — EFY 内部维护
${EFY_MANAGED_RESOURCES_END_TAG}`;
}
