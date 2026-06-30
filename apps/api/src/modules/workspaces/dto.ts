import type { WorkspaceRole } from '../auth/types';

export interface WorkspaceListItemDto {
  id: string;
  name: string;
  type: string;
  scope: string;
  rootPath: string;
  role: WorkspaceRole | 'admin';
}
