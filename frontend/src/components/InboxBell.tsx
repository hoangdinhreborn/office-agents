import { IconBell, IconX } from '@tabler/icons-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  getInboxSettings, gmailMailboxUrl, gmailNoticeUrl, listInboxNotices, putInboxSettings, readInboxNotices, routeInboxNotice,
  type InboxNotice, type InboxPage, type InboxSettings, type InboxSettingsPatch,
} from '../lib/inbox-api';
import { claimInboxDesktopNotice, inboxDesktopOptedIn, inboxDesktopSupported, setInboxDesktopOptIn, showInboxDesktopNotice } from '../lib/inbox-desktop';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { InboxReviewDialog, inboxActionStyle as actionStyle, inboxErrorMessage as errorMessage, inboxStatuses, inboxTime } from './InboxReviewDialog';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

const canReview = (notice: InboxNotice) => notice.status === 'needs_review' || notice.status === 'uncertain';
const changedMailbox = () => new Error('Hộp thư đã thay đổi. Hãy mở lại danh sách.');

function mergeNewest(previous: InboxPage | null, newest: InboxPage): InboxPage {
  if (!previous || previous.account_key !== newest.account_key || !newest.next_before_id || previous.items.length <= newest.items.length) return newest;
  const oldestNew = newest.items.at(-1)?.id;
  if (!oldestNew || !previous.items.some((item) => item.id === oldestNew)) return newest;
  const older = previous.items.filter((item) => item.id < oldestNew);
  const items = [...newest.items, ...older].slice(0, previous.items.length);
  const next = newest.items.length + older.length > items.length ? items.at(-1)!.id : previous.next_before_id;
  return { ...newest, items, next_before_id: next };
}

