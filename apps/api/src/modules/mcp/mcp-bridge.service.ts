/**
 * docs/v0.2/23-mcp-bridge.md §5.2 · v0.2.2 M15 PR2
 *
 * MCP client 连接池:
 *  - stdio + sse 双 transport
 *  - per (tenantId, slug) 单连接懒启动
 *  - tool schema 缓存(TTL 5 min)· `listTools` 命中缓存不走网络
 *  - 异常断开自动重连 · 最多 3 次 · 间隔 5s · 失败后 `bridgeStatus='failed'` · 下次调用按需再触发
 *  - OnApplicationShutdown 时统一 close 所有 client(避免 stdio 子进程泄漏)
 *
 * 红线:
 *  - 红线 48 · key=`${tenantId}:${slug}` · 跨租户隔离在 key 命名层
 *  - 红线 49 · 连接失败不抛到 service 调用方致命 error · listTools/callTool 返回 reject 让上层降级
 *
 * 不接 Prisma · 入参一律是 `McpServerConfigSnapshot`(已解密)· 由 `McpConfigService` 构造。
 */
import {
  Injectable,
  Logger,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import type {
  McpServerConfigSnapshot,
  McpToolSchema,
} from './types';

type BridgeStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'failed';

interface McpClientEntry {
  /** 已建好的 client · 仅 status=connected/reconnecting 时非 null */
  client: Client | null;
  status: BridgeStatus;
  tools: McpToolSchema[];
  /** epoch ms · 0 表示未缓存 · listTools 据此判 TTL */
  toolsExpiresAt: number;
  lastError: string | null;
  /** 上次 connect 失败累计次数 · 重连成功后清零 */
  reconnectAttempts: number;
  /** 用户主动 disconnect · onclose handler 不要再触发重连 */
  userClosed: boolean;
  /** in-flight connect promise · 防并发同时 connect 同一 server */
  connectPromise: Promise<void> | null;
}

const TOOL_CACHE_TTL_MS = 5 * 60 * 1000;
const RECONNECT_MAX_ATTEMPTS = 3;
const RECONNECT_INTERVAL_MS = 5000;
const CLIENT_NAME = 'efy-mcp-bridge';
const CLIENT_VERSION = '0.2.2';

/**
 * stdio MCP 子进程允许继承的 process.env key 白名单。
 * 红线 46/48:绝不暴露 DATABASE_URL / EFY_DATA_ENCRYPTION_KEY / EFY_EXTENSION_SECRET /
 * REDIS_URL / 云凭据 / cookie secret 等。其他 env(如 GITHUB_TOKEN)由 admin 通过 envVars 显式注入。
 */
const SAFE_INHERITED_ENV_KEYS: readonly string[] = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'USER',
  'LOGNAME',
];

@Injectable()
export class McpBridgeService implements OnApplicationShutdown {
  private readonly logger = new Logger(McpBridgeService.name);
  private readonly clients = new Map<string, McpClientEntry>();

  /** PR2 主入口 · admin UI 用 · 拉 server 暴露的 tool list · TTL 5min 内复用缓存 */
  async listTools(snap: McpServerConfigSnapshot): Promise<McpToolSchema[]> {
    const entry = await this.ensureConnected(snap);
    if (Date.now() < entry.toolsExpiresAt && entry.tools.length > 0) {
      return entry.tools;
    }
    return this.refreshToolsCache(entry);
  }

  /**
   * PR3 主入口 · efy-mcp-bridge.ts Pi extension 经 /api/mcp/call 调本方法。
   * 返回 MCP server 的原始 result.content;PR3 负责给主 agent reformat。
   */
  async callTool(
    snap: McpServerConfigSnapshot,
    toolName: string,
    args: Record<string, unknown> | undefined,
  ): Promise<{ content: unknown; isError?: boolean }> {
    const entry = await this.ensureConnected(snap);
    if (!entry.client) {
      throw new Error('mcp client not available');
    }
    const result = await entry.client.callTool({
      name: toolName,
      arguments: args,
    });
    return {
      content: result.content,
      isError: result.isError === true,
    };
  }

  /**
   * 同步快查 · 用于 McpConfigService.toResponse 填 toolCount/bridgeStatus。
   * 不触发连接 · 不阻塞 list 端点。
   */
  getCachedSnapshot(
    tenantId: string,
    slug: string,
  ): { status: BridgeStatus; toolCount: number | null; lastError: string | null } {
    const e = this.clients.get(this.key(tenantId, slug));
    if (!e) {
      return { status: 'idle', toolCount: null, lastError: null };
    }
    return {
      status: e.status,
      toolCount: e.status === 'connected' ? e.tools.length : null,
      lastError: e.lastError,
    };
  }

  /** 强制重连 · 用于 admin UI "测试连接" 按钮 · 总是清除缓存 + 重 connect */
  async forceRefresh(snap: McpServerConfigSnapshot): Promise<McpToolSchema[]> {
    await this.disconnect(snap.tenantId, snap.slug);
    return this.listTools(snap);
  }

