import { createBrowserRouter, Navigate, useLocation } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { RequireAdmin } from './components/RequireAdmin';
import { ChatPage } from './features/chat/ChatPage';
import { SessionsTablePage } from './features/sessions/SessionsTablePage';
import { LoginPage } from './features/auth/LoginPage';
import { RegisterPage } from './features/auth/RegisterPage';
import { AdminUsersPage } from './features/admin/AdminUsersPage';
import { AdminInvitationsPage } from './features/admin/AdminInvitationsPage';
import { AdminSkillsPage } from './features/skills/AdminSkillsPage';
import { WorkspaceSkillsPage } from './features/skills/WorkspaceSkillsPage';
import { CatalogPage } from './features/skills/CatalogPage';
import { AdminMemoriesPage } from './features/memories/AdminMemoriesPage';
import { WorkspaceMemoriesPage } from './features/memories/WorkspaceMemoriesPage';
import { TasksPage } from './features/tasks/TasksPage';
import { CalendarPage } from './features/calendar/CalendarPage';
import { SettingsPage } from './features/settings/SettingsPage';
import { UnifiedTrashPage } from './features/trash/UnifiedTrashPage';

/**
 * 老 deep link 兼容(M10.5 起统一到 /settings):
 *   /admin/settings?tab=...           → /settings?tab=...
 *   /workspace/private/settings?...   → /settings?...
 *   /admin/runtime-config             → /settings?tab=llm
 */
function RedirectToSettings({ defaultTab }: { defaultTab?: string }) {
  const loc = useLocation();
  const search = loc.search || (defaultTab ? `?tab=${defaultTab}` : '');
  return <Navigate to={`/settings${search}`} replace />;
}

export const router = createBrowserRouter([
  {
    path: '/',
    element: <Navigate to="/workspace/private/chat" replace />,
  },
  {
    path: '/login',
    element: <LoginPage />,
  },
  {
    path: '/register',
    element: <RegisterPage />,
  },
  {
    path: '/workspace/private/chat',
    element: (
      <AppShell>
        <ChatPage />
      </AppShell>
    ),
  },
  {
    path: '/workspace/private/sessions',
    element: (
      <AppShell>
        <SessionsTablePage />
      </AppShell>
    ),
  },
  {
    path: '/admin/users',
    element: (
      <RequireAdmin>
        <AppShell>
          <AdminUsersPage />
        </AppShell>
      </RequireAdmin>
    ),
  },
  {
    path: '/admin/invitations',
    element: (
      <RequireAdmin>
        <AppShell>
          <AdminInvitationsPage />
        </AppShell>
      </RequireAdmin>
    ),
  },
  {
    path: '/admin/skills',
    element: (
      <RequireAdmin>
        <AppShell>
          <AdminSkillsPage />
        </AppShell>
      </RequireAdmin>
    ),
  },
  {
    path: '/workspace/private/skills',
    element: (
      <AppShell>
        <WorkspaceSkillsPage />
      </AppShell>
    ),
  },
  // v0.2 M14 PR-B · 全 user 可见(viewer 也能看 · install 时再 403)
  {
    path: '/skills/catalog',
    element: (
      <AppShell>
        <CatalogPage />
      </AppShell>
    ),
  },
  {
    path: '/admin/memories',
    element: (
      <RequireAdmin>
        <AppShell>
          <AdminMemoriesPage />
        </AppShell>
      </RequireAdmin>
    ),
  },
  {
    path: '/workspace/private/memories',
    element: (
      <AppShell>
        <WorkspaceMemoriesPage />
      </AppShell>
    ),
  },
  {
    path: '/workspace/private/tasks',
    element: (
      <AppShell>
        <TasksPage />
      </AppShell>
    ),
  },
  {
    path: '/workspace/private/calendar',
    element: (
      <AppShell>
        <CalendarPage />
      </AppShell>
    ),
  },
  {
    path: '/settings',
    element: (
      <AppShell>
        <SettingsPage />
      </AppShell>
    ),
  },
  {
    path: '/workspace/private/trash',
    element: (
      <AppShell>
        <UnifiedTrashPage />
      </AppShell>
    ),
  },
  // 老 deep link → /settings(M10.5 合并)
  {
    path: '/workspace/private/settings',
    element: <RedirectToSettings />,
  },
  {
    path: '/admin/settings',
    element: <RedirectToSettings />,
  },
  {
    path: '/admin/runtime-config',
    element: <RedirectToSettings defaultTab="llm" />,
  },
]);
