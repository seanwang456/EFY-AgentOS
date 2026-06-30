/**
 * M10.5 · 系统级 web-search skill 自动安装器
 *
 * - 物理 SKILL.md 写入 `~/.pi/agent/skills/<tenant-slug>__web-search/SKILL.md`
 * - Skill DB row upsert(scope='system' · source='efy' · name='web-search')
 * - 系统级 skill 默认所有 user enabled(SkillsResolverService 默认行为)
 *
 * 红线 19/20/21 满足:
 *   19 · path 算法走 `~/.pi/agent/skills/<slug>__<name>/`(reserved system)
 *   20 · 物理前缀 `<tenant-slug>__` 跨租户隔离
 *   21 · allowed-tools 含 bash;实际 spawn 时 EFY 二次 intersect runtime allowlist + per-conv override
 *
 * 调用时机:
 *   - init-tenant 时 · 给新 tenant 自动装
 *   - admin 通过 POST /api/admin/integrations/web-search/install 手动重置(已存在 tenant 用)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient } from '@efy/db';
import { composeSkillMd, systemSkillDir } from '../skills/skill-paths';

const SKILL_NAME = 'web-search';
const SKILL_DESCRIPTION =
  '联网搜索 · 当用户问最新信息 / 新闻 / 实时数据 / 网页内容时,用 Tavily REST API 调互联网。需启用 bash 工具。';

/**
 * SKILL.md 内容由 EFY 维护(本期 admin 只读)。
 * 改这段 → 触发 admin 端的"重置 SKILL.md 为默认"按钮可同步到磁盘。
 */
function buildSkillMdBody(): string {
  return `# Web Search · 联网搜索(EFY 系统级 skill)

## 何时使用本 skill

当用户的问题需要 **互联网最新信息 / 实时数据 / 新闻 / 网页内容** 时,用本 skill 走 Tavily Search API 查互联网。典型触发词:

- "最近 / 最新 / 今天 / 现在"
- "新闻 / 公告 / 价格 / 行情"
- "搜一下 / 查一下 / 帮我找"
- 具体网站 URL / 文档引用

## 何时**不**使用本 skill

- 用户问的是 **本地 workspace 文件** → 用 read / grep / find
- 用户问的是 **代码逻辑 / 算法 / 数学** → 直接思考回答
- 用户问 **静态百科知识**(如"什么是 TCP")→ 直接回答,无需搜索
- 不确定要不要搜时 → 先问用户:"需要联网查最新信息吗?"

## 调用方式 · 必读

通过 \`bash\` + \`curl\` 调 Tavily Search API。**API key 通过 env 注入,绝对不要写明文**:

\`\`\`bash
curl -sS -X POST https://api.tavily.com/search \\
  -H "Authorization: Bearer $EFY_TAVILY_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "query": "你的搜索词",
    "search_depth": "basic",
    "max_results": 5,
    "include_answer": true
  }'
\`\`\`

参数说明:

| 参数 | 类型 | 说明 |
|---|---|---|
| query | string · 必填 | 搜索词;中英文都支持;建议 < 400 字 |
| search_depth | string | "basic"(默认,1 credit/次)或 "advanced"(2 credits,深度抓取) |
| max_results | int | 3-10 推荐;上限 20 |
| include_answer | bool | true = Tavily 返回 LLM-summary;默认 false |
| topic | string | "general"(默认)/ "news" / "finance" |
| time_range | string | "day" / "week" / "month" / "year" · 限定时间窗口 |

## 输出处理

Tavily 返回 \`{ query, answer, results: [...], usage }\`。每个 result:\`{ title, url, content, score }\`。

回答用户时:

1. **综合** \`answer\`(LLM 摘要)和 \`results[].content\` 提炼关键事实
2. **必须**列出引用来源(\`results[].url\`)— 让用户能验证
3. **不要复述**全文 · 提炼要点
4. 引用格式示例:
   - "据 [来源标题](url),..."
   - 或最后附"参考资料:1. url1  2. url2"

## bash 安全规范(本 skill 强制)

EFY 启用 bash 工具的**唯一目的**是支持本 skill 的网络调用。在本 skill 上下文里**严禁**:

1. **只 curl Tavily endpoint**(\`https://api.tavily.com/*\`)— 不要 curl 其他任意 URL
2. **禁止系统破坏**:\`rm\`、\`mv\` 覆盖 \`/etc/\`、\`chmod 777\`、\`sudo\`、\`>\` 重定向到 \`/etc/\` 或 \`/usr/\`
3. **禁止泄漏 env**:\`echo $EFY_*\`、\`env\`、\`printenv\`、\`set | grep EFY\` 都禁止 — 任何 EFY_*_API_KEY 永远不写入对话/文件
4. **禁止下载执行**:\`curl ... | sh\`、\`wget && ./run\`、远程 eval
5. **禁止长任务**:每次 bash 应在 30 秒内完成 · 不要 sleep / while loop
6. **不写盘**:Tavily 结果直接回答即可 · 无需保存到 workspace(用户明确要求保存时除外)

## 错误处理

| HTTP 状态 | 含义 | 应对 |
|---|---|---|
| 401 | API key 无效 | 告知用户 "Tavily API key 未配置或失效,请联系 admin 在 /admin/settings?tab=integrations 检查" |
| 429 | 配额耗尽 | 告知用户 "Tavily 配额耗尽(免费档 1000 次/月),admin 需升级套餐或换 key" |
| 网络错误 / timeout | 网络故障 | 告知网络问题,提议稍后重试或换关键词 |

env \`$EFY_TAVILY_API_KEY\` 不存在或为空时 → 不要执行 curl · 直接告知用户 "本系统未配置 Tavily key"。
`;
}

