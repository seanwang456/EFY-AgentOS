// 与 docs/04 §7.1 ManagedPiProcess / §5 RPC 命令对齐

export type PiRpcOutgoing =
  | { id?: string; type: 'prompt'; message: string; streamingBehavior?: 'steer' | 'followUp' }
  | { id?: string; type: 'get_state' }
  | { id?: string; type: 'get_messages' }
  | { id?: string; type: 'switch_session'; sessionPath: string }
  | { id?: string; type: 'new_session' }
  | { id?: string; type: 'abort' }
  | { id?: string; type: 'compact' }
  | { id?: string; type: 'export_html'; outputPath: string }
  | { id?: string; type: 'set_thinking_level'; level: 'off' | 'low' | 'medium' | 'high' };

export type PiProcessStatus =
  | 'starting'
  | 'ready'
  | 'streaming'
  | 'idle'
  | 'error'
  | 'stopped';

export interface ManagedPiProcessMeta {
  conversationId: string;
  userId: string;
  workspaceId: string;
  cwd: string;
  sessionDir: string;
  sessionFile?: string;
  startedAt: Date;
  lastActiveAt: Date;
  status: PiProcessStatus;
  /** docs/11 §4.1 EFY_ALLOWED_PATHS 来源 */
  allowedRoots?: readonly string[];
}

export interface PiSpawnOptions {
  cwd: string;
  sessionDir: string;
  tools: readonly string[];
  noExtensions?: boolean;
  piBin?: string;
}