export function InboxBell({ expanded }: { expanded: boolean }) {
  const projects = useWorkspaceStore((s) => s.projects);
  const openProject = useWorkspaceStore((s) => s.openProjectDetail);
  const heading = useId();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<InboxPage | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<{ account: string; notice: InboxNotice } | null>(null);
  const bell = useRef<HTMLButtonElement>(null);
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const [settings, setSettings] = useState<InboxSettings | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [desktopFailed, setDesktopFailed] = useState(false);
  const [, setDesktopRevision] = useState(0);
  const lifetime = useRef(0);
  const mounted = useRef(false);
  const listBusy = useRef(false);
  const mutationBusy = useRef(false);
  const settingsRequest = useRef<symbol | null>(null);
  const listEpoch = useRef(0);
  const accountEpoch = useRef(0);
  const last = useRef<{ account: string | null; id: number } | null>(null);
  const desktopAnchor = useRef<{ account: string; id: number } | null>(null);
  const desktopError = useRef(false);

  const applyAccountChange = useCallback((result: InboxPage) => {
    const previous = last.current;
    accountEpoch.current++;
    last.current = { account: result.account_key, id: result.latest_id };
    setPage(result);
    setListError(null);
    setReview(null);
    desktopError.current = false;
    setDesktopFailed(false);
    if (previous) {
      settingsRequest.current = null;
      setSettings(null);
      setSettingsBusy(false);
      setSettingsError(null);
      setActionError(null);
    }
  }, []);

  const sameAccount = useCallback((account: string | null, instance: number, generation: number) => (
    mounted.current && instance === lifetime.current && generation === accountEpoch.current
      && last.current?.account === account && !useWorkspaceStore.getState().isLoggedOut
  ), []);

  const verifyAccount = useCallback(async (account: string, signal?: AbortSignal) => {
    const instance = lifetime.current;
    const generation = accountEpoch.current;
    if (signal?.aborted || !sameAccount(account, instance, generation)) throw changedMailbox();
    const result = await listInboxNotices(undefined, signal);
    if (signal?.aborted || !sameAccount(account, instance, generation)) throw changedMailbox();
    if (result.account_key !== account) {
      listEpoch.current++;
      applyAccountChange(result);
      throw changedMailbox();
    }
  }, [applyAccountChange, sameAccount]);

  const reviewAccount = review?.account;
  const verifyReviewAccount = useCallback(async (signal: AbortSignal) => {
    if (!reviewAccount) throw changedMailbox();
    await verifyAccount(reviewAccount, signal);
  }, [reviewAccount, verifyAccount]);

  const refresh = useCallback(async () => {
    if (!mounted.current || listBusy.current || mutationBusy.current) return;
    listBusy.current = true;
    const instance = lifetime.current;
    const epoch = listEpoch.current;
    try {
      const result = await listInboxNotices();
      if (instance !== lifetime.current || epoch !== listEpoch.current) return;
      const previous = last.current;
      const account = result.account_key;
      if (previous?.account !== account) {
        applyAccountChange(result);
        return; // Initial load and account changes establish a baseline without alerts.
      }
      last.current = { account, id: Math.max(previous.id, result.latest_id) };
      setPage((current) => mergeNewest(current, result));
      setListError(null);
      if (!account || result.latest_id <= previous.id) return;
      const newestUnseen = result.items.find((item) => item.id > previous.id && !item.seen_at);
      if (!newestUnseen) return;
      if (document.visibilityState === 'visible') useWorkspaceStore.getState().addToast('info', 'Có thông báo Inbox mới. Mở chuông Inbox để xem.');
      const anchor = desktopAnchor.current;
      if ((anchor?.account === account && newestUnseen.id <= anchor.id)
        || desktopError.current || !inboxDesktopSupported() || Notification.permission !== 'granted' || !inboxDesktopOptedIn(account)) return;
      try {
        const claimed = await claimInboxDesktopNotice(account, newestUnseen.id);
        if (claimed && instance === lifetime.current && epoch === listEpoch.current && inboxDesktopOptedIn(account) && Notification.permission === 'granted') {
          showInboxDesktopNotice(() => { if (instance === lifetime.current) setOpen(true); });
        }
      } catch {
        if (instance === lifetime.current) { desktopError.current = true; setDesktopFailed(true); }
      }
    } catch (error) {
      if (instance === lifetime.current && epoch === listEpoch.current) setListError(errorMessage(error, 'Không thể tải thông báo Inbox.'));
    } finally { if (instance === lifetime.current) listBusy.current = false; }
  }, [applyAccountChange]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const interval = window.setInterval(() => void refresh(), 12_000);
    const syncDesktop = () => setDesktopRevision((v) => v + 1);
    const onFocus = () => { syncDesktop(); void refresh(); };
    window.addEventListener('storage', syncDesktop);
    window.addEventListener('focus', onFocus);
    return () => {
      mounted.current = false;
      lifetime.current++;
      listBusy.current = false;
      settingsRequest.current = null;
      window.clearInterval(interval);
      window.removeEventListener('storage', syncDesktop);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  const settingsAccount = page?.account_key;
  const performSettings = useCallback(async (patch?: InboxSettingsPatch) => {
    if (settingsAccount === undefined || settingsRequest.current) return;
    const token = Symbol();
    const instance = lifetime.current;
    const generation = accountEpoch.current;
    const current = () => settingsRequest.current === token && sameAccount(settingsAccount, instance, generation);
    if (!sameAccount(settingsAccount, instance, generation)) return;
    settingsRequest.current = token;
    setSettingsBusy(true);
    setSettingsError(null);
    try {
      if (patch && settingsAccount) await verifyAccount(settingsAccount);
      if (!current()) return;
      const result = await (patch ? putInboxSettings(patch) : getInboxSettings());
      if (patch && settingsAccount && current()) await verifyAccount(settingsAccount);
      if (current()) setSettings(result);
    } catch (error) {
      if (current()) setSettingsError(errorMessage(error, patch ? 'Không thể lưu cài đặt Inbox.' : 'Không thể tải cài đặt Inbox.'));
    } finally {
      if (settingsRequest.current === token) { settingsRequest.current = null; setSettingsBusy(false); }
    }
  }, [sameAccount, settingsAccount, verifyAccount]);
  useEffect(() => { if (open) void performSettings(); }, [open, performSettings]);
  useEffect(() => { if (open) void refresh(); }, [open, refresh]);

  async function runAction(action: () => Promise<void>) {
    if (mutationBusy.current) return;
    mutationBusy.current = true;
    listEpoch.current++;
    setBusy(true);
    setActionError(null);
    const instance = lifetime.current;
    const generation = accountEpoch.current;
    try { await action(); }
    catch (error) {
      if (instance === lifetime.current && generation === accountEpoch.current) setActionError(errorMessage(error, 'Không thể hoàn tất thao tác Inbox.'));
    } finally {
      if (instance === lifetime.current) { mutationBusy.current = false; setBusy(false); void refresh(); }
    }
  }

  function markRead(ids?: number[]) {
    const account = page?.account_key;
    if (!account) return;
    const instance = lifetime.current;
    const generation = accountEpoch.current;
    void runAction(async () => {
      if (!ids) await verifyAccount(account); // Mark-all is mailbox-wide rather than notice-bound.
      if (!sameAccount(account, instance, generation)) return;
      const { unseen_count } = await readInboxNotices(ids ? { ids } : { all: true });
      if (!sameAccount(account, instance, generation)) return;
      const now = new Date().toISOString();
      setPage((current) => current?.account_key === account ? { ...current, unseen_count, items: current.items.map((item) => (!ids || ids.includes(item.id)) && !item.seen_at ? { ...item, seen_at: now } : item) } : current);
    });
  }

  function loadOlder() {
    if (!page?.next_before_id) return;
    const { account_key, next_before_id } = page;
    void runAction(async () => {
      const older = await listInboxNotices(next_before_id);
      if (older.account_key !== account_key) throw new Error('Hộp thư đã thay đổi. Hãy mở lại danh sách.');
      setPage((current) => {
        if (!current || current.account_key !== account_key) return current;
        const known = new Set(current.items.map((item) => item.id));
        return { ...current, unseen_count: older.unseen_count, items: [...current.items, ...older.items.filter((item) => !known.has(item.id))], next_before_id: older.next_before_id };
      });
    });
  }

  async function confirmRoute(target: NonNullable<typeof review>, labelId: string) {
    if (mutationBusy.current) return;
    const { account, notice } = target;
    const instance = lifetime.current;
    const generation = accountEpoch.current;
    if (!labelId || !sameAccount(account, instance, generation)) throw changedMailbox();
    mutationBusy.current = true;
    listEpoch.current++;
    setBusy(true);
    try {
      await verifyAccount(account);
      if (!sameAccount(account, instance, generation)) throw changedMailbox();
      const updated = await routeInboxNotice(notice.id, labelId);
      if (!sameAccount(account, instance, generation)) return;
      if (updated.id !== notice.id || updated.message_id !== notice.message_id) throw changedMailbox();
      setPage((current) => current?.account_key === account ? { ...current, items: current.items.map((item) => item.id === updated.id ? updated : item) } : current);
      if (updated.status !== 'routed') {
        throw new Error(updated.detail || 'Gmail chưa xác nhận đã lưu trữ thư. Hãy kiểm tra trạng thái trước khi thử lại.');
      }
      setReview((current) => current === target ? null : current);
    } finally {
      if (instance === lifetime.current) { mutationBusy.current = false; setBusy(false); void refresh(); }
    }
  }

  function restoreReviewFocus() {
    const trigger = reviewTrigger.current;
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
    else bell.current?.focus();
  }

  const unseen = page?.unseen_count ?? 0;
  const account = page?.account_key ?? null;
  const desktopSupported = inboxDesktopSupported();
  const desktopOptedIn = Boolean(account && inboxDesktopOptedIn(account));
  const desktopDenied = desktopSupported && Notification.permission === 'denied';
  const desktopEnabled = desktopSupported && Notification.permission === 'granted' && desktopOptedIn && !desktopFailed;

  async function toggleDesktop() {
    if (!account || !desktopSupported || desktopBusy) return;
    if (desktopOptedIn) {
      if (!setInboxDesktopOptIn(account, false)) setDesktopFailed(true);
      setDesktopRevision((v) => v + 1);
      return;
    }
    setDesktopBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission === 'granted') {
        if (last.current?.account === account) desktopAnchor.current = { account, id: last.current.id };
        const saved = setInboxDesktopOptIn(account, true);
        desktopError.current = !saved;
        setDesktopFailed(!saved);
      }
    } catch { desktopError.current = true; setDesktopFailed(true); }
    finally { setDesktopBusy(false); }
  }

  const reviewedNotice = review && account === review.account
    ? page?.items.find((item) => item.id === review.notice.id) ?? review.notice
    : null;

  return (
    <>
    <Popover open={open} onOpenChange={(next) => { if (next || !review) setOpen(next); }}>
      <PopoverTrigger asChild>
        <button ref={bell} type="button" data-testid="inbox-bell" aria-label={`Thông báo Inbox${unseen ? `, ${unseen} chưa xem` : ''}`} title="Thông báo Inbox"
          className={`flex w-full min-h-10 items-center gap-3 rounded-lg py-2 text-sm font-semibold text-[var(--text-body)] hover:bg-[var(--surface-card-hover)] cursor-pointer ${expanded ? 'px-3 text-left' : 'justify-center'}`}>
          <span className="relative shrink-0"><IconBell size={19} stroke={1.75} aria-hidden="true" />
            {!expanded && unseen > 0 && <span aria-hidden="true" data-testid="inbox-unseen-badge" className="absolute -top-2 -right-2.5 rounded-full bg-[#FCA311] px-1 text-[9px] leading-3 text-[#14213D]">{unseen > 99 ? '99+' : unseen}</span>}
          </span>
          {expanded && <><span className="flex-1 truncate">Thông báo Inbox</span>{unseen > 0 && <span aria-hidden="true" data-testid="inbox-unseen-badge" className="rounded-full bg-[#FCA311] px-1.5 text-xs text-[#14213D]">{unseen > 99 ? '99+' : unseen}</span>}</>}
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" collisionPadding={12} sideOffset={8} aria-labelledby={heading} data-testid="inbox-panel"
        onInteractOutside={(event) => { if (review) event.preventDefault(); }}
        style={{ width: 'min(390px, var(--radix-popover-content-available-width))', maxHeight: 'var(--radix-popover-content-available-height)' }}
        className="scroll-area overflow-y-auto rounded-xl border-[var(--border)] bg-[var(--surface-panel)] text-[var(--text)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id={heading} className="text-base font-bold">Thông báo Inbox</h2>
          <button type="button" onClick={() => setOpen(false)} className={actionStyle} aria-label="Đóng thông báo Inbox"><IconX size={14} aria-hidden="true" /></button>
        </div>
        <div className="my-2 flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-xs text-[var(--text-muted)]">{page ? `${unseen} chưa xem` : 'Đang tải thông báo…'}</p>
          <button type="button" className={actionStyle} disabled={!unseen || busy || !account} onClick={() => markRead()}>Đánh dấu đã xem tất cả</button>
        </div>
        <p className="mb-2 text-xs text-[var(--text-muted)]"><a href={gmailMailboxUrl(page?.items[0])} target="_blank" rel="noopener noreferrer" className="underline">Mở hộp thư Gmail</a> · Nếu không thấy thư, kiểm tra tài khoản đang đăng nhập trong Gmail.</p>
        <div className="my-3 space-y-2 rounded-lg bg-[var(--surface-recessed)] p-3 text-xs">
          <label className="flex items-center justify-between gap-3 font-semibold" htmlFor={`${heading}-mailbox`}>
            Theo dõi và phân loại Inbox
            <input id={`${heading}-mailbox`} type="checkbox" data-testid="inbox-mailbox-enabled" checked={settings?.enabled ?? false}
              disabled={settingsBusy || !settings || (!settings.enabled && !settings.connected)} aria-describedby={`${heading}-connection`}
              onChange={(event) => void performSettings({ enabled: event.target.checked })} className="size-4 accent-[#FCA311]" />
          </label>
          <p id={`${heading}-connection`} role="status" className="text-[var(--text-muted)]">
            {settingsBusy ? 'Đang cập nhật trạng thái…' : settings ? `Gmail ${settings.connected ? 'đã kết nối' : 'chưa kết nối'} · Phân loại ${settings.enabled ? 'đang bật' : 'đang tắt'}` : 'Chưa có trạng thái Gmail'}
          </p>
          <label className="flex items-center justify-between gap-3 border-t border-[var(--border)] pt-2 font-semibold" htmlFor={`${heading}-ai`}>
            Phân loại bằng AI cục bộ (tùy chọn)
            <input id={`${heading}-ai`} type="checkbox" data-testid="inbox-ai-classification-enabled" checked={settings?.ai_classification_enabled ?? false}
              disabled={settingsBusy || !settings || !account || !settings.connected} aria-describedby={`${heading}-ai-help`}
              onChange={(event) => void performSettings({ ai_classification_enabled: event.target.checked })} className="size-4 shrink-0 accent-[#FCA311]" />
          </label>
          <p id={`${heading}-ai-help`} className="text-[var(--text-muted)]">Mặc định tắt. Khi bật, AI chạy cục bộ để hỗ trợ phân loại nếu quy tắc chưa xác định được nhãn. Tùy chọn này không tự bật theo dõi Inbox.</p>
          {settings?.warning && <p role="status" className="break-words">{settings.warning}</p>}
          {settingsError && <div><p role="alert">{settingsError}</p><button type="button" className={actionStyle} onClick={() => void performSettings()}>Tải lại trạng thái</button></div>}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2">
            <span>Thông báo máy tính</span>
            <button type="button" data-testid="inbox-desktop-toggle" className={actionStyle} disabled={desktopBusy || !account || !desktopSupported || (desktopDenied && !desktopOptedIn)}
              onClick={() => void toggleDesktop()}>{desktopOptedIn ? 'Tắt thông báo máy tính' : 'Bật thông báo máy tính'}</button>
          </div>
          <p role="status" className="text-[var(--text-muted)]">{desktopEnabled ? 'Đang bật. Thông báo không chứa nội dung thư.' : !desktopSupported || desktopFailed ? 'Thông báo máy tính không khả dụng. Bạn vẫn có thể xem qua chuông Inbox.' : desktopDenied ? 'Trình duyệt đã chặn thông báo máy tính. Bạn vẫn có thể xem qua chuông Inbox.' : 'Đang tắt. Thông báo vẫn xuất hiện trong chuông Inbox.'}</p>
        </div>
        {listError && <div className="mb-2 text-xs"><p role="alert">{listError}</p><button type="button" className={actionStyle} onClick={() => void refresh()}>Tải lại thông báo</button></div>}
        {actionError && <p role="alert" className="my-2 text-xs text-[var(--destroy-fg)]">{actionError}</p>}
        {page && !page.items.length && <p className="text-sm text-[var(--text-muted)]">Chưa có thông báo Inbox.</p>}
        {page && page.items.length > 0 && (
          <ul aria-label="Danh sách thông báo Inbox" className="divide-y divide-[var(--border)]" data-testid="inbox-list">
            {page.items.map((item) => {
              const project = projects.find((value) => value.id === item.project_id);
              const subject = item.subject || '(Không có tiêu đề)';
              return (
                <li key={item.id} data-testid={`inbox-notice-${item.id}`} className="space-y-1.5 py-3 text-xs">
                  <p className={`break-words text-sm ${!item.seen_at ? 'font-bold' : 'font-medium'}`}>{subject}<span className="sr-only"> — {item.seen_at ? 'Đã xem' : 'Chưa xem'}</span></p>
                  <p className="break-words text-[var(--text-muted)]">{item.sender_email} · <time dateTime={item.received_at}>{inboxTime(item.received_at)}</time></p>
                  <p className="break-words"><span className="font-semibold">{inboxStatuses[item.status]}</span>{item.detail && ` — ${item.detail}`}</p>
                  {(item.label_name || item.label_id) && <p data-testid="inbox-notice-label" className="break-words"><strong>Nhãn đích:</strong> {item.label_name || item.label_id}</p>}
                  <div className="flex flex-wrap items-center gap-2">
                    {canReview(item) && <button type="button" data-testid={`inbox-review-${item.id}`} className={actionStyle} disabled={!account || busy} aria-haspopup="dialog"
                      onClick={(event) => { if (account) { reviewTrigger.current = event.currentTarget; setReview({ account, notice: item }); } }}>Xem thư và chọn nhãn</button>}
                    <a className={actionStyle} href={gmailNoticeUrl(item)} target="_blank" rel="noopener noreferrer" onClick={() => { if (!item.seen_at) markRead([item.id]); }}>Mở trong Gmail</a>
                    {project && <button type="button" className={actionStyle} onClick={() => { if (!item.seen_at) markRead([item.id]); setOpen(false); openProject(project.id); }}>Mở dự án: {project.title}</button>}
                    {!item.seen_at && <button type="button" className={actionStyle} disabled={busy} onClick={() => markRead([item.id])}>Đánh dấu đã xem<span className="sr-only">: {subject}</span></button>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {page?.next_before_id && <button type="button" className={actionStyle} disabled={busy} onClick={loadOlder}>Tải thông báo cũ hơn</button>}
      </PopoverContent>
    </Popover>
    {review && reviewedNotice && <InboxReviewDialog
      key={`${review.account}:${review.notice.id}`}
      notice={reviewedNotice}
      projectTitle={projects.find((project) => project.id === reviewedNotice.project_id)?.title}
      busy={busy}
      canRoute={canReview(reviewedNotice)}
      verifyAccount={verifyReviewAccount}
      confirmRoute={(labelId) => confirmRoute(review, labelId)}
      onClose={() => setReview(null)}
      restoreFocus={restoreReviewFocus}
    />}
    </>
  );
}
