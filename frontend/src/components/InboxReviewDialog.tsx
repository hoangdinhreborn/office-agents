import { IconX } from '@tabler/icons-react';
import { Dialog } from 'radix-ui';
import { useEffect, useId, useRef, useState } from 'react';
import {
  getInboxNoticePreview, gmailMailboxUrl, gmailNoticeUrl, listInboxLabels,
  type InboxLabel, type InboxNotice, type InboxPreview,
} from '../lib/inbox-api';

export const inboxStatuses: Record<InboxNotice['status'], string> = {
  pending: 'Đang xử lý', routed: 'Đã gắn nhãn và lưu trữ', labeled: 'Đã gắn nhãn',
  needs_review: 'Cần xem xét', uncertain: 'Chưa xác nhận kết quả',
};
export const inboxActionStyle = 'rounded-md border border-[var(--border)] px-2.5 py-1 text-xs font-semibold text-[var(--text)] hover:bg-[var(--surface-card-hover)] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed';
export const inboxErrorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
export function inboxTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString('vi-VN');
}

function searchKey(value: string) {
  return value.trim().toLocaleLowerCase('vi').normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
}

type Load<T> = { state: 'loading' } | { state: 'ready'; data: T } | { state: 'error'; message: string };

type Props = {
  notice: InboxNotice;
  projectTitle?: string;
  busy: boolean;
  canRoute: boolean;
  verifyAccount: (signal: AbortSignal) => Promise<void>;
  confirmRoute: (labelId: string) => Promise<void>;
  onClose: () => void;
  restoreFocus: () => void;
};