  /** admin DELETE McpServerConfig 时调用 · 把对应连接干净 close */
  async disconnect(tenantId: string, slug: string): Promise<void> {
    const k = this.key(tenantId, slug);
    const entry = this.clients.get(k);
    if (!entry) return;
    entry.userClosed = true;
    entry.status = 'idle';
    this.clients.delete(k);
    if (entry.client) {
      await entry.client.close().catch((e) => {
        this.logger.warn(
          `[mcp:${k}] close error during disconnect: ${(e as Error).message}`,
        );
      });
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const entries = Array.from(this.clients.entries());
    this.clients.clear();
    for (const [k, e] of entries) {
      e.userClosed = true;
      if (e.client) {
        await e.client.close().catch((err) => {
          this.logger.warn(
            `[mcp:${k}] close error during shutdown: ${(err as Error).message}`,
          );
        });
      }
    }
  }

  private key(tenantId: string, slug: string): string {
    return `${tenantId}:${slug}`;
  }

  private async ensureConnected(
    snap: McpServerConfigSnapshot,
  ): Promise<McpClientEntry> {
    const k = this.key(snap.tenantId, snap.slug);
    const existing = this.clients.get(k);
    if (existing) {
      if (existing.status === 'connected' && existing.client) {
        return existing;
      }
      if (existing.connectPromise) {
        await existing.connectPromise;
        const after = this.clients.get(k);
        if (!after || after.status !== 'connected' || !after.client) {
          throw new Error(
            `mcp connect failed: ${after?.lastError ?? 'unknown'}`,
          );
        }
        return after;
      }
    }
    return this.connectWithRetry(snap);
  }

  private async connectWithRetry(
    snap: McpServerConfigSnapshot,
  ): Promise<McpClientEntry> {
    const k = this.key(snap.tenantId, snap.slug);
    const entry: McpClientEntry =
      this.clients.get(k) ?? this.makeEntry();
    entry.status = entry.reconnectAttempts > 0 ? 'reconnecting' : 'connecting';
    entry.userClosed = false;
    this.clients.set(k, entry);

    const attempt = async (): Promise<void> => {
      let attemptsLeft = RECONNECT_MAX_ATTEMPTS;
      let lastErr: Error | null = null;
      while (attemptsLeft > 0) {
        try {
          const client = new Client({
            name: CLIENT_NAME,
            version: CLIENT_VERSION,
          });
          const transport = this.makeTransport(snap);

          client.onerror = (err: Error) => {
            this.logger.warn(
              `[mcp:${k}] transport error: ${err.message}`,
            );
            entry.lastError = err.message;
          };
          client.onclose = () => {
            if (entry.userClosed) return;
            this.logger.warn(
              `[mcp:${k}] connection closed unexpectedly · scheduling reconnect`,
            );
            entry.status = 'reconnecting';
            entry.client = null;
            entry.toolsExpiresAt = 0;
            setTimeout(() => {
              entry.reconnectAttempts += 1;
              void this.connectWithRetry(snap).catch((e) => {
                this.logger.error(
                  `[mcp:${k}] background reconnect failed: ${(e as Error).message}`,
                );
              });
            }, RECONNECT_INTERVAL_MS);
          };

          await client.connect(transport);
          entry.client = client;
          entry.status = 'connected';
          entry.reconnectAttempts = 0;
          entry.lastError = null;
          this.logger.log(
            `[mcp:${k}] connected via ${snap.transport}`,
          );
          return;
        } catch (err) {
          attemptsLeft -= 1;
          lastErr = err as Error;
          entry.lastError = lastErr.message;
          this.logger.warn(
            `[mcp:${k}] connect attempt failed (${attemptsLeft} left): ${lastErr.message}`,
          );
          if (attemptsLeft > 0) {
            await new Promise((r) => setTimeout(r, RECONNECT_INTERVAL_MS));
          }
        }
      }
      entry.status = 'failed';
      entry.client = null;
      throw new Error(
        `mcp connect failed after ${RECONNECT_MAX_ATTEMPTS} attempts: ${lastErr?.message ?? 'unknown'}`,
      );
    };

    entry.connectPromise = attempt();
    try {
      await entry.connectPromise;
      return entry;
    } finally {
      entry.connectPromise = null;
    }
  }

  private makeTransport(snap: McpServerConfigSnapshot) {
    if (snap.transport === 'stdio') {
      if (!snap.command) {
        throw new Error('stdio transport requires command');
      }
      return new StdioClientTransport({
        command: snap.command,
        args: snap.args,
        env: this.buildStdioEnv(snap.envVars),
      });
    }
    if (snap.transport === 'sse') {
      if (!snap.url) {
        throw new Error('sse transport requires url');
      }
      return new SSEClientTransport(new URL(snap.url));
    }
    throw new Error(`unsupported transport: ${snap.transport}`);
  }

  /**
   * 构造 stdio MCP 子进程的 env · 最小基础 env(SAFE_INHERITED_ENV_KEYS) + admin 显式 envVars。
   * 红线 46/48:绝不全量继承 process.env(会暴露 DATABASE_URL / EFY_DATA_ENCRYPTION_KEY 等)。
   */
  private buildStdioEnv(
    envVars: Record<string, string> | null,
  ): Record<string, string> {
    const base: Record<string, string> = {};
    for (const key of SAFE_INHERITED_ENV_KEYS) {
      const v = process.env[key];
      if (typeof v === 'string') base[key] = v;
    }
    if (envVars) {
      for (const [k, v] of Object.entries(envVars)) {
        base[k] = v;
      }
    }
    return base;
  }

  private async refreshToolsCache(
    entry: McpClientEntry,
  ): Promise<McpToolSchema[]> {
    if (!entry.client) {
      throw new Error('mcp client not connected');
    }
    const result = await entry.client.listTools();
    entry.tools = result.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
    }));
    entry.toolsExpiresAt = Date.now() + TOOL_CACHE_TTL_MS;
    return entry.tools;
  }

  private makeEntry(): McpClientEntry {
    return {
      client: null,
      status: 'idle',
      tools: [],
      toolsExpiresAt: 0,
      lastError: null,
      reconnectAttempts: 0,
      userClosed: false,
      connectPromise: null,
    };
  }
}
