import {
  IconArrowNarrowUp,
  IconBookmarkFilled,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconCopyCheckFilled,
  IconFileTypePdf,
  IconLoader2,
  IconMail,
  IconPaperclip,
  IconQuote,
  IconQuoteFilled,
  IconSettings2,
  IconThumbDown,
  IconThumbDownFilled,
  IconThumbUp,
  IconThumbUpFilled,
  IconTool,
  IconX,
} from '@tabler/icons-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { resolvePdfCitationTarget } from '../data/mockPdfDocuments';
import { buildMailOverviewReport, MAIL_OVERVIEW_REPORT_ID } from '../lib/mailOverviewReport';
import { getWeekGroupKey } from '../utils/format';
import { ApiError, apiRequest, projectPath } from '../lib/api-client';
import { MAX_REPLY_ATTACHMENT_BYTES } from '../lib/email-reply-api';
import { chatEmailDraftSchema } from '../lib/chat-stream';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { CalendarDraftItem, ChatEmailDraft, ChatToolName, ModelItem, Project } from '../types/workspace';
import { CalendarDraftDialog } from './CalendarDraftForm';
import { EmailBodyEditor, plainEmailHtml, type EmailBody } from './EmailBodyEditor';
import {
  CitationMarkdown,
  extractCitationEntries,
  type ExtractedCitation,
} from './CitationMarkdown';
import { ModelSettingsDialog } from './ModelSettingsDialog';

type ComposerChoice =
  | { kind: 'recipient'; id: string; label: string; detail: string }
  | { kind: 'all'; id: 'all'; label: '@all'; detail: string }
  | { kind: 'resource'; resourceType: 'mail' | 'pdf'; id: string; label: string; detail: string; weekKey: string }
  | { kind: 'tool'; id: ChatToolName; label: string; detail: string };

const ALL_RECIPIENTS: ComposerChoice = { kind: 'all', id: 'all', label: '@all', detail: 'Tất cả thành viên dự án' };

function referenceLabel(choice: ComposerChoice) {
  if (choice.kind === 'tool') return `/${choice.label}`;
  if (choice.kind === 'resource') return `@${choice.label}`;
  return choice.label;
}

