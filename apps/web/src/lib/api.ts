export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    message: string,
  ) {
    super(message);
  }
}

const AUTH_PUBLIC_PREFIXES = ['/login', '/register'];

function isOnPublicPage(): boolean {
  const p = window.location.pathname;
  return AUTH_PUBLIC_PREFIXES.some((pre) => p === pre || p.startsWith(`${pre}?`) || p.startsWith(`${pre}/`));
}

/** 401 时跳 /login?next=<当前路径>;若已在 /login 或 /register 则不跳(避免循环) */
function handle401Redirect() {
  if (isOnPublicPage()) return;
  const next = encodeURIComponent(window.location.pathname + window.location.search);
  window.location.href = `/login?next=${next}`;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  // 写动作(POST/PUT/PATCH/DELETE)必须明确 content-type:
  //   - 浏览器对 POST 无 body 时通过 cloudflare/fastify 转发可能被拒为 415(content-type 缺失)
  //   - fastify 反过来禁 "Content-Type=application/json + 空 body" → 400
  // 解决:写动作始终发 application/json · 没 body 时显式发 '{}'(fastify 接受)
  const method = (init?.method ?? 'GET').toUpperCase();
  const isWrite = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
  const hasBody = init?.body != null;
  const finalBody = hasBody ? init!.body : isWrite ? '{}' : undefined;
  const needsContentType = isWrite || hasBody;
  const res = await fetch(path, {
    ...init,
    body: finalBody,
    headers: {
      ...(needsContentType ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    credentials: 'include',
  });
  const text = await res.text();
  const body = text ? safeJson(text) : null;
  if (!res.ok) {
    // 401:跳 /login(注册/登录页 + auth 端点本身不跳)
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      handle401Redirect();
    }
    throw new ApiError(res.status, body, `${init?.method ?? 'GET'} ${path} → ${res.status}`);
  }
  return body as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
