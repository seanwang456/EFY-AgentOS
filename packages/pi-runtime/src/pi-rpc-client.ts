import { EventEmitter } from 'node:events';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { JsonLineBuffer, type ParsedJsonLine } from './json-line-buffer';
import type { PiRpcOutgoing } from './types';

export interface PiRpcFrame {
  type: string;
  [key: string]: unknown;
}

export interface PiExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}

/**
 * 单进程 Pi RPC 客户端。
 * 把一个 child process 包装成事件流;不阻塞等待响应,所有响应通过 'frame'
 * 事件回流,上层用 frame.id / type / command 自行匹配。
 */
export class PiRpcClient extends EventEmitter {
  private readonly stdoutBuf = new JsonLineBuffer();
  private readonly stderrChunks: string[] = [];

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    super();
    this.child.stdout.on('data', (chunk: Buffer) => {
      for (const line of this.stdoutBuf.push(chunk)) {
        this.dispatch(line);
      }
    });
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderrChunks.push(chunk.toString('utf8'));
    });
    this.child.on('exit', (code, signal) => {
      for (const line of this.stdoutBuf.flush()) this.dispatch(line);
      const info: PiExitInfo = { code, signal, stderr: this.stderrChunks.join('') };
      this.emit('exit', info);
    });
    this.child.on('error', (err) => this.emit('error', err));
  }

  private dispatch(line: ParsedJsonLine): void {
    if (line.error) {
      this.emit('parse-error', line);
      return;
    }
    this.emit('frame', line.json as PiRpcFrame);
  }

  send(payload: PiRpcOutgoing): void {
    if (!this.child.stdin.writable) {
      throw new Error('Pi stdin not writable (process likely exited)');
    }
    this.child.stdin.write(JSON.stringify(payload) + '\n');
  }

  getState(id?: string): void {
    this.send(id ? { id, type: 'get_state' } : { type: 'get_state' });
  }
  getMessages(id?: string): void {
    this.send(id ? { id, type: 'get_messages' } : { type: 'get_messages' });
  }
  prompt(
    message: string,
    opts: { id?: string; streamingBehavior?: 'steer' | 'followUp' } = {},
  ): void {
    const payload: PiRpcOutgoing = { type: 'prompt', message };
    if (opts.id) payload.id = opts.id;
    if (opts.streamingBehavior) payload.streamingBehavior = opts.streamingBehavior;
    this.send(payload);
  }
  switchSession(sessionPath: string, id?: string): void {
    this.send(id ? { id, type: 'switch_session', sessionPath } : { type: 'switch_session', sessionPath });
  }
  abort(id?: string): void {
    this.send(id ? { id, type: 'abort' } : { type: 'abort' });
  }
  compact(id?: string): void {
    this.send(id ? { id, type: 'compact' } : { type: 'compact' });
  }
  setThinkingLevel(level: 'off' | 'low' | 'medium' | 'high', id?: string): void {
    this.send(
      id ? { id, type: 'set_thinking_level', level } : { type: 'set_thinking_level', level },
    );
  }
  exportHtml(outputPath: string, id?: string): void {
    this.send(id ? { id, type: 'export_html', outputPath } : { type: 'export_html', outputPath });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }
  get isAlive(): boolean {
    return !this.child.killed && this.child.exitCode === null;
  }
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    return this.child.kill(signal);
  }

  /**
   * 等待指定 id 的 response frame(`{type:'response', id, ...}`)。
   * 用于必须串行的命令(如 switch_session) — 在下一条命令发送前,确保 Pi 内部
   * 状态已切换;否则容易出现 race(prompt 被 switch 默默丢弃)。
   */
  awaitResponse(id: string, timeoutMs = 10_000): Promise<PiRpcFrame> {
    return new Promise((resolve, reject) => {
      const onFrame = (frame: PiRpcFrame) => {
        if (frame.type === 'response' && frame.id === id) {
          cleanup();
          if (frame.success === false) {
            reject(
              new Error(
                `Pi RPC ${(frame.command as string) ?? '?'} failed: ${(frame.error as string) ?? 'unknown'}`,
              ),
            );
            return;
          }
          resolve(frame);
        }
      };
      const onExit = () => {
        cleanup();
        reject(new Error(`Pi process exited before responding to id=${id}`));
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.off('frame', onFrame);
        this.off('exit', onExit);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Pi RPC response timeout for id=${id} after ${timeoutMs}ms`));
      }, timeoutMs);
      this.on('frame', onFrame);
      this.on('exit', onExit);
    });
  }
}
