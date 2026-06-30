import type { ReactNode } from 'react';
import { HeaderBar } from './HeaderBar';
import { SidebarNav } from './SidebarNav';
import { WorkspaceFileTree } from '../features/files/WorkspaceFileTree';
import { SessionInspector } from '../features/chat/SessionInspector';
import { ConversationProvider } from '../features/chat/conversation-context';
import { WorkspaceUiProvider, useWorkspaceUi } from './workspace-ui-context';
import { Toaster } from './Toaster';
import { useTenantSharedEvents } from '../features/files/use-tenant-shared-events';
import { useSubagentEvents } from '../features/chat/use-subagent-events';

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <WorkspaceUiProvider>
      <ConversationProvider>
        <AppShellInner>{children}</AppShellInner>
      </ConversationProvider>
    </WorkspaceUiProvider>
  );
}

function AppShellInner({ children }: { children: ReactNode }) {
  const { workspaceCollapsed, setWorkspaceCollapsed } = useWorkspaceUi();
  // v0.2 M14 PR-A · 订阅租户共享文件夹事件 + 推 sonner toast(挂一次 · refCount 复用)
  useTenantSharedEvents();
  // v0.2.2 M14 PR6 · sub-agent spawned/completed/failed → toast + 刷 admin runtime
  useSubagentEvents();
  return (
    <div className="h-screen flex flex-col bg-surface text-ink overflow-hidden">
      <Toaster />
      <HeaderBar />
      <div className="flex-1 min-h-0 flex">
        <aside className="w-[240px] shrink-0 border-r border-hairline bg-canvas overflow-y-auto">
          <SidebarNav />
        </aside>
        <aside
          className={
            'shrink-0 border-r border-hairline bg-canvas overflow-hidden transition-[width] duration-200 ease-out ' +
            (workspaceCollapsed ? 'w-0 border-r-0' : 'w-[280px]')
          }
        >
          <WorkspaceFileTree onCollapse={() => setWorkspaceCollapsed(true)} />
        </aside>
        <main className="flex-1 min-w-[480px] flex flex-col bg-surface overflow-hidden">
          {children}
        </main>
        <aside className="w-[320px] shrink-0 border-l border-hairline bg-canvas overflow-y-auto">
          <SessionInspector />
        </aside>
      </div>
    </div>
  );
}
