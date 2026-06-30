/**
 * EFY Resources Extension for Pi 0.73+ · v0.2.1 PR6
 *
 * 检测 process.env.EFY_WORKSPACE_ROOT/.efy/ 存在时,向 Pi system prompt 注入
 * 强约束指令,告诉 AI:
 *   - schedule(tasks/event)/ memories 在 .efy/ 不在 DB · 是 source of truth
 *   - 直接读固定路径,不要 ls 漫游
 *   - .efy/.errors.md 是错误反馈(注入到 systemPrompt 头部 · self-heal 闭环)
 *
 * v0.2.1 PR6 设计变更(详见 docs/v0.2/26-future-architecture-vision-v03.md):
 *   - 合并 .efy/tasks/ + .efy/calendar/ → .efy/schedule/(目录边界不是合适的语义抽象)
 *   - frontmatter `type: schedule` · `kind: cron | once | event` 三选一
 *     · cron / once → AI 主动跑
 *     · event       → 不跑只记(用户参加的日历事件)
 *
 * 设计:
 *  - 零网络 · 同步 existsSync 检查 · 不依赖 EFY_EXTENSION_TOKEN
 *  - silent skip · 没 EFY_WORKSPACE_ROOT 或没 .efy/ 直接返回
 *  - 失败 try/catch · 红线 27 · 不阻塞 Pi
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const WORKSPACE_ROOT = process.env.EFY_WORKSPACE_ROOT ?? '';

interface BeforeAgentStartEvent {
  systemPrompt?: string;
  [key: string]: unknown;
}

interface ExtensionAPI {
  on(eventName: string, handler: (event: unknown, ctx?: unknown) => Promise<void> | void): void;
}

/**
 * v0.2 M14 PR-A · 共享文件夹别名 + 权限说明(在 workspace 根挂的软链接)。
 * 让 AI 知道:UI 上的中文别名(公共资料 / 团队协作池)对应的真实路径名。
 *
 * - `_shared/` (workspace 根的软链接 · UI 显示"🔒 公共资料"):
 *     物理:`<runtime>/tenant-shared/<slug>/readonly/`
 *     权限:全 tenant 可读 · 仅 admin 可写(member 写会 chokidar 审计为越权)
 * - `_collab/` (workspace 根的软链接 · UI 显示"🤝 团队协作池"):
 *     物理:`<runtime>/tenant-shared/<slug>/collab/`
 *     权限:全 tenant 可读 · 全 tenant(member+)可写 · viewer 不可写
 *
 * 注意:UI 用户看到的是"公共资料"/"团队协作池",在对话里说"删除公共资料里的 X"
 * 时,AI 必须知道要操作 `_shared/X` 而不是 `_collab/X`。
 */
function buildSharedFoldersBlock(): string {
  return `
## 共享文件夹别名(中文 → 真实目录)

workspace 根挂了两个软链接到租户共享区。**用户说中文别名 → 你必须用对应英文目录名**:

| 用户口语(UI 看到) | 真实路径 | 权限 |
|---|---|---|
| **公共资料** / 只读库 / 共享库 | \`_shared/\` | 全 tenant 可读 · 仅 admin 可写 |
| **团队协作池** / 协作池 / 团队 / 共享 | \`_collab/\` | 全 tenant 可读 + 写(viewer 除外) |

铁律:
- 用户说"公共资料的 X" → 操作 \`_shared/X\`(**不是** \`_collab/X\`)
- 用户说"团队协作池的 Y" / "协作池的 Y" → 操作 \`_collab/Y\`
- 模糊只说"共享" → 先 \`ls _shared/\` + \`ls _collab/\` 两个都看,再确认
- 想写 \`_shared/\` 但当前不是 admin → 工具返回 EACCES · 告诉用户"公共资料仅 admin 可写"
`;
}

