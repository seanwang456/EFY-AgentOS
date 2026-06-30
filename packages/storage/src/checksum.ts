import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';

export type ChecksumAlgo = 'sha256' | 'md5';

/** 流式哈希文件,大文件不会撑内存。返回 hex 字符串。 */
export async function hashFile(path: string, algo: ChecksumAlgo): Promise<string> {
  const hash = createHash(algo);
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

export const sha256Stream = (path: string): Promise<string> => hashFile(path, 'sha256');
export const md5Stream = (path: string): Promise<string> => hashFile(path, 'md5');
