import {
  IconChevronRight,
  IconDeviceDesktop,
  IconFolders,
  IconFoldersFilled,
  IconLayoutSidebar,
  IconLayoutSidebarRight,
  IconLogout,
  IconMessage,
  IconMessageFilled,
  IconMoon,
  IconSelector,
  IconSun,
  IconTrash,
} from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/src/components/ui/popover';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { detokenizeText, EMPTY_SECRETS } from '../lib/secret-box';
import type { ChatSession, ThemeMode } from '../types/workspace';
import { ConfirmDeleteDialog, SafetyConfirmDialog } from './ConfirmDeleteDialog';
import { InboxBell } from './InboxBell';
import { formatShortDate } from '../utils/format';

const THEME_OPTIONS: Array<{
  value: ThemeMode;
  label: string;
  Icon: typeof IconSun;
}> = [
  { value: 'light', label: 'Sáng', Icon: IconSun },
  { value: 'dark', label: 'Tối', Icon: IconMoon },
  { value: 'system', label: 'Hệ thống', Icon: IconDeviceDesktop },
];

const GROUP_HISTORY_STORAGE_KEY = 'deskhive.sidebar.groupHistoryByProject';

function readInitialGroupHistory(): boolean {
  try {
    return window.localStorage.getItem(GROUP_HISTORY_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function Sidebar() {
  const currentUser = useWorkspaceStore((s) => s.currentUser);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const setSidebarOpen = useWorkspaceStore((s) => s.setSidebarOpen);
  const activeView = useWorkspaceStore((s) => s.activeView);
  const activeSessionId = useWorkspaceStore((s) => s.activeSessionId);
  const chatSessions = useWorkspaceStore((s) => s.chatSessions);
  const projectSecrets = useWorkspaceStore((s) => s.projectSecrets);
  const projects = useWorkspaceStore((s) => s.projects);
  const projectLoads = useWorkspaceStore((s) => s.projectLoads);
  const loadProjectSection = useWorkspaceStore((s) => s.loadProjectSection);
  const openProjectsList = useWorkspaceStore((s) => s.openProjectsList);
  const openChatSession = useWorkspaceStore((s) => s.openChatSession);
  const deleteChatSession = useWorkspaceStore((s) => s.deleteChatSession);
  const isAgentResponding = useWorkspaceStore((s) => s.isAgentResponding);
  const logoutUser = useWorkspaceStore((s) => s.logoutUser);
  const themeMode = useWorkspaceStore((s) => s.themeMode);
  const setThemeMode = useWorkspaceStore((s) => s.setThemeMode);

  const [deleteTarget, setDeleteTarget] = useState<ChatSession | null>(null);
  const [logoHovered, setLogoHovered] = useState(false);
  const [logoutDialogOpen, setLogoutDialogOpen] = useState(false);
  const [userPopoverOpen, setUserPopoverOpen] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [groupByProject, setGroupByProject] = useState<boolean>(readInitialGroupHistory);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setUserPopoverOpen(false);
  }, [sidebarOpen]);

  useEffect(() => {
    try {
      window.localStorage.setItem(GROUP_HISTORY_STORAGE_KEY, String(groupByProject));
    } catch {
      // ignore storage errors
    }
  }, [groupByProject]);

  const accountButton = useRef<HTMLButtonElement>(null);
  const historyLoading = projects.some(({ id }) => projectLoads[id]?.sessions === 'loading');
  const historyErrors = projects.filter(({ id }) => projectLoads[id]?.sessions === 'error');

  const getProjectTitle = (projectId: string) =>
    projects.find((p) => p.id === projectId)?.title ?? 'Dự án';

  const groupedSessions = useMemo(() => {
    const groups = new Map<string, ChatSession[]>();
    for (const session of chatSessions) {
      const existing = groups.get(session.projectId);
      if (existing) {
        existing.push(session);
      } else {
        groups.set(session.projectId, [session]);
      }
    }
    return Array.from(groups.entries()).map(([projectId, sessions]) => ({
      projectId,
      sessions,
    }));
  }, [chatSessions]);

  const toggleProjectGroup = (projectId: string) => {
    setCollapsedProjects((prev) => ({
      ...prev,
      [projectId]: !prev[projectId],
    }));
  };

  const renderSessionItem = (session: ChatSession, showProjectName: boolean) => {
    const title = detokenizeText(session.title, projectSecrets[session.projectId] ?? EMPTY_SECRETS);
    const isActive = activeView === 'project-detail' && activeSessionId === session.id;
    return (
      <div key={session.id} className="relative group">
        <button
          type="button"
          title={`${title} — ${getProjectTitle(session.projectId)}`}
          onClick={() => openChatSession(session.id)}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-[8px] text-left transition-colors cursor-pointer ${
            sidebarOpen ? 'justify-start pr-10' : 'justify-center px-0'
          } ${
            isActive
              ? 'bg-[var(--surface-control)] text-[var(--text)]'
              : 'bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)]'
          }`}
        >
          {isActive ? (
            <IconMessageFilled size={17} className="shrink-0 text-[var(--accent-ink)]" />
          ) : (
            <IconMessage size={17} stroke={1.75} className="shrink-0" />
          )}
          {sidebarOpen && (
            <div className="min-w-0 flex-1 flex flex-col">
              <span
                className={`text-[13px] leading-[20px] truncate ${
                  isActive
                    ? 'font-semibold text-[var(--text)]'
                    : 'font-normal text-[var(--text-body)]'
                }`}
              >
                {title}
              </span>
              <span className="text-[12px] leading-[16px] text-[var(--text-muted)] truncate tabular-nums">
                {showProjectName
                  ? `${getProjectTitle(session.projectId)} · ${formatShortDate(session.updatedAt)}`
                  : formatShortDate(session.updatedAt)}
              </span>
            </div>
          )}
        </button>
        {sidebarOpen && (
          <button
            type="button"
            disabled={isAgentResponding}
            title={isAgentResponding ? 'Chờ câu trả lời hoàn tất' : `Xóa phiên ${title}`}
            aria-label={`Xóa phiên ${title}`}
            onClick={() => setDeleteTarget(session)}
            className="absolute right-2 top-1/2 -translate-y-1/2 size-8 shrink-0 rounded-[var(--ds-radius-sm)] p-0 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--destroy-fg)] hover:bg-[var(--destroy-bg)] disabled:opacity-30 cursor-pointer"
          >
            <IconTrash size={15} className="shrink-0" />
          </button>
        )}
      </div>
    );
  };

  return (
    <>
      <aside
        aria-label="Thanh điều hướng chính"
        className={`h-full shrink-0 bg-[var(--surface-panel)] flex flex-col overflow-hidden transition-[width] duration-150 ${
          sidebarOpen ? 'w-[260px]' : 'w-[68px]'
        }`}
      >
        {/* Sidebar Header: horizontal, logo left, text left, layout-sidebar icon right */}
        <div
          className={`h-[64px] shrink-0 flex items-center px-4 ${
            sidebarOpen ? 'justify-between gap-2' : 'justify-center'
          }`}
        >
          {sidebarOpen ? (
            <>
              <button
                type="button"
                onClick={openProjectsList}
                title="deskhive-harness"
                className="flex items-center gap-2 min-w-0 rounded-[8px] py-1 px-1 bg-transparent hover:bg-[var(--surface-card-hover)] transition-colors cursor-pointer"
              >
                <img
                  src="/assets/mesoffice-logo.png"
                  alt="Logo deskhive-harness"
                  className="w-9 h-9 object-contain shrink-0"
                />
                <span className="text-[14px] leading-[24px] font-bold tracking-[-0.01em] text-[var(--text)] whitespace-nowrap truncate">
                  deskhive-harness
                </span>
              </button>
              <button
                type="button"
                aria-label="Thu gọn thanh bên"
                title="Thu gọn thanh bên"
                onClick={() => {
                  setLogoHovered(false);
                  setSidebarOpen(false);
                }}
                className="w-9 h-9 flex items-center justify-center rounded-[8px] bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)] transition-colors shrink-0 cursor-pointer"
              >
                <IconLayoutSidebar size={20} stroke={1.75} />
              </button>
            </>
          ) : (
            /* Collapsed event: hover on app logo transforms to layout-sidebar-right; click expands */
            <button
              type="button"
              aria-label="Mở rộng thanh bên"
              title="Mở rộng thanh bên"
              onMouseEnter={() => setLogoHovered(true)}
              onMouseLeave={() => setLogoHovered(false)}
              onFocus={() => setLogoHovered(true)}
              onBlur={() => setLogoHovered(false)}
              onClick={() => {
                setLogoHovered(false);
                setSidebarOpen(true);
              }}
              className="w-10 h-10 rounded-[10px] bg-transparent hover:bg-[var(--surface-card-hover)] text-[var(--text)] flex items-center justify-center transition-colors cursor-pointer"
            >
              {logoHovered ? (
                <IconLayoutSidebarRight size={20} stroke={1.75} className="text-[var(--text)]" />
              ) : (
                <img
                  src="/assets/mesoffice-logo.png"
                  alt="Logo deskhive-harness"
                  className="w-9 h-9 object-contain"
                />
              )}
            </button>
          )}
        </div>

        {/* Sidebar Content: feature group (no scroll) + chat-session group (scroll enable) */}
        <div className="flex-1 min-h-0 flex flex-col px-3 py-2 gap-4 overflow-hidden">
          {/* group.feature (scroll: disable) */}
          <div className="shrink-0 flex flex-col gap-1">
            <button
              type="button"
              onClick={openProjectsList}
              title="Dự án"
              aria-current={activeView === 'projects' ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-[8px] text-[14px] leading-[20px] font-semibold transition-colors cursor-pointer ${
                sidebarOpen ? 'justify-start pr-10' : 'justify-center px-0'
              } ${
                activeView === 'projects'
                  ? 'bg-[var(--surface-control)] text-[var(--text)]'
                  : 'bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)]'
              }`}
            >
              {activeView === 'projects' ? (
                <IconFoldersFilled size={19} className="shrink-0 text-[var(--accent-ink)]" />
              ) : (
                <IconFolders size={19} stroke={1.75} className="shrink-0" />
              )}
              {sidebarOpen && <span className="whitespace-nowrap truncate">Dự án</span>}
            </button>
            <InboxBell expanded={sidebarOpen} />
          </div>

          {/* group.chat-session (scroll: enable, title: history) */}
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {sidebarOpen && (
              <div className="px-3 pb-2 shrink-0 flex items-center justify-between gap-2">
                <span className="text-[12px] leading-[16px] font-bold tracking-[0.06em] text-[var(--text-muted)]">
                  Lịch sử
                </span>
                <label className="ml-auto inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <span className="text-[12px] leading-[16px] font-medium text-[var(--text-muted)]">
                    Nhóm
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={groupByProject}
                    aria-label="Nhóm lịch sử theo dự án"
                    title="Nhóm lịch sử theo dự án"
                    onClick={() => setGroupByProject((prev) => !prev)}
                    className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      groupByProject
                        ? 'bg-[var(--accent)]'
                        : 'bg-[var(--surface-control-hover)]'
                    }`}
                  >
                    <span
                      className={`inline-block size-[14px] rounded-full transition-transform ${
                        groupByProject
                          ? 'translate-x-[16px] bg-[var(--primary-500)]'
                          : 'translate-x-[2px] bg-[var(--surface)] dark:bg-[var(--text-muted)]'
                      }`}
                    />
                  </button>
                </label>
              </div>
            )}

            <div aria-busy={historyLoading} className="flex-1 min-h-0 scroll-area flex flex-col gap-1 pr-0.5">
              {historyErrors.length > 0 && <button type="button"
                onClick={() => { for (const project of historyErrors) void loadProjectSection(project.id, 'sessions'); }}
                className="min-h-8 px-3 text-left text-xs font-semibold text-[var(--warning-fg)] underline">Tải lại lịch sử chat</button>}
              {chatSessions.length === 0 && historyLoading ? (
                <div role="status" aria-label="Đang tải lịch sử chat" className="space-y-2 px-3 py-2">
                  <span className="skeleton-block block h-8 w-full" /><span className="skeleton-block block h-8 w-full" />
                </div>
              ) : chatSessions.length === 0 ? (
                sidebarOpen ? (
                  <p className="px-3 py-4 text-[13px] leading-[20px] text-[var(--text-muted)]">
                    Chưa có cuộc hội thoại nào. Mở một dự án để bắt đầu.
                  </p>
                ) : null
              ) : sidebarOpen && groupByProject ? (
                <div className="flex flex-col gap-1.5">
                  {groupedSessions.map(({ projectId, sessions }) => {
                    const isExpanded = !collapsedProjects[projectId];
                    const projectTitle = getProjectTitle(projectId);
                    const hasActiveSession =
                      activeView === 'project-detail' &&
                      sessions.some((s) => s.id === activeSessionId);
                    return (
                      <div key={projectId} className="flex flex-col gap-0.5">
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          title={projectTitle}
                          onClick={() => toggleProjectGroup(projectId)}
                          className={`w-full flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] text-left transition-colors cursor-pointer ${
                            hasActiveSession && !isExpanded
                              ? 'bg-[var(--surface-control)] text-[var(--text)]'
                              : 'bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)]'
                          }`}
                        >
                          <IconChevronRight
                            size={15}
                            stroke={2}
                            className={`shrink-0 transition-transform duration-150 ${
                              isExpanded ? 'rotate-90' : 'rotate-0'
                            }`}
                          />
                          <span className="min-w-0 flex-1 text-[12px] leading-[18px] font-semibold truncate text-[var(--text)]">
                            {projectTitle}
                          </span>
                          <span className="text-[11px] leading-[16px] text-[var(--text-muted)] tabular-nums shrink-0">
                            {sessions.length}
                          </span>
                        </button>
                        {isExpanded && (
                          <div className="ml-3 pl-2 border-l border-[var(--divider)] flex flex-col gap-0.5">
                            {sessions.map((session) => renderSessionItem(session, false))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                chatSessions.map((session) => renderSessionItem(session, true))
              )}
            </div>
          </div>
        </div>

        <div className="h-px w-full bg-[var(--divider)] shrink-0" />

        {/* Sidebar Footer: expanded shows avatar + name/role + selector; collapsed shows avatar only; both open popover */}
        <div
          className={`shrink-0 flex items-center ${
            sidebarOpen ? 'p-2.5 justify-between' : 'p-3 justify-center'
          }`}
        >
          <Popover open={userPopoverOpen} onOpenChange={setUserPopoverOpen}>
            <PopoverTrigger asChild>
              {sidebarOpen ? (
                <button
                  type="button"
                  ref={accountButton}
                  aria-label={`Tùy chọn tài khoản ${currentUser.name}`}
                  className="w-full flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-[10px] bg-transparent hover:bg-[var(--surface-card-hover)] transition-colors text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {avatarFailed || !currentUser.avatarUrl ? (
                      <div className="w-9 h-9 rounded-full bg-[var(--surface-control)] text-[var(--accent-ink)] flex items-center justify-center text-[13px] font-bold shrink-0">
                        {currentUser.name.split(/\s+/).slice(-2).map((part) => part[0]).join('').toUpperCase()}
                      </div>
                    ) : (
                      <img
                        src={currentUser.avatarUrl}
                        alt={currentUser.name}
                        referrerPolicy="no-referrer"
                        onError={() => setAvatarFailed(true)}
                        className="w-9 h-9 rounded-full object-cover shrink-0 bg-[var(--surface-control)]"
                      />
                    )}
                    <div className="min-w-0 flex flex-col">
                      <span className="text-[14px] leading-[20px] font-semibold text-[var(--text)] truncate">
                        {currentUser.name}
                      </span>
                      <span className="text-[12px] leading-[16px] text-[var(--text-muted)] truncate">
                        {currentUser.email || currentUser.role}
                      </span>
                    </div>
                  </div>
                  <span className="w-7 h-7 flex items-center justify-center rounded-[6px] text-[var(--text-muted)] shrink-0">
                    <IconSelector size={18} stroke={1.75} />
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  ref={accountButton}
                  aria-label={`Tài khoản ${currentUser.name}`}
                  title={currentUser.name}
                  className="w-10 h-10 rounded-full flex items-center justify-center bg-transparent hover:bg-[var(--surface-card-hover)] transition-colors shrink-0 cursor-pointer"
                >
                  {avatarFailed || !currentUser.avatarUrl ? (
                    <div className="w-9 h-9 rounded-full bg-[var(--surface-control)] text-[var(--accent-ink)] flex items-center justify-center text-[13px] font-bold shrink-0">
                      {currentUser.name.split(/\s+/).slice(-2).map((part) => part[0]).join('').toUpperCase()}
                    </div>
                  ) : (
                    <img
                      src={currentUser.avatarUrl}
                      alt={currentUser.name}
                      referrerPolicy="no-referrer"
                      onError={() => setAvatarFailed(true)}
                      className="w-9 h-9 rounded-full object-cover shrink-0 bg-[var(--surface-control)]"
                    />
                  )}
                </button>
              )}
            </PopoverTrigger>
            <PopoverContent
              side={sidebarOpen ? 'top' : 'right'}
              align={sidebarOpen ? 'center' : 'end'}
              sideOffset={sidebarOpen ? 8 : 10}
              className="w-[236px] p-2 rounded-[12px] bg-[var(--surface)] border-0 elevated-container text-[var(--text)] flex flex-col gap-1.5"
            >
              <div className="px-2.5 py-1.5 flex flex-col">
                <span className="text-[14px] leading-[20px] font-semibold text-[var(--text)] truncate">
                  {currentUser.name}
                </span>
                <span className="text-[12px] leading-[16px] text-[var(--text-muted)] truncate">
                  {currentUser.email || currentUser.role}
                </span>
              </div>

              <div className="h-px w-full bg-[var(--divider)]" />

              <div className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                <span className="text-[13px] leading-[18px] font-medium text-[var(--text-muted)]">
                  Giao diện
                </span>
                <div
                  role="radiogroup"
                  aria-label="Chế độ giao diện"
                  className="inline-flex items-center p-0.5 rounded-[8px] bg-[var(--surface-track)] gap-0.5"
                >
                  {THEME_OPTIONS.map(({ value, label, Icon }) => {
                    const active = themeMode === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-label={label}
                        title={label}
                        onClick={() => setThemeMode(value)}
                        className={`w-7 h-7 rounded-[6px] flex items-center justify-center transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--surface)] dark:bg-[var(--surface-control)] text-[var(--text)] shadow-xs'
                            : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        <Icon size={15} stroke={1.75} />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="h-px w-full bg-[var(--divider)]" />

              <button
                type="button"
                onClick={() => {
                  setUserPopoverOpen(false);
                  setLogoutDialogOpen(true);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[8px] bg-transparent text-[13px] leading-[18px] font-semibold text-[var(--destroy-fg)] hover:bg-[var(--destroy-bg)] hover:text-[var(--destroy-fg-hover)] transition-colors cursor-pointer"
              >
                <IconLogout size={17} stroke={1.75} className="shrink-0" />
                <span>Đăng xuất</span>
              </button>
            </PopoverContent>
          </Popover>
        </div>
      </aside>

      <SafetyConfirmDialog open={logoutDialogOpen} title="Đăng xuất?"
        description="Bạn sẽ cần đăng nhập lại để tiếp tục làm việc."
        confirmLabel="Đăng xuất" busyLabel="Đang đăng xuất…" onOpenChange={setLogoutDialogOpen}
        restoreFocus={() => accountButton.current?.focus()}
        onConfirm={async () => { logoutUser(); return true; }} />
      <ConfirmDeleteDialog open={Boolean(deleteTarget)} title="Xóa phiên chat?"
        description={`Xóa vĩnh viễn “${deleteTarget ? detokenizeText(deleteTarget.title, projectSecrets[deleteTarget.projectId] ?? EMPTY_SECRETS) : ''}” và toàn bộ tin nhắn trong phiên. Dự án và tài nguyên vẫn được giữ lại.`}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        onConfirm={() => deleteTarget ? deleteChatSession(deleteTarget.id) : Promise.resolve(false)} />
    </>
  );
}
