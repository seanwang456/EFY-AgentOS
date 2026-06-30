import { Navigate } from 'react-router-dom';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMe } from '../lib/me';

/**
 * 包住 admin 路由。me 还在加载时显示骨架,非 admin 时跳 /workspace/private/chat。
 * 未登录(401)由 api.ts 拦截器跳 /login,不到这里。
 */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const me = useMe();
  if (me.isLoading) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center">
        <p className="text-[13px] text-stone">{t('common.loading')}</p>
      </div>
    );
  }
  if (!me.data || me.data.systemRole !== 'admin') {
    return <Navigate to="/workspace/private/chat" replace />;
  }
  return <>{children}</>;
}
