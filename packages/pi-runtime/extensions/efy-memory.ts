/**
 * EFY Memory Extension for Pi 0.73+
 * docs/14-memory.md §4.2
 *
 * Pi 用 `--extension <abs-path>` 加载本文件(EFY 后端在 spawn 时注入)。
 * 红线 27 · 任何 fetch 失败 try/catch + console.warn,绝不抛 → 不阻塞 Pi 主流程。
 *
 * Pi 0.73 extension 接口:
 *   export default function (pi: ExtensionAPI) {
 *     pi.on("before_agent_start", async (event, ctx) => { ... });
 *     pi.on("agent_end", async (event, ctx) => { ... });
 *   }
 *
 * 环境变量(EFY 后端注入):
 *  - EFY_API_URL          · EFY API 根 URL(默认 http://localhost:3001)
 *  - EFY_EXTENSION_TOKEN  · HMAC-SHA256 token,30min · 自动 401 续期 1 次
 *  - EFY_USER_ID
 *  - EFY_WORKSPACE_ID
 *  - EFY_CONVERSATION_ID
 */

/**
 * v0.2.1 M17 PR3 · 删 get_event_context + create_calendar_event 两个 RPC tool。
 *
 * Resource-as-File 架构:tasks / calendar / memories 改走 `.efy/` 文件 + 通用 fs
 * 工具(read/write/edit/ls/find)操作。本 extension 只剩:
 * - before_agent_start:注入个人偏好 markdown
 * - agent_end:LLM 摸要 auto memory
 */

const API_URL = process.env.EFY_API_URL ?? 'http://localhost:3001';
let token = process.env.EFY_EXTENSION_TOKEN ?? '';
const userId = process.env.EFY_USER_ID ?? '';
const workspaceId = process.env.EFY_WORKSPACE_ID ?? '';
const conversationId = process.env.EFY_CONVERSATION_ID ?? '';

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

interface ExtensionAPI {
  on(eventName: string, handler: (event: unknown, ctx?: unknown) => Promise<void> | void): void;
}

interface BeforeAgentStartEvent {
  systemPrompt?: string;
  [key: string]: unknown;
}

