/**
 * v0.2 M14 PR-A · sonner toast wrapper(替换 window.alert)。
 * 在 AppShell 顶层挂一次 · 全局可用。
 */
import { Toaster as SonnerToaster, toast } from 'sonner';

export { toast };

export function Toaster() {
  return (
    <SonnerToaster
      position="top-right"
      richColors
      closeButton
      duration={4500}
    />
  );
}
