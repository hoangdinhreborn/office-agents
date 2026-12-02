import {
  IconAlertTriangle,
  IconArrowLeft,
  IconBulb,
  IconCalendarEvent,
  IconChevronRight,
  IconFileTypePdf,
  IconMail,
  IconMailForward,
  IconMessage,
  IconNotes,
  IconX,
} from '@tabler/icons-react';
import { Dialog } from 'radix-ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as calendarApi from '../lib/calendar-api';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { detokenizeText, EMPTY_SECRETS } from '../lib/secret-box';
import type {
  CalendarDraftItem,
  ChatEmailDraft,
  ChatSession,
  Project,
  ProjectSecret,
  ResourceItem,
  SolutionOption,
} from '../types/workspace';
import { CalendarDraftDialog } from './CalendarDraftForm';
import { ChatEmailDraftCard } from './ChatEmailDraftCard';
import { CitationMarkdown } from './CitationMarkdown';
import { ReplyMailDialog } from './ReplyMailDialog';

type DraftsTab = 'proposals' | 'calendar';

type DetailView =
  | { kind: 'email'; draftId: string; sessionId: string; sessionTitle: string }
  | { kind: 'solution'; resourceId: string };

interface PendingEmailDraftEntry {
  draft: ChatEmailDraft;
  sessionId: string;
  sessionTitle: string;
  timestamp: string;
}

interface PendingSolutionEntry {
  resource: ResourceItem;
  solutions: SolutionOption[];
}

interface ProjectDraftsDialogProps {
  open: boolean;
  onClose: () => void;
  project: Project;
}

const PAGE_LIMIT = 20;

function formatDateVi(isoDate: string): string {
  if (!isoDate) return '';
  const parts = isoDate.split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : isoDate;
}