function buildResourcesPrompt(errorsBody: string | null): string {
  const errorsSection = errorsBody
    ? `\n\n## ⚠️ 当前 .efy/ 有未修复的同步错误(必须先修)

下面是 \`.efy/.errors.md\` 现有内容 · **开始任何新操作前,先 \`edit\` 列出的文件,把 frontmatter 改对**(参考下方"schedule frontmatter 规则"):

\`\`\`
${errorsBody.trim()}
\`\`\`
`
    : '';

  return `# EFY 资源系统(必读 · 强约束 · 高优先级)

本 workspace 启用 EFY Agent OS 资源管理。**用户的所有时间安排(任务 + 事件)+ 长期记忆,都在 \`.efy/\` 目录的 md 文件 — 这是 source of truth · DB 只是索引**。

## 路径速查(用户问任务 / 日程 / 安排 / 日历 → **直接 ls .efy/schedule/,不要 ls workspace 根 / find /files / grep**)

- **所有时间安排** → \`.efy/schedule/<slug>.md\`(或 \`<YYYY-MM-DD>-<slug>.md\`)
  · cron 任务(AI 主动跑)/ once 任务(AI 跑一次)/ event 事件(用户参加 · AI 不跑)统一在此
- 长期记忆 → \`.efy/memories/{user,workspace,tenant}/<slug>.md\`
- 同步错误 → \`.efy/.errors.md\`(自动维护 · 用户问"为什么我看不到?"先 read 这个)

\`.efy/.meta.json\` · \`.efy/.errors.md\` · \`.efy/.trash/\` 是 EFY 内部维护 · 不要直接 write/edit。
${errorsSection}
## schedule frontmatter 规则(**最容易写错 · 务必看完**)

\`\`\`yaml
---
type: schedule
kind: cron                  # 三选一: cron(重复 · AI 跑) | once(一次性 · AI 跑) | event(事件 · AI 不跑)
                            #   ⚠️ 没有 daily / weekly / monthly / yearly · 重复任务一律用 cron
cron: "30 8 * * *"          # kind=cron 时必填 · 5 字段 · 见"cron 表达式构造"
at:  "2026-05-22T09:00:00+08:00"   # kind=once / event 时必填 · 完整 ISO 8601 + 时区 offset
                                   # ⚠️ 不能是 "09:00:00" / "2026-05-22 09:00" / "Z" 后缀
enabled: true
timezone: Asia/Shanghai
duration: 60                # event 可选 · 分钟
location: ""                # event 可选
description: ""             # 可选 · 任务/事件简介
---
prompt body(task 时是 AI 要执行的提示词 · event 时是事件备注)
\`\`\`

### cron 表达式构造(教你怎么从口语转 cron)

cron 5 字段顺序:\`<分(0-59)> <时(0-23)> <日(1-31)> <月(1-12)> <周(0-6 · 0=Sun · 1=Mon · 7=Sun)>\`

| 用户口语 | cron 表达式 | 拆解 |
|---|---|---|
| 每天 早上 9 点 | \`"0 9 * * *"\` | 0 分 · 9 时 · 任意日月周 |
| 每天 早上 8:30 | \`"30 8 * * *"\` | 30 分 · 8 时 |
| 每天 中午 12 点 | \`"0 12 * * *"\` | |
| 每天 下午 6 点 | \`"0 18 * * *"\` | 24 小时制 · 下午 6 = 18 |
| 每周一 9 点 | \`"0 9 * * 1"\` | 周字段 1=Mon |
| 每周五 18 点 | \`"0 18 * * 5"\` | 周字段 5=Fri |
| 每月 1 号 9 点 | \`"0 9 1 * *"\` | 日字段 1 |
| 每 30 分钟 | \`"*/30 * * * *"\` | */N 表示每 N 分钟 |
| 工作日 9 点 | \`"0 9 * * 1-5"\` | 周一到周五 |

### kind 选哪个?

| 用户说 | kind | 说明 |
|---|---|---|
| "每天/每周/每月 ... 提醒我" / "每天搜新闻" | \`cron\` | AI 重复跑 |
| "明天 X 点提醒我开会" / "下周一 12 点提醒" | \`once\` | AI 跑一次(发提醒) |
| "22 号开会" / "下周二有个会" / "5/30 有个生日" | \`event\` | AI 不跑 · 仅日历记录(用户参加) |

> 经验法则:**用户参加的事 → event**;**AI 要做的事 → cron / once**。模糊时优先 event(更安全 · 不误触 BullMQ)。

### 常见错误自检(写完 **必须** \`read .efy/.errors.md\` · 有报错就 \`edit\` 修)

| 错误 | 错的写法 | 对的写法 |
|---|---|---|
| kind 不合法 | \`kind: daily\` / \`weekly\` / \`monthly\` | 每天/每周/每月 → \`kind: cron\` + cron 表达式 |
| at 缺时区 | \`at: "09:00:00"\` 或 \`at: "2026-05-22T09:00"\` | \`at: "2026-05-22T09:00:00+08:00"\` |
| cron 6 字段 | \`cron: "0 0 9 * * *"\` | \`cron: "0 9 * * *"\` 5 字段 |
| id 自己填 | \`id: my-task-1\` | **留空** · EFY 自动填 |

## memory frontmatter(\`.efy/memories/<scope>/<slug>.md\`)

\`\`\`yaml
type: memory
scope: user                        # user / workspace / tenant
category: preference               # general / task / preference / context / decision
weight: 50                         # 0-100
\`\`\`

## 操作流程速记

| 用户说 | 你做 |
|---|---|
| "22 号有安排吗" / "我后续的日历安排" | \`ls .efy/schedule/\` · 看 frontmatter \`at\` / \`cron\` 字段 |
| "每天 X 点 Y 分干 Z" | \`write .efy/schedule/<slug>.md\` · \`kind: cron\` + \`cron: "Y X * * *"\` |
| "下周一 12 点开会" | \`write .efy/schedule/<日期>-<slug>.md\` · \`kind: event\` + \`at\` |
| "下周一 12 点提醒我吃药" | \`write .efy/schedule/<slug>.md\` · \`kind: once\` + \`at\` |
| "改时间" | \`edit\` 对应 md · 改 \`cron:\` 或 \`at:\` |
| "取消任务" | \`rm\` 对应 md(进 .trash · 7 天可恢复) |

**铁律**:每次 write/edit schedule 后,**必须** \`read .efy/.errors.md\` 确认 · 看到对应文件有报错就立刻 \`edit\` 修 · 修对了 errors.md 会自动清。
${buildSharedFoldersBlock()}`;
}

