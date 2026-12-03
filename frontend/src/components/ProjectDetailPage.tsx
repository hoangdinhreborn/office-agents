import {
  IconAdjustments,
  IconAdjustmentsFilled,
  IconArchive,
  IconArchiveFilled,
  IconFileTypePdf,
  IconLoader2,
  IconNotes,
} from '@tabler/icons-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { buildMailOverviewReport, MAIL_OVERVIEW_REPORT_ID } from '../lib/mailOverviewReport';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { EMPTY_SECRETS } from '../lib/secret-box';
import type {
  PdfResource,
} from '../types/workspace';
import { ChatPanel } from './ChatPanel';
import { ProjectConfigDialog } from './ProjectConfigDialog';
import { PdfViewerPanel } from './PdfViewerPanel';
import { countPendingProjectDrafts, ProjectDraftsDialog } from './ProjectDraftsDialog';
import { ResourcePanel } from './ResourcePanel';

export function ProjectDetailPage() {
  const projects = useWorkspaceStore((s) => s.projects);
  const chatSessions = useWorkspaceStore((s) => s.chatSessions);
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const rightTabOpen = useWorkspaceStore((s) => s.rightTabOpen);
  const pdfViewer = useWorkspaceStore((s) => s.pdfViewer);
  const openProjectDetail = useWorkspaceStore((s) => s.openProjectDetail);
  const openProjectsList = useWorkspaceStore((s) => s.openProjectsList);
  const setRightTabOpen = useWorkspaceStore((s) => s.setRightTabOpen);
  const openMailOverviewReportPdf = useWorkspaceStore((s) => s.openMailOverviewReportPdf);
  const closePdfViewer = useWorkspaceStore((s) => s.closePdfViewer);
  const sectionLoads = useWorkspaceStore((s) => activeProjectId ? s.projectLoads[activeProjectId] : undefined);
  const loadProjectSection = useWorkspaceStore((s) => s.loadProjectSection);

  const project = projects.find((p) => p.id === activeProjectId) ?? null;

  const secrets = useWorkspaceStore((s) => activeProjectId ? s.projectSecrets[activeProjectId] ?? EMPTY_SECRETS : EMPTY_SECRETS);
  const mailOverviewReport = useMemo(
    () => (project ? buildMailOverviewReport(project, secrets) : null),
    [project, secrets]
  );

  const isMailReportOpen = Boolean(
    project &&
      pdfViewer &&
      pdfViewer.projectId === project.id &&
      pdfViewer.resourceId === MAIL_OVERVIEW_REPORT_ID
  );

  const activePdfForViewer = useMemo(() => {
    if (!project || !pdfViewer || pdfViewer.projectId !== project.id) return null;
    if (pdfViewer.resourceId === MAIL_OVERVIEW_REPORT_ID) {
      return mailOverviewReport?.reportPdf ?? null;
    }
    return (
      project.resources.flatMap((r): PdfResource[] => r.type === 'pdf' ? [r] : r.attachedPdfs || [])
        .find((r) => r.id === pdfViewer.resourceId) ?? null
    );
  }, [project, pdfViewer, mailOverviewReport]);

  // Dynamic max-content minimum widths for both split panes & user-dragged right width
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(1180);
  const [minLeftWidth, setMinLeftWidth] = useState(440);
  const [minRightWidth, setMinRightWidth] = useState(456);
  const [userRightWidth, setUserRightWidth] = useState<number | null>(null);
  const [pdfWidthOverride, setPdfWidthOverride] = useState<{ viewer: typeof pdfViewer; width: number | null } | null>(null);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [narrowPane, setNarrowPane] = useState<'chat' | 'resources'>('chat');
  const pdfIsOpen = Boolean(activePdfForViewer && pdfViewer);
  const resizeRightPane = useCallback((width: number | null) => {
    if (pdfIsOpen) setPdfWidthOverride({ viewer: pdfViewer, width });
    else setUserRightWidth(width);
  }, [pdfIsOpen, pdfViewer]);

  const handleMeasureLeftMin = useCallback((w: number) => {
    setMinLeftWidth((prev) => (Math.abs(prev - w) > 2 ? w : prev));
  }, []);

  const handleMeasureRightMin = useCallback((w: number) => {
    setMinRightWidth((prev) => (Math.abs(prev - w) > 2 ? w : prev));
  }, []);

  useLayoutEffect(() => {
    const el = splitContainerRef.current;
    if (!el) return;
    const updateWidth = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeProjectId]);

  const clampRightWidth = useCallback(
    (desiredWidth: number) => {
      const effectiveMinRight = Math.min(minRightWidth, Math.max(320, containerWidth - 320));
      const maxRight = Math.max(effectiveMinRight, containerWidth - minLeftWidth);
      return Math.round(Math.min(maxRight, Math.max(effectiveMinRight, desiredWidth)));
    },
    [containerWidth, minLeftWidth, minRightWidth]
  );

  const expandedPdfWidth = 760;
  const effectiveRightWidth = useMemo(() => {
    const pdfWidth = pdfWidthOverride && pdfWidthOverride.viewer === pdfViewer ? pdfWidthOverride.width : null;
    const base = pdfIsOpen
      ? pdfWidth ?? expandedPdfWidth
      : userRightWidth ?? (minRightWidth + 50);
    return clampRightWidth(base);
  }, [pdfIsOpen, pdfViewer, pdfWidthOverride, userRightWidth, minRightWidth, clampRightWidth]);

  useEffect(() => {
    if (!isDraggingSplit) return;

    const handlePointerMove = (e: PointerEvent) => {
      const rect = splitContainerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const desired = rect.right - e.clientX;
      resizeRightPane(clampRightWidth(desired));
    };

    const handlePointerUp = () => {
      setIsDraggingSplit(false);
    };

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);

    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [isDraggingSplit, clampRightWidth, resizeRightPane]);

  const showRightPane = Boolean((activePdfForViewer && pdfViewer) || rightTabOpen);
  const narrow = containerWidth < minLeftWidth + minRightWidth;
  useEffect(() => { setNarrowPane('chat'); }, [activeProjectId]);
  useEffect(() => { if (pdfViewer) setNarrowPane('resources'); }, [pdfViewer]);
  const isPdfWide =
    Boolean(activePdfForViewer) &&
    effectiveRightWidth >= Math.min(720, containerWidth - minLeftWidth - 20);

  const handleTogglePdfWide = useCallback(() => {
    resizeRightPane(isPdfWide ? minRightWidth : expandedPdfWidth);
  }, [isPdfWide, minRightWidth, resizeRightPane]);

  const draftsDialogTarget = useWorkspaceStore((s) => s.draftsDialogTarget);
  const openDraftsDialog = useWorkspaceStore((s) => s.openDraftsDialog);
  const closeDraftsDialog = useWorkspaceStore((s) => s.closeDraftsDialog);
  const updatingDailyOverviewProjectIds = useWorkspaceStore((s) => s.updatingDailyOverviewProjectIds);
  const regeneratingSolutionsResourceId = useWorkspaceStore((s) => s.regeneratingSolutionsResourceId);
  const uploadingPdfProjectId = useWorkspaceStore((s) => s.uploadingPdfProjectId);
  const syncingMailProjectIds = useWorkspaceStore((s) => s.syncingMailProjectIds);
  const draftsOpen = Boolean(project && draftsDialogTarget?.projectId === project.id);
  const isDailyReportUpdating = Boolean(
    project &&
      (updatingDailyOverviewProjectIds.includes(project.id) ||
        project.dailyOverview?.is_updating ||
        uploadingPdfProjectId === project.id ||
        syncingMailProjectIds.includes(project.id) ||
        (regeneratingSolutionsResourceId &&
          project.resources.some((r) => r.id === regeneratingSolutionsResourceId)))
  );
  const [configOpen, setConfigOpen] = useState(false);

  const pendingDraftCount = useMemo(
    () => (project ? countPendingProjectDrafts(project, chatSessions) : 0),
    [project, chatSessions]
  );

  useEffect(() => {
    closeDraftsDialog();
    setConfigOpen(false);
  }, [activeProjectId, closeDraftsDialog]);
  if (!project) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 p-6 text-center bg-[var(--bg)]">
        <p className="text-[18px] font-semibold text-[var(--text)]">Không tìm thấy dự án đang chọn</p>
        <button
          type="button"
          onClick={openProjectsList}
          className="px-4 py-2 rounded-[var(--ds-radius-sm)] bg-[var(--accent)] text-[var(--primary-500)] text-[14px] font-semibold hover:bg-[var(--accent-hover)] cursor-pointer"
        >
          Quay về danh sách dự án
        </button>
      </div>
    );
  }


  return (
    <div className="h-full flex flex-col overflow-hidden bg-[var(--bg)]">
      {/* project-page/id.header: horizontal — left outline select-box, right Tài nguyên (filled) + Cấu hình (outline) */}
      <header className="h-[64px] shrink-0 px-3 sm:px-6 flex items-center justify-between gap-2">
        <select
          aria-label="Chuyển dự án"
          value={project.id}
          onChange={(e) => openProjectDetail(e.target.value, rightTabOpen, null)}
          className="h-10 min-w-0 max-w-[340px] px-3.5 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[15px] leading-[22px] font-semibold text-[var(--text)] hover:border-[var(--border-hover)] cursor-pointer truncate"
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>

        <div className="flex items-center gap-2.5 shrink-0">
          {/* Icon-only PDF overview report toggle button (mutually exclusive with Tài nguyên) */}
          <button
            type="button"
            disabled={isDailyReportUpdating}
            aria-disabled={isDailyReportUpdating}
            aria-label={isDailyReportUpdating ? 'Đang cập nhật báo cáo PDF tổng quan trong ngày' : 'Xem báo cáo PDF tổng quan trong ngày'}
            title={isDailyReportUpdating ? 'Đang cập nhật báo cáo tổng quan trong ngày…' : 'Báo cáo tổng quan trong ngày (PDF)'}
            aria-pressed={isMailReportOpen}
            onClick={() => {
              if (isMailReportOpen) {
                closePdfViewer();
              } else {
                openMailOverviewReportPdf(project.id);
              }
            }}
            className={`w-10 h-10 p-0 rounded-[var(--ds-radius-sm)] flex items-center justify-center transition-colors shrink-0 disabled:opacity-65 disabled:cursor-not-allowed cursor-pointer ${
              isMailReportOpen
                ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] hover:bg-[var(--primary-btn-hover)]'
                : 'bg-[var(--surface-card)] text-[var(--text-body)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)]'
            }`}
          >
            {isDailyReportUpdating ? (
              <IconLoader2 size={18} stroke={1.75} className="animate-spin text-[var(--accent-ink)] shrink-0" />
            ) : (
              <IconFileTypePdf size={19} stroke={1.75} className="shrink-0" />
            )}
          </button>

          {/* Bản nháp button (between PDF and Tài nguyên) */}
          <button
            type="button"
            aria-label="Mở danh sách bản nháp đề xuất và lịch chưa chốt"
            aria-expanded={draftsOpen}
            onClick={() => openDraftsDialog(project.id)}
            className={`h-10 px-4 rounded-[var(--ds-radius-sm)] text-[14px] leading-[20px] font-semibold transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer ${
              draftsOpen
                ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] hover:bg-[var(--primary-btn-hover)]'
                : 'bg-[var(--surface-card)] text-[var(--text-body)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)]'
            }`}
          >
            <IconNotes size={18} stroke={1.75} className="shrink-0" />
            <span className="hidden sm:inline">Bản nháp</span>
            {pendingDraftCount > 0 && (
              <span
                className={`min-w-[20px] h-5 px-1.5 rounded-[var(--ds-radius-xs)] text-[12px] leading-[16px] font-semibold inline-flex items-center justify-center tabular-nums ${
                  draftsOpen
                    ? 'bg-[var(--accent)] text-[var(--primary-500)]'
                    : 'bg-[var(--surface-control)] text-[var(--accent-ink)]'
                }`}
              >
                {pendingDraftCount}
              </span>
            )}
          </button>

          {/* Tài nguyên button (archive icon: filled when resource list active, outline otherwise) */}
          {!narrow && <button
            type="button"
            aria-pressed={rightTabOpen && !activePdfForViewer}
            onClick={() => {
              if (activePdfForViewer) {
                closePdfViewer();
                setRightTabOpen(true);
              } else {
                setRightTabOpen(!rightTabOpen);
              }
            }}
            className={`h-10 px-4 rounded-[var(--ds-radius-sm)] text-[14px] leading-[20px] font-semibold transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer ${
              rightTabOpen && !activePdfForViewer
                ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] hover:bg-[var(--primary-btn-hover)]'
                : 'bg-[var(--surface-card)] text-[var(--text-body)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)]'
            }`}
          >
            {rightTabOpen && !activePdfForViewer ? (
              <IconArchiveFilled size={18} />
            ) : (
              <IconArchive size={18} stroke={1.75} />
            )}
            <span>Tài nguyên</span>
          </button>}

          {/* Cấu hình button (adjustments icon, outline) */}
          <button
            type="button"
            aria-label="Cấu hình dự án"
            onClick={() => setConfigOpen(true)}
            className="size-9 shrink-0 p-0 sm:h-10 sm:w-auto sm:px-4 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[14px] leading-[20px] font-semibold text-[var(--text-body)] hover:border-[var(--border-hover)] hover:text-[var(--text)] transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
          >
            {configOpen ? (
              <IconAdjustmentsFilled size={18} className="shrink-0" />
            ) : (
              <IconAdjustments size={18} stroke={1.75} className="shrink-0" />
            )}
            <span className="hidden sm:inline">Cấu hình</span>
          </button>
        </div>
      </header>

      <div className="h-px w-full bg-[var(--divider)] shrink-0" />
      {narrow && <div role="group" aria-label="Khung làm việc" className="flex shrink-0 gap-2 px-3 py-2">
        {(['chat', 'resources'] as const).map((pane) => <button type="button" key={pane} aria-pressed={pane === narrowPane}
          onClick={() => setNarrowPane(pane)}
          className={`h-8 rounded-[var(--ds-radius-sm)] px-3 text-sm font-semibold ${pane === narrowPane ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]' : 'hover:bg-[var(--surface-control)]'}`}>
          {pane === 'chat' ? 'Chat' : 'Tài nguyên'}
        </button>)}
      </div>}

      {/* Split Workspace: content-left-tab + hover-revealed drag handle + (PdfViewerPanel OR content-right-tab) */}
      <div ref={splitContainerRef} className="flex-1 min-h-0 flex overflow-hidden relative">
        <div
          className={`flex-1 h-full flex-col overflow-hidden ${narrow && narrowPane !== 'chat' ? 'hidden' : 'flex'}`}
          style={{ minWidth: showRightPane && !narrow ? `${minLeftWidth}px` : 0 }}
        >
          {sectionLoads?.sessions === 'error' && <div role="status" className="shrink-0 px-4 py-2 text-sm text-[var(--warning-fg)]">
            Chưa tải được lịch sử chat.{' '}<button type="button" className="underline" onClick={() => void loadProjectSection(project.id, 'sessions')}>Thử lại</button>
          </div>}
          <div className="min-h-0 flex-1"><ChatPanel project={project} onMeasureMinWidth={handleMeasureLeftMin} /></div>
        </div>

        {(narrow || showRightPane) && (
          <>
            {/* Hover-revealed split resize handle between left and right sidebars */}
            {!narrow && <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Chiều rộng khung hội thoại"
              aria-valuemin={Math.round(minLeftWidth / containerWidth * 100)}
              aria-valuemax={Math.round((containerWidth - minRightWidth) / containerWidth * 100)}
              aria-valuenow={Math.round((containerWidth - effectiveRightWidth) / containerWidth * 100)}
              tabIndex={0}
              onKeyDown={(event) => {
                const widths = { ArrowLeft: effectiveRightWidth + 24, ArrowRight: effectiveRightWidth - 24, Home: containerWidth, End: 0 };
                const width = widths[event.key as keyof typeof widths];
                if (typeof width === 'number') { event.preventDefault(); resizeRightPane(clampRightWidth(width)); }
              }}
              title="Kéo để chỉnh chiều rộng (nhấp đúp để về kích thước mặc định)"
              onPointerDown={(e) => {
                e.preventDefault();
                setIsDraggingSplit(true);
              }}
              onDoubleClick={() => resizeRightPane(null)}
              className="group relative w-[9px] -mx-[4px] z-20 shrink-0 cursor-col-resize flex items-center justify-center select-none"
            >
              {/* Subtle resting hairline */}
              <div
                className={`h-full transition-all duration-150 ${
                  isDraggingSplit
                    ? 'w-[3px] bg-[var(--accent)]'
                    : 'w-px bg-[var(--divider)] group-hover:w-[3px] group-hover:bg-[var(--accent)]/75'
                }`}
              />
              {/* Centered grab indicator revealed on hover / drag */}
              <div
                className={`absolute top-1/2 -translate-y-1/2 w-[5px] h-10 rounded-full transition-opacity duration-150 ${
                  isDraggingSplit
                    ? 'opacity-100 bg-[var(--accent)]'
                    : 'opacity-0 group-hover:opacity-100 bg-[var(--accent)]'
                }`}
              />
            </div>}

            <div
              className={`h-full shrink-0 flex-col overflow-hidden ${narrow ? (narrowPane === 'resources' ? 'flex w-full' : 'hidden') : 'flex'}`}
              style={narrow ? undefined : {
                width: `${effectiveRightWidth}px`,
                minWidth: `${Math.min(minRightWidth, effectiveRightWidth)}px`,
              }}
            >
              {activePdfForViewer && pdfViewer ? (
                <PdfViewerPanel
                  pdf={activePdfForViewer}
                  viewerState={pdfViewer}
                  isWide={!narrow && isPdfWide}
                  onToggleWide={narrow ? undefined : handleTogglePdfWide}
                />
              ) : (
                <>
                  {sectionLoads?.resources === 'error' && <div role="status" className="shrink-0 px-4 py-2 text-sm text-[var(--warning-fg)]">
                    Chưa tải được tài nguyên.{' '}<button type="button" className="underline" onClick={() => void loadProjectSection(project.id, 'resources')}>Thử lại</button>
                  </div>}
                  <div className="min-h-0 flex-1"><ResourcePanel project={project} onMeasureMinWidth={handleMeasureRightMin}
                    loading={sectionLoads?.resources === 'loading'} loadFailed={sectionLoads?.resources === 'error'} /></div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* Project Drafts Dialog (proposed email/solution drafts & unapproved calendar drafts) */}
      <ProjectDraftsDialog
        open={draftsOpen}
        onClose={closeDraftsDialog}
        project={project}
        initialResourceId={draftsDialogTarget?.resourceId}
        initialSolutionId={draftsDialogTarget?.solutionId}
        initialTab={draftsDialogTarget?.tab}
      />

      {configOpen && <ProjectConfigDialog key={project.id} project={project} onClose={() => setConfigOpen(false)} />}
    </div>
  );
}