export default function efyMemoryExtension(pi: ExtensionAPI): void {
  console.warn(`[efy-memory] loading · on typeof=${typeof pi.on}`);
  /**
   * 启动前注入个人偏好。
   *
   * 注:Pi 0.73 `before_agent_start` API 是 **return {systemPrompt}** 替换 · 不是 mutate event。
   * mutate event.systemPrompt 无效(实测 input token 不增长)· return 才生效。
   */
  pi.on('before_agent_start', async (event: unknown): Promise<{ systemPrompt: string } | undefined> => {
    const e = event as BeforeAgentStartEvent;
    if (!token || !userId || !workspaceId) {
      console.warn(
        '[efy-memory] missing env (EFY_EXTENSION_TOKEN/USER_ID/WORKSPACE_ID); skip personal preferences',
      );
      return undefined;
    }
    try {
      const url = `/api/memories/personal-systemprompt?userId=${encodeURIComponent(userId)}&workspaceId=${encodeURIComponent(workspaceId)}`;
      const res = await fetchWithRefresh(url);
      if (!res.ok) {
        console.warn(`[efy-memory] personal-systemprompt ${res.status}`);
        return undefined;
      }
      const data = (await res.json()) as { content: string };
      const body = (data?.content ?? '').trim();
      if (!body) return undefined;
      const newPrompt = (e.systemPrompt ?? '') + '\n\n# Personal Preferences\n' + body;
      console.warn(`[efy-memory] injected ${body.length} bytes of personal preferences · total ${newPrompt.length} bytes`);
      return { systemPrompt: newPrompt };
    } catch (err) {
      console.warn('[efy-memory] personal-systemprompt failed:', (err as Error).message);
      return undefined;
    }
  });

  // v0.2.1 M17 PR3 · 删除 get_event_context + create_calendar_event tool ·
  // 全部由 fs 工具(read/write/edit/ls/find) + .efy/ 文件实现。详见 docs/v0.2/25-resource-as-file.md。
  // [v0.2.1 M17 PR3 · 删 RPC tool 完成]

  /**
   * agent 结束 · M9 PR4 启用真实 LLM 摸要。
   *
   * 1. 拉 tenant LLM 配置(/api/extensions/llm-config);未配 → 静默跳过
   * 2. 取 event.messages(若 Pi 不传则跳过);message 数 < AUTO_ARCHIVE_MIN_MESSAGES 跳过(成本控制)
   * 3. 用 OpenAI-compatible chat completion 摸要 → JSON array of memory items
   * 4. POST /api/memories/auto 写入(M8 端点已就绪)
   *
   * 全程 try/catch + console.warn(红线 27 延伸:LLM 失败不阻塞 Pi 主流程)
   */
  pi.on('agent_end', async (event: unknown) => {
    try {
      const e = event as { messages?: Array<{ role: string; content: string }> };
      const messages = Array.isArray(e?.messages) ? e.messages : [];
      const AUTO_ARCHIVE_MIN = 4;
      if (messages.length < AUTO_ARCHIVE_MIN) {
        console.debug(
          `[efy-memory] agent_end · conversation too short (${messages.length} < ${AUTO_ARCHIVE_MIN}), skip auto-archive`,
        );
        return;
      }
      if (!token) {
        console.debug('[efy-memory] agent_end · no extension token, skip');
        return;
      }

      const cfgRes = await fetchWithRefresh('/api/extensions/llm-config');
      if (!cfgRes.ok) {
        console.warn(`[efy-memory] llm-config fetch ${cfgRes.status}`);
        return;
      }
      const cfg = (await cfgRes.json()) as
        | { configured: false }
        | { llmProvider: string; baseUrl: string; apiKey: string; model: string };
      if ('configured' in cfg && cfg.configured === false) {
        console.debug('[efy-memory] llm not configured by tenant admin, skip auto-archive');
        return;
      }
      if (!('baseUrl' in cfg) || !cfg.baseUrl || !cfg.apiKey || !cfg.model) {
        console.warn('[efy-memory] llm-config incomplete, skip');
        return;
      }

      const baseUrl = cfg.baseUrl.replace(/\/+$/, '');
      const llmUrl = `${baseUrl}/chat/completions`;
      const systemMsg =
        'You distill the user/assistant conversation into 0-3 long-term memory items. ' +
        'Return STRICT JSON array (no markdown fence, no preamble), each item: ' +
        '{"category":"general|task|preference|context|decision","title":"<=200 chars","content":"<=2000 chars","weight":30-70}. ' +
        'Skip if nothing memorable; return empty array [] in that case.';
      const userMsg = messages
        .map((m) => `[${m.role}]\n${m.content}`)
        .join('\n\n')
        .slice(0, 12_000); // 简单截断,大对话不全送

      const llmRes = await fetch(llmUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${cfg.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: cfg.model,
          messages: [
            { role: 'system', content: systemMsg },
            { role: 'user', content: userMsg },
          ],
          temperature: 0.2,
        }),
      });
      if (!llmRes.ok) {
        console.warn(`[efy-memory] LLM ${llmRes.status} ${await llmRes.text().catch(() => '')}`);
        return;
      }
      const llmData = (await llmRes.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const reply = llmData?.choices?.[0]?.message?.content?.trim() ?? '';
      if (!reply) {
        console.debug('[efy-memory] LLM empty reply');
        return;
      }
      let items: Array<{ category?: string; title?: string; content?: string; weight?: number }>;
      try {
        // 去掉可能的 ```json ... ``` 包裹
        const cleaned = reply.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
        items = JSON.parse(cleaned);
      } catch (err) {
        console.warn('[efy-memory] LLM reply not JSON:', (err as Error).message);
        return;
      }
      if (!Array.isArray(items) || items.length === 0) {
        console.debug('[efy-memory] LLM returned empty items array');
        return;
      }
      const cleanItems = items
        .filter((it) => it && typeof it.title === 'string' && typeof it.content === 'string')
        .slice(0, 3); // 至多 3 条
      if (cleanItems.length === 0) return;

      const archive = await fetchWithRefresh('/api/memories/auto', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items: cleanItems }),
      });
      if (!archive.ok) {
        console.warn(`[efy-memory] auto archive ${archive.status} ${await archive.text().catch(() => '')}`);
        return;
      }
      console.debug(`[efy-memory] auto-archived ${cleanItems.length} item(s) for conv=${conversationId}`);
    } catch (err) {
      console.warn('[efy-memory] agent_end failed:', (err as Error).message);
    }
  });
}
