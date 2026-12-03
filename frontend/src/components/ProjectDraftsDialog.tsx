import {
  IconAlertTriangle,
  IconArrowLeft,
  IconBulb,
  IconCalendarEvent,
  IconCheck,
  IconChevronRight,
  IconFileTypePdf,
  IconMail,
  IconMailForward,
  IconMessage,
  IconNotes,
  IconTrash,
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
import { ConfirmDeleteDialog } from './ConfirmDeleteDialog';
import { ReplyMailDialog } from './ReplyMailDialog';

type DraftsTab = 'proposals' | 'calendar';

type DetailView =
  | { kind: 'email'; draftId: string; sessionId: string; sessionTitle: string }
  | { kind: 'solution'; resourceId: string; focusSolutionId?: string };

type DeleteTarget =
  | { kind: 'email'; id: string; label: string }
  | { kind: 'solution'; id: string; label: string }
  | { kind: 'calendar'; id: string; label: string };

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
  initialResourceId?: string;
  initialSolutionId?: string;
  initialTab?: DraftsTab;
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

export function ProjectDraftsDialog({
  open,
  onClose,
  project,
  initialResourceId,
  initialSolutionId,
  initialTab,
}: ProjectDraftsDialogProps) {
  const secrets = useWorkspaceStore((s) => s.projectSecrets[project.id] ?? EMPTY_SECRETS);
  const chatSessions = useWorkspaceStore((s) => s.chatSessions);
  const openChatSession = useWorkspaceStore((s) => s.openChatSession);
  const setRightTabOpen = useWorkspaceStore((s) => s.setRightTabOpen);
  const closePdfViewer = useWorkspaceStore((s) => s.closePdfViewer);
  const setResourceToolbarTab = useWorkspaceStore((s) => s.setResourceToolbarTab);
  const deleteCalendarDraft = useWorkspaceStore((s) => s.deleteCalendarDraft);
  const deleteChatEmailDraft = useWorkspaceStore((s) => s.deleteChatEmailDraft);
  const deleteResourceSolutions = useWorkspaceStore((s) => s.deleteResourceSolutions);
  const addToast = useWorkspaceStore((s) => s.addToast);

  const openerRef = useRef<Element | null>(null);
  const focusedSolutionRef = useRef<HTMLDivElement | null>(null);
  const [activeTab, setActiveTab] = useState<DraftsTab>('proposals');
  const [detail, setDetail] = useState<DetailView | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_LIMIT);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteTargets, setDeleteTargets] = useState<DeleteTarget[] | null>(null);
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
    setSelectedIds([]);
    setDeleteTargets(null);
    setVisibleLimit(PAGE_LIMIT);
    if (initialResourceId) {
      setActiveTab('proposals');
      setDetail({ kind: 'solution', resourceId: initialResourceId, focusSolutionId: initialSolutionId });
    } else {
      setDetail(null);
      const proposalTotal =
        collectPendingEmailDrafts(project.id, chatSessions).length +
        collectPendingSolutions(project).length;
      const calendarTotal = collectStoreCalendarDrafts(project, chatSessions).length;
      setActiveTab(initialTab ?? (proposalTotal === 0 && calendarTotal > 0 ? 'calendar' : 'proposals'));
    }
    void loadServerCalendarDrafts();
  }, [open, project.id, initialResourceId, initialSolutionId, initialTab, loadServerCalendarDrafts]);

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
    const resource = project.resources.find((item) => item.id === detail.resourceId);
    if (!resource || resource.solutions.length === 0) return null;
    return { resource, solutions: resource.solutions };
  }, [detail, project.resources]);

  useEffect(() => {
    if (detail?.kind === 'solution' && detail.focusSolutionId && focusedSolutionRef.current) {
      focusedSolutionRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [detail]);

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

  const currentTabIds = useMemo(
    () =>
      activeTab === 'proposals'
        ? proposalItems.map((item) => item.id)
        : pendingCalendarDrafts.map((item) => `calendar:${item.id}`),
    [activeTab, proposalItems, pendingCalendarDrafts]
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedInTabCount = useMemo(
    () => currentTabIds.filter((id) => selectedSet.has(id)).length,
    [currentTabIds, selectedSet]
  );
  const allInTabSelected = currentTabIds.length > 0 && selectedInTabCount === currentTabIds.length;

  const toggleSelectItem = (key: string) => {
    setSelectedIds((prev) =>
      prev.includes(key) ? prev.filter((id) => id !== key) : [...prev, key]
    );
  };

  const toggleSelectAllInTab = () => {
    if (allInTabSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(currentTabIds);
    }
  };

  const buildSelectedDeleteTargets = (): DeleteTarget[] => {
    const targets: DeleteTarget[] = [];
    if (activeTab === 'proposals') {
      for (const item of proposalItems) {
        if (!selectedSet.has(item.id)) continue;
        if (item.kind === 'email') {
          targets.push({
            kind: 'email',
            id: item.entry.draft.id,
            label: detokenizeText(item.entry.draft.subject, secrets) || 'Nháp email chưa có tiêu đề',
          });
        } else {
          const title =
            item.entry.resource.type === 'mail'
              ? item.entry.resource.subject
              : item.entry.resource.fileName;
          targets.push({ kind: 'solution', id: item.entry.resource.id, label: title });
        }
      }
    } else {
      for (const item of pendingCalendarDrafts) {
        if (!selectedSet.has(`calendar:${item.id}`)) continue;
        targets.push({
          kind: 'calendar',
          id: item.id,
          label: detokenizeText(item.draft.title, secrets) || 'Nháp lịch chưa có tiêu đề',
        });
      }
    }
    return targets;
  };

  const confirmDeleteTargets = async (): Promise<boolean> => {
    if (!deleteTargets || deleteTargets.length === 0) return false;
    let deletedCount = 0;
    const deletedCalendarIds = new Set<string>();
    const deletedKeys = new Set<string>();
    for (const target of deleteTargets) {
      let ok = false;
      if (target.kind === 'email') {
        ok = await deleteChatEmailDraft(project.id, target.id);
        if (ok) deletedKeys.add(`email:${target.id}`);
      } else if (target.kind === 'solution') {
        ok = await deleteResourceSolutions(project.id, target.id);
        if (ok) deletedKeys.add(`solution:${target.id}`);
      } else {
        ok = await deleteCalendarDraft(project.id, target.id);
        if (ok) {
          deletedCalendarIds.add(target.id);
          deletedKeys.add(`calendar:${target.id}`);
        }
      }
      if (ok) deletedCount += 1;
    }
    if (deletedCalendarIds.size > 0) {
      setServerCalendarDrafts((prev) =>
        prev ? prev.filter((item) => !deletedCalendarIds.has(item.id)) : prev
      );
    }
    if (deletedKeys.size > 0) {
      setSelectedIds((prev) => prev.filter((id) => !deletedKeys.has(id)));
    }
    if (deletedCount > 0) {
      addToast(
        'success',
        deletedCount === 1
          ? `Đã xóa bản nháp “${deleteTargets[0].label}”.`
          : `Đã xóa ${deletedCount} bản nháp.`
      );
    }
    return deletedCount === deleteTargets.length;
  };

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
              if (calendarDialogDrafts || replyTarget || deleteTargets) {
                event.preventDefault();
                return;
              }
              if (detail) {
                event.preventDefault();
                setDetail(null);
              }
            }}
            className="fixed left-1/2 top-1/2 z-40 w-[calc(100%-2rem)] max-w-[780px] h-[min(680px,86dvh)] -translate-x-1/2 -translate-y-1/2 rounded-[var(--ds-radius-xl)] bg-[var(--surface)] text-[var(--text)] elevated-container flex flex-col overflow-hidden"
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
                            setSelectedIds([]);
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

                  {currentTabIds.length > 0 && (
                    <div className="mt-3 flex items-center justify-between gap-2 min-h-[32px]">
                      <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={allInTabSelected}
                          onChange={toggleSelectAllInTab}
                          className="w-4 h-4 accent-[#14213D] dark:accent-[#A8B5CE] shrink-0 cursor-pointer"
                        />
                        <span className="text-[12px] leading-[16px] font-semibold text-[var(--text-body)] tabular-nums">
                          {selectedInTabCount > 0
                            ? `Đã chọn ${selectedInTabCount}/${currentTabIds.length}`
                            : 'Chọn tất cả'}
                        </span>
                      </label>

                      {selectedInTabCount > 0 && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedIds([])}
                            className="h-8 px-2.5 rounded-[var(--ds-radius-xs)] bg-transparent text-[12px] font-semibold text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-card-hover)] transition-colors cursor-pointer"
                          >
                            Bỏ chọn
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTargets(buildSelectedDeleteTargets())}
                            className="h-8 px-3 rounded-[var(--ds-radius-xs)] bg-[var(--destroy-bg)] text-[var(--destroy-fg)] hover:text-[var(--destroy-fg-hover)] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <IconTrash size={14} stroke={1.8} className="shrink-0" />
                            <span>Xóa đã chọn ({selectedInTabCount})</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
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

                              const draftTitle = detokenizeText(draft.subject, secrets) || 'Nháp email chưa có tiêu đề';
                              const isSelected = selectedSet.has(item.id);
                              return (
                                <div
                                  key={item.id}
                                  className={`group rounded-[var(--ds-radius-md)] px-3.5 py-2.5 flex items-center gap-2.5 transition-colors ${
                                    isSelected
                                      ? 'bg-[var(--surface-control)]'
                                      : 'bg-[var(--surface-recessed)] hover:bg-[var(--surface-card-hover)]'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    aria-label={`Chọn nháp email ${draftTitle}`}
                                    onChange={() => toggleSelectItem(item.id)}
                                    className="w-4 h-4 accent-[#14213D] dark:accent-[#A8B5CE] shrink-0 cursor-pointer"
                                  />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDetail({
                                        kind: 'email',
                                        draftId: draft.id,
                                        sessionId,
                                        sessionTitle,
                                      })
                                    }
                                    className="min-w-0 flex-1 text-left flex items-center gap-3 py-0.5 bg-transparent cursor-pointer"
                                  >
                                    <IconMailForward
                                      size={18}
                                      stroke={1.75}
                                      className="text-[var(--text-muted)] shrink-0"
                                    />
                                    <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                                      <span className="text-[14px] leading-[20px] font-semibold text-[var(--text)] truncate">
                                        {draftTitle}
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
                                  <button
                                    type="button"
                                    aria-label={`Xóa nháp email ${draftTitle}`}
                                    title="Xóa nháp email"
                                    onClick={() =>
                                      setDeleteTargets([{ kind: 'email', id: draft.id, label: draftTitle }])
                                    }
                                    className="size-8 rounded-[var(--ds-radius-sm)] p-0 flex items-center justify-center shrink-0 transition-all cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100 bg-transparent text-[var(--text-muted)] hover:bg-[var(--destroy-bg)] hover:text-[var(--destroy-fg)]"
                                  >
                                    <IconTrash size={16} stroke={1.75} className="shrink-0" />
                                  </button>
                                </div>
                              );
                            }

                            const { resource, solutions } = item.entry;
                            const title = resource.type === 'mail' ? resource.subject : resource.fileName;
                            const excerpt = summarizeMarkdownLine(solutions[0]?.titleMarkdown || '', secrets);
                            const isSelected = selectedSet.has(item.id);

                            return (
                              <div
                                key={item.id}
                                className={`group rounded-[var(--ds-radius-md)] px-3.5 py-2.5 flex items-center gap-2.5 transition-colors ${
                                  isSelected
                                    ? 'bg-[var(--surface-control)]'
                                    : 'bg-[var(--surface-recessed)] hover:bg-[var(--surface-card-hover)]'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  aria-label={`Chọn đề xuất ${title}`}
                                  onChange={() => toggleSelectItem(item.id)}
                                  className="w-4 h-4 accent-[#14213D] dark:accent-[#A8B5CE] shrink-0 cursor-pointer"
                                />
                                <button
                                  type="button"
                                  onClick={() => setDetail({ kind: 'solution', resourceId: resource.id })}
                                  className="min-w-0 flex-1 text-left flex items-center gap-3 py-0.5 bg-transparent cursor-pointer"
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
                                <button
                                  type="button"
                                  aria-label={`Xóa phương án đề xuất của ${title}`}
                                  title="Xóa phương án đề xuất"
                                  onClick={() =>
                                    setDeleteTargets([{ kind: 'solution', id: resource.id, label: title }])
                                  }
                                  className="size-8 rounded-[var(--ds-radius-sm)] p-0 flex items-center justify-center shrink-0 transition-all cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100 bg-transparent text-[var(--text-muted)] hover:bg-[var(--destroy-bg)] hover:text-[var(--destroy-fg)]"
                                >
                                  <IconTrash size={16} stroke={1.75} className="shrink-0" />
                                </button>
                              </div>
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

                            const calendarKey = `calendar:${item.id}`;
                            const draftTitle = detokenizeText(item.draft.title, secrets) || 'Nháp lịch chưa có tiêu đề';
                            const isSelected = selectedSet.has(calendarKey);

                            return (
                              <div
                                key={item.id}
                                className={`group rounded-[var(--ds-radius-md)] px-3.5 py-2.5 flex items-center gap-2.5 transition-colors ${
                                  isSelected
                                    ? 'bg-[var(--surface-control)]'
                                    : 'bg-[var(--surface-recessed)] hover:bg-[var(--surface-card-hover)]'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  aria-label={`Chọn nháp lịch ${draftTitle}`}
                                  onChange={() => toggleSelectItem(calendarKey)}
                                  className="w-4 h-4 accent-[#14213D] dark:accent-[#A8B5CE] shrink-0 cursor-pointer"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCalendarDialogDrafts([
                                      item,
                                      ...pendingCalendarDrafts.filter((row) => row.id !== item.id),
                                    ])
                                  }
                                  className="min-w-0 flex-1 text-left flex items-center gap-3 py-0.5 bg-transparent cursor-pointer"
                                >
                                  <IconCalendarEvent
                                    size={18}
                                    stroke={1.75}
                                    className="text-[var(--text-muted)] shrink-0"
                                  />
                                  <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                                    <span className="text-[14px] leading-[20px] font-semibold text-[var(--text)] truncate">
                                      {draftTitle}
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
                                <button
                                  type="button"
                                  aria-label={`Xóa nháp lịch ${draftTitle}`}
                                  title="Xóa nháp lịch"
                                  onClick={() =>
                                    setDeleteTargets([{ kind: 'calendar', id: item.id, label: draftTitle }])
                                  }
                                  className="size-8 rounded-[var(--ds-radius-sm)] p-0 flex items-center justify-center shrink-0 transition-all cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100 bg-transparent text-[var(--text-muted)] hover:bg-[var(--destroy-bg)] hover:text-[var(--destroy-fg)]"
                                >
                                  <IconTrash size={16} stroke={1.75} className="shrink-0" />
                                </button>
                              </div>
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

                  <div className="flex flex-col gap-3">
                    {activeSolutionDetail.solutions.map((solution, idx) => {
                      const isOptimal = idx === 0;
                      const isChosen = activeSolutionDetail.resource.selectedSolutionId === solution.id;
                      const isFocused = detail.focusSolutionId === solution.id;
                      return (
                        <div
                          key={solution.id}
                          ref={isFocused ? focusedSolutionRef : undefined}
                          className={`rounded-[var(--ds-radius-md)] bg-[var(--surface-recessed)] p-4 flex flex-col gap-3 ${
                            isFocused
                              ? 'ring-1 ring-[var(--accent)]'
                              : isChosen
                                ? 'ring-1 ring-[var(--success-fg)]/45'
                                : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[15px] leading-[22px] font-bold text-[var(--text)]">
                              Giải pháp {idx + 1}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {isChosen && (
                                <span className="px-2 py-0.5 rounded-[var(--ds-radius-xs)] bg-[var(--success-bg)] text-[var(--success-fg)] text-[12px] leading-[16px] font-semibold inline-flex items-center gap-1 whitespace-nowrap">
                                  <IconCheck size={12} stroke={2.25} />
                                  <span>Đã gửi</span>
                                </span>
                              )}
                              {isOptimal && (
                                <span className="px-2 py-0.5 rounded-[var(--ds-radius-xs)] bg-[var(--surface-control)] text-[var(--accent-ink)] text-[12px] leading-[16px] font-semibold whitespace-nowrap">
                                  Đề xuất
                                </span>
                              )}
                            </div>
                          </div>
                          <CitationMarkdown
                            content={solution.titleMarkdown}
                            project={project}
                            targetResourceId={activeSolutionDetail.resource.id}
                            compact
                          />
                          {solution.prosConsMarkdown?.trim() && (
                            <>
                              <div className="h-px w-full bg-[var(--divider)]" />
                              <div className="flex flex-col gap-1.5">
                                <span className="text-[12px] leading-[16px] font-bold tracking-[0.04em] text-[var(--text-muted)]">
                                  Ưu &amp; nhược điểm
                                </span>
                                <CitationMarkdown
                                  content={solution.prosConsMarkdown}
                                  project={project}
                                  targetResourceId={activeSolutionDetail.resource.id}
                                  compact
                                />
                              </div>
                            </>
                          )}
                          <div className="flex justify-end pt-1 border-t border-[var(--divider)]">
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
                                isChosen
                                  ? 'bg-[var(--surface-control)] text-[var(--text)] hover:bg-[var(--surface-card-hover)]'
                                  : isOptimal
                                    ? 'bg-[var(--accent)] text-[var(--primary-500)] hover:bg-[var(--accent-hover)]'
                                    : 'bg-transparent border border-[var(--border)] text-[var(--text)] hover:border-[var(--border-hover)]'
                              }`}
                            >
                              <IconMailForward size={15} stroke={1.8} className="shrink-0" />
                              <span>{isChosen ? 'Soạn lại phản hồi' : 'Chọn & soạn phản hồi'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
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

      {/* Confirmation dialog for deleting single or multiple drafts */}
      <ConfirmDeleteDialog
        open={Boolean(deleteTargets && deleteTargets.length > 0)}
        title={
          deleteTargets && deleteTargets.length > 1
            ? `Xóa ${deleteTargets.length} bản nháp?`
            : 'Xóa bản nháp?'
        }
        description={
          deleteTargets && deleteTargets.length > 1
            ? `Xóa vĩnh viễn ${deleteTargets.length} bản nháp đã chọn khỏi dự án. Hành động này không thể hoàn tác.`
            : deleteTargets?.[0]
              ? `Xóa vĩnh viễn bản nháp “${deleteTargets[0].label}” khỏi dự án.`
              : ''
        }
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTargets(null);
        }}
        onConfirm={confirmDeleteTargets}
      />
    </>
  );
}
