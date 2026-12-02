import { IconDots, IconLoader2, IconX } from '@tabler/icons-react';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { AlertDialog, Dialog } from 'radix-ui';
import * as api from '../lib/calendar-api';
import { detokenizeText, EMPTY_SECRETS } from '../lib/secret-box';
import { ApiError } from '../lib/api-client';
import { googleLoginUrl } from '../lib/google-auth-api';
import type { CalendarConflict, CalendarDraftItem, RepeatOption, ScheduleDraft } from '../types/workspace';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { CustomRepeatDialog } from './CustomRepeatDialog';
import { formatRepeatSummary } from '../utils/format';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu';

const EMPTY_ITEMS: CalendarDraftItem[] = [];
const repeats: RepeatOption[] = ['Does not repeat', 'Daily', 'Weekly on Wednesday', 'Monthly on the fourth Wednesday',
  'Monthly on the last Wednesday', 'Annually on November 25', 'Every weekday (Monday to Friday)', 'Custom...'];
const labels = ['Không lặp', 'Hằng ngày', 'Hằng tuần theo ngày đã chọn', 'Hằng tháng theo thứ và tuần đã chọn',
  'Hằng tháng vào thứ cuối cùng tương ứng', 'Hằng năm theo ngày đã chọn', 'Các ngày thứ Hai–thứ Sáu', 'Tùy chỉnh…'];
const inputClass = 'w-full min-w-0 h-9 px-2.5 rounded-[var(--ds-radius-sm)] bg-[var(--surface-control)] text-[13px] text-[var(--text)]';

function suggestedEndTime(start: string): string {
  if (!/^(?:[01]\d|2[0-2]):[0-5]\d$/.test(start)) return '';
  const [hour, minute] = start.split(':');
  return `${String(Number(hour) + 1).padStart(2, '0')}:${minute}`;
}

