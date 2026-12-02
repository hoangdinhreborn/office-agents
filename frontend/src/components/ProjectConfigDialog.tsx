import {
  IconAlertTriangle, IconEye, IconEyeOff, IconLoader2, IconPencil, IconPlus,
  IconRefresh, IconSearch, IconShieldLock, IconTag, IconTrash, IconX,
} from '@tabler/icons-react';
import { useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Dialog } from 'radix-ui';
import { EMPTY_SECRETS, formatSecretKeyInput, SECRET_CATEGORY_LABELS } from '../lib/secret-box';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { SECRET_CATEGORIES, type MemberRole, type Project, type ProjectConfig, type ProjectSecret, type ProjectSecretInput } from '../types/workspace';
import { memberEmailSchema, truncate30 } from '../utils/format';
import { SafetyConfirmDialog } from './ConfirmDeleteDialog';
import { InboxRulesEditor, inboxRuleError } from './InboxRulesEditor';

const outlineButton = 'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-[var(--ds-radius-md)] border border-[var(--border)] bg-transparent px-3 text-sm font-semibold text-[var(--text)] hover:border-[var(--border-hover)] disabled:opacity-50 cursor-pointer';
const iconButton = 'inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--ds-radius-sm)] bg-transparent p-0 text-[var(--text-muted)] hover:bg-[var(--surface-control-hover)] hover:text-[var(--text)] disabled:opacity-50 cursor-pointer';
const field = 'h-9 w-full min-w-0 rounded-[var(--ds-radius-md)] border border-[var(--border)] bg-transparent px-3 text-sm text-[var(--text)] placeholder:text-[var(--text-muted)] hover:border-[var(--border-hover)]';
const primaryButton = 'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-[var(--ds-radius-md)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--primary-500)] hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer';
const labelClass = 'flex min-w-0 flex-col gap-1.5 text-sm font-semibold text-[var(--text)]';
const rowLayout = 'grid min-h-16 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-[var(--ds-radius-md)] px-3 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.75fr)_auto]';

