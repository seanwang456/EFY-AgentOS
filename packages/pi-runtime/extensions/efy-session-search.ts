/**
 * EFY Session Search Extension for Pi 0.73+
 * docs/v0.2/20-memory.md §4
 *
 * 暴露 session_search 工具给主 agent · LLM 主动调用查询历史对话语义。
 * 红线 27 · 任何 fetch 失败 try/catch + console.warn,绝不抛 → 不阻塞 Pi 主流程。
 * 红线 35 · session_search 权限仅本租户当前用户在当前 workspace + 自己 personal conv
 *         (后端 /api/extensions/session-search 走 ExtensionTokenGuard 校验)。
 *
 * 环境变量(EFY 后端注入):
 *  - EFY_API_URL          · EFY API 根 URL(默认 http://localhost:3001)
 *  - EFY_EXTENSION_TOKEN  · HMAC-SHA256 token,30min · 自动 401 续期 1 次
 *  - EFY_CONVERSATION_ID
 */

/**
 * v0.2 真因修复 · Pi 0.73 `registerTool` 要求 parameters 是 TypeBox TSchema(带 Kind symbol),
 * plain object 不通过校验 · 工具静默 fail。改用 typebox 的 Type.Object() 构造。
 */
import { Type } from 'typebox';

const API_URL = process.env.EFY_API_URL ?? 'http://localhost:3001';
let token = process.env.EFY_EXTENSION_TOKEN ?? '';

interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

async function fetchWithRefresh(
  pathname: string,
  init: FetchInit = {},
  retried = false,
): Promise<Response> {
  const headers: Record<string, string> = {
    ...(init.headers ?? {}),
    'x-efy-extension-token': token,
  };
  const res = await fetch(`${API_URL}${pathname}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body,
  });
  if (res.status === 401 && !retried && token) {
    try {
      const r = await fetch(`${API_URL}/api/extensions/refresh-token`, {
        method: 'POST',
        headers: {
          'x-efy-extension-token': token,
          'content-type': 'application/json',
        },
        body: '{}',
      });
      if (r.ok) {
        const data = (await r.json()) as { token: string };
        if (data.token) {
          token = data.token;
          return fetchWithRefresh(pathname, init, true);
        }
      }
    } catch {
      // swallow · 红线 27
    }
  }
  return res;
}

interface ToolExecuteResult {
  content: Array<{ type: 'text'; text: string }>;
  details?: Record<string, unknown>;
  isError?: boolean;
}

interface ToolDefinitionShim {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: string[];
  parameters: unknown;
  execute(
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: unknown,
  ): Promise<ToolExecuteResult>;
}

interface ExtensionAPI {
  on(eventName: string, handler: (event: unknown, ctx?: unknown) => Promise<void> | void): void;
  registerTool(def: ToolDefinitionShim): void;
}

interface SessionSearchArgs {
  query: string;
  days_back?: number;
  max_sessions?: number;
}

interface SessionSearchResultItem {
  conversationId: string;
  title: string | null;
  startedAt: string;
  ownerUserId: string;
  workspaceId: string | null;
  summary: string | null;
  matchMessageIds: string[];
  matchSnippets: string[];
}

interface SessionSearchResponse {
  results: SessionSearchResultItem[];
  query: string;
  daysBack: number;
}

// Pi 0.73 用 typebox v1 校验工具参数 schema,必须用 Type.Object(...) 构造(Kind symbol)。
// 先前 plain JSON Schema 静默 reject · 工具未注册 · LLM 看不到。
const SESSION_SEARCH_PARAMS = Type.Object({
  query: Type.String({
    description: '搜索关键词(支持中英文,最长 200 字)',
    minLength: 1,
    maxLength: 200,
  }),
  days_back: Type.Optional(
    Type.Integer({
      description: '搜索过去多少天的对话(默认 90)',
      minimum: 1,
      maximum: 365,
    }),
  ),
  max_sessions: Type.Optional(
    Type.Integer({
      description: '返回 top N 个 session(默认 3 · 最多 5)',
      minimum: 1,
      maximum: 5,
    }),
  ),
});

function formatResults(data: SessionSearchResponse): string {
  if (data.results.length === 0) {
    return `未找到与 "${data.query}" 相关的历史会话(搜索范围 ${data.daysBack} 天内)。`;
  }
  const blocks = data.results.map((s, i) => {
    const title = s.title ?? '(未命名会话)';
    const lines: string[] = [
      `## ${i + 1}. ${title}`,
      `- conversationId: ${s.conversationId}`,
      `- 创建时间: ${s.startedAt}`,
    ];
    if (s.summary) lines.push(`- 摘要: ${s.summary}`);
    if (s.matchSnippets.length > 0) {
      lines.push('- 命中片段:');
      for (const snippet of s.matchSnippets.slice(0, 3)) {
        lines.push(`  - ${snippet.replace(/\s+/g, ' ').slice(0, 200)}`);
      }
    }
    return lines.join('\n');
  });
  return blocks.join('\n\n');
}

