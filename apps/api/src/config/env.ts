import os from 'node:os';
import path from 'node:path';
import * as dotenv from 'dotenv';

// 必须在 NestJS ConfigModule 之前主动加载,因为 env.ts 在 module 顶层求值。
// env.ts 在 apps/api/src/config/,上 4 级到 monorepo 根。
const MONOREPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env.local') });
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env') });

const HOME = os.homedir();

// 把 .env 里的 ${HOME}、$HOME、${VAR} 这种占位符按 shell 风格展开,dotenv 自己不做。
function expand(value: string): string {
  return value.replace(/\$\{(\w+)\}|\$(\w+)/g, (_match, a: string | undefined, b: string | undefined) => {
    const key = a ?? b ?? '';
    if (key === 'HOME') return HOME;
    return process.env[key] ?? '';
  });
}

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return expand(v);
}
function opt(name: string, fallback: string): string {
  const v = process.env[name];
  return v != null ? expand(v) : fallback;
}
function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (!v) return fallback;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`Env var ${name} is not a number: ${v}`);
  return n;
}
function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v == null) return fallback;
  return v === 'true' || v === '1' || v === 'yes';
}

export const env = {
  nodeEnv: opt('NODE_ENV', 'development'),
  apiPort: num('API_PORT', 3001),

  databaseUrl: req('DATABASE_URL'),

  runtimeRoot: opt('EFY_RUNTIME_ROOT', path.join(HOME, 'EFY-AgentOS', 'runtime')),
  workspaceRoot: opt('EFY_WORKSPACE_ROOT', path.join(HOME, 'EFY-AgentOS', 'runtime', 'workspaces')),
  piSessionRoot: opt('EFY_PI_SESSION_ROOT', path.join(HOME, 'EFY-AgentOS', 'runtime', 'pi-sessions')),
  trashRoot: opt('EFY_TRASH_ROOT', path.join(HOME, 'EFY-AgentOS', 'runtime', 'trash')),

  piBin: opt('EFY_PI_BIN', 'pi'),
  defaultAllowedTools: opt('EFY_DEFAULT_ALLOWED_TOOLS', 'read,grep,find,ls')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  enableWriteTools: bool('EFY_ENABLE_WRITE_TOOLS', false),
  disableBash: bool('EFY_DISABLE_BASH', true),
  idleTimeoutSeconds: num('EFY_IDLE_TIMEOUT_SECONDS', 900),

  defaultTenantSlug: opt('EFY_DEFAULT_TENANT_SLUG', 'tenant-local'),
  defaultUserEmail: opt('EFY_DEFAULT_USER_EMAIL', 'admin@example.local'),

  // M6 起 · auth
  webUrl: opt('WEB_URL', 'http://localhost:3000'),
  // M11 PR1 · cloudflare tunnel · CORS 允许 origin 列表(逗号分隔 · prod 配 cloudflare 域名)
  allowedOrigins: opt('ALLOWED_ORIGINS', 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  cookieSecret: opt('EFY_COOKIE_SECRET', 'change-me-in-local-dev-cookie-signing-secret'),
  cookieSecure: bool('COOKIE_SECURE', false),
  sessionCookieName: opt('SESSION_COOKIE_NAME', 'efy_session'),
  sessionTtlDays: num('EFY_SESSION_TTL_DAYS', 30),
  invitationTtlDays: num('EFY_INVITATION_TTL_DAYS', 7),
  bcryptCost: num('EFY_BCRYPT_COST', 12),
  /**
   * 仅 NODE_ENV=development 生效,生产强制 disabled。留空 → 走真实 session 流。
   * 设置为 email(如 admin@example.local)→ middleware 跳过 cookie 校验直接以该用户身份请求。
   */
  devAutoLoginEmail: opt('EFY_DEV_AUTO_LOGIN_EMAIL', ''),

  // M8 起 · efy-memory extension
  /** HMAC secret · 缺失时 dev 用本地随机(每次启动都变,只影响本进程内 Pi extension)。生产必须显式配。 */
  extensionSecret: opt('EFY_EXTENSION_SECRET', ''),
  /** Pi extension 调 EFY API 用的 URL · 默认本机 dev */
  extensionApiUrl: opt('EFY_API_URL_INTERNAL', 'http://localhost:3001'),

  // M9 起 · scheduler (BullMQ + Redis)
  redisUrl: opt('REDIS_URL', 'redis://localhost:6379'),

  // M9 PR4 起 · 字段级数据加密(LLM API key 等)
  /** 32 字节 hex(openssl rand -hex 32);prod 必配;dev 缺失时 fallback random + warning。 */
  dataEncryptionKey: opt('EFY_DATA_ENCRYPTION_KEY', ''),

  // v0.2.2 M14 PR5 · sub-agent 委派(红线 42 · 默认关 · admin 显式启用 + 重启生效)
  /** 设为 'true' 开启主 agent 派子 agent 能力 · 子 agent 进程不传此 env(自动不能再派) */
  subagentEnabled: bool('EFY_SUBAGENT_ENABLED', false),
} as const;

export type EnvConfig = typeof env;
