export type SystemRole = 'admin' | 'member';
export type WorkspaceRole = 'owner' | 'member' | 'viewer';

export interface UserWorkspace {
  id: string;
  name: string;
  rootPath: string;
  scope: string;
  role: WorkspaceRole;
}

export interface SessionInfo {
  id: string;
  expiresAt: string; // ISO
}

export interface CurrentUser {
  id: string;
  tenantId: string;
  tenantSlug: string;
  email: string;
  name: string;
  role: string;
  systemRole: SystemRole;
  workspaces: UserWorkspace[];
  /** M6 起 · 真实 session 时存在;dev-bypass 时为 null */
  session: SessionInfo | null;
}
