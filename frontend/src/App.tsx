import { useCallback, useEffect, useRef, useState } from 'react';
import { IconMenu2, IconX } from '@tabler/icons-react';
import { GoogleAuthPage, type GoogleAuthStatus } from './components/GoogleAuthPage';
import { loadGoogleAuthStatus, oauthErrorMessage, startGoogleLogin } from './lib/google-auth-api';
import { ProjectDetailPage } from './components/ProjectDetailPage';
import { ProjectListPage } from './components/ProjectListPage';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastContainer';
import { TooltipProvider } from './components/ui/tooltip';
import { useWorkspaceStore } from './store/useWorkspaceStore';
import { useCalendarReminders } from './lib/useCalendarReminders';

export default function App() {
  const initializeWorkspace = useWorkspaceStore((s) => s.initializeWorkspace);
  const isLoadingProjects = useWorkspaceStore((s) => s.isLoadingProjects);
  const workspaceLoaded = useWorkspaceStore((s) => s.workspaceLoaded);
  const workspaceError = useWorkspaceStore((s) => s.workspaceError);
  const providerLoad = useWorkspaceStore((s) => s.providerLoad);
  const loadWorkspaceProviders = useWorkspaceStore((s) => s.loadWorkspaceProviders);
  const [mobileNav, setMobileNav] = useState(false);
  const navTrigger = useRef<HTMLButtonElement>(null);
  const navClose = useRef<HTMLButtonElement>(null);
  const [authStatus, setAuthStatus] = useState<GoogleAuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const checkGoogle = useCallback(async () => {
    setAuthLoading(true); setAuthError(null);
    try {
      const status = await loadGoogleAuthStatus();
      setAuthStatus(status);
      if (!status.configured && !status.authenticated) setAuthError(status.configuration_error);
      return status.authenticated;
    } catch (error) {
      setAuthStatus(null);
      setAuthError(error instanceof Error ? error.message : 'Không kết nối được backend.');
      return false;
    } finally { setAuthLoading(false); }
  }, []);
  const activeView = useWorkspaceStore((s) => s.activeView);
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const activeSessionId = useWorkspaceStore((s) => s.activeSessionId);
  useEffect(() => { setMobileNav(false); }, [activeView, activeProjectId, activeSessionId]);
  useEffect(() => {
    if (!mobileNav) return;
    navClose.current?.focus();
    const desktop = window.matchMedia('(min-width: 640px)');
    const handleWidth = () => { if (desktop.matches) setMobileNav(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) setMobileNav(false); };
    desktop.addEventListener('change', handleWidth);
    window.addEventListener('keydown', escape);
    return () => {
      desktop.removeEventListener('change', handleWidth);
      window.removeEventListener('keydown', escape);
      if (!desktop.matches) requestAnimationFrame(() => navTrigger.current?.focus());
    };
  }, [mobileNav]);
  const isLoggedOut = useWorkspaceStore((s) => s.isLoggedOut);
  const signBackIn = useWorkspaceStore((s) => s.signBackIn);
  const themeMode = useWorkspaceStore((s) => s.themeMode);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const oauthError = query.get('oauth_error');
    const connected = query.get('oauth') === 'connected';
    if (oauthError || connected) {
      query.delete('oauth'); query.delete('oauth_error');
      window.history.replaceState(null, '', window.location.pathname + (query.size ? `?${query}` : '') + window.location.hash);
    }
    void checkGoogle().then((authenticated) => {
      if (oauthError) setAuthError(oauthErrorMessage(oauthError));
      // Only status() grants access; the URL marker merely clears the local logout flag.
      if (connected && authenticated) signBackIn();
    });
  }, [checkGoogle, signBackIn]);
  const googleReady = Boolean(authStatus?.authenticated && !authError && !authLoading && !isLoggedOut);
  useEffect(() => { if (googleReady) void initializeWorkspace(); }, [googleReady, initializeWorkspace]);
  useCalendarReminders(workspaceLoaded && googleReady);

  // Sync resolved Light / Dark theme to <html> class & meta theme-color (reacting live to OS changes in system mode)
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    const applyTheme = () => {
      const isDark = themeMode === 'dark' || (themeMode === 'system' && media.matches);
      document.documentElement.classList.toggle('dark', isDark);
      document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        metaTheme.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
      }
    };

    applyTheme();

    if (themeMode === 'system') {
      media.addEventListener('change', applyTheme);
      return () => media.removeEventListener('change', applyTheme);
    }
    return undefined;
  }, [themeMode]);

  if (!googleReady) {
    return <TooltipProvider>
      <GoogleAuthPage status={authStatus} loading={authLoading} error={authError}
        onRetry={() => void checkGoogle()} onLogin={startGoogleLogin} />
      <ToastContainer />
    </TooltipProvider>;
  }

  return (
    <TooltipProvider>
      <div className="h-dvh w-full overflow-hidden flex bg-[var(--bg)] text-[var(--text)]">
        {mobileNav && <button type="button" tabIndex={-1} aria-label="Đóng điều hướng" className="fixed inset-0 z-30 bg-[var(--overlay-backdrop)] sm:hidden" onClick={() => setMobileNav(false)} />}
        <div id="workspace-navigation" role={mobileNav ? 'dialog' : undefined} aria-modal={mobileNav || undefined} aria-label={mobileNav ? 'Điều hướng không gian làm việc' : undefined}
          className={mobileNav ? 'fixed inset-y-0 left-0 z-40 flex flex-col bg-[var(--surface-panel)] sm:static sm:z-auto' : 'hidden sm:flex'}>
          {mobileNav && <button ref={navClose} type="button" aria-label="Đóng điều hướng" onClick={() => setMobileNav(false)}
            className="m-2 inline-flex size-9 shrink-0 items-center justify-center self-end rounded-[var(--ds-radius-sm)] hover:bg-[var(--surface-control)] sm:hidden"><IconX size={18} aria-hidden="true" /></button>}
          <div className="min-h-0 flex-1"><Sidebar /></div>
        </div>
        <div inert={mobileNav} className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--divider)] px-3 py-1 sm:hidden">
            <button ref={navTrigger} type="button" aria-label="Mở điều hướng" aria-expanded={mobileNav} aria-controls="workspace-navigation"
              className="inline-flex size-9 items-center justify-center rounded-[8px] hover:bg-[var(--surface-control)]"
              onClick={() => setMobileNav((open) => !open)}><IconMenu2 size={20} aria-hidden="true" /></button>
            <span className="text-sm font-semibold">deskhive-harness</span>
          </div>
          {(workspaceError || providerLoad === 'error') && <div role="status" className="flex shrink-0 flex-wrap gap-x-3 px-4 py-2 text-sm text-[var(--warning-fg)]">
            {workspaceError ? <>
              <span>{workspaceError}</span>
              <button type="button" disabled={isLoadingProjects} className="font-semibold underline" onClick={() => void initializeWorkspace()}>Tải lại dự án</button>
            </> : <>
              <span>Chưa tải được cấu hình mô hình.</span>
              <button type="button" className="font-semibold underline" onClick={() => void loadWorkspaceProviders()}>Tải lại mô hình</button>
            </>}
          </div>}
          <div className="min-h-0 flex-1 overflow-hidden">
            {activeView === 'projects' || !workspaceLoaded ? <ProjectListPage /> : <ProjectDetailPage />}
          </div>
        </div>
        <ToastContainer />
      </div>
    </TooltipProvider>
  );
}
