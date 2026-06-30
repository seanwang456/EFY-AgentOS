import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

interface WorkspaceUiContextValue {
  workspaceCollapsed: boolean;
  setWorkspaceCollapsed: (v: boolean) => void;
}

const WorkspaceUiContext = createContext<WorkspaceUiContextValue | null>(null);

export function useWorkspaceUi(): WorkspaceUiContextValue {
  const v = useContext(WorkspaceUiContext);
  if (!v) throw new Error('useWorkspaceUi must be used within <WorkspaceUiProvider>');
  return v;
}

export function WorkspaceUiProvider({ children }: { children: ReactNode }) {
  const [workspaceCollapsed, setWorkspaceCollapsed] = useState(false);
  const value = useMemo<WorkspaceUiContextValue>(
    () => ({ workspaceCollapsed, setWorkspaceCollapsed }),
    [workspaceCollapsed],
  );
  return <WorkspaceUiContext.Provider value={value}>{children}</WorkspaceUiContext.Provider>;
}