function summarizeMarkdownLine(markdown: string, secrets: ProjectSecret[]): string {
  const firstLine = markdown
    .split('\n')
    .map((line) => line.replace(/^[#>*\-\d.\s]+/, '').replace(/\[\[SEC:[A-Z][A-Z0-9_]{2,63}\]\]|[*_`[\]()]/g, (part) => part.startsWith('[[SEC:') ? part : '').trim())
    .find(Boolean);
  if (!firstLine) return '';
  const visible = detokenizeText(firstLine, secrets);
  return visible.length > 96 ? `${visible.slice(0, 95)}…` : visible;
}

function collectPendingEmailDrafts(
  projectId: string,
  chatSessions: ChatSession[]
): PendingEmailDraftEntry[] {
  const entries: PendingEmailDraftEntry[] = [];
  for (const session of chatSessions) {
    if (session.projectId !== projectId) continue;
    for (const msg of session.messages) {
      if (msg.emailDraft && msg.emailDraft.status !== 'sent') {
        entries.push({
          draft: msg.emailDraft,
          sessionId: session.id,
          sessionTitle: session.title || 'Cuộc trò chuyện',
          timestamp: msg.timestamp,
        });
      }
    }
  }
  return entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

function collectPendingSolutions(project: Project): PendingSolutionEntry[] {
  return project.resources
    .filter((resource) => resource.solutions.length > 0 && !resource.repliedAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((resource) => ({ resource, solutions: resource.solutions }));
}

function collectStoreCalendarDrafts(
  project: Project,
  chatSessions: ChatSession[]
): CalendarDraftItem[] {
  const byId = new Map<string, CalendarDraftItem>();
  for (const resource of project.resources) {
    for (const item of resource.scheduleDrafts || []) {
      if (!item.draft.isApproved) byId.set(item.id, item);
    }
  }
  for (const session of chatSessions) {
    if (session.projectId !== project.id) continue;
    for (const msg of session.messages) {
      for (const item of msg.calendarDrafts || []) {
        const existing = byId.get(item.id);
        if (!item.draft.isApproved && (!existing || item.revision >= existing.revision)) {
          byId.set(item.id, item);
        }
      }
    }
  }
  return [...byId.values()];
}

export function countPendingProjectDrafts(
  project: Project,
  chatSessions: ChatSession[]
): number {
  return (
    collectPendingEmailDrafts(project.id, chatSessions).length +
    collectPendingSolutions(project).length +
    collectStoreCalendarDrafts(project, chatSessions).length
  );
}

export function ProjectDraftsDialog({ open, onClose, project }: ProjectDraftsDialogProps) {
  const secrets = useWorkspaceStore((s) => s.projectSecrets[project.id] ?? EMPTY_SECRETS);
  const chatSessions = useWorkspaceStore((s) => s.chatSessions);
  const openChatSession = useWorkspaceStore((s) => s.openChatSession);
  const setRightTabOpen = useWorkspaceStore((s) => s.setRightTabOpen);
  const closePdfViewer = useWorkspaceStore((s) => s.closePdfViewer);
  const setResourceToolbarTab = useWorkspaceStore((s) => s.setResourceToolbarTab);

  const openerRef = useRef<Element | null>(null);
  const [activeTab, setActiveTab] = useState<DraftsTab>('proposals');
  const [detail, setDetail] = useState<DetailView | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_LIMIT);
  const [serverCalendarDrafts, setServerCalendarDrafts] = useState<CalendarDraftItem[] | null>(null);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [calendarDialogDrafts, setCalendarDialogDrafts] = useState<CalendarDraftItem[] | null>(null);
  const [replyTarget, setReplyTarget] = useState<{
    resource: ResourceItem;
    solution: SolutionOption;
    index: number;
  } | null>(null);

  const loadServerCalendarDrafts = useCallback(async () => {
    setCalendarLoading(true);
    setCalendarError(null);
    try {
      const rows = await calendarApi.listProjectDrafts(project.id);
      setServerCalendarDrafts(rows);
    } catch {
      setCalendarError('Chưa đồng bộ được danh sách nháp lịch mới nhất.');
    } finally {
      setCalendarLoading(false);
    }
  }, [project.id]);

  const pendingEmailDrafts = useMemo(
    () => collectPendingEmailDrafts(project.id, chatSessions),
    [project.id, chatSessions]
  );

  const pendingSolutions = useMemo(() => collectPendingSolutions(project), [project]);

  const pendingCalendarDrafts = useMemo(() => {
    const merged = new Map<string, CalendarDraftItem>();
    for (const item of collectStoreCalendarDrafts(project, chatSessions)) {
      merged.set(item.id, item);
    }
    if (serverCalendarDrafts) {
      for (const item of serverCalendarDrafts) {
        if (item.draft.isApproved) {
          merged.delete(item.id);
        } else {
          const existing = merged.get(item.id);
          if (!existing || item.revision >= existing.revision) {
            merged.set(item.id, item);
          }
        }
      }
    }
    return [...merged.values()];
  }, [project, chatSessions, serverCalendarDrafts]);

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement;
    setDetail(null);
    setVisibleLimit(PAGE_LIMIT);
    const proposalTotal =
      collectPendingEmailDrafts(project.id, chatSessions).length +
      collectPendingSolutions(project).length;
    const calendarTotal = collectStoreCalendarDrafts(project, chatSessions).length;
    setActiveTab(proposalTotal === 0 && calendarTotal > 0 ? 'calendar' : 'proposals');
    void loadServerCalendarDrafts();
  }, [open, project.id, loadServerCalendarDrafts]);

  const resourceById = useMemo(
    () => new Map(project.resources.map((resource) => [resource.id, resource])),
    [project.resources]
  );

  const sessionById = useMemo(
    () =>
      new Map(
        chatSessions
          .filter((session) => session.projectId === project.id)
          .map((session) => [session.id, session])
      ),
    [chatSessions, project.id]
  );

  const proposalItems = useMemo(() => {
    const emails = pendingEmailDrafts.map((entry) => ({
      kind: 'email' as const,
      id: `email:${entry.draft.id}`,
      sortKey: entry.timestamp,
      entry,
    }));
    const solutions = pendingSolutions.map((entry) => ({
      kind: 'solution' as const,
      id: `solution:${entry.resource.id}`,
      sortKey: entry.resource.createdAt,
      entry,
    }));
    return [...emails, ...solutions].sort((a, b) => b.sortKey.localeCompare(a.sortKey));
  }, [pendingEmailDrafts, pendingSolutions]);

  const activeEmailDetail = useMemo(() => {
    if (detail?.kind !== 'email') return null;
    return pendingEmailDrafts.find((item) => item.draft.id === detail.draftId) ?? null;
  }, [detail, pendingEmailDrafts]);

  const activeSolutionDetail = useMemo(() => {
    if (detail?.kind !== 'solution') return null;
    return pendingSolutions.find((item) => item.resource.id === detail.resourceId) ?? null;
  }, [detail, pendingSolutions]);

  // Automatically return to list if the inspected draft was just sent/resolved.
  useEffect(() => {
    if (detail?.kind === 'email' && !activeEmailDetail) setDetail(null);
    if (detail?.kind === 'solution' && !activeSolutionDetail) setDetail(null);
  }, [detail, activeEmailDetail, activeSolutionDetail]);

  const handleOpenResourceSolution = (resourceId: string) => {
    closePdfViewer();
    setRightTabOpen(true);
    setResourceToolbarTab(resourceId, 'solution');
    onClose();
  };

  const proposalCount = proposalItems.length;
  const calendarCount = pendingCalendarDrafts.length;

  const visibleProposals = proposalItems.slice(0, visibleLimit);
  const visibleCalendar = pendingCalendarDrafts.slice(0, visibleLimit);

  const showCalendarSkeleton =
    activeTab === 'calendar' && calendarLoading && pendingCalendarDrafts.length === 0;

  return (
    <>
      <Dialog.Root
        open={open && !calendarDialogDrafts && !replyTarget}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !calendarDialogDrafts && !replyTarget) onClose();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-[var(--overlay-backdrop)]" />
          <Dialog.Content
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (openerRef.current instanceof HTMLElement) openerRef.current.focus();
            }}
            onEscapeKeyDown={(event) => {
              if (calendarDialogDrafts || replyTarget) {
                event.preventDefault();
                return;
              }
              if (detail) {
                event.preventDefault();
                setDetail(null);
              }
            }}
            className="fixed left-1/2 top-1/2 z-40 w-[calc(100%-2rem)] max-w-[600px] h-[min(560px,82dvh)] -translate-x-1/2 -translate-y-1/2 rounded-[var(--ds-radius-xl)] bg-[var(--surface)] text-[var(--text)] elevated-container flex flex-col overflow-hidden"
          >
            {/* Canonical Center Header: Title-only (or Back + detail title) */}
            <div className="flex items-center justify-between gap-2 px-6 py-4 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                {detail && (
                  <button
                    type="button"
                    aria-label="Quay lại danh sách bản nháp"
                    onClick={() => setDetail(null)}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--ds-radius-sm)] bg-transparent p-0 text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)] transition-colors cursor-pointer"
                  >
                    <IconArrowLeft size={18} stroke={1.8} className="shrink-0" />
                  </button>
                )}
                <Dialog.Title className="text-[18px] leading-[24px] font-semibold text-[var(--text)] truncate">
                  {detail?.kind === 'email'
                    ? 'Rà soát nháp email'
                    : detail?.kind === 'solution'
                      ? 'Chọn phương án đề xuất'
                      : 'Bản nháp'}
                </Dialog.Title>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Đóng bản nháp"
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-[var(--ds-radius-sm)] bg-transparent p-0 text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)] transition-colors cursor-pointer"
                >
                  <IconX size={19} stroke={1.75} className="shrink-0" />
                </button>
              </Dialog.Close>
            </div>

            <div className="h-px w-full bg-[var(--divider)] shrink-0" />

            {/* List View vs. Details-on-Demand View */}
            {!detail ? (
              <>
                <div className="px-6 pt-4 pb-2 shrink-0">
                  <div
                    role="tablist"
                    aria-label="Loại bản nháp"
                    className="flex items-center gap-1 p-1 rounded-[var(--ds-radius-sm)] bg-[var(--surface-track)]"
                  >
                    {(
                      [
                        { id: 'proposals', label: 'Đề xuất', count: proposalCount },
                        { id: 'calendar', label: 'Lịch chưa chốt', count: calendarCount },
                      ] as const
                    ).map((tab) => {
                      const isActive = activeTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => {
                            setActiveTab(tab.id);
                            setVisibleLimit(PAGE_LIMIT);
                          }}
                          className={`flex-1 h-9 px-3 rounded-[var(--ds-radius-xs)] text-[13px] leading-[18px] font-semibold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer ${
                            isActive
                              ? 'bg-[var(--surface)] text-[var(--text)]'
                              : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          <span>{tab.label}</span>
                          {tab.count > 0 && (
                            <span className="text-[12px] font-semibold text-[var(--text-muted)] tabular-nums">
                              ({tab.count})
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Single Scroll Owner with focus-bleed clearance */}
                <div
                  className="flex-1 min-h-0 scroll-area px-6 py-3"
                  aria-busy={showCalendarSkeleton}
                >
                  <div className="-mx-1.5 px-1.5 min-h-full flex flex-col gap-2">
                    {activeTab === 'calendar' && calendarError && (
                      <div
                        role="alert"
                        className="rounded-[var(--ds-radius-md)] bg-[var(--warning-bg)] text-[var(--warning-fg)] px-3.5 py-2.5 flex items-center justify-between gap-3 text-[13px]"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <IconAlertTriangle size={16} stroke={1.8} className="shrink-0" />
                          <span className="truncate">{calendarError}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => void loadServerCalendarDrafts()}
                          className="text-[13px] font-semibold underline shrink-0 cursor-pointer"
                        >
                          Thử lại
                        </button>
                      </div>
                    )}

                    {/* TAB 1: Đề xuất (compact rows only — details mount on demand) */}
                    {activeTab === 'proposals' && (
                      proposalItems.length === 0 ? (
                        <div className="flex-1 py-12 flex flex-col items-center justify-center text-center gap-2">
                          <IconNotes size={24} stroke={1.6} className="text-[var(--text-muted)]" />
                          <p className="text-[14px] font-semibold text-[var(--text)]">
                            Chưa có bản nháp đề xuất nào
                          </p>
                          <p className="text-[13px] text-[var(--text-muted)]">
                            Nháp email từ hội thoại và phương án đề xuất chưa phản hồi sẽ hiện tại đây.
                          </p>
                        </div>
                      ) : (
                        <>
                          {visibleProposals.map((item) => {
                            if (item.kind === 'email') {
                              const { draft, sessionId, sessionTitle } = item.entry;
                              const isException =
                                draft.status === 'failed' ||
                                draft.status === 'uncertain' ||
                                draft.status === 'sending';
                              const recipientSummary = draft.all_project_members
                                ? '@all'
                                : draft.to.length > 0
                                  ? draft.to.slice(0, 2).join(', ') +
                                    (draft.to.length > 2 ? ` +${draft.to.length - 2}` : '')
                                  : 'Chưa có người nhận';

                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() =>
                                    setDetail({
                                      kind: 'email',
                                      draftId: draft.id,
                                      sessionId,
                                      sessionTitle,
                                    })
                                  }
                                  className="w-full text-left rounded-[var(--ds-radius-md)] bg-[var(--surface-recessed)] hover:bg-[var(--surface-card-hover)] px-4 py-3 flex items-center gap-3 transition-colors cursor-pointer"
                                >
                                  <IconMailForward
                                    size={18}
                                    stroke={1.75}
                                    className="text-[var(--text-muted)] shrink-0"
                                  />
                                  <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                                    <span className="text-[14px] leading-[20px] font-semibold text-[var(--text)] truncate">
                                      {detokenizeText(draft.subject, secrets) || 'Nháp email chưa có tiêu đề'}
                                    </span>
                                    <span className="text-[12px] leading-[16px] text-[var(--text-muted)] truncate">
                                      Nháp email · {recipientSummary}
                                    </span>
                                  </div>
                                  {isException && (
                                    <span className="px-2 py-0.5 rounded-[var(--ds-radius-xs)] bg-[var(--warning-bg)] text-[var(--warning-fg)] text-[12px] leading-[16px] font-semibold whitespace-nowrap shrink-0">
                                      {draft.status === 'failed' ? 'Gửi lỗi' : 'Chờ xác nhận'}
                                    </span>
                                  )}
                                  <IconChevronRight
                                    size={16}
                                    stroke={1.8}
                                    className="text-[var(--text-muted)] shrink-0"
                                  />
                                </button>
                              );
                            }

                            const { resource, solutions } = item.entry;
                            const title = resource.type === 'mail' ? resource.subject : resource.fileName;
                            const excerpt = summarizeMarkdownLine(solutions[0]?.titleMarkdown || '', secrets);

                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => {
                                  if (solutions.length === 1) {
                                    setReplyTarget({ resource, solution: solutions[0], index: 0 });
                                  } else {
                                    setDetail({ kind: 'solution', resourceId: resource.id });
                                  }
                                }}
                                className="w-full text-left rounded-[var(--ds-radius-md)] bg-[var(--surface-recessed)] hover:bg-[var(--surface-card-hover)] px-4 py-3 flex items-center gap-3 transition-colors cursor-pointer"
                              >
                                <IconBulb
                                  size={18}
                                  stroke={1.75}
                                  className="text-[var(--text-muted)] shrink-0"
                                />
                                <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                                  <span className="text-[14px] leading-[20px] font-semibold text-[var(--text)] truncate">
                                    {title}
                                  </span>
                                  <span className="text-[12px] leading-[16px] text-[var(--text-muted)] truncate tabular-nums">
                                    {solutions.length} phương án{excerpt ? ` · ${excerpt}` : ''}
                                  </span>
                                </div>
                                <IconChevronRight
                                  size={16}
                                  stroke={1.8}
                                  className="text-[var(--text-muted)] shrink-0"
                                />
                              </button>
                            );
                          })}

                          {proposalItems.length > visibleLimit && (
                            <button
                              type="button"
                              onClick={() => setVisibleLimit((n) => n + PAGE_LIMIT)}
                              className="self-center mt-1 h-8 px-3 rounded-[var(--ds-radius-sm)] bg-transparent text-[13px] font-semibold text-[var(--accent-ink)] hover:underline cursor-pointer"
                            >
                              Xem thêm ({proposalItems.length - visibleLimit} mục)
                            </button>
                          )}
                        </>
                      )
                    )}

                    {/* TAB 2: Lịch chưa chốt */}
                    {activeTab === 'calendar' && (
                      showCalendarSkeleton ? (
                        <div className="flex flex-col gap-2" role="status" aria-live="polite">
                          <span className="sr-only">Đang tải danh sách lịch chưa chốt…</span>
                          {[0, 1, 2].map((index) => (
                            <div
                              key={index}
                              aria-hidden="true"
                              className="rounded-[var(--ds-radius-md)] bg-[var(--surface-recessed)] px-4 py-3 flex items-center gap-3"
                            >
                              <span className="skeleton-block size-5 shrink-0" />
                              <div className="flex-1 flex flex-col gap-1.5">
                                <span className="skeleton-block h-4 w-3/5" />
                                <span className="skeleton-block h-3 w-2/5" />
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : pendingCalendarDrafts.length === 0 ? (
                        <div className="flex-1 py-12 flex flex-col items-center justify-center text-center gap-2">
                          <IconCalendarEvent size={24} stroke={1.6} className="text-[var(--text-muted)]" />
                          <p className="text-[14px] font-semibold text-[var(--text)]">
                            Không có lịch nào chưa chốt
                          </p>
                          <p className="text-[13px] text-[var(--text-muted)]">
                            Các lịch hẹn trích xuất từ chat, email hoặc PDF chưa duyệt sẽ hiển thị tại đây.
                          </p>
                        </div>
                      ) : (
                        <>
                          {visibleCalendar.map((item) => {
                            const sourceResource = item.resourceId ? resourceById.get(item.resourceId) : null;
                            const sourceSession = item.sessionId ? sessionById.get(item.sessionId) : null;
                            const timeLabel = item.draft.allDay
                              ? 'Cả ngày'
                              : item.draft.startTime
                                ? `${item.draft.startTime}${item.draft.endTime ? `–${item.draft.endTime}` : ''}`
                                : 'Thiếu giờ';
                            const sourceName = sourceResource
                              ? sourceResource.type === 'mail'
                                ? sourceResource.subject
                                : sourceResource.fileName
                              : detokenizeText(sourceSession?.title || '', secrets);
                            const exceptionLabel = item.eventId
                              ? 'Chờ xác nhận'
                              : item.draft.needsConfirmation
                                ? 'Cần bổ sung'
                                : null;

                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() =>
                                  setCalendarDialogDrafts([
                                    item,
                                    ...pendingCalendarDrafts.filter((row) => row.id !== item.id),
                                  ])
                                }
                                className="w-full text-left rounded-[var(--ds-radius-md)] bg-[var(--surface-recessed)] hover:bg-[var(--surface-card-hover)] px-4 py-3 flex items-center gap-3 transition-colors cursor-pointer"
                              >
                                <IconCalendarEvent
                                  size={18}
                                  stroke={1.75}
                                  className="text-[var(--text-muted)] shrink-0"
                                />
                                <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                                  <span className="text-[14px] leading-[20px] font-semibold text-[var(--text)] truncate">
                                    {detokenizeText(item.draft.title, secrets) || 'Nháp lịch chưa có tiêu đề'}
                                  </span>
                                  <span className="text-[12px] leading-[16px] text-[var(--text-muted)] truncate tabular-nums">
                                    {item.draft.date ? formatDateVi(item.draft.date) : 'Chưa có ngày'} · {timeLabel}
                                    {sourceName ? ` · ${sourceName}` : ''}
                                  </span>
                                </div>
                                {exceptionLabel && (
                                  <span className="px-2 py-0.5 rounded-[var(--ds-radius-xs)] bg-[var(--warning-bg)] text-[var(--warning-fg)] text-[12px] leading-[16px] font-semibold whitespace-nowrap shrink-0">
                                    {exceptionLabel}
                                  </span>
                                )}
                                <IconChevronRight
                                  size={16}
                                  stroke={1.8}
                                  className="text-[var(--text-muted)] shrink-0"
                                />
                              </button>
                            );
                          })}

                          {pendingCalendarDrafts.length > visibleLimit && (
                            <button
                              type="button"
                              onClick={() => setVisibleLimit((n) => n + PAGE_LIMIT)}
                              className="self-center mt-1 h-8 px-3 rounded-[var(--ds-radius-sm)] bg-transparent text-[13px] font-semibold text-[var(--accent-ink)] hover:underline cursor-pointer"
                            >
                              Xem thêm ({pendingCalendarDrafts.length - visibleLimit} lịch)
                            </button>
                          )}
                        </>
                      )
                    )}
                  </div>
                </div>
              </>
            ) : detail.kind === 'email' && activeEmailDetail ? (
              /* Details-on-Demand: Single Email Draft Editor */
              <div className="flex-1 min-h-0 scroll-area px-6 py-4">
                <div className="-mx-1.5 px-1.5 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <IconMessage size={14} className="shrink-0" />
                      <span className="truncate">{detokenizeText(activeEmailDetail.sessionTitle, secrets)}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        openChatSession(activeEmailDetail.sessionId);
                        onClose();
                      }}
                      className="text-[12px] font-semibold text-[var(--accent-ink)] hover:underline shrink-0 cursor-pointer"
                    >
                      Mở hội thoại
                    </button>
                  </div>
                  <ChatEmailDraftCard
                    draft={activeEmailDetail.draft}
                    projectId={project.id}
                    embedded
                  />
                </div>
              </div>
            ) : detail.kind === 'solution' && activeSolutionDetail ? (
              /* Details-on-Demand: Choose among a single resource's proposed solutions */
              <div className="flex-1 min-h-0 scroll-area px-6 py-4">
                <div className="-mx-1.5 px-1.5 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2 text-[13px]">
                    <span className="inline-flex items-center gap-2 min-w-0 font-semibold text-[var(--text)]">
                      {activeSolutionDetail.resource.type === 'pdf' ? (
                        <IconFileTypePdf size={16} className="text-[var(--destroy-500)] shrink-0" />
                      ) : (
                        <IconMail size={16} className="text-[var(--text-muted)] shrink-0" />
                      )}
                      <span className="truncate">
                        {activeSolutionDetail.resource.type === 'mail'
                          ? activeSolutionDetail.resource.subject
                          : activeSolutionDetail.resource.fileName}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => handleOpenResourceSolution(activeSolutionDetail.resource.id)}
                      className="text-[12px] font-semibold text-[var(--accent-ink)] hover:underline shrink-0 cursor-pointer"
                    >
                      Mở trong Tài nguyên
                    </button>
                  </div>

                  <div className="flex flex-col gap-2.5">
                    {activeSolutionDetail.solutions.map((solution, idx) => (
                      <div
                        key={solution.id}
                        className="rounded-[var(--ds-radius-md)] bg-[var(--surface-recessed)] p-4 flex flex-col gap-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[14px] font-semibold text-[var(--text)]">
                            Giải pháp {idx + 1}
                          </span>
                          {idx === 0 && (
                            <span className="px-2 py-0.5 rounded-[var(--ds-radius-xs)] bg-[var(--surface-control)] text-[var(--accent-ink)] text-[12px] font-semibold">
                              Đề xuất
                            </span>
                          )}
                        </div>
                        <CitationMarkdown
                          content={solution.titleMarkdown}
                          project={project}
                          targetResourceId={activeSolutionDetail.resource.id}
                          compact
                        />
                        <div className="flex justify-end pt-1">
                          <button
                            type="button"
                            onClick={() =>
                              setReplyTarget({
                                resource: activeSolutionDetail.resource,
                                solution,
                                index: idx,
                              })
                            }
                            className={`h-9 px-3.5 rounded-[var(--ds-radius-sm)] text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                              idx === 0
                                ? 'bg-[var(--accent)] text-[var(--primary-500)] hover:bg-[var(--accent-hover)]'
                                : 'bg-transparent border border-[var(--border)] text-[var(--text)] hover:border-[var(--border-hover)]'
                            }`}
                          >
                            <IconMailForward size={15} stroke={1.8} className="shrink-0" />
                            <span>Chọn &amp; soạn phản hồi</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Sub-dialog: Calendar review & approval */}
      {calendarDialogDrafts && (
        <CalendarDraftDialog
          projectId={project.id}
          drafts={calendarDialogDrafts}
          onClose={() => {
            setCalendarDialogDrafts(null);
            void loadServerCalendarDrafts();
          }}
        />
      )}

      {/* Sub-dialog: Reply mail for a proposed solution */}
      {replyTarget && (
        <ReplyMailDialog
          open={Boolean(replyTarget)}
          onClose={() => setReplyTarget(null)}
          project={project}
          resource={replyTarget.resource}
          solution={replyTarget.solution}
          solutionIndex={replyTarget.index}
        />
      )}
    </>
  );
}
