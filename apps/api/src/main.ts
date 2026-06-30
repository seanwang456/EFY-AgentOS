import 'reflect-metadata';
import { spawn } from 'node:child_process';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import fastifyMultipart from '@fastify/multipart';
import fastifyCookie from '@fastify/cookie';
import { AppModule } from './app.module';
import { env } from './config/env';

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB · 上限,超出 fastify 自动 413
const MAX_UPLOAD_FILES = 5;

async function bootstrap() {
  if (env.nodeEnv !== 'development' && env.devAutoLoginEmail) {
    throw new Error(
      '[efy-api] EFY_DEV_AUTO_LOGIN_EMAIL is set but NODE_ENV is not development — refusing to start (security backdoor protection)',
    );
  }
  // M11 PR1: prod 强制 https cookie · cloudflare tunnel 终端是 https,secure flag 必开
  if (env.nodeEnv === 'production' && !env.cookieSecure) {
    throw new Error(
      '[efy-api] COOKIE_SECURE must be true in production (cloudflare tunnel uses https; insecure cookies leak in MITM)',
    );
  }

  // M11 PR1: trustProxy 让 fastify 读 X-Forwarded-Proto / X-Forwarded-Host / X-Forwarded-For
  // cloudflare tunnel 经 cloudflared 转发,真实协议 / host / 客户端 IP 都在这些 header 里
  const adapter = new FastifyAdapter({ trustProxy: true });
  await adapter.register(fastifyMultipart as never, {
    limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_UPLOAD_FILES },
  });
  // M6: @fastify/cookie — 解析 req.cookies / 提供 reply.setCookie。
  // secret 用于 signed cookies(本期 efy_session 不签名,直接存 base64url token;
  //   secret 仍要提供以满足 plugin 接口)
  await adapter.register(fastifyCookie as never, { secret: env.cookieSecret });

  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter);

  // M11 PR1: CORS · credentials:true 才能让浏览器跨域带 efy_session cookie
  // dev 默认 http://localhost:3000;prod 配 cloudflare 域名(逗号分隔)
  app.enableCors({
    origin: env.allowedOrigins,
    credentials: true,
  });

  const port = Number(process.env.API_PORT ?? 3001);
  await app.listen(port, '0.0.0.0');

  const url = await app.getUrl();
  // eslint-disable-next-line no-console
  console.log(`[efy-api] listening on ${url}`);

  // M11 PR4 · Pi npx 包预热 · 让首次 Pi spawn 不必等 npm download
  // fire-and-forget · stderr/stdout 静默 · 不阻塞 boot · 失败不影响后续 spawn(真正 spawn 时仍会按需下)
  // 用默认 piNpmPackage/piVersion(admin 自定义版本仍由后续按需下,首次稍慢一次)
  warmupPiNpx();
}

function warmupPiNpx() {
  const pkg = process.env.EFY_PI_NPM_PACKAGE || '@mariozechner/pi-coding-agent';
  const version = process.env.EFY_PI_VERSION || '0.73.1';
  const spec = `${pkg}@${version}`;
  try {
    const child = spawn('npx', ['-y', spec, '--version'], {
      stdio: 'ignore',
      detached: false,
    });
    child.on('error', () => {
      /* npx 不在 PATH 或网络失败 · 静默 · 不阻塞 boot */
    });
    // 5s 后还没结束就 kill(预热不需要等结果)
    const t = setTimeout(() => {
      child.kill('SIGTERM');
    }, 5_000);
    child.on('exit', () => clearTimeout(t));
    // eslint-disable-next-line no-console
    console.log(`[efy-api] Pi npx 预热中(${spec})· stdio 静默`);
  } catch {
    /* spawn 失败也静默 */
  }
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[efy-api] failed to start', err);
  process.exit(1);
});