export function ProjectConfigDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const projects = useWorkspaceStore((s) => s.projects);
  const updateProjectConfig = useWorkspaceStore((s) => s.updateProjectConfig);
  const mailboxLabels = useWorkspaceStore((s) => s.mailboxLabels);
  const isFetchingMailboxLabels = useWorkspaceStore((s) => s.isFetchingMailboxLabels);
  const fetchMailboxLabels = useWorkspaceStore((s) => s.fetchMailboxLabels);
  const createMailboxLabel = useWorkspaceStore((s) => s.createMailboxLabel);
  const secretCount = useWorkspaceStore((s) => s.projectSecrets[project.id]?.length ?? 0);
  const [section, setSection] = useState<'overview' | 'data-safety'>('overview');
  const [configDraft, setConfigDraft] = useState<ProjectConfig>(() => ({ ...project.config, inboxRules: undefined }));
  const [membersDraft, setMembersDraft] = useState(() => [...project.members]);
  const [savingConfig, setSavingConfig] = useState(false);
  const [savingLabel, setSavingLabel] = useState(false);
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [memberError, setMemberError] = useState<string | null>(null);
  const [creatingConfigLabel, setCreatingConfigLabel] = useState(false);
  const [newConfigLabelName, setNewConfigLabelName] = useState('');
  const scrollPane = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const paneId = useId();
  const invalidRules = Boolean(configDraft.inboxRules?.some(inboxRuleError));

  useEffect(() => { if (scrollPane.current) scrollPane.current.scrollTop = 0; }, [section]);

  const handleAddConfigMember = () => {
    const parsed = memberEmailSchema.safeParse(newMemberEmail);
    if (!parsed.success) {
      setMemberError(parsed.error.issues[0]?.message ?? 'Email không hợp lệ.');
      return;
    }
    const normalized = parsed.data.toLowerCase();
    if (membersDraft.some((m) => m.email.toLowerCase() === normalized)) {
      setMemberError('Email đã tồn tại trong dự án.');
      return;
    }
    setMembersDraft((prev) => [
      {
        id: `m-cfg-${Date.now()}-${prev.length}`,
        email: normalized,
        role: normalized.endsWith('@soviectech.vn') ? 'nội bộ' : 'khách',
      },
      ...prev,
    ]);
    setNewMemberEmail('');
    setMemberError(null);
  };

  const handleCreateConfigLabel = async () => {
    if (savingLabel || !newConfigLabelName.trim()) return;
    setSavingLabel(true);
    const created = await createMailboxLabel(newConfigLabelName);
    setSavingLabel(false);
    if (!created) return;
    setConfigDraft((prev) => prev ? { ...prev, mailLabelId: created.id, mailLabelName: created.name, imapFolder: created.name } : prev);
    setCreatingConfigLabel(false);
    setNewConfigLabelName('');
  };

  const close = () => { if (!savingConfig && !savingLabel) onClose(); };
  const save = async () => {
    if (savingConfig || savingLabel || invalidRules) return;
    setSavingConfig(true);
    try {
      if (await updateProjectConfig(project.id, configDraft, membersDraft)) onClose();
    } finally {
      setSavingConfig(false);
    }
  };

  return <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--overlay-backdrop)]" />
      <Dialog.Content aria-describedby={undefined}
        onCloseAutoFocus={(event) => { event.preventDefault(); opener.current?.focus(); }}
        className="fixed left-1/2 top-1/2 z-50 flex h-[min(640px,86dvh)] w-[calc(100%-2rem)] max-w-[820px] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[var(--ds-radius-xl)] bg-[var(--surface)] elevated-container">
        <header className="flex shrink-0 items-center justify-between px-4 py-3 sm:px-6">
          <Dialog.Title className="text-lg font-semibold text-[var(--text)]">Cấu hình dự án</Dialog.Title>
          <button type="button" aria-label="Đóng cấu hình" onClick={close} disabled={savingConfig || savingLabel}
            className={iconButton.replace('size-8', 'size-9')}>
            <IconX size={20} className="shrink-0" />
          </button>
        </header>
        <div className="h-px shrink-0 bg-[var(--divider)]" />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
          <nav aria-label="Mục cấu hình" className="flex shrink-0 gap-1 border-b border-[var(--divider)] bg-transparent p-3 sm:w-[212px] sm:flex-col sm:border-b-0 sm:border-r">
            {([{ id: 'overview', label: 'Tổng quan' }, { id: 'data-safety', label: 'An toàn dữ liệu' }] as const).map(({ id, label }) =>
              <button key={id} type="button" aria-current={section === id ? 'true' : undefined} aria-controls={paneId}
                onClick={() => setSection(id)}
                className={`flex min-h-9 min-w-0 items-center gap-2 rounded-[var(--ds-radius-md)] px-3 py-1.5 text-left text-sm font-semibold cursor-pointer ${section === id
                  ? 'bg-[var(--surface-control)] text-[var(--text)]'
                  : 'bg-transparent text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text)]'}`}>
                {label}
                {id === 'data-safety' && secretCount > 0 &&
                  <span className="rounded-[var(--ds-radius-xs)] bg-[var(--surface-track)] px-1.5 text-xs tabular-nums">{secretCount}</span>}
              </button>)}
          </nav>
          <div id={paneId} className="flex min-h-0 min-w-0 flex-1 flex-col px-4 pt-4 sm:px-6">
            <div ref={scrollPane} className="scroll-area -mx-1.5 flex min-h-0 flex-1 flex-col gap-5 px-1.5 pb-4 pt-1">
              {section === 'overview' ? <>
        {/* Linked Mailbox Label (1 Project = 1 Mail Label) */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="project-mail-label-select"
              className="text-[14px] leading-[20px] font-semibold text-[var(--text)] inline-flex items-center gap-1.5"
            >
              <IconTag size={15} stroke={1.9} className="text-[var(--accent-ink)]" />
              <span>Nhãn email liên kết</span>
            </label>
            <button
              type="button"
              onClick={() => {
                setCreatingConfigLabel((v) => !v);
                setNewConfigLabelName('');
              }}
              className="text-[12px] font-semibold text-[var(--accent-ink)] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <IconPlus size={13} stroke={2} className="shrink-0" />
              <span>{creatingConfigLabel ? 'Chọn nhãn có sẵn' : 'Tạo nhãn mới'}</span>
            </button>
          </div>

          {creatingConfigLabel ? (
            <div className="flex items-center gap-2">
              <input
                id="project-mail-label-select"
                type="text"
                value={newConfigLabelName}
                onChange={(e) => setNewConfigLabelName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); void handleCreateConfigLabel(); }
                }}
                placeholder="Nhập tên nhãn email mới (vd: HopDong-Q1)"
                className="flex-1 min-w-0 w-full h-10 px-3 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[13px] font-mono text-[var(--text)] placeholder:text-[var(--text-muted)] hover:border-[var(--border-hover)]"
              />
              <button
                type="button"
                disabled={savingLabel || !newConfigLabelName.trim()}
                onClick={() => void handleCreateConfigLabel()}
                className="h-10 px-3.5 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[var(--text)] text-[13px] font-semibold hover:border-[var(--border-hover)] disabled:opacity-50 shrink-0 cursor-pointer"
              >
                Tạo
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <select
                id="project-mail-label-select"
                value={configDraft.mailLabelId ?? ''}
                onChange={(e) => {
                  const found = mailboxLabels.find((l) => l.id === e.target.value);
                  if (!found) return;
                  setConfigDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          mailLabelId: found.id,
                          mailLabelName: found.name,
                          imapFolder: `INBOX/${found.name}`,
                        }
                      : prev
                  );
                }}
                className="flex-1 min-w-0 w-full h-10 px-3 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[13px] text-[var(--text)] hover:border-[var(--border-hover)] cursor-pointer"
              >
                {!configDraft.mailLabelId && <option value="">Chọn nhãn Gmail</option>}
                {configDraft.mailLabelId && !mailboxLabels.some((label) => label.id === configDraft.mailLabelId) &&
                  <option value={configDraft.mailLabelId}>{configDraft.mailLabelName}</option>}
                {mailboxLabels.map((lbl) => {
                  const otherOwner = projects.find(
                    (p) => p.id !== project.id && p.config.mailLabelId === lbl.id
                  );
                  return (
                    <option key={lbl.id} value={lbl.id}>
                      {lbl.name}
                      {otherOwner ? ` — Đang gắn: ${otherOwner.title}` : ''}
                    </option>
                  );
                })}
              </select>
              <button
                type="button"
                disabled={isFetchingMailboxLabels}
                onClick={() => fetchMailboxLabels()}
                title="Tải danh sách nhãn mới nhất từ hộp thư"
                className="h-10 px-3 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[13px] font-semibold text-[var(--text-body)] hover:border-[var(--border-hover)] hover:text-[var(--text)] disabled:opacity-60 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
              >
                {isFetchingMailboxLabels ? (
                  <IconLoader2 size={15} className="animate-spin text-[var(--accent-ink)]" />
                ) : (
                  <IconRefresh size={15} stroke={1.75} className="shrink-0" />
                )}
                <span>Tải nhãn</span>
              </button>
            </div>
          )}
        </div>

        {/* Auto mail sync interval & default reminder */}
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="mail-sync-interval-select"
              className="text-[14px] leading-[20px] font-semibold text-[var(--text)]"
            >
              Đồng bộ mail
            </label>
            <select
              id="mail-sync-interval-select"
              value={configDraft.mailSyncIntervalMinutes ?? 60}
              onChange={(e) =>
                setConfigDraft((prev) =>
                  prev
                    ? { ...prev, mailSyncIntervalMinutes: Number(e.target.value) }
                    : prev
                )
              }
              className="min-w-0 w-full h-10 px-3 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[14px] text-[var(--text)] tabular-nums cursor-pointer"
            >
              <option value={30}>Mỗi 30 phút</option>
              <option value={60}>Mỗi 1 tiếng</option>
              <option value={120}>Mỗi 2 tiếng</option>
              <option value={240}>Mỗi 4 tiếng</option>
              <option value={360}>Mỗi 6 tiếng</option>
              <option value={720}>Mỗi 12 tiếng</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="default-reminder-select"
              className="text-[14px] leading-[20px] font-semibold text-[var(--text)]"
            >
              Nhắc lịch trước
            </label>
            <select
              id="default-reminder-select"
              value={configDraft.defaultReminderMinutes}
              onChange={(e) =>
                setConfigDraft((prev) =>
                  prev
                    ? { ...prev, defaultReminderMinutes: Number(e.target.value) }
                    : prev
                )
              }
              className="min-w-0 w-full h-10 px-3 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[14px] text-[var(--text)] tabular-nums cursor-pointer"
            >
              <option value={10}>10 phút</option>
              <option value={15}>15 phút</option>
              <option value={30}>30 phút</option>
              <option value={60}>60 phút</option>
            </select>
          </div>
        </div>

        <InboxRulesEditor rules={configDraft.inboxRules ?? project.config.inboxRules ?? []} disabled={savingConfig}
          onChange={(inboxRules) => setConfigDraft((prev) => prev && { ...prev, inboxRules })} />

        {/* RL feedback collection toggle */}
        <label className="flex items-center justify-between gap-3 rounded-[var(--ds-radius-md)] bg-[var(--surface-recessed)] px-4 py-3 cursor-pointer">
          <div className="flex flex-col">
            <span className="text-[14px] leading-[20px] font-semibold text-[var(--text)]">
              Thu nhận phản hồi cải thiện mô hình cục bộ
            </span>
            <span className="text-[12px] leading-[18px] text-[var(--text-muted)]">
              Hiển thị nút đánh giá trên câu trả lời để làm tín hiệu thưởng học tăng cường.
            </span>
          </div>
          <input
            type="checkbox"
            checked={configDraft.collectRlFeedback}
            onChange={(e) =>
              setConfigDraft((prev) =>
                prev ? { ...prev, collectRlFeedback: e.target.checked } : prev
              )
            }
            className="w-4 h-4 accent-[var(--accent)] shrink-0 cursor-pointer"
          />
        </label>

        {/* Members whitelist management */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[14px] leading-[20px] font-semibold text-[var(--text)]">
              Danh sách địa chỉ email theo dõi
            </span>
            <button
              type="button"
              onClick={handleAddConfigMember}
              className="px-3.5 py-1.5 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[var(--text)] text-[13px] font-semibold hover:border-[var(--border-hover)] cursor-pointer"
            >
              Thêm
            </button>
          </div>
          <input
            type="email"
            value={newMemberEmail}
            onChange={(e) => {
              setNewMemberEmail(e.target.value);
              if (memberError) setMemberError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddConfigMember();
              }
            }}
            placeholder="Nhập địa chỉ mail thành viên"
            aria-label="Địa chỉ email theo dõi"
            className="min-w-0 w-full h-10 px-3 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[14px] text-[var(--text)] placeholder:text-[var(--text-muted)] hover:border-[var(--border-hover)]"
          />
          {memberError && (
            <p className="text-[12px] font-semibold text-[var(--destroy-fg)]">{memberError}</p>
          )}

          <div className="rounded-[var(--ds-radius-md)] bg-[var(--surface-recessed)] p-2 flex flex-col gap-1">
            {membersDraft.length === 0 ? (
              <p className="py-4 text-center text-[13px] text-[var(--text-muted)]">
                Chưa có địa chỉ email nào được cấu hình.
              </p>
            ) : (
              membersDraft.map((m) => (
                <div
                  key={m.id}
                  className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-[var(--ds-radius-sm)] bg-transparent hover:bg-[var(--surface-card-hover)] transition-colors"
                >
                  <span
                    title={m.email}
                    className="min-w-0 truncate text-[13px] font-mono text-[var(--text-body)]"
                  >
                    {truncate30(m.email)}
                  </span>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label={`Vai trò của ${m.email}`}
                      value={m.role}
                      onChange={(e) =>
                        setMembersDraft((prev) =>
                          prev.map((item) =>
                            item.id === m.id
                              ? { ...item, role: e.target.value as MemberRole }
                              : item
                          )
                        )
                      }
                      className="min-w-0 w-full h-8 px-2 rounded-[var(--ds-radius-sm)] bg-transparent border border-[var(--border)] text-[12px] font-semibold text-[var(--text)] cursor-pointer"
                    >
                      <option value="nội bộ">nội bộ</option>
                      <option value="khách">khách</option>
                    </select>
                    <button
                      type="button"
                      aria-label={`Xóa ${m.email}`}
                      onClick={() =>
                        setMembersDraft((prev) => prev.filter((item) => item.id !== m.id))
                      }
                      className="size-8 p-0 shrink-0 flex items-center justify-center rounded-[var(--ds-radius-sm)] bg-transparent text-[var(--text-muted)] hover:bg-[var(--destroy-bg)] hover:text-[var(--destroy-fg-hover)] cursor-pointer"
                    >
                      <IconX size={15} stroke={1.75} className="shrink-0" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
              </> : <DataSafetySection project={project} config={configDraft} setConfig={setConfigDraft} />}
            </div>
          </div>
        </div>
        <div className="h-px shrink-0 bg-[var(--divider)]" />
        <footer className="flex shrink-0 items-center justify-end gap-2.5 px-4 py-3 sm:px-6">
          <button type="button" className={outlineButton} onClick={close} disabled={savingConfig || savingLabel}>Hủy</button>
          <button type="button" className={primaryButton} onClick={() => void save()} disabled={savingConfig || savingLabel || invalidRules}>
            {savingConfig && <IconLoader2 size={16} className="shrink-0 motion-safe:animate-spin" />}
            Lưu cấu hình
          </button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

const emptyVariable: ProjectSecretInput = { key: '', value: '', category: 'custom', description: '' };
const categoryEntries = SECRET_CATEGORIES.map((category) => [category, SECRET_CATEGORY_LABELS[category]] as const);

function DataSafetySection({ project, config, setConfig }: {
  project: Project;
  config: ProjectConfig;
  setConfig: Dispatch<SetStateAction<ProjectConfig>>;
}) {
  const { id } = project;
  const secrets = useWorkspaceStore((s) => s.projectSecrets[id] ?? EMPTY_SECRETS);
  const load = useWorkspaceStore((s) => s.projectSecretLoads[id]);
  const loadSecrets = useWorkspaceStore((s) => s.loadProjectSecrets);
  const providers = useWorkspaceStore((s) => s.modelProviders);
  const selectedModel = useWorkspaceStore((s) => s.selectedModelId);
  const scanSecrets = useWorkspaceStore((s) => s.scanSecrets);
  const createSecret = useWorkspaceStore((s) => s.createSecret);
  const updateSecret = useWorkspaceStore((s) => s.updateSecret);
  const deleteSecret = useWorkspaceStore((s) => s.deleteSecret);
  const [search, setSearch] = useState('');
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<{ id?: string; data: ProjectSecretInput } | null>(null);
  const [revealInput, setRevealInput] = useState(false);
  const [deleting, setDeleting] = useState<ProjectSecret | null>(null);
  const [busy, setBusy] = useState(false);
  const scanning = useWorkspaceStore((s) => s.projectSecretScanning[id] ?? false);
  const variableInput = useRef<HTMLInputElement>(null);
  const keyId = useId();
  const valueId = useId();
  const addButton = useRef<HTMLButtonElement>(null);

  useEffect(() => { if (!load) void loadSecrets(id); }, [id, load, loadSecrets]);
  useEffect(() => { if (editing) variableInput.current?.focus(); }, [editing?.id, Boolean(editing)]);

  const modelId = config.secretBoxModelId || selectedModel;
  const effectiveProvider = providers.find(({ models }) => models.some((model) => model.id === modelId));
  const modelChanged = (config.secretBoxModelId ?? null) !== (project.config.secretBoxModelId ?? null);
  const key = editing ? formatSecretKeyInput(editing.data.key) : '';
  const query = search.trim().toLocaleLowerCase('vi');
  const visible = secrets.filter((secret) =>
    [secret.key, SECRET_CATEGORY_LABELS[secret.category], secret.description].some((text) => text.toLocaleLowerCase('vi').includes(query)));

  const openEditor = (secret?: ProjectSecret) => {
    setRevealInput(false);
    setEditing(secret ? { id: secret.id, data: { key: secret.key, value: secret.value, category: secret.category, description: secret.description } }
      : { data: emptyVariable });
  };
  const closeEditor = () => { setEditing(null); setRevealInput(false); addButton.current?.focus(); };
  const edit = (patch: Partial<ProjectSecretInput>) => {
    setEditing((current) => current && { ...current, data: { ...current.data, ...patch } });
  };
  const saveVariable = async () => {
    if (!editing || busy || !key || editing.data.value.trim().length < 2) return;
    setBusy(true);
    try {
      const payload = { ...editing.data, key };
      const saved = editing.id ? await updateSecret(id, editing.id, payload) : await createSecret(id, payload);
      if (saved) closeEditor();
    } finally { setBusy(false); }
  };


  return <>
    <section className="flex min-w-0 flex-col gap-3">
      <label className={labelClass}>
        Mô hình Subagent bóc tách bí mật
        <select className={field} value={config.secretBoxModelId ?? ''} onChange={(event) =>
          setConfig((current) => ({ ...current, secretBoxModelId: event.target.value || null }))}>
          <option value="">Theo mô hình chat hiện tại (Mặc định)</option>
          {config.secretBoxModelId && !effectiveProvider &&
            <option value={config.secretBoxModelId}>Mô hình đã chọn hiện không khả dụng</option>}
          {providers.flatMap((provider) => provider.models.map((model) =>
            <option key={model.id} value={model.id} disabled={model.supportsText === false}>{provider.displayName} · {model.name}{provider.isLocalRuntime ? ' (Cục bộ)' : ''}</option>))}
        </select>
      </label>
      {effectiveProvider && !effectiveProvider.isLocalRuntime && (
        <p className="flex items-start gap-2 rounded-[var(--ds-radius-md)] bg-[var(--warning-bg)] px-3 py-2 text-sm text-[var(--warning-fg)]">
          <IconAlertTriangle size={17} className="mt-0.5 shrink-0" />
          <span>Quét bí mật gửi phần nội dung chưa được che tới API bên ngoài. Chọn mô hình cục bộ nếu cần giữ dữ liệu trên máy.</span>
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <label className="inline-flex min-w-0 items-center gap-2 text-sm text-[var(--text-body)]">
          <input type="checkbox" checked={config.secretBoxAutoScan ?? true} className="size-4 shrink-0 accent-[var(--accent)]"
            onChange={(event) => setConfig((current) => ({ ...current, secretBoxAutoScan: event.target.checked }))} />
          Tự động bóc tách khi tải PDF &amp; đồng bộ Email
        </label>
        <button type="button" className={outlineButton} onClick={() => void scanSecrets(id)} disabled={modelChanged || scanning || busy}>
          {scanning ? <IconLoader2 size={16} className="shrink-0 motion-safe:animate-spin" />
            : <IconRefresh size={16} className="shrink-0" />}
          Quét tài nguyên hiện có
        </button>
      </div>
      {modelChanged && <p className="text-xs text-[var(--text-muted)]">Lưu cấu hình để dùng mô hình mới khi quét.</p>}
      {scanning && <span role="status" className="sr-only">Đang quét tài nguyên hiện có</span>}
    </section>

    <section className="flex min-w-0 flex-col gap-3">
      <h3 className="text-sm font-semibold text-[var(--text)]">Biến bảo mật của dự án</h3>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <IconSearch size={16} className="pointer-events-none absolute left-3 top-2.5 shrink-0 text-[var(--text-muted)]" />
          <input type="search" className={`${field} pl-9`} aria-label="Tìm biến bảo mật" placeholder="Tìm biến bảo mật"
            value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <button ref={addButton} type="button" className={outlineButton} disabled={busy || scanning}
          aria-expanded={Boolean(editing && !editing.id)} onClick={() => !editing || editing.id ? openEditor() : closeEditor()}>
          <IconPlus size={16} className="shrink-0" /> Thêm biến
        </button>
      </div>

      {editing && <form aria-label={editing.id ? 'Sửa biến bảo mật' : 'Thêm biến bảo mật'}
        className="flex flex-col gap-3 rounded-[var(--ds-radius-md)] bg-[var(--surface-panel)] p-3"
        onSubmit={(event) => { event.preventDefault(); void saveVariable(); }}>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <div className={labelClass}>
            <label htmlFor={keyId}>Tên biến (SNAKE_CASE)</label>
            <input id={keyId} ref={variableInput} className={`${field} font-mono`} required maxLength={64} value={editing.data.key}
              aria-describedby={key ? `${keyId}-preview` : undefined}
              onChange={(event) => edit({ key: event.target.value })} onBlur={() => edit({ key })} />
            {key && <code id={`${keyId}-preview`} className="break-all text-xs font-normal text-[var(--text-muted)]">{`[[SEC:${key}]]`}</code>}
          </div>
          <label className={labelClass}>Phân loại (Luật BVDLCN 2026)
            <select className={field} value={editing.data.category}
              onChange={(event) => edit({ category: event.target.value as ProjectSecretInput['category'] })}>
              {categoryEntries.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <div className={labelClass}>
            <label htmlFor={valueId}>Giá trị nhạy cảm</label>
            <div className="flex items-center gap-1">
              <input id={valueId} type={revealInput ? 'text' : 'password'} className={field} autoComplete="off" spellCheck={false}
                required minLength={2} maxLength={2000} value={editing.data.value}
                onChange={(event) => edit({ value: event.target.value })} />
              <button type="button" className={iconButton} aria-label={revealInput ? 'Ẩn giá trị nhập' : 'Hiện giá trị nhập'}
                onClick={() => setRevealInput((value) => !value)}>
                {revealInput ? <IconEyeOff size={16} className="shrink-0" /> : <IconEye size={16} className="shrink-0" />}
              </button>
            </div>
          </div>
          <label className={labelClass}>Mô tả ngữ cảnh cho AI
            <input className={field} maxLength={255} placeholder="Số CCCD người đại diện" value={editing.data.description}
              onChange={(event) => edit({ description: event.target.value })} />
          </label>
        </div>
        <div className="flex justify-end gap-2.5">
          <button type="button" disabled={busy} onClick={closeEditor}
            className="h-9 rounded-[var(--ds-radius-md)] bg-transparent px-3 text-sm font-semibold text-[var(--text-muted)] hover:bg-[var(--surface-control)] cursor-pointer">Hủy</button>
          <button type="submit" className={primaryButton} disabled={busy || scanning || !key || editing.data.value.trim().length < 2}>
            {busy && <IconLoader2 size={16} className="shrink-0 motion-safe:animate-spin" />} Lưu biến
          </button>
        </div>
      </form>}

      {!load || load === 'loading' ? <div className="flex flex-col gap-2" aria-busy="true">
        <span role="status" className="sr-only">Đang tải biến bảo mật</span>
        {[0, 1, 2].map((index) => <div key={index} className={rowLayout} aria-hidden="true">
          <div className="flex min-w-0 flex-col gap-2"><div className="skeleton-block h-3 w-3/4" /><div className="skeleton-block h-3 w-5/6" /></div>
          <div className="skeleton-block col-start-1 row-start-2 h-3 w-16 sm:col-start-auto sm:row-start-auto" />
          <div className="skeleton-block col-start-2 row-span-2 row-start-1 h-8 w-[104px] sm:col-start-auto sm:row-span-1 sm:row-start-auto" />
        </div>)}
      </div> : load === 'error' ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ds-radius-md)] bg-[var(--warning-bg)] p-3 text-sm text-[var(--warning-fg)]">
          <span role="alert" className="flex items-center gap-2"><IconAlertTriangle size={17} className="shrink-0" /> Chưa tải được biến bảo mật.</span>
          <button type="button" className={outlineButton} onClick={() => void loadSecrets(id)}>Thử lại</button>
        </div>
      ) : !visible.length ? (
        <div className="flex min-h-16 items-center gap-2 rounded-[var(--ds-radius-md)] bg-[var(--surface-recessed)] p-3 text-sm text-[var(--text-muted)]">
          <IconShieldLock size={19} className="shrink-0" />
          {query ? 'Không tìm thấy biến phù hợp.' : 'Chưa có biến bảo mật nào trong dự án.'}
        </div>
      ) : <ul className="flex min-w-0 flex-col gap-2">
        {visible.map((secret) => {
          const isRevealed = revealed.has(secret.id);
          return <li key={secret.id} className={`${rowLayout} bg-[var(--surface-recessed)]`}>
            <div className="min-w-0">
              <code className="inline-block max-w-full break-all rounded-[var(--ds-radius-xs)] bg-[var(--surface-control)] px-1.5 font-mono text-xs font-semibold text-[var(--text)]">{secret.key}</code>
              <p className="truncate text-xs text-[var(--text-muted)]" title={secret.description}>
                {SECRET_CATEGORY_LABELS[secret.category]}{secret.description && ` · ${secret.description}`}
              </p>
            </div>
            <span className="col-start-1 row-start-2 min-w-0 whitespace-pre-wrap break-all font-mono text-xs text-[var(--text-body)] sm:col-start-auto sm:row-start-auto">
              {isRevealed ? secret.value : '••••••••••••'}
            </span>
            <div className="col-start-2 row-span-2 row-start-1 flex gap-1 sm:col-start-auto sm:row-span-1 sm:row-start-auto">
              <button type="button" className={iconButton} aria-label={isRevealed ? 'Ẩn giá trị' : 'Hiện giá trị'} aria-pressed={isRevealed}
                onClick={() => setRevealed((current) => {
                  const next = new Set(current);
                  if (isRevealed) next.delete(secret.id); else next.add(secret.id);
                  return next;
                })}>
                {isRevealed ? <IconEyeOff size={16} className="shrink-0" /> : <IconEye size={16} className="shrink-0" />}
              </button>
              <button type="button" className={iconButton} aria-label={`Sửa biến ${secret.key}`} disabled={busy || scanning} onClick={() => openEditor(secret)}>
                <IconPencil size={16} className="shrink-0" />
              </button>
              <button type="button" className={`${iconButton} hover:text-[var(--destroy-fg)]`} aria-label={`Xóa biến ${secret.key}`}
                disabled={busy || scanning} onClick={() => setDeleting(secret)}>
                <IconTrash size={16} className="shrink-0" />
              </button>
            </div>
          </li>;
        })}
      </ul>}
    </section>
    <SafetyConfirmDialog open={Boolean(deleting)} title="Xóa biến bảo mật"
      description={`Xóa ${deleting?.key ?? ''}? Những nội dung sử dụng biến này sẽ hiển thị mã biến.`}
      onOpenChange={(open) => { if (!open) setDeleting(null); }}
      restoreFocus={() => addButton.current?.focus()}
      onConfirm={async () => {
        if (!deleting || !(await deleteSecret(id, deleting.id))) return false;
        if (editing?.id === deleting.id) closeEditor();
        return true;
      }} />
  </>;
}