function renderUserMessage(text: string, references: string[] = []) {
  if (!references.length) return text;
  const distinct = [...new Set(references.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!distinct.length) return text;
  const tokens = new Set(distinct);
  const pattern = new RegExp(`(${distinct.map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g');
  return text.split(pattern).map((part, index) => tokens.has(part)
    ? <span key={index} className="rounded-[6px] bg-[var(--surface-control)] px-1.5 py-0.5 text-[var(--accent-ink)]">{part}</span>
    : part);
}

const CHAT_TOOLS: ComposerChoice[] = [
  { kind: 'tool', id: 'search_sources', label: 'Tìm nguồn', detail: '/search_sources' },
  { kind: 'tool', id: 'read_source', label: 'Đọc nguồn', detail: '/read_source' },
  { kind: 'tool', id: 'propose_calendar_drafts', label: 'Tạo nháp lịch', detail: '/propose_calendar_drafts' },
  { kind: 'tool', id: 'update_calendar_draft_time', label: 'Đổi giờ nháp lịch', detail: '/update_calendar_draft_time' },
  { kind: 'tool', id: 'compose_email_draft', label: 'Soạn nháp email', detail: '/compose_email_draft' },
];

function normalizeComposerSearch(text: string) {
  return text.toLocaleLowerCase('vi').normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
}

function getComposerTrigger(editor: HTMLDivElement) {
  const selection = window.getSelection();
  const node = selection?.anchorNode;
  if (!selection?.isCollapsed || !(node instanceof Text) || !editor.contains(node)
    || node.parentElement?.closest('[data-composer-reference]')) return null;
  const value = node.data;
  const start = selection.anchorOffset;
  const match = /(?:^|\s)([@/])([^\s/]*)$/u.exec(value.slice(0, start));
  if (!match) return null;
  return {
    node,
    kind: match[1] === '@' ? 'recipient' as const : 'tool' as const,
    query: match[2],
    start: start - match[2].length - 1,
    end: start + (value.slice(start).match(/^[^\s/]*/u)?.[0].length ?? 0),
  };
}

interface ChatPanelProps {
  project: Project;
  onMeasureMinWidth?: (minWidth: number) => void;
}

function ChatEmailDraftCard({ draft, projectId }: { draft: ChatEmailDraft; projectId: string }) {
  const formRef = useRef<HTMLFormElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState(draft);
  const [editorBody, setEditorBody] = useState<EmailBody>({ text: draft.body, html: draft.body_html });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(draft.error);
  const [uploads, setUploads] = useState<File[]>([]);
  const checkOnly = state.status === 'sending' || state.status === 'uncertain';
  const sent = state.status === 'sent';
  const fieldClass = 'w-full rounded-[8px] bg-[var(--surface-control)] p-2 text-[13px]';
  const canEdit = !busy && !sent && !checkOnly;
  const needsReselect = state.status === 'failed' && Boolean(state.files?.length) && !uploads.length;
  const addUploads = (files: File[]) => {
    const next = [...uploads];
    for (const file of files) {
      if (!next.some((item) => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified)) next.push(file);
    }
    if (next.length > 20 || next.reduce((total, file) => total + file.size, 0) > MAX_REPLY_ATTACHMENT_BYTES) {
      setError('Tối đa 20 tệp, tổng dung lượng không quá 18 MiB.');
      return;
    }
    setError(null);
    setUploads(next);
  };
  const act = async () => {
    if (busy || sent || needsReselect || !formRef.current) return;
    if (!checkOnly && !formRef.current.reportValidity()) return;
    const fields = new FormData(formRef.current);
    const request = {
      to: String(fields.get('to') || '').split(/[,;\s]+/).filter(Boolean),
      subject: String(fields.get('subject') || ''),
      body: editorBody.text,
      body_html: editorBody.html || plainEmailHtml(editorBody.text),
    };
    if (!checkOnly && (!request.to.length || !request.subject.trim() || !request.body.trim())) {
      setError('Nhập người nhận, tiêu đề và nội dung email.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const path = projectPath(`/api/chat/email-drafts/${draft.id}/${checkOnly ? 'check' : 'send'}`, projectId);
      const payload = new FormData();
      if (!checkOnly) {
        payload.set('payload', JSON.stringify(request));
        for (const file of uploads) payload.append('files', file);
      }
      const next = chatEmailDraftSchema.parse(await apiRequest(path, { method: 'POST', body: checkOnly ? undefined : payload }));
      setState(next);
      if (next.status === 'sent') {
        setEditorBody({ text: next.body, html: next.body_html });
        setUploads([]);
      }
      setError(next.error);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status < 500) {
        setError(cause.message);
      } else {
        setState((current) => ({ ...current, status: 'uncertain' }));
        setError('Chưa xác nhận được kết quả gửi. Hãy kiểm tra lại.');
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="w-full rounded-[10px] border border-[var(--border)] p-3 text-[13px]">
      <summary className="cursor-pointer font-semibold">{sent ? 'Đã gửi email' : 'Rà soát email'} · {state.subject}</summary>
      <form ref={formRef} className="mt-3 flex flex-col gap-2" onSubmit={(event) => event.preventDefault()}>
        <fieldset key={sent ? 'sent' : 'review'} disabled={busy || sent || checkOnly} className="flex min-w-0 flex-col gap-2">
          {state.all_project_members ? (
            <details className="rounded-[8px] border border-[var(--border)] p-2">
              <summary className="cursor-pointer">Đến · <span className="font-semibold text-[var(--accent-ink)]">@all</span> · Xem người nhận</summary>
              <input name="to" aria-label="Đến" className={`${fieldClass} mt-2`} defaultValue={state.to.join(', ')} />
            </details>
          ) : <label>Đến<input name="to" className={fieldClass} defaultValue={state.to.join(', ')} required /></label>}
          <label>Tiêu đề<input name="subject" className={fieldClass} defaultValue={state.subject} maxLength={500} required /></label>
          <div className="flex flex-col gap-1">
            <span>Nội dung email</span>
            <EmailBodyEditor value={editorBody} onChange={setEditorBody} disabled={busy || sent || checkOnly} />
          </div>
        </fieldset>
        {canEdit && (
          <div className="flex items-center gap-2">
            <input ref={uploadRef} type="file" multiple hidden onChange={(event) => {
              addUploads(Array.from(event.currentTarget.files || []));
              event.currentTarget.value = '';
            }} />
            <button type="button" onClick={() => uploadRef.current?.click()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[var(--surface-control)] px-2.5 py-1.5">
              <IconPaperclip size={16} aria-hidden="true" /> Đính kèm tệp
            </button>
          </div>
        )}
        {(uploads.length > 0 || Boolean(state.files?.length)) && (
          <ul aria-label="Tệp đính kèm" className="flex flex-wrap gap-1.5">
            {(uploads.length ? uploads.map((file, index) => ({ id: String(index), name: file.name })) : state.files || []).map((file, index) => (
              <li key={file.id} className="inline-flex min-w-0 items-center gap-1 rounded-[8px] bg-[var(--surface-control)] px-2 py-1">
                <span className="truncate">{file.name}</span>
                {canEdit && uploads.length > 0 && (
                  <button type="button" aria-label={`Gỡ ${file.name}`} className="cursor-pointer p-1" onClick={() => setUploads((current) => current.filter((_, i) => i !== index))}>
                    <IconX size={14} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {needsReselect && (
          <p className="text-[var(--warning-fg)]">
            Chọn lại tệp để gửi. <button type="button" className="underline" onClick={() => setState((current) => ({ ...current, files: [] }))}>Bỏ các tệp cũ</button>
          </p>
        )}
        <div className="flex items-center justify-end gap-3">
          {error && <span role="alert" className="text-[var(--warning-fg)]">{error}</span>}
          {sent ? <span role="status">Đã gửi qua Gmail</span> : (
            <button type="button" disabled={busy || needsReselect} onClick={() => void act()}
              className="cursor-pointer rounded-[8px] bg-[#FCA311] px-3 py-2 font-semibold text-[#14213D] disabled:opacity-50">
              {busy ? (checkOnly ? 'Đang kiểm tra…' : 'Đang gửi…') : checkOnly ? 'Kiểm tra kết quả' : 'Gửi email'}
            </button>
          )}
        </div>
      </form>
    </details>
  );
}

export function ChatPanel({ project, onMeasureMinWidth }: ChatPanelProps) {
  const currentUser = useWorkspaceStore((s) => s.currentUser);
  const activeSessionId = useWorkspaceStore((s) => s.activeSessionId);
  const chatSessions = useWorkspaceStore((s) => s.chatSessions);
  const selectedModelId = useWorkspaceStore((s) => s.selectedModelId);
  const modelProviders = useWorkspaceStore((s) => s.modelProviders);
  const isAgentResponding = useWorkspaceStore((s) => s.isAgentResponding);

  const setSelectedModelId = useWorkspaceStore((s) => s.setSelectedModelId);
  const sendChatMessage = useWorkspaceStore((s) => s.sendChatMessage);
  const setMessageFeedback = useWorkspaceStore((s) => s.setMessageFeedback);
  const openPdfViewer = useWorkspaceStore((s) => s.openPdfViewer);
  const openMailOverviewReportPdf = useWorkspaceStore((s) => s.openMailOverviewReportPdf);
  const pdfViewer = useWorkspaceStore((s) => s.pdfViewer);

  const [inputValue, setInputValue] = useState('');
  const [attachments, setAttachments] = useState<ComposerChoice[]>([]);
  const [composerTrigger, setComposerTrigger] = useState<ReturnType<typeof getComposerTrigger>>(null);
  const [activeChoice, setActiveChoice] = useState(0);
  const composerMenuId = useId();
  const [calendarDialog, setCalendarDialog] = useState<CalendarDraftItem[] | null>(null);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!isAgentResponding) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isAgentResponding]);

  useEffect(() => {
    setInputValue('');
    if (editorRef.current) editorRef.current.textContent = '';
    setAttachments([]);
    setComposerTrigger(null);
    setCalendarDialog(null);
  }, [project.id]);

  const [modelPopoverOpen, setModelPopoverOpen] = useState(false);
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedReasoning, setExpandedReasoning] = useState<Record<string, boolean>>({});
  const [citationsDialog, setCitationsDialog] = useState<{
    messageId: string;
    entries: ExtractedCitation[];
  } | null>(null);

  const popoverRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const followStreamRef = useRef(true);
  const editorRef = useRef<HTMLDivElement>(null);
  const composerMenuRef = useRef<HTMLDivElement>(null);
  const dismissedTrigger = useRef<ReturnType<typeof getComposerTrigger>>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);

  const recipientChoices = useMemo<ComposerChoice[]>(() => {
    const contacts = new Map<string, ComposerChoice>();
    const add = (email: string, detail: string) => {
      const address = email.trim();
      const id = address.toLowerCase();
      if (address && !contacts.has(id)) contacts.set(id, { kind: 'recipient', id, label: address, detail });
    };
    for (const member of project.members) add(member.email, 'Thành viên dự án');
    for (const resource of project.resources) {
      if (resource.type === 'mail') add(resource.senderEmail, 'Người gửi đã đồng bộ');
    }
    return [ALL_RECIPIENTS, ...contacts.values()];
  }, [project.members, project.resources]);
  const resourceChoices = useMemo<ComposerChoice[]>(() => [...project.resources]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .flatMap((resource): ComposerChoice[] => {
      const weekKey = Number.isFinite(Date.parse(resource.createdAt)) ? getWeekGroupKey(resource.createdAt).key : '';
      if (resource.type === 'pdf') {
        return [{ kind: 'resource', resourceType: 'pdf', id: resource.id, label: resource.fileName, detail: 'PDF', weekKey }];
      }
      return [
        { kind: 'resource', resourceType: 'mail', id: resource.id, label: resource.subject || '(Không có tiêu đề)',
          detail: resource.senderEmail ? `Email · ${resource.senderEmail}` : 'Email', weekKey },
        ...(resource.attachedPdfs || []).map((pdf): ComposerChoice => ({
          kind: 'resource', resourceType: 'pdf', id: pdf.id, label: pdf.fileName,
          detail: `PDF đính kèm · ${resource.subject || 'Email'}`, weekKey,
        })),
      ];
    }), [project.resources]);
  const referenceChoices = useMemo(() => new Map(
    [...recipientChoices, ...resourceChoices, ...CHAT_TOOLS].map((choice) => [`${choice.kind}:${choice.id}`, choice]),
  ), [recipientChoices, resourceChoices]);
  const composerGroups = useMemo(() => {
    if (!composerTrigger) return [];
    const query = normalizeComposerSearch(composerTrigger.query.trim());
    const selected = new Set(attachments.map((choice) => `${choice.kind}:${choice.id}`));
    const filter = (choices: ComposerChoice[]) => choices.filter((choice) =>
      (!query || normalizeComposerSearch(`${choice.label} ${choice.detail}`).includes(query))
      && !selected.has(`${choice.kind}:${choice.id}`)
    );
    if (composerTrigger.kind === 'tool') return [{ label: 'Công cụ', choices: filter(CHAT_TOOLS), offset: 0 }];
    const recipients = filter(recipientChoices);
    const currentWeek = getWeekGroupKey(new Date().toISOString()).key;
    const resources = query ? resourceChoices : resourceChoices.filter((choice) => choice.kind === 'resource' && choice.weekKey === currentWeek);
    return [
      { label: 'Người nhận mail', choices: recipients, offset: 0 },
      { label: 'Tài nguyên', choices: filter(resources), offset: recipients.length,
        empty: query ? undefined : 'Tuần này chưa có tài nguyên. Gõ để tìm trong dự án.' },
    ];
  }, [attachments, composerTrigger, recipientChoices, resourceChoices]);
  const composerChoices = useMemo(() => composerGroups.flatMap((group) => group.choices), [composerGroups]);

  useEffect(() => {
    composerMenuRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeChoice]);

  const activeSession = useMemo(
    () => chatSessions.find((s) => s.id === activeSessionId && s.projectId === project.id) ?? null,
    [chatSessions, activeSessionId, project.id]
  );
  const latestDraftMessage = useMemo(() => {
    const messagesByDraft = new Map<string, string>();
    for (const message of activeSession?.messages || []) {
      for (const draft of message.calendarDrafts || []) messagesByDraft.set(draft.id, message.id);
    }
    return messagesByDraft;
  }, [activeSession]);

  const allAvailableModels = useMemo(() => {
    const list = modelProviders.flatMap((p) => p.models);
    return list;
  }, [modelProviders]);

  const activeModel = useMemo(
    () => allAvailableModels.find((m) => m.id === selectedModelId) ?? null,
    [allAvailableModels, selectedModelId]
  );

  const modelsByProvider = useMemo(() => {
    const map = new Map<string, ModelItem[]>();
    for (const m of allAvailableModels) {
      const list = map.get(m.provider) ?? [];
      list.push(m);
      map.set(m.provider, list);
    }
    return Array.from(map.entries());
  }, [allAvailableModels]);

  const mailOverviewReport = useMemo(() => buildMailOverviewReport(project), [project]);

  const isMailReportOpen = Boolean(
    pdfViewer &&
      pdfViewer.projectId === project.id &&
      pdfViewer.resourceId === MAIL_OVERVIEW_REPORT_ID
  );

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setModelPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  useEffect(() => {
    followStreamRef.current = true;
  }, [activeSession?.id, isAgentResponding]);
  const lastMessage = activeSession?.messages.at(-1);
  useEffect(() => {
    if (!followStreamRef.current) return;
    const frame = window.requestAnimationFrame(() => messagesEndRef.current?.scrollIntoView({ behavior: 'instant' }));
    return () => window.cancelAnimationFrame(frame);
  }, [activeSession?.id, activeSession?.messages.length, lastMessage?.content, lastMessage?.reasoning, lastMessage?.processingSteps?.length]);

  // Measure left tab minimum width as the sum of non-wrapping composer controls + readable input width
  useLayoutEffect(() => {
    if (!onMeasureMinWidth) return;
    const measure = () => {
      const modelW = modelButtonRef.current?.offsetWidth ?? 168;
      const sendW = sendButtonRef.current?.offsetWidth ?? 36;
      // 48px section horizontal padding (px-6) + 28px composer inner padding + 20px gaps + 180px min input area
      const computedMin = modelW + sendW + 276;
      onMeasureMinWidth(Math.ceil(Math.max(420, computedMin)));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [onMeasureMinWidth, activeModel?.name]);

  useEffect(() => {
    if (!citationsDialog) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCitationsDialog(null);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [citationsDialog]);

  const syncEditor = (editor: HTMLDivElement, edited = false) => {
    if (edited) {
      dismissedTrigger.current = null;
      const references = new Set(Array.from(editor.querySelectorAll<HTMLElement>('[data-composer-reference]'))
        .map((node) => node.dataset.composerReference));
      setAttachments([...references].flatMap((key) => {
        const choice = key && referenceChoices.get(key);
        return choice ? [choice] : [];
      }));
      const textOnly = editor.cloneNode(true) as HTMLDivElement;
      textOnly.querySelectorAll('[data-composer-reference]').forEach((node) => node.remove());
      setInputValue(textOnly.textContent || '');
    }
    const trigger = getComposerTrigger(editor);
    const dismissed = dismissedTrigger.current;
    if (trigger && dismissed?.node === trigger.node && dismissed.start === trigger.start && dismissed.query === trigger.query) return;
    if (trigger?.node !== composerTrigger?.node || trigger?.start !== composerTrigger?.start || trigger?.query !== composerTrigger?.query) {
      setActiveChoice(0);
    }
    setComposerTrigger(trigger);
  };

  // Keep the browser's edit history for typing, reference insertion and deletion.
  const attachComposerChoice = (choice: ComposerChoice) => {
    const editor = editorRef.current;
    if (!editor || !composerTrigger || !editor.contains(composerTrigger.node)) return;
    const { node, start, end } = composerTrigger;
    editor.focus();
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    selection.removeAllRanges();
    selection.addRange(range);
    const reference = document.createElement('span');
    reference.contentEditable = 'false';
    reference.dataset.composerReference = `${choice.kind}:${choice.id}`;
    reference.className = 'rounded-[6px] bg-[var(--surface-control)] px-1.5 py-0.5 text-[var(--accent-ink)]';
    reference.textContent = referenceLabel(choice);
    if (!document.execCommand('insertHTML', false, `${reference.outerHTML}&nbsp;`)) return;
    syncEditor(editor, true);
    setComposerTrigger(null);
  };

  const handleSend = async () => {
    const editor = editorRef.current;
    if (!editor || !inputValue.trim() || isAgentResponding || !activeModel) return;
    const original = editor.innerHTML;
    const trimmed = editor.innerText.replace(/\u00a0/g, ' ').trim();
    const group = attachments.some((item) => item.kind === 'all') ? '@all'
      : /(?:^|\s)(@all)(?=\s|$)/i.exec(inputValue)?.[1];
    editor.textContent = '';
    setInputValue('');
    setAttachments([]);
    setComposerTrigger(null);
    const sent = await sendChatMessage(trimmed, {
      recipientEmails: attachments.flatMap((item) => item.kind === 'recipient' ? [item.label] : []),
      resourceIds: attachments.flatMap((item) => item.kind === 'resource' ? [item.id] : []),
      tools: attachments.flatMap((item) => item.kind === 'tool' ? [item.id] : []),
      allProjectMembers: Boolean(group),
      inlineReferences: [...attachments.map(referenceLabel), ...(group ? [group] : [])],
    });
    if (!sent && useWorkspaceStore.getState().activeProjectId === project.id
      && editorRef.current === editor && !editor.textContent) {
      editor.innerHTML = original;
      setInputValue(trimmed);
      setAttachments(attachments);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (composerTrigger) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismissedTrigger.current = composerTrigger;
        setComposerTrigger(null);
        return;
      }
      if (composerChoices.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const direction = e.key === 'ArrowDown' ? 1 : -1;
        setActiveChoice((index) => (index + direction + composerChoices.length) % composerChoices.length);
        return;
      }
      if (e.key === 'Enter' && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        const choice = composerChoices[activeChoice] || composerChoices[0];
        if (choice) attachComposerChoice(choice);
        return;
      }
    }
    if (e.key === 'Enter' && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(id);
    setTimeout(() => {
      setCopiedId((current) => (current === id ? null : current));
    }, 1500);
  };

  const hasMessages = Boolean(activeSession && activeSession.messages.length > 0);

  return (
    <section
      aria-label="Khu vực hội thoại"
      className="flex-1 min-w-0 h-full bg-[var(--bg)] flex flex-col overflow-hidden px-3 py-4 sm:px-6"
    >
      {/* Top / middle viewport: either centered greeting OR messages-component */}
      {!hasMessages ? (
        <div className="flex-1 min-h-0 scroll-area flex flex-col items-center px-4 py-4">
          <div className="my-auto w-full max-w-[640px] flex flex-col items-center text-center">
            <h2 className="text-[25px] leading-[32px] font-bold tracking-[-0.01em] text-[var(--text)] max-w-[540px] text-balance">
              Chào {currentUser.name}, hôm nay nhiều việc lắm đấy
            </h2>

            {/* Daily project memory, always included by the server */}
            <div className="mt-5 w-full rounded-[12px] bg-[var(--surface-card)] border border-[var(--border)]/60 text-left overflow-hidden flex flex-col">
              <div className="px-4 py-3.5 max-h-[248px] scroll-area">
                <div className="markdown-content markdown-compact max-w-none">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {mailOverviewReport.miniMarkdown}
                  </ReactMarkdown>
                </div>
              </div>

              <div className="h-px w-full bg-[var(--divider)] shrink-0" />

              <div className="px-4 py-2.5 bg-[var(--surface-recessed)]/50 flex items-center justify-between gap-3">
                <span className="text-[12px] leading-[16px] text-[var(--text-muted)] tabular-nums truncate">
                  {project.dailyOverview
                    ? `${project.dailyOverview.email_count} email trong ngày · Luôn dùng khi chat`
                    : 'Báo cáo email trong ngày'}
                </span>
                <button
                  type="button"
                  onClick={() => openMailOverviewReportPdf(project.id)}
                  className={`h-8 px-3 rounded-[8px] text-[13px] leading-[18px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    isMailReportOpen
                      ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] hover:bg-[var(--primary-btn-hover)]'
                      : 'bg-[var(--surface-control)] text-[var(--text)] hover:bg-[#FCA311] hover:text-[#14213D]'
                  }`}
                >
                  <IconFileTypePdf size={15} stroke={1.75} />
                  <span>Xem chi tiết</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 scroll-area pr-2" onScroll={(event) => {
          const el = event.currentTarget;
          followStreamRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
        }}>
          <div className="max-w-[760px] w-full mx-auto flex flex-col gap-6 pb-4">
            {activeSession?.messages.map((msg) => {
              const visibleDrafts = (msg.calendarDrafts || []).filter((draft) => latestDraftMessage.get(draft.id) === msg.id);
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex flex-col items-end gap-1.5">
                    <div className="max-w-[80%] rounded-[12px] bg-[var(--surface-card)] text-[var(--text)] px-4 py-3 text-[16px] leading-[24px] whitespace-pre-wrap">
                      {renderUserMessage(msg.content, msg.inlineReferences)}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label="Sao chép tin nhắn"
                        title="Sao chép"
                        onClick={() => handleCopy(msg.id, msg.content)}
                        className="h-8 px-2 rounded-[8px] bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)] transition-colors inline-flex items-center gap-1 text-[12px] cursor-pointer"
                      >
                        {copiedId === msg.id ? (
                          <>
                            <IconCopyCheckFilled size={15} className="text-[var(--success-fg)]" />
                            <span className="text-[var(--success-fg)] font-semibold">Đã chép</span>
                          </>
                        ) : (
                          <IconCopy size={15} stroke={1.75} />
                        )}
                      </button>
                    </div>
                  </div>
                );
              }

              const streaming = msg.streamStatus === 'streaming';
              const reasoningOpen = expandedReasoning[msg.id] ?? streaming;
              const elapsed = streaming ? Math.max(0, Math.floor((clock - new Date(msg.timestamp).getTime()) / 1000)) : msg.reasoningDurationSec;
              const citationEntries = extractCitationEntries(
                msg.content,
                project,
                msg.referencedSourceNames
              );
              const isCitationsDialogOpenForMsg = citationsDialog?.messageId === msg.id;

              return (
                <div key={msg.id} className="flex flex-col items-start gap-2 max-w-[92%]">
                  {msg.modelId && <span className="text-[12px] text-[var(--text-muted)]">{msg.modelId}{msg.fallbackUsed ? ' · Model dự phòng VRAM' : ''}</span>}
                  {/* Agent response header: ghost reasoning block */}
                  {(msg.reasoning || msg.processingSteps?.length || streaming) && (
                    <div className="w-full max-w-[660px] flex flex-col items-start gap-1">
                      {/* reasoning-component-shadcn (ghost style) */}
                      <div className="w-full rounded-[10px] bg-transparent">
                        <button
                          type="button"
                          aria-expanded={reasoningOpen}
                          onClick={() =>
                            setExpandedReasoning((prev) => ({
                              ...prev,
                              [msg.id]: !(prev[msg.id] ?? streaming),
                            }))
                          }
                          className="inline-flex items-center gap-2 px-2 py-1.5 -ml-2 rounded-[8px] bg-transparent hover:bg-[var(--surface-card-hover)] text-left text-[13px] leading-[18px] font-semibold text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-1.5 tabular-nums">
                            {streaming ? <IconLoader2 size={15} className="animate-spin" /> : reasoningOpen ? (
                              <IconChevronDown size={15} stroke={2} />
                            ) : (
                              <IconChevronRight size={15} stroke={2} />
                            )}
                            <span>
                              {streaming ? 'Đang xử lý' : 'Chi tiết xử lý'}{elapsed !== undefined ? ` · ${elapsed} giây` : ''}
                            </span>
                          </span>
                        </button>
                        {reasoningOpen && (
                          <div className="mt-1.5 ml-1 pl-3 border-l border-[var(--border)] text-[13px] leading-[20px] text-[var(--text-body)] whitespace-pre-line font-mono">
                            {msg.processingSteps?.map((step, index) => <p key={`${index}:${step}`}>{step}</p>)}
                            {msg.reasoning && <div className="mt-2"><p className="font-semibold">Nội dung suy luận do provider trả về</p>{msg.reasoning}</div>}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* markdown-view with clickable low-saturation primary inline citations (accent on hover) */}
                  <div className="w-full text-justify">
                    <CitationMarkdown
                      content={msg.content}
                      project={project}
                      referencedSourceNames={msg.referencedSourceNames}
                    />
                  </div>
                  {msg.streamError && <p role="alert" className="text-[13px] text-[var(--destroy-fg)]">{msg.streamError}{msg.content ? ' Nội dung phía trên là phần nhận được trước khi lỗi, chưa xác nhận đã lưu.' : ''}</p>}

                  {/* Agent actions row: copy icon + RL feedback controls + citations quote button */}
                  {msg.emailDraft && <ChatEmailDraftCard key={msg.emailDraft.id} draft={msg.emailDraft} projectId={project.id} />}
                  {visibleDrafts.map((draft) => <div key={draft.id} className="w-full rounded-[10px] border border-[var(--border)] p-3 flex items-center gap-3">
                    <span className="flex-1 min-w-0 text-[13px]">
                      {draft.draft.title || 'Nháp lịch'}
                      {draft.draft.date && ` · ${draft.draft.date.split('-').reverse().join('/')}`}
                      {draft.draft.startTime && ` · ${draft.draft.startTime}`}
                      {draft.draft.endTime && ` – ${draft.draft.endTime}`}
                      {draft.draft.isApproved ? ' · Đã duyệt' : ' · Chờ duyệt'}
                    </span>
                    <button type="button" onClick={() => setCalendarDialog([draft, ...visibleDrafts.filter((item) => item.id !== draft.id)])} className="text-[13px] font-semibold text-[var(--accent-ink)] shrink-0 cursor-pointer">Rà soát lịch</button>
                  </div>)}
                  {!streaming && msg.streamStatus !== 'error' && <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Sao chép phản hồi"
                      title="Sao chép"
                      onClick={() => handleCopy(msg.id, msg.content)}
                      className="h-8 px-2 rounded-[8px] bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)] transition-colors inline-flex items-center gap-1 text-[12px] cursor-pointer"
                    >
                      {copiedId === msg.id ? (
                        <>
                          <IconCopyCheckFilled size={15} className="text-[var(--success-fg)]" />
                          <span className="text-[var(--success-fg)] font-semibold">Đã chép</span>
                        </>
                      ) : (
                        <IconCopy size={15} stroke={1.75} />
                      )}
                    </button>

                    {activeSession && project.config.collectRlFeedback && (
                      <>
                        <button
                          type="button"
                          aria-label="Đánh giá hữu ích"
                          title="Hữu ích (ghi nhận tín hiệu RL)"
                          onClick={() => setMessageFeedback(activeSession.id, msg.id, 'up')}
                          className={`w-8 h-8 rounded-[8px] flex items-center justify-center transition-colors cursor-pointer ${
                            msg.feedback === 'up'
                              ? 'bg-[var(--success-bg)] text-[var(--success-fg)]'
                              : 'bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)]'
                          }`}
                        >
                          {msg.feedback === 'up' ? (
                            <IconThumbUpFilled size={15} />
                          ) : (
                            <IconThumbUp size={15} stroke={1.75} />
                          )}
                        </button>
                        <button
                          type="button"
                          aria-label="Đánh giá cần cải thiện"
                          title="Cần cải thiện (ghi nhận tín hiệu RL)"
                          onClick={() => setMessageFeedback(activeSession.id, msg.id, 'down')}
                          className={`w-8 h-8 rounded-[8px] flex items-center justify-center transition-colors cursor-pointer ${
                            msg.feedback === 'down'
                              ? 'bg-[var(--destroy-bg)] text-[var(--destroy-fg)]'
                              : 'bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)]'
                          }`}
                        >
                          {msg.feedback === 'down' ? (
                            <IconThumbDownFilled size={15} />
                          ) : (
                            <IconThumbDown size={15} stroke={1.75} />
                          )}
                        </button>
                      </>
                    )}

                    {citationEntries.length > 0 && (
                      <button
                        type="button"
                        aria-label={`Mở danh sách ${citationEntries.length} trích dẫn nguồn`}
                        title={`Trích dẫn nguồn (${citationEntries.length})`}
                        onClick={() =>
                          setCitationsDialog({
                            messageId: msg.id,
                            entries: citationEntries,
                          })
                        }
                        className={`h-8 px-2 rounded-[8px] bg-transparent hover:bg-[var(--surface-card-hover)] text-[12px] leading-[16px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                          isCitationsDialogOpenForMsg
                            ? 'text-[var(--accent-ink)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {isCitationsDialogOpenForMsg ? (
                          <IconQuoteFilled size={15} className="shrink-0" />
                        ) : (
                          <IconQuote size={15} stroke={1.75} className="shrink-0" />
                        )}
                        <span className="tabular-nums">
                          {citationEntries.length} trích dẫn nguồn
                        </span>
                      </button>
                    )}
                  </div>}
                </div>
              );
            })}

            <div ref={messagesEndRef} />
          </div>
        </div>
      )}

      {/* chat-component: w.center h.bottom (grows upward as lines wrap, no visible scrollbar) */}
      <div className="relative shrink-0 pt-3 max-w-[760px] w-full mx-auto">
        {composerTrigger && (
          <div className="absolute inset-x-0 bottom-full z-30 mb-1 max-w-[460px] rounded-[12px] bg-[var(--surface)] elevated-container">
            <div id={composerMenuId} ref={composerMenuRef} role="listbox"
              aria-label={composerTrigger.kind === 'recipient' ? 'Người nhận mail và tài nguyên' : 'Công cụ'}
              className="scroll-area max-h-[min(22rem,55dvh)] divide-y divide-[var(--divider)]">
              {composerGroups.map(({ label, choices, offset, empty }) => (
                <div key={label} role="group" aria-label={label} className="min-w-0 px-1.5 pb-1.5">
                  <div aria-hidden="true" className="px-2.5 py-2 text-[12px] font-semibold text-[var(--text-muted)]">{label}</div>
                  {choices.length ? (
                    <div className="grid gap-0.5">
                      {choices.map((choice, localIndex) => {
                        const index = offset + localIndex;
                        const Icon = choice.kind === 'tool' ? IconTool
                          : choice.kind === 'resource' && choice.resourceType === 'pdf' ? IconFileTypePdf : IconMail;
                        return (
                          <button key={`${choice.kind}:${choice.id}`} id={`${composerMenuId}-${index}`} type="button"
                            role="option" tabIndex={-1} aria-selected={index === activeChoice}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseEnter={() => setActiveChoice(index)}
                            onClick={() => attachComposerChoice(choice)}
                            className={`flex min-w-0 items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left cursor-pointer ${index === activeChoice ? 'bg-[var(--surface-control)]' : ''}`}>
                            <Icon size={16} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] font-semibold text-[var(--text)]">{choice.label}</span>
                              <span className="block truncate text-[12px] text-[var(--text-muted)]">{choice.detail}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : <p role="status" className="px-2.5 pb-2 text-[13px] text-[var(--text-muted)]">{empty || 'Không có mục phù hợp.'}</p>}
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="rounded-[16px] bg-[var(--surface-card)] elevated-subtle px-3.5 py-2.5 flex items-end gap-2.5">
          <div className="relative flex-1 min-w-0">
            {!inputValue && !attachments.length && (
              <span aria-hidden="true" className="pointer-events-none absolute left-1 right-1 top-2 truncate text-[16px] leading-[24px] text-[var(--text-muted)]">
                Nhập tin nhắn · @ người nhận hoặc tài nguyên · / công cụ
              </span>
            )}
            <div
              ref={editorRef}
              contentEditable
              role="textbox"
              aria-multiline="true"
              aria-label="Nhập tin nhắn"
              aria-placeholder="Nhập tin nhắn · @ người nhận hoặc tài nguyên · / công cụ"
              aria-autocomplete="list"
              aria-controls={composerTrigger ? composerMenuId : undefined}
              aria-activedescendant={composerTrigger && composerChoices[activeChoice] ? `${composerMenuId}-${activeChoice}` : undefined}
              onInput={(event) => syncEditor(event.currentTarget, true)}
              onClick={(event) => syncEditor(event.currentTarget)}
              onKeyUp={(event) => syncEditor(event.currentTarget)}
              onBlur={() => setComposerTrigger(null)}
              onKeyDown={handleKeyDown}
              onPaste={(event) => {
                event.preventDefault();
                document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
              }}
              onDrop={(event) => event.preventDefault()}
              className="min-h-[40px] max-h-[184px] overflow-y-auto no-scrollbar whitespace-pre-wrap break-words py-2 px-1 text-[16px] leading-[24px] text-[var(--text)]"
            />
          </div>

          {/* Model selector button (outline) + Popover */}
          <div className="relative shrink-0" ref={popoverRef}>
            <button
              ref={modelButtonRef}
              type="button"
              aria-expanded={modelPopoverOpen}
              onClick={() => setModelPopoverOpen((v) => !v)}
              className="h-9 max-w-[110px] truncate px-3 rounded-[8px] bg-transparent border border-[var(--border)] text-[13px] leading-[18px] font-semibold text-[var(--text-body)] hover:border-[var(--border-hover)] hover:text-[var(--text)] transition-colors whitespace-nowrap cursor-pointer sm:max-w-[200px]"
            >
              {activeModel?.name || 'Chọn mô hình'}
            </button>

            {modelPopoverOpen && (
              <div
                role="dialog"
                aria-label="Chọn mô hình cục bộ"
                className="absolute right-0 bottom-12 w-[min(300px,calc(100vw-5rem))] rounded-[12px] bg-[var(--surface)] elevated-container z-30 flex flex-col max-h-[340px]"
              >
                {/* popover header: left "Mô hình", right settings-2 icon */}
                <div className="flex items-center justify-between px-4 py-3 shrink-0">
                  <span className="text-[14px] leading-[20px] font-bold text-[var(--text)]">
                    Mô hình
                  </span>
                  <button
                    type="button"
                    aria-label="Cài đặt mô hình cục bộ"
                    title="Cài đặt Local LLM & Adapter RL"
                    onClick={() => {
                      setModelPopoverOpen(false);
                      setModelSettingsOpen(true);
                    }}
                    className="w-8 h-8 flex items-center justify-center rounded-[8px] bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)] transition-colors cursor-pointer"
                  >
                    <IconSettings2 size={18} stroke={1.75} />
                  </button>
                </div>

                <div className="h-px w-full bg-[var(--divider)] shrink-0" />

                {/* popover content: scroll enable, stacked by provider */}
                <div className="scroll-area p-2.5 flex flex-col gap-3">
                  {modelsByProvider.map(([provider, models]) => (
                    <div key={provider} className="flex flex-col gap-1">
                      <span className="px-2 pt-1 pb-0.5 text-[15px] leading-[22px] font-bold text-[var(--text)] tracking-[-0.005em]">
                        {provider}
                      </span>
                      <div className="flex flex-col gap-0.5">
                        {models.map((m) => {
                          const isSelected = m.id === selectedModelId;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setSelectedModelId(m.id);
                                setModelPopoverOpen(false);
                              }}
                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] text-left transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-[var(--surface-control)] text-[var(--text)]'
                                  : 'bg-transparent text-[var(--text-body)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)]'
                              }`}
                            >
                              <div className="min-w-0 flex flex-col">
                                <span className="text-[13px] leading-[18px] font-semibold truncate">
                                  {m.name}
                                </span>
                                <span className="text-[12px] leading-[16px] text-[var(--text-muted)] tabular-nums">
                                  {m.quantization} · {m.contextWindow}
                                </span>
                              </div>
                              {isSelected && (
                                <IconCheck
                                  size={16}
                                  stroke={2}
                                  className="shrink-0 text-[var(--accent-ink)]"
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Send icon button: arrow-narrow-up (filled) */}
          <button
            ref={sendButtonRef}
            type="button"
            aria-label="Gửi tin nhắn"
            title="Gửi tin nhắn (Enter)"
            disabled={!inputValue.trim() || isAgentResponding || !activeModel}
            onClick={handleSend}
            className={`w-9 h-9 rounded-[8px] flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
              inputValue.trim() && !isAgentResponding
                ? 'bg-[#FCA311] text-[#14213D] hover:bg-[var(--accent-hover)]'
                : 'bg-[var(--surface-recessed)] text-[var(--text-muted)]/60 cursor-not-allowed'
            }`}
          >
            <IconArrowNarrowUp size={20} stroke={2} />
          </button>
        </div>
      </div>

      {/* Provider & Local LLM Settings Dialog (triggered by settings-2) */}
      {calendarDialog && <CalendarDraftDialog projectId={project.id} drafts={calendarDialog} onClose={() => setCalendarDialog(null)} />}
      <ModelSettingsDialog
        open={modelSettingsOpen}
        onClose={() => setModelSettingsOpen(false)}
      />

      {/* Source Citations Dialog triggered by Quote icon */}
      {citationsDialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-4"
          onClick={() => setCitationsDialog(null)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="citations-dialog-title"
        >
          <div
            className="w-full max-w-[540px] rounded-[16px] bg-[var(--surface)] elevated-container flex flex-col max-h-[82vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 shrink-0">
              <div className="flex items-center gap-2.5">
                <IconQuoteFilled size={20} className="text-[var(--accent-ink)] shrink-0" />
                <h3
                  id="citations-dialog-title"
                  className="text-[18px] leading-[24px] font-semibold text-[var(--text)]"
                >
                  Trích dẫn nguồn ({citationsDialog.entries.length})
                </h3>
              </div>
              <button
                type="button"
                aria-label="Đóng hộp thoại trích dẫn"
                onClick={() => setCitationsDialog(null)}
                className="w-9 h-9 flex items-center justify-center rounded-[8px] bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)] transition-colors cursor-pointer"
              >
                <IconX size={20} stroke={1.75} />
              </button>
            </div>

            <div className="h-px w-full bg-[var(--divider)] shrink-0" />

            <div className="p-5 scroll-area flex flex-col gap-2.5">
              {citationsDialog.entries.map((entry) => {
                const resolved = resolvePdfCitationTarget(entry.pdf, entry.page);
                const pageObj = entry.pdf.pages?.find(
                  (p) => p.pageNumber === resolved.pageNumber
                );
                const secObj =
                  pageObj?.sections.find((s) => s.id === resolved.sectionId) ??
                  pageObj?.sections[0];
                const isFocused =
                  pdfViewer?.resourceId === entry.pdf.id &&
                  pdfViewer?.targetPage === resolved.pageNumber &&
                  pdfViewer?.citationQuote === entry.quote;

                return (
                  <button
                    key={`${entry.pdf.id}-${entry.rawLabel}-${entry.quote || ""}`}
                    type="button"
                    onClick={() => {
                      openPdfViewer(project.id, entry.pdf.id, {
                        page: entry.page,
                        sectionId: resolved.sectionId,
                        citationLabel: entry.rawLabel,
                        citationQuote: entry.quote,
                      });
                      setCitationsDialog(null);
                    }}
                    className="group w-full text-left rounded-[12px] bg-[var(--surface-recessed)] hover:bg-[var(--surface-card-hover)] p-3.5 flex flex-col gap-2 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <IconFileTypePdf
                          size={17}
                          stroke={1.75}
                          className="text-[#E34D45] shrink-0"
                        />
                        <span className="text-[13px] leading-[18px] font-semibold text-[var(--text)] truncate">
                          {entry.pdf.fileName}
                        </span>
                      </span>

                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] text-[12px] leading-[16px] font-semibold tabular-nums shrink-0 transition-colors ${
                          isFocused
                            ? 'bg-[var(--surface-control)] text-[var(--accent-ink)] group-hover:bg-[#FCA311] group-hover:text-[#14213D]'
                            : 'bg-[var(--surface-control)] text-[var(--text)] group-hover:bg-[#FCA311] group-hover:text-[#14213D]'
                        }`}
                      >
                        <IconBookmarkFilled size={11} />
                        <span>{entry.rawLabel}</span>
                      </span>
                    </div>

                    {entry.quote && <p className="text-[12px] text-[var(--text-muted)] line-clamp-3">“{entry.quote}”</p>}
                    {!entry.quote && secObj && (
                      <div className="flex flex-col gap-1">
                        {secObj.heading && (
                          <span className="text-[12px] leading-[18px] font-semibold text-[var(--text)]">
                            {secObj.heading}
                          </span>
                        )}
                        {secObj.paragraphs[0] && (
                          <p className="text-[12px] leading-[18px] text-[var(--text-muted)] line-clamp-2">
                            {secObj.paragraphs[0]}
                          </p>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