export default function efySessionSearchExtension(pi: ExtensionAPI): void {
  console.warn(
    `[efy-session-search] loading · registerTool typeof=${typeof pi.registerTool}`,
  );
  // Pi 0.73 registerTool 接受 typebox · 我们传 JSON Schema 可能被严格校验拒。
  // 包 try/catch 防止 extension 加载失败 → Pi 进程 hang(红线 27 延伸)。
  if (typeof pi.registerTool !== 'function') {
    console.warn('[efy-session-search] pi.registerTool unavailable; tool not registered');
    return;
  }
  try {
    console.warn('[efy-session-search] registering tool: session_search');
    pi.registerTool({
    name: 'session_search',
    label: 'Session Search',
    description:
      '关键词全文搜索历史 conversation 的 message 正文(PostgreSQL FTS + trigram 模糊匹配)。query 必须是用户曾真实说过的实体词或主题名(电脑配置 / Anthropic / 部署 / 客户名等)· 不是元词。当用户提到"之前/上次/记得吗/那次/聊过/提过/说过"+具体主题时主动调用。返回 top N 个相关 session 的摘要 + 命中片段。',
    promptSnippet:
      '使用 session_search 关键词搜索历史 conversation。query 必须是用户聊过的实体/主题名词,不要传"对话记录""聊天记录""今天聊过什么"等元词(它们不会出现在历史 message 正文里)。',
    promptGuidelines: [
      '工具机制:PostgreSQL `plainto_tsquery` + `pg_trgm` 相似度匹配 message 正文。**query 必须能出现在历史对话的字面文本里**,否则零命中。',
      '✓ 正确用法:用户问"咱们之前聊过电脑配置吗" → query="电脑配置";问"上次那个客户" → query=客户名或行业词。',
      '✗ 错误用法:query="今天对话记录" / "聊天历史" / "最近聊过什么" — 这些元词不在用户对话字面里,必然 0 命中。',
      '若用户问的是「列出近期所有对话」(无具体主题),**不要调本工具** · 直接回答"我无法列出所有对话,但你告诉我具体话题/主题词,我可以帮你查"。',
      '历史对话 ≠ workspace 文件。不要先 find / grep / ls · 直接调本工具。Pi 工作目录里不会有历史会话的文件落地。',
      '若返回 results 为空,直接告诉用户"未找到关于 X 的历史对话",不要 fallback 到 find / ls。',
    ],
    parameters: SESSION_SEARCH_PARAMS,
    async execute(_toolCallId, params): Promise<ToolExecuteResult> {
      const args = params as SessionSearchArgs;
      if (!args.query || args.query.trim().length === 0) {
        return {
          content: [{ type: 'text', text: '搜索失败:query 不能为空。' }],
          isError: true,
        };
      }
      try {
        const res = await fetchWithRefresh('/api/extensions/session-search', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            query: args.query.trim(),
            daysBack: args.days_back ?? 90,
            maxSessions: Math.min(args.max_sessions ?? 3, 5),
          }),
        });
        if (!res.ok) {
          console.warn(`[efy-session-search] backend ${res.status}`);
          return {
            content: [{ type: 'text', text: `搜索暂时不可用(后端 ${res.status})。` }],
            isError: true,
          };
        }
        const data = (await res.json()) as SessionSearchResponse;
        return {
          content: [{ type: 'text', text: formatResults(data) }],
          details: {
            resultCount: data.results.length,
            conversationIds: data.results.map((r) => r.conversationId),
          },
        };
      } catch (err) {
        console.warn(`[efy-session-search] ${(err as Error).message}`);
        return {
          content: [{ type: 'text', text: '搜索暂时不可用(网络异常)。' }],
          isError: true,
        };
      }
    },
    });
  } catch (err) {
    // Pi typebox 严格校验或其它注册失败 · 静默不挂 Pi 主流程(红线 27)
    console.warn(`[efy-session-search] registerTool failed: ${(err as Error).message}`);
  }
}
