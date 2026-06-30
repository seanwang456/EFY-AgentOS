# EFY Pi Extensions

Pi 0.73+ 接 `--extension <abs-path>` 加载的扩展文件。EFY 后端在 spawn 时注入路径。

Pi 0.73 extension 接口标准(参考 Pi 内置 docs/extensions.md):

```typescript
export default function (pi: ExtensionAPI) {
  pi.on('event_name', async (event, ctx) => { ... });
}
```

extensions 通过 [jiti](https://github.com/unjs/jiti) 加载,**.ts 文件无需预编译**。

## efy-memory.ts(M8)

实现 docs/14-memory.md §4 的 memory 注入与 auto archive。

- **`before_agent_start`** · 从 `/api/memories/personal-systemprompt` 拉当前 user 在当前 workspace 的个人偏好,拼到 `event.systemPrompt`。
- **`agent_end`** · M8 仅 console.debug 占位;M9 启用 LLM 摸要后调 `/api/memories/auto`。

### 环境依赖(EFY 后端 `pi-process-manager.spawn` 注入)

| 变量 | 用途 |
|---|---|
| `EFY_API_URL` | EFY API 根 URL(默认 `http://localhost:3001`) |
| `EFY_EXTENSION_TOKEN` | HMAC-SHA256 token,30 min |
| `EFY_USER_ID` / `EFY_WORKSPACE_ID` / `EFY_CONVERSATION_ID` | 上下文 |

### Token 续期

extension 内置 401 → POST `/api/extensions/refresh-token` 自动续期 1 次;失败静默不抛(红线 27 · 不阻塞主流程)。

### M9 接入 LLM 摸要

`agent_end` hook 留有占位代码段,启用步骤:

1. 用户在 RuntimeConfig 配 LLM_API_KEY(anthropic / openai 任一)
2. extension 内通过 `pi.api(...)` 或 ctx 调小模型(haiku 等)摸要本对话 3-5 条关键事实
3. POST 到 `/api/memories/auto`(端点 M8 PR2 已就绪)

### 加载约定

EFY 后端 `computeEnabledExtensionPaths()` 返回绝对路径,Pi 0.73 直接以 `--extension <path>` 加载 `.ts`。**与 `--no-extensions` 共存** — `--no-extensions` 仅禁用自动发现(`~/.pi/agent/extensions/*` 用户安装),不影响 EFY 显式注入。