export interface InstallResult {
  /** Skill DB row id */
  skillId: string;
  /** 物理 SKILL.md 绝对路径 */
  skillMdPath: string;
  /** 是否新创建(false = 已存在,本次只覆盖 SKILL.md 内容 + 更新 DB row) */
  created: boolean;
}

/**
 * 给指定 tenant 安装/重置系统级 web-search skill。
 * 幂等:已存在 row 则 update(刷 SKILL.md body + allowedTools);不存在则 create。
 */
export async function installSystemWebSearchSkill(
  prisma: PrismaClient,
  tenantId: string,
): Promise<InstallResult> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { id: true, slug: true },
  });
  if (!tenant) throw new Error(`tenant ${tenantId} not found`);

  const dir = systemSkillDir(tenant.slug, SKILL_NAME);
  const skillMdPath = path.join(dir, 'SKILL.md');

  const allowedTools = ['read', 'grep', 'find', 'ls', 'bash'];
  const frontmatter = {
    name: SKILL_NAME,
    description: SKILL_DESCRIPTION,
    'allowed-tools': allowedTools,
  };
  const body = buildSkillMdBody();
  const md = composeSkillMd(frontmatter, body);

  await mkdir(dir, { recursive: true });
  await writeFile(skillMdPath, md, 'utf8');

  const existing = await prisma.skill.findFirst({
    where: { tenantId, scope: 'system', name: SKILL_NAME },
  });

  let skillId: string;
  let created: boolean;
  if (existing) {
    const updated = await prisma.skill.update({
      where: { id: existing.id },
      data: {
        description: SKILL_DESCRIPTION,
        allowedTools,
        path: dir,
        source: 'efy',
        raw: frontmatter as object,
        deletedAt: null,
        trashPath: null,
      },
    });
    skillId = updated.id;
    created = false;
  } else {
    const inserted = await prisma.skill.create({
      data: {
        tenantId,
        scope: 'system',
        workspaceId: null,
        name: SKILL_NAME,
        description: SKILL_DESCRIPTION,
        allowedTools,
        disableModelInvocation: false,
        path: dir,
        source: 'efy',
        raw: frontmatter as object,
      },
    });
    skillId = inserted.id;
    created = true;
  }

  return { skillId, skillMdPath, created };
}

export const WEB_SEARCH_SKILL_NAME = SKILL_NAME;