export function InboxReviewDialog({ notice, projectTitle, busy, canRoute, verifyAccount, confirmRoute, onClose, restoreFocus }: Props) {
  const fieldId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const active = useRef(false);
  const [preview, setPreview] = useState<Load<InboxPreview>>({ state: 'loading' });
  const [labels, setLabels] = useState<Load<InboxLabel[]>>({ state: 'loading' });
  const [labelRevision, setLabelRevision] = useState(0);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [labelId, setLabelId] = useState('');
  const [routeError, setRouteError] = useState<string | null>(null);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listInboxLabels(signal).then(async (items) => {
      // The label catalog is mailbox-wide and contains no account key of its own.
      await verifyAccount(signal);
      if (!signal.aborted) setLabels({ state: 'ready', data: items });
    }).catch((error: unknown) => {
      if (!signal.aborted) setLabels({ state: 'error', message: inboxErrorMessage(error, 'Không thể tải nhãn Gmail.') });
    });
    return () => controller.abort();
  }, [labelRevision, verifyAccount]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void getInboxNoticePreview(notice.id, signal).then((data) => {
      if (!signal.aborted) setPreview({ state: 'ready', data });
    }).catch(() => {
      if (!signal.aborted) setPreview({ state: 'error', message: 'Không thể tải bản xem trước. Bạn có thể đọc thư đầy đủ trong Gmail hoặc tiếp tục chọn nhãn.' });
    });
    return () => controller.abort();
  }, [notice.id, previewRevision]);

  const items = labels.state === 'ready' ? labels.data : [];
  const selected = items.find((label) => label.id === labelId);
  const term = searchKey(query);
  const visible = items.filter((label) => !term || searchKey(label.name).includes(term));

  async function submit() {
    if (!selected || busy || !canRoute) return;
    setRouteError(null);
    try { await confirmRoute(selected.id); }
    catch (error) {
      if (active.current) setRouteError(inboxErrorMessage(error, 'Không thể gắn nhãn và lưu trữ thư.'));
    }
  }

  return (
    <Dialog.Root open onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/55" />
        <Dialog.Content data-testid="inbox-review-dialog"
          onOpenAutoFocus={(event) => { event.preventDefault(); title.current?.focus(); }}
          onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
          className="fixed left-1/2 top-1/2 z-[61] flex w-[calc(100%-2rem)] max-w-2xl max-h-[calc(100dvh-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-panel)] text-sm text-[var(--text)] shadow-xl">
          <div className="scroll-area min-h-0 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-6">
          <header className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title ref={title} tabIndex={-1} className="text-lg font-bold">Xem thư và chọn nhãn</Dialog.Title>
              <Dialog.Description className="mt-1 text-[var(--text-muted)]">Đọc bản xem trước trước khi chọn nhãn Gmail.</Dialog.Description>
            </div>
            <Dialog.Close aria-label="Đóng cửa sổ xem thư" className={inboxActionStyle}><IconX size={16} aria-hidden="true" /></Dialog.Close>
          </header>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 [overflow-wrap:anywhere]">
            <dt className="font-semibold">Tiêu đề</dt><dd>{notice.subject || '(Không có tiêu đề)'}</dd>
            <dt className="font-semibold">Người gửi</dt><dd>{notice.sender_email || 'Không rõ'}</dd>
            <dt className="font-semibold">Đã nhận</dt><dd><time dateTime={notice.received_at}>{inboxTime(notice.received_at)}</time></dd>
            <dt className="font-semibold">Trạng thái</dt><dd>{inboxStatuses[notice.status]}</dd>
            {notice.detail && <><dt className="font-semibold">Chi tiết</dt><dd>{notice.detail}</dd></>}
            <dt className="font-semibold">Đã xem</dt><dd>{notice.seen_at ? <time dateTime={notice.seen_at}>{inboxTime(notice.seen_at)}</time> : 'Chưa xem'}</dd>
            {(notice.label_name || notice.label_id) && <><dt className="font-semibold">Nhãn đích</dt><dd>{notice.label_name || notice.label_id}</dd></>}
            {projectTitle && <><dt className="font-semibold text-[var(--text-muted)]">Dự án</dt><dd className="text-[var(--text-muted)]">{projectTitle}</dd></>}
          </dl>
          <section aria-labelledby={`${fieldId}-preview-title`} className="space-y-2 border-t border-[var(--border)] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id={`${fieldId}-preview-title`} className="font-bold">Bản xem trước nội dung thư</h3>
              <a data-testid="inbox-review-gmail" href={gmailNoticeUrl(notice)} target="_blank" rel="noopener noreferrer" className={inboxActionStyle}>Mở trong Gmail</a>
            </div>
            <p className="text-[var(--text-muted)]"><a href={gmailMailboxUrl(notice)} target="_blank" rel="noopener noreferrer" className="underline">Mở hộp thư Gmail</a> · Nếu không thấy thư, kiểm tra tài khoản đang đăng nhập trong Gmail.</p>
            {preview.state === 'loading' && <p role="status" className="text-[var(--text-muted)]">Đang tải bản xem trước…</p>}
            {preview.state === 'error' && <div className="space-y-2">
              <p role="alert" data-testid="inbox-review-preview-error">{preview.message}</p>
              <button type="button" className={inboxActionStyle} onClick={() => { setPreview({ state: 'loading' }); setPreviewRevision((v) => v + 1); }}>Tải lại bản xem trước</button>
            </div>}
            {preview.state === 'ready' && <>
              {preview.data.labels.length > 0 && <p className="text-[var(--text-muted)] [overflow-wrap:anywhere]">Nhãn hiện có: {preview.data.labels.map((label) => label.name).join(', ')}</p>}
              <div data-testid="inbox-review-preview" tabIndex={0} role="region" aria-labelledby={`${fieldId}-preview-title`}
                className="scroll-area max-h-52 min-h-12 overflow-y-auto rounded-md border border-[var(--border)] bg-[var(--surface-recessed)] p-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {preview.data.body || 'Thư không có nội dung văn bản để xem trước.'}
              </div>
              {preview.data.truncated && <p className="text-[var(--text-muted)]">Bản xem trước đã được rút gọn. Mở trong Gmail để đọc toàn bộ thư.</p>}
            </>}
          </section>
          <form id={`${fieldId}-route`} aria-label="Chọn nhãn Gmail" aria-describedby={`${fieldId}-archive`} className="space-y-2 border-t border-[var(--border)] pt-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <fieldset disabled={busy} className="space-y-2">
              <legend className="mb-2 font-bold">Nhãn Gmail đích</legend>
              {labels.state === 'loading' && <p role="status" className="text-[var(--text-muted)]">Đang tải nhãn Gmail…</p>}
              {labels.state === 'error' && <div className="space-y-2">
                <p role="alert">{labels.message}</p>
                <button type="button" className={inboxActionStyle} onClick={() => { setLabels({ state: 'loading' }); setLabelRevision((v) => v + 1); }}>Tải lại nhãn Gmail</button>
              </div>}
              {labels.state === 'ready' && (items.length > 0 ? <>
                <label htmlFor={`${fieldId}-search`} className="block text-xs font-semibold">Tìm nhãn Gmail</label>
                <input id={`${fieldId}-search`} data-testid="inbox-label-search" type="search" autoComplete="off" value={query} onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-panel)] px-2 py-1.5 text-sm" />
                {visible.length === 0 ? <p role="status" className="text-[var(--text-muted)]">Không tìm thấy nhãn phù hợp.</p> : (
                  <ul className="scroll-area max-h-40 divide-y divide-[var(--border)] overflow-y-auto rounded-md border border-[var(--border)]" aria-label="Nhãn Gmail phù hợp">
                    {visible.map((label) => <li key={label.id}>
                      <label className="flex cursor-pointer items-center gap-2 p-2 hover:bg-[var(--surface-card-hover)]">
                        <input type="radio" name={`${fieldId}-label`} data-testid={`inbox-label-option-${label.id}`} checked={label.id === labelId} value={label.id}
                          onChange={() => { setLabelId(label.id); setRouteError(null); }} className="size-4 shrink-0 accent-[#FCA311]" />
                        <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-semibold">{label.name}</span>
                          {label.project_title && <span className="block text-xs text-[var(--text-muted)]">Dự án: {label.project_title}</span>}
                        </span>
                      </label>
                    </li>)}
                  </ul>
                )}
              </> : <div className="space-y-2">
                <p className="text-[var(--text-muted)]">Không có nhãn Gmail do người dùng tạo. Bạn có thể tạo nhãn trong Gmail rồi tải lại.</p>
                <button type="button" className={inboxActionStyle} onClick={() => { setLabels({ state: 'loading' }); setLabelRevision((v) => v + 1); }}>Tải lại nhãn Gmail</button>
              </div>)}
            </fieldset>
            {selected && <p className="[overflow-wrap:anywhere]">Nhãn đã chọn: <strong>{selected.name}</strong></p>}
            <p id={`${fieldId}-archive`} className="text-[var(--text-muted)]">Thao tác này gắn nhãn đã chọn và lưu trữ thư, đưa thư ra khỏi Hộp thư đến (Inbox) của Gmail.</p>
          </form>
          </div>
          <footer className="shrink-0 space-y-2 border-t border-[var(--border)] px-4 py-3 sm:px-6">
            {routeError && <p role="alert" className="max-h-20 overflow-y-auto text-[var(--destroy-fg)] [overflow-wrap:anywhere]">{routeError}</p>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {busy && <span role="status" className="text-[var(--text-muted)]">Đang xử lý…</span>}
              <Dialog.Close type="button" className={inboxActionStyle}>Đóng</Dialog.Close>
              <button form={`${fieldId}-route`} type="submit" data-testid="inbox-route-confirm" disabled={!selected || busy || !canRoute} className={inboxActionStyle}>Gắn nhãn và lưu trữ</button>
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
