import { createHash } from 'node:crypto';

/**
 * v0.2.1 M17 PR2 · self-write tracker · 防止 chokidar 回环。
 *
 * 流程:
 *   1. EFY 内部 writeFile 前先 trackSelfWrite(filePath, content)
 *   2. chokidar 收到 'change' / 'add' event → 读文件内容 → isSelfWrite(filePath, content) 命中 → skip
 *
 * 签名:`<absolutePath>@<sha1(content)>` · 不带 mtime(mtime 可能浮动 / fs 缓存差异)
 * TTL:5 秒 · 足够覆盖 fs flush + chokidar awaitWriteFinish(500ms)+ event 派发延迟
 *
 * 内存上限:5s × 单 user 写入频率 · 不会无限增长。
 */

const recentSelfWrites = new Map<string, NodeJS.Timeout>();
const TTL_MS = 5_000;

function sha1(content: string): string {
  return createHash('sha1').update(content).digest('hex');
}

function makeSig(absolutePath: string, content: string): string {
  return `${absolutePath}@${sha1(content)}`;
}

export function trackSelfWrite(absolutePath: string, content: string): void {
  const sig = makeSig(absolutePath, content);
  const old = recentSelfWrites.get(sig);
  if (old) clearTimeout(old);
  const timer = setTimeout(() => {
    recentSelfWrites.delete(sig);
  }, TTL_MS);
  recentSelfWrites.set(sig, timer);
}

export function isSelfWrite(absolutePath: string, content: string): boolean {
  return recentSelfWrites.has(makeSig(absolutePath, content));
}

/** 仅测试用 · 清空所有 tracker(避免 unit test 内存泄漏)*/
export function _clearSelfWrites(): void {
  for (const t of recentSelfWrites.values()) clearTimeout(t);
  recentSelfWrites.clear();
}
