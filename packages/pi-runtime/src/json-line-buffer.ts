/**
 * 流式 JSONL 缓冲。
 *
 * 规范要求(docs/04 §4):必须按 `\n` 切分,**不能**用 readline 之类按
 * Unicode 分隔符切分的工具,否则 Pi 输出里出现 U+2028 / U+2029 时会断行。
 *
 * 用法:
 *   const buf = new JsonLineBuffer();
 *   child.stdout.on('data', (chunk) => {
 *     for (const line of buf.push(chunk)) {
 *       if (line.error) onError(line);
 *       else onFrame(line.json);
 *     }
 *   });
 *   child.stdout.on('end', () => buf.flush().forEach(...));
 */

export interface ParsedJsonLine {
  raw: string;
  json: unknown;
  error?: Error;
}

export class JsonLineBuffer {
  private buffer = '';

  push(chunk: Buffer | string): ParsedJsonLine[] {
    this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    return this.drain();
  }

  /** 在流结束时调用,把尾部不带换行的内容取出。 */
  flush(): ParsedJsonLine[] {
    const out = this.drain();
    if (this.buffer.trim()) {
      out.push(parse(this.buffer));
    }
    this.buffer = '';
    return out;
  }

  get hasPartial(): boolean {
    return this.buffer.length > 0;
  }

  private drain(): ParsedJsonLine[] {
    const out: ParsedJsonLine[] = [];
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      let line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (!line.trim()) continue;
      out.push(parse(line));
    }
    return out;
  }
}

function parse(line: string): ParsedJsonLine {
  try {
    return { raw: line, json: JSON.parse(line) };
  } catch (err) {
    return { raw: line, json: undefined, error: err as Error };
  }
}