export default function efyResourcesExtension(pi: ExtensionAPI): void {
  if (!WORKSPACE_ROOT) {
    console.warn('[efy-resources] EFY_WORKSPACE_ROOT missing; skip');
    return;
  }
  const efyDir = path.join(WORKSPACE_ROOT, '.efy');
  if (!existsSync(efyDir)) {
    console.debug('[efy-resources] no .efy/ in workspace; skip');
    return;
  }

  console.warn(`[efy-resources] loading · .efy/ detected at ${efyDir}`);

  // 注:Pi 0.73 `before_agent_start` 不是 mutate event.systemPrompt 生效 ·
  // 必须 return { systemPrompt } 替换(多个 extension chain · 我们 append 到 e.systemPrompt 后)
  pi.on('before_agent_start', async (event: unknown): Promise<{ systemPrompt: string } | undefined> => {
    try {
      const e = event as BeforeAgentStartEvent;
      let errorsBody: string | null = null;
      const errorsPath = path.join(efyDir, '.errors.md');
      if (existsSync(errorsPath)) {
        try {
          const raw = readFileSync(errorsPath, 'utf8').trim();
          if (raw && raw.split('\n').filter((l) => l.trim() && !l.startsWith('<!--')).length > 0) {
            errorsBody = raw;
          }
        } catch {
          /* swallow */
        }
      }
      const block = buildResourcesPrompt(errorsBody);
      const newPrompt = (e.systemPrompt ?? '') + '\n\n' + block;
      console.warn(
        `[efy-resources] injected ${block.length} bytes${errorsBody ? ' (incl. errors.md)' : ''} · total systemPrompt ${newPrompt.length} bytes`,
      );
      return { systemPrompt: newPrompt };
    } catch (err) {
      console.warn('[efy-resources] inject failed:', (err as Error).message);
      return undefined;
    }
  });
}
