import { IconPaperclip, IconX } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest, projectPath } from '../lib/api-client';
import { chatEmailDraftSchema } from '../lib/chat-stream';
import { MAX_REPLY_ATTACHMENT_BYTES } from '../lib/email-reply-api';
import { detokenizeEmailBody, detokenizeText, EMPTY_SECRETS } from '../lib/secret-box';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { ChatEmailDraft } from '../types/workspace';
import { EmailBodyEditor, plainEmailHtml, type EmailBody } from './EmailBodyEditor';

export function ChatEmailDraftCard({
  draft,
  projectId,
  embedded = false,
  onUpdated,
}: {
  draft: ChatEmailDraft;
  projectId: string;
  embedded?: boolean;
  onUpdated?: (next: ChatEmailDraft) => void;
}) {
  const secrets = useWorkspaceStore((s) => s.projectSecrets[projectId] ?? EMPTY_SECRETS);
  const updateChatEmailDraft = useWorkspaceStore((s) => s.updateChatEmailDraft);
  const watchDailyOverviewUpdate = useWorkspaceStore((s) => s.watchDailyOverviewUpdate);
  const addToast = useWorkspaceStore((s) => s.addToast);
  const formRef = useRef<HTMLFormElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState(draft);
  const [subject, setSubject] = useState(draft.subject);
  const [editorBody, setEditorBody] = useState<EmailBody>({ text: draft.body, html: draft.body_html });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(draft.error);
  const [uploads, setUploads] = useState<File[]>([]);

  useEffect(() => {
    setState(draft);
    setSubject(draft.subject);
    setEditorBody({ text: draft.body, html: draft.body_html });
    setError(draft.error);
  }, [draft.id, draft.status, draft.body, draft.body_html, draft.subject, draft.error]);

  const visibleBody = detokenizeEmailBody(editorBody, secrets);
  const checkOnly = state.status === 'sending' || state.status === 'uncertain';
  const sent = state.status === 'sent';
  const fieldClass = 'w-full min-w-0 rounded-[var(--ds-radius-sm)] bg-[var(--surface-control)] p-2 text-[13px] text-[var(--text)]';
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
      body: visibleBody.text,
      body_html: visibleBody.html || plainEmailHtml(visibleBody.text),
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
      setSubject(next.subject);
      updateChatEmailDraft(projectId, draft.id, next);
      onUpdated?.(next);
      if (next.status === 'sent') {
        setEditorBody({ text: next.body, html: next.body_html });
        setUploads([]);
        watchDailyOverviewUpdate(projectId);
        addToast('success', 'Đã gửi email qua Gmail.');
      }
      setError(next.error);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status < 500) {
        setError(cause.message);
      } else {
        const uncertain: ChatEmailDraft = {
          ...state,
          status: 'uncertain',
          error: 'Chưa xác nhận được kết quả gửi. Hãy kiểm tra lại.',
        };
        setState(uncertain);
        updateChatEmailDraft(projectId, draft.id, uncertain);
        onUpdated?.(uncertain);
        setError('Chưa xác nhận được kết quả gửi. Hãy kiểm tra lại.');
      }
    } finally {
      setBusy(false);
    }
  };

  const formContent = (
    <form ref={formRef} className={embedded ? 'flex flex-col gap-3' : 'mt-3 flex flex-col gap-2'} onSubmit={(event) => event.preventDefault()}>
      <fieldset key={sent ? 'sent' : 'review'} disabled={busy || sent || checkOnly} className="flex min-w-0 flex-col gap-2.5">
        {state.all_project_members ? (
          <details className="rounded-[var(--ds-radius-sm)] border border-[var(--border)] bg-transparent p-2">
            <summary className="cursor-pointer">Đến · <span className="font-semibold text-[var(--accent-ink)]">@all</span> · Xem người nhận</summary>
            <input name="to" aria-label="Đến" className={`${fieldClass} mt-2`} defaultValue={state.to.join(', ')} />
          </details>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="text-[13px] font-semibold text-[var(--text)]">Đến</span>
            <input name="to" className={fieldClass} defaultValue={state.to.join(', ')} required />
          </label>
        )}
        <label className="flex flex-col gap-1">
          <span className="text-[13px] font-semibold text-[var(--text)]">Tiêu đề</span>
          <input name="subject" className={fieldClass} value={detokenizeText(subject, secrets)} onChange={(event) => setSubject(event.target.value)} maxLength={500} required />
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-[13px] font-semibold text-[var(--text)]">Nội dung email</span>
          <EmailBodyEditor value={visibleBody} onChange={setEditorBody} disabled={busy || sent || checkOnly} />
        </div>
      </fieldset>
      {canEdit && (
        <div className="flex items-center gap-2">
          <input ref={uploadRef} type="file" multiple hidden onChange={(event) => {
            addUploads(Array.from(event.currentTarget.files || []));
            event.currentTarget.value = '';
          }} />
          <button type="button" onClick={() => uploadRef.current?.click()}
            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[var(--ds-radius-sm)] bg-[var(--surface-control)] px-3 text-[13px] font-semibold text-[var(--text)] hover:bg-[var(--surface-control-hover)] transition-colors">
            <IconPaperclip size={16} aria-hidden="true" className="shrink-0" /> Đính kèm tệp
          </button>
        </div>
      )}
      {(uploads.length > 0 || Boolean(state.files?.length)) && (
        <ul aria-label="Tệp đính kèm" className="flex flex-wrap gap-1.5">
          {(uploads.length ? uploads.map((file, index) => ({ id: String(index), name: file.name })) : state.files || []).map((file, index) => (
            <li key={file.id} className="inline-flex min-w-0 items-center gap-1 rounded-[var(--ds-radius-sm)] bg-[var(--surface-control)] pl-2.5 pr-1 py-0.5 text-[12px]">
              <span className="truncate">{file.name}</span>
              {canEdit && uploads.length > 0 && (
                <button type="button" aria-label={`Gỡ ${file.name}`} className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[var(--ds-radius-xs)] p-0 text-[var(--text-muted)] hover:bg-[var(--surface-control-hover)] hover:text-[var(--text)]" onClick={() => setUploads((current) => current.filter((_, i) => i !== index))}>
                  <IconX size={14} aria-hidden="true" className="shrink-0" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {needsReselect && (
        <p className="text-[12px] text-[var(--warning-fg)]">
          Chọn lại tệp để gửi. <button type="button" className="underline cursor-pointer" onClick={() => setState((current) => ({ ...current, files: [] }))}>Bỏ các tệp cũ</button>
        </p>
      )}
      <div className="flex items-center justify-end gap-3 pt-1">
        {error && <span role="alert" className="text-[12px] text-[var(--warning-fg)]">{error}</span>}
        {sent ? <span role="status" className="text-[13px] font-semibold text-[var(--success-fg)]">Đã gửi qua Gmail</span> : (
          <button type="button" disabled={busy || needsReselect} onClick={() => void act()}
            className="h-9 cursor-pointer rounded-[var(--ds-radius-sm)] bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--primary-500)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors">
            {busy ? (checkOnly ? 'Đang kiểm tra…' : 'Đang gửi…') : checkOnly ? 'Kiểm tra kết quả' : 'Gửi email'}
          </button>
        )}
      </div>
    </form>
  );

  if (embedded) {
    return <div className="text-[13px]">{formContent}</div>;
  }

  return (
    <details className="w-full rounded-[var(--ds-radius-md)] border border-[var(--border)] bg-transparent p-3 text-[13px]">
      <summary className="cursor-pointer font-semibold text-[var(--text)]">{sent ? 'Đã gửi email' : 'Rà soát email'} · {detokenizeText(state.subject, secrets)}</summary>
      {formContent}
    </details>
  );
}
