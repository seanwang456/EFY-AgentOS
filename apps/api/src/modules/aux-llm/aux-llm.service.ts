import { Injectable, Logger } from '@nestjs/common';
import { TenantLlmConfigService } from '../tenant-llm-config/tenant-llm-config.service';

export interface AuxLlmSummarizeMessage {
  content: string;
  createdAt: string;
}

export interface AuxLlmSummarizeOptions {
  timeoutMs?: number;
  charBudget?: number;
  systemPrompt?: string;
  temperature?: number;
}

const DEFAULT_TIMEOUT_MS = 4_000;
const DEFAULT_CHAR_BUDGET = 10_000;
const DEFAULT_SYSTEM_PROMPT =
  '你是一个摘要助手,基于用户搜索词,从历史对话原文中提炼相关要点。返回纯文本,≤120 字,不要 markdown。';

/**
 * 服务端 auxiliary LLM 调用包装。复用 TenantLlmConfig(M9 PR4)解密 apiKey,
 * 直接调 OpenAI-compatible /chat/completions。失败一律返 null(红线 27 graceful degrade)。
 *
 * 用途:session_search 摘要(M13 PR2)、temporal context(M13 PR4)、未来 backend
 * 端任何不阻塞主流程的轻量 LLM 调用。
 */
@Injectable()
export class AuxLlmService {
  private readonly logger = new Logger(AuxLlmService.name);

  constructor(private readonly llmConfig: TenantLlmConfigService) {}

  async summarizeMatches(
    tenantId: string,
    userQuery: string,
    sessionMessages: AuxLlmSummarizeMessage[],
    opts: AuxLlmSummarizeOptions = {},
  ): Promise<string | null> {
    try {
      const cfg = await this.llmConfig.getForExtension(tenantId);
      if (!cfg) return null;

      const charBudget = opts.charBudget ?? DEFAULT_CHAR_BUDGET;
      const messagesText = sessionMessages
        .map((m) => `[${m.createdAt}] ${m.content}`)
        .join('\n---\n')
        .slice(0, charBudget);

      const systemMsg = opts.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
      const userMsg = `用户搜索词:${userQuery}\n\n历史对话原文:\n${messagesText}`;

      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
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
          temperature: opts.temperature ?? 0.2,
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });

      if (!res.ok) {
        this.logger.warn(`aux LLM ${res.status} for tenant ${tenantId}`);
        return null;
      }

      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = json.choices?.[0]?.message?.content?.trim();
      return content && content.length > 0 ? content : null;
    } catch (err) {
      this.logger.warn(`aux LLM call failed: ${(err as Error).message}`);
      return null;
    }
  }
}
