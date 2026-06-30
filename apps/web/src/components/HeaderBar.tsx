import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { useMe } from '../lib/me';
import { useLogout } from '../features/auth/use-auth';
import type { RuntimeHealthDto } from '@efy/shared';

export function HeaderBar() {
  const { t } = useTranslation();
  const me = useMe();
  const navigate = useNavigate();
  const logout = useLogout();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const health = useQuery({
    queryKey: ['runtime', 'health'],
    queryFn: () => api<RuntimeHealthDto>('/api/runtime/health'),
    refetchInterval: 10_000,
  });

  // 点击外部关菜单
  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [menuOpen]);

  const connected = health.data?.connected === true;
  const version = health.data?.version ?? '';
  const isAdmin = me.data?.systemRole === 'admin';

  const onLogout = async () => {
    await logout.mutateAsync();
    navigate('/login', { replace: true });
  };

  return (
    <header className="h-[64px] flex items-center px-6 border-b border-hairline bg-canvas">
      <div className="flex items-center gap-3">
        <div className="w-8 h-8 rounded-lg bg-primary text-canvas flex items-center justify-center font-bold text-[15px]">
          π
        </div>
        <div>
          <div className="text-[15px] font-semibold text-ink leading-tight">EFY Agent OS</div>
          <div className="text-[11px] text-stone leading-tight">
            {t('header.subtitle_v01', { tenant: me.data?.tenantName ?? 'v0.1' })}
          </div>
        </div>
      </div>

      <div className="ml-6 flex items-center gap-2">
        <span className="px-2.5 py-0.5 rounded-full bg-surface text-charcoal text-[12px] font-medium border border-hairline">
          {t('header.private_chip')}
        </span>
        <span className="px-2.5 py-0.5 rounded-full bg-surface text-charcoal text-[12px] font-medium border border-hairline">
          {t('header.agent_chip')}
        </span>
      </div>

      <div className="ml-auto flex items-center gap-3">
        <span
          className={
            'inline-flex items-center gap-2 px-3 h-8 rounded-full text-[12px] font-medium ' +
            (connected
              ? 'bg-success-bg text-success-text'
              : 'bg-surface text-danger border border-hairline')
          }
          title={health.data?.error ?? ''}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-success-text' : 'bg-danger'}`}
          />
          {connected
            ? t('header.status_connected', { version })
            : t('header.status_disconnected')}
        </span>

        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="w-8 h-8 rounded-full bg-surface border border-hairline flex items-center justify-center text-[13px] font-medium text-charcoal hover:bg-surface-soft"
            title={me.data?.email}
            aria-label={t('header.menu_aria')}
          >
            {me.data?.name?.[0] ?? '·'}
          </button>

          {menuOpen && me.data && (
            <div className="absolute right-0 top-10 w-[240px] rounded-md border border-hairline bg-canvas shadow-lg z-50 py-1.5">
              <div className="px-3 py-2">
                <div className="text-[13px] text-ink font-medium truncate" title={me.data.name}>
                  {me.data.name}
                </div>
                <div className="text-[11px] text-stone truncate" title={me.data.email}>
                  {me.data.email}
                </div>
                <div className="mt-1 flex items-center gap-1">
                  <span
                    className={
                      'inline-flex px-1.5 py-0.5 rounded-full text-[10px] ' +
                      (me.data.systemRole === 'admin'
                        ? 'bg-primary/10 text-primary'
                        : 'bg-hairline-soft text-stone')
                    }
                  >
                    {me.data.systemRole}
                  </span>
                  {me.data.tenantName && (
                    <span className="text-[10px] text-muted truncate">@ {me.data.tenantName}</span>
                  )}
                </div>
              </div>

              <div className="h-px bg-hairline-soft mx-2 my-1" />
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  navigate('/settings');
                }}
                className="w-full text-left px-3 py-1.5 text-[13px] text-ink hover:bg-surface"
              >
                {t('header.menu_settings')}
              </button>

              {isAdmin && (
                <>
                  <div className="h-px bg-hairline-soft mx-2 my-1" />
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      navigate('/admin/users');
                    }}
                    className="w-full text-left px-3 py-1.5 text-[13px] text-ink hover:bg-surface"
                  >
                    {t('header.menu_users')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      navigate('/admin/invitations');
                    }}
                    className="w-full text-left px-3 py-1.5 text-[13px] text-ink hover:bg-surface"
                  >
                    {t('header.menu_invite')}
                  </button>
                </>
              )}

              <div className="h-px bg-hairline-soft mx-2 my-1" />
              <button
                type="button"
                onClick={onLogout}
                disabled={logout.isPending}
                className="w-full text-left px-3 py-1.5 text-[13px] text-danger hover:bg-danger/10 disabled:text-muted"
              >
                {logout.isPending ? t('header.menu_logging_out') : t('header.menu_logout')}
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