export function CalendarDraftForm({ projectId, resourceId = null, initialDrafts = EMPTY_ITEMS, ref, onClose }: {
  projectId: string; resourceId?: string | null; initialDrafts?: CalendarDraftItem[];
  ref?: Ref<{ requestClose: () => void }>; onClose?: () => void;
}) {
  const secrets = useWorkspaceStore((s) => s.projectSecrets[projectId] ?? EMPTY_SECRETS);
  const refresh = useWorkspaceStore((s) => s.refreshCalendarData);
  const addToast = useWorkspaceStore((s) => s.addToast);
  const [items, setItems] = useState(initialDrafts);
  const [item, setItem] = useState<CalendarDraftItem | null>(initialDrafts[0] || null);
  const [draftInput, setDraft] = useState<ScheduleDraft>(initialDrafts[0]?.draft || api.emptySchedule());
  const [dirty, setDirty] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const stepTitle = useRef<HTMLHeadingElement>(null);
  const goToStep = (next: 1 | 2) => {
    setStep(next);
    requestAnimationFrame(() => stepTitle.current?.focus());
  };
  const [busy, setBusy] = useState(false);
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [googleCheck, setGoogleCheck] = useState<{ found: boolean; message: string } | null>(null);
  useEffect(() => { setGoogleCheck(null); }, [item?.id, item?.eventId]);
  const [conflicts, setConflicts] = useState<CalendarConflict[]>([]);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<{ message: string; reconnect: boolean } | null>(null);
  const [checkedKey, setCheckedKey] = useState<string | null>(null);
  const reconnectStarted = useRef(false);
  const [checkNonce, setCheckNonce] = useState(0);
  const [allowConflicts, setAllowConflicts] = useState(false);
  const locked = Boolean(item?.eventId);
  const suggestedEnd = !locked && draftInput.date && !draftInput.allDay && !draftInput.endTime
    ? suggestedEndTime(draftInput.startTime) : '';
  const draft = {
    ...draftInput,
    title: detokenizeText(draftInput.title, secrets),
    description: detokenizeText(draftInput.description, secrets),
    endTime: suggestedEnd || draftInput.endTime,
  };
  const hasResolvedFields = draftInput.title !== draft.title || draftInput.description !== draft.description;
  const complete = Boolean(draft.title.trim() && draft.date && (!draft.hasDeadline || draft.deadlineDate)
    && (draft.allDay || (draft.startTime && draft.endTime && draft.endTime > draft.startTime)));
  const draftKey = JSON.stringify([projectId, item?.eventId, draft.date, draft.startTime, draft.endTime, draft.allDay, complete, checkNonce]);

  useImperativeHandle(ref, () => ({ requestClose: () => {
    if (busy) return;
    if (repeatOpen) { setRepeatOpen(false); return; }
    if (dirty) { setError(null); setConfirmClose(true); }
    else onClose?.();
  } }), [busy, dirty, onClose, repeatOpen]);

  useEffect(() => {
    // A refresh elsewhere must not erase edits that the user has not saved.
    if (dirty || busy) return;
    setItems(initialDrafts);
    const selected = initialDrafts.find((row) => row.id === item?.id) || initialDrafts[0] || null;
    setItem(selected); setDraft(selected?.draft || api.emptySchedule());
  }, [initialDrafts]);

  useEffect(() => {
    setAllowConflicts(false); setCheckError(null); setCheckedKey(null); setConflicts([]);
    if (!complete || locked) { setChecking(false); return; }
    let cancelled = false;
    setChecking(true);
    const timer = window.setTimeout(() => {
      void api.checkConflicts(projectId, draft, item?.eventId).then((list) => {
        if (!cancelled) { setConflicts(list); setCheckedKey(draftKey); }
      })
        .catch((e: unknown) => {
          if (!cancelled) setCheckError({ message: e instanceof Error ? e.message : 'Chưa kiểm tra được lịch.', reconnect: e instanceof ApiError && e.status === 401 });
        })
        .finally(() => { if (!cancelled) setChecking(false); });
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [draftKey, locked]);

  useEffect(() => {
    const recheck = () => {
      if (reconnectStarted.current) { reconnectStarted.current = false; setCheckNonce((n) => n + 1); }
    };
    window.addEventListener('focus', recheck);
    return () => window.removeEventListener('focus', recheck);
  }, []);

  const edit = (patch: Partial<ScheduleDraft>) => { setDraft((prev) => ({ ...prev, ...patch })); setDirty(true); setError(null); };
  const accept = (next: CalendarDraftItem) => {
    setItem(next); setDraft(next.draft); setDirty(false);
    setItems((old) => [next, ...old.filter((row) => row.id !== next.id)]);
  };
  const persist = async () => {
    if (item && !dirty && !suggestedEnd && !hasResolvedFields) return item;
    const saved = await api.saveDraft(projectId, resourceId, item, draft);
    accept(saved); return saved;
  };
  const recover = async (id = item?.id) => {
    if (id) { try { accept(await api.readDraft(projectId, id)); } catch { /* Keep the error and current input visible. */ } }
  };
  const save = async () => {
    setBusy(true); setError(null);
    try { await persist(); addToast('success', 'Đã lưu nháp lịch.'); await refresh(projectId); }
    catch (e) { setError(e instanceof Error ? e.message : 'Không lưu được nháp.'); }
    finally { setBusy(false); }
  };
  const saveAndClose = async () => {
    setBusy(true); setError(null);
    try {
      await persist();
      onClose?.();
      void refresh(projectId);
    } catch (e) { setError(e instanceof Error ? e.message : 'Không lưu được nháp.'); }
    finally { setBusy(false); }
  };
  const approve = async () => {
    setBusy(true); setError(null);
    let currentItem = item;
    try {
      const saved = await persist();
      currentItem = saved;
      const result = await api.approveDraft(projectId, saved, allowConflicts);
      accept(result.draft);
      addToast(result.warning ? 'warning' : 'success', result.warning || (result.isDuplicate ? 'Sự kiện đã có trên Google Calendar.' : 'Đã tạo lịch trên Google Calendar.'), 'Hoàn tác', async () => {
        try { await api.undoEvent(projectId, result.event.id); await refresh(projectId); accept(await api.readDraft(projectId, saved.id)); addToast('success', 'Đã xóa lịch trên Google và giữ lại nháp.'); }
        catch (e) { addToast('warning', e instanceof Error ? e.message : 'Chưa hoàn tác được lịch.'); }
      });
      await refresh(projectId);
    } catch (e) {
      const latestConflicts = api.conflictsFromError(e);
      if (latestConflicts) { setConflicts(latestConflicts); setAllowConflicts(false); }
      if (e instanceof ApiError && e.status === 401) {
        setCheckError({ message: e.message, reconnect: true });
        setCheckedKey(null);
      }
      setError(e instanceof Error ? e.message : 'Chưa tạo được lịch.');
      await recover(currentItem?.id);
    } finally { setBusy(false); }
  };
  const verifyGoogle = async () => {
    if (!item?.eventId) return;
    setBusy(true); setError(null); setGoogleCheck(null);
    try {
      const result = await api.verifyEvent(projectId, item.eventId);
      if (result.draft) accept(result.draft);
      setGoogleCheck({ found: result.state === 'found', message: result.message });
      await refresh(projectId);
    } catch (e) { setError(e instanceof Error ? e.message : 'Chưa kiểm tra được sự kiện trên Google.'); }
    finally { setBusy(false); }
  };
  const undo = async () => {
    if (!item?.eventId) return;
    setBusy(true); setError(null);
    try { await api.undoEvent(projectId, item.eventId); accept(await api.readDraft(projectId, item.id)); await refresh(projectId); addToast('success', 'Đã xóa lịch trên Google; nháp được giữ lại.'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Chưa hoàn tác được lịch.'); await recover(); }
    finally { setBusy(false); }
  };
  const extract = async () => {
    if (!resourceId) return;
    if (dirty) { setError('Lưu hoặc bỏ thay đổi trên nháp hiện tại trước khi trích xuất thêm.'); return; }
    setBusy(true); setError(null);
    try {
      const rows = await api.extractDrafts(projectId, resourceId);
      if (rows.length) { accept(rows[0]); setItems((old) => [...rows, ...old.filter((row) => !rows.some((n) => n.id === row.id))]); }
      else addToast('info', 'Chưa trích xuất được cuộc hẹn hoặc hạn chót từ nguồn. Nháp hiện tại được giữ nguyên.');
      await refresh(projectId);
    } catch (e) { setError(e instanceof Error ? e.message : 'Chưa trích xuất được nháp.'); }
    finally { setBusy(false); }
  };

  return <div className="flex flex-col gap-3">
    {(items.length > 1 || resourceId) && <div className="flex items-center gap-2 flex-wrap">
      {items.length > 1 && <select aria-label="Chọn nháp lịch" disabled={busy} value={item?.id || ''} className={`${inputClass} flex-1`}
        onChange={(e) => { if (dirty) { setError('Lưu hoặc bỏ thay đổi trước khi chuyển nháp.'); return; } const next = items.find((row) => row.id === e.target.value); if (next) accept(next); }}>
        {items.map((row, index) => <option key={row.id} value={row.id}>{detokenizeText(row.draft.title, secrets) || `Nháp ${index + 1}`}{row.draft.isApproved ? ' · Đã duyệt' : ''}</option>)}
      </select>}
      {resourceId && <button type="button" disabled={busy} onClick={() => void extract()} className="text-[12px] font-semibold text-[var(--accent-ink)] disabled:opacity-50 cursor-pointer">Trích xuất từ nguồn</button>}
    </div>}
    {suggestedEnd && <p className="text-[12px] text-[var(--text-muted)]">
      Giờ kết thúc gợi ý là {suggestedEnd}, sau giờ bắt đầu 60 phút. Bạn có thể sửa trước khi duyệt.
    </p>}
    {!suggestedEnd && draft.needsConfirmation && !draft.isApproved && <p className="text-[12px] text-[var(--warning-fg)]">
      {draft.date && draft.startTime && !draft.endTime && !draft.allDay
        ? `Bắt đầu lúc ${draft.startTime}, ngày ${draft.date.split('-').reverse().join('/')}. Bổ sung giờ kết thúc để duyệt lịch.`
        : 'Nguồn chưa có đủ khung giờ sự kiện hoặc cần xác nhận. Hãy rà soát và bổ sung trên nháp trước khi duyệt.'}
    </p>}
    {locked && <p className="text-[12px] text-[var(--text-muted)]">{draft.isApproved ? 'Đã duyệt lịch. Mở Google Calendar để xem sự kiện; hoàn tác trước khi sửa nháp.' : 'Thao tác với Google chưa hoàn tất. Kiểm tra lại kết quả hoặc hoàn tác cùng sự kiện.'}</p>}
    <div className="flex flex-col gap-3">
      <h3 ref={stepTitle} tabIndex={-1} className="text-sm font-semibold">Bước {step}/2 · {step === 1 ? 'Thời gian' : 'Chi tiết lịch'}</h3>
      <fieldset disabled={busy || locked} className="flex flex-col gap-3 disabled:opacity-70">
        {step === 1 ? <>
          <label className="text-[13px] font-semibold">Ngày diễn ra
            <input type="date" lang="vi-VN" className={inputClass} value={draft.date} onChange={(e) => edit({ date: e.target.value })} />
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={draft.allDay} onChange={(e) => edit({ allDay: e.target.checked })} />Cả ngày
          </label>
          {!draft.allDay && <div className="grid grid-cols-2 gap-2">
            <label className="min-w-0 text-[13px] font-semibold">Giờ bắt đầu
              <input type="time" className={inputClass} value={draft.startTime} onChange={(e) => edit({ startTime: e.target.value })} />
            </label>
            <label className="min-w-0 text-[13px] font-semibold">Giờ kết thúc
              <input type="time" className={inputClass} value={draft.endTime} onChange={(e) => edit({ endTime: e.target.value })} />
            </label>
          </div>}
        </> : <>
          <label className="text-[13px] font-semibold">Tiêu đề lịch
            <input className={inputClass} value={draft.title} onChange={(e) => edit({ title: e.target.value })} />
          </label>
          <label className="text-[13px] font-semibold">Tần suất lặp lại
            <select className={inputClass} value={draft.repeat} onChange={(e) => {
              const repeat = repeats.find((value) => value === e.target.value);
              if (repeat === 'Custom...') setRepeatOpen(true); else if (repeat) edit({ repeat });
            }}>{repeats.map((repeat, index) => <option key={repeat} value={repeat}>{labels[index]}</option>)}</select>
          </label>
          {draft.repeat === 'Custom...' && <button type="button" onClick={() => setRepeatOpen(true)} className="text-[12px] font-semibold text-[var(--accent-ink)] text-left cursor-pointer">{formatRepeatSummary(draft.repeat, draft.customRepeat)} · Chỉnh sửa</button>}
          <label className="text-[13px] font-semibold">Hạn chót riêng (tùy chọn)
            <input type="date" lang="vi-VN" className={inputClass} value={draft.hasDeadline ? draft.deadlineDate : ''}
              onChange={(e) => edit({ hasDeadline: Boolean(e.target.value), deadlineDate: e.target.value, deadlineAt: undefined })} />
          </label>
          {draft.hasDeadline && draft.deadlineAt && <p className="text-[12px] text-[var(--text-muted)]">
            Hạn chót từ nguồn: {new Date(draft.deadlineAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' })} (UTC+07).
          </p>}
          <label className="text-[13px] font-semibold">Mô tả sự kiện
            <textarea rows={3} className={`${inputClass} !h-auto py-2`} value={draft.description} onChange={(e) => edit({ description: e.target.value })} />
          </label>
        </>}
      </fieldset>
    </div>
    {!locked && <div className="text-[12px] space-y-2">
      {checking && <p>Đang đối chiếu lịch Google và các dự án…</p>}
      {checkError && <p role="alert" className="text-[var(--warning-fg)]">{checkError.message}{' '}
        {checkError.reconnect
          ? <a href={googleLoginUrl} target="_blank" rel="noopener noreferrer" onClick={() => { reconnectStarted.current = true; }} className="font-semibold underline">Kết nối lại Google</a>
          : <button type="button" onClick={() => setCheckNonce((n) => n + 1)} className="font-semibold underline cursor-pointer">Kiểm tra lại</button>}
      </p>}
      {conflicts.length > 0 && <div className="rounded-[8px] p-3 bg-[var(--warning-bg)] text-[var(--warning-fg)]">
        <p className="font-semibold">Trùng khung giờ với lịch hiện có:</p>
        <ul className="list-disc pl-4">{conflicts.map((c) => <li key={`${c.source}:${c.id}`}>{detokenizeText(c.title, secrets)} · {new Date(c.startTime).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}{c.allDay ? ' · Cả ngày' : ''}</li>)}</ul>
        <label className="flex items-center gap-2 mt-2"><input type="checkbox" checked={allowConflicts} onChange={(e) => setAllowConflicts(e.target.checked)} />Tôi vẫn muốn tạo lịch vào khung giờ này</label>
      </div>}
    </div>}
    {item?.googleAccountEmail && <p className="text-[12px] text-[var(--text-muted)]">Lịch Google: {item.googleAccountEmail}</p>}
    {googleCheck && <p role="status" className={`text-[12px] ${googleCheck.found ? 'text-[var(--text-body)]' : 'text-[var(--warning-fg)]'}`}>{googleCheck.message}</p>}
    {error && <div role="alert" className="text-[12px] text-[var(--destroy-fg)]"><p>{error}</p>{item && <button type="button" disabled={busy} onClick={() => void recover()} className="underline cursor-pointer">Nạp lại nháp đã lưu (bỏ thay đổi chưa lưu)</button>}</div>}
    <div className="flex gap-2 items-center justify-end flex-wrap">
      {dirty && <button type="button" disabled={busy} onClick={() => { setDraft(item?.draft || api.emptySchedule()); setDirty(false); setError(null); }} className="text-[12px] cursor-pointer">Bỏ thay đổi</button>}
      {!locked && <button type="button" disabled={busy || (!dirty && Boolean(item) && !suggestedEnd)} onClick={() => void save()} className="px-3 h-9 rounded-[8px] bg-[var(--surface-control)] text-[13px] disabled:opacity-50 cursor-pointer">Lưu nháp</button>}
      {item?.eventId && !draft.isApproved && <button type="button" disabled={busy} onClick={() => void undo()} className="px-3 h-9 text-[13px] text-[var(--destroy-fg)] disabled:opacity-50 cursor-pointer">{item.operationStatus === 'deleting' ? 'Thử hoàn tác lại' : 'Hoàn tác lịch'}</button>}
      {draft.isApproved && item?.googleLink && <a href={item.googleLink} target="_blank" rel="noopener noreferrer" className="px-3 h-9 rounded-[8px] border border-[var(--border)] text-[13px] font-semibold text-[var(--accent-ink)] inline-flex items-center">Mở Google Calendar</a>}
      {draft.isApproved && item?.eventId && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" disabled={busy} aria-label="Tùy chọn sự kiện" className="h-9 w-9 inline-flex items-center justify-center rounded-[8px] hover:bg-[var(--surface-control)] disabled:opacity-50 cursor-pointer"><IconDots size={18} /></button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void verifyGoogle()}>Kiểm tra trên Google</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void undo()} className="text-[var(--destroy-fg)]">Hoàn tác lịch</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>}
      {step === 2 && <button type="button" disabled={busy} onClick={() => goToStep(1)} className="h-9 rounded-[var(--ds-radius-sm)] px-3 text-[13px] hover:bg-[var(--surface-control)]">Quay lại</button>}
      {step === 1 && <button type="button" disabled={busy} onClick={() => goToStep(2)}
        className={`h-9 rounded-[var(--ds-radius-sm)] px-4 text-[13px] font-semibold ${locked ? 'border border-[var(--border)]' : 'bg-[var(--accent)] text-[var(--primary-500)]'}`}>Tiếp tục</button>}
      {(step === 2 || locked) && !draft.isApproved && item?.operationStatus !== 'deleting' && <button type="button" disabled={busy || (!locked && (!complete || checking || checkedKey !== draftKey || Boolean(checkError) || (conflicts.length > 0 && !allowConflicts)))} onClick={() => void approve()} className="h-9 px-4 rounded-[8px] bg-[var(--accent)] text-[var(--primary-500)] text-[13px] font-semibold disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer">
        {busy && <IconLoader2 size={15} className="animate-spin" />}{locked ? 'Kiểm tra lại kết quả' : 'Duyệt và tạo lịch'}
      </button>}
    </div>
    <CustomRepeatDialog open={repeatOpen} initialValue={draft.customRepeat} onSave={(customRepeat) => { edit({ repeat: 'Custom...', customRepeat }); setRepeatOpen(false); }} onClose={() => setRepeatOpen(false)} />
    <AlertDialog.Root open={confirmClose} onOpenChange={(open) => { if (!busy) setConfirmClose(open); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[60] bg-[var(--overlay-backdrop)]" />
        <AlertDialog.Content className="fixed left-1/2 top-1/2 z-[61] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[16px] bg-[var(--surface)] p-6 elevated-container">
          <AlertDialog.Title className="text-lg font-semibold">Lưu thay đổi nháp lịch?</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm text-[var(--text-muted)]">Nháp có thay đổi chưa lưu.</AlertDialog.Description>
          {error && <p role="alert" className="mt-2 text-sm text-[var(--destroy-fg)]">{error}</p>}
          <div className="mt-5 flex flex-wrap justify-end gap-2.5 text-sm">
            <button type="button" disabled={busy} onClick={onClose} className="rounded-[8px] px-3 py-2 text-[var(--destroy-fg)]">Bỏ thay đổi</button>
            <button type="button" disabled={busy} onClick={() => void saveAndClose()} className="rounded-[8px] border border-[var(--border)] px-3 py-2">{busy ? 'Đang lưu…' : 'Lưu nháp'}</button>
            <AlertDialog.Cancel disabled={busy} className="rounded-[8px] bg-[var(--primary-btn-bg)] px-3 py-2 text-[var(--primary-btn-fg)]">Tiếp tục sửa</AlertDialog.Cancel>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  </div>;
}

export function CalendarDraftDialog({ projectId, drafts, onClose }: { projectId: string; drafts: CalendarDraftItem[]; onClose: () => void }) {
  const form = useRef<{ requestClose: () => void }>(null);
  const opener = useRef(document.activeElement);
  return <Dialog.Root open onOpenChange={(open) => { if (!open) form.current?.requestClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--overlay-backdrop)]" />
      <Dialog.Content
        onCloseAutoFocus={(event) => { event.preventDefault(); if (opener.current instanceof HTMLElement) opener.current.focus(); }}
        aria-describedby={undefined}
        className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-[640px] h-[min(640px,85dvh)] -translate-x-1/2 -translate-y-1/2 rounded-[var(--ds-radius-xl)] bg-[var(--surface)] text-[var(--text)] flex flex-col gap-4 p-5 elevated-container">
        <div className="flex shrink-0 items-center justify-between">
          <Dialog.Title className="text-lg font-semibold">Rà soát và duyệt lịch</Dialog.Title>
          <Dialog.Close aria-label="Đóng nháp lịch" className="inline-flex size-9 shrink-0 items-center justify-center rounded-[var(--ds-radius-sm)] p-0 text-[var(--text-muted)] hover:bg-[var(--surface-control-hover)] hover:text-[var(--text)] cursor-pointer">
            <IconX size={18} className="shrink-0" />
          </Dialog.Close>
        </div>
        <div className="scroll-area -mx-1.5 min-h-0 flex-1 px-1.5 py-1">
          <CalendarDraftForm ref={form} projectId={projectId} initialDrafts={drafts} onClose={onClose} />
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
