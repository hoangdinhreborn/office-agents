import type { InboxRule } from '../types/workspace';

const ruleLimit = 30;
const emptyRule: InboxRule = { senderEmail: null, senderDomain: null, subjectContains: null };
const fieldClass = 'w-full rounded-lg border border-[var(--border)] bg-transparent px-3 py-2 text-sm text-[var(--text)] disabled:opacity-50';
const buttonClass = 'rounded-md border border-[var(--border)] px-2.5 py-1 text-xs font-semibold hover:bg-[var(--surface-card-hover)] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed';

function validDomain(domain: string) {
  if (/[\s@*/\\:#?%<>\[\]]/.test(domain)) return false;
  try {
    const host = new URL(`https://${domain}`).hostname;
    const labels = host.split('.');
    return labels.length >= 2 && host.length <= 253 && labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
  } catch { return false; }
}

export function inboxRuleError(rule: InboxRule) {
  const normalize = (value: string | null) => value?.normalize('NFKC').trim() ?? '';
  const email = normalize(rule.senderEmail);
  const domain = normalize(rule.senderDomain);
  const subject = normalize(rule.subjectContains);
  if (!email && !domain && !subject) return 'Nhập ít nhất một điều kiện.';
  if (email && domain) return 'Chỉ chọn địa chỉ hoặc tên miền người gửi.';
  if (email && (email.length > 255 || !/^[^@\s<>"*]+@[^@\s<>"*]+$/.test(email) || !validDomain(email.split('@')[1]))) return 'Nhập địa chỉ email người gửi chính xác, không dùng ký tự đại diện.';
  if (domain && (domain.length > 253 || !validDomain(domain))) return 'Nhập tên miền chính xác, ví dụ example.com; không dùng @ hoặc ký tự đại diện.';
  if (subject.length > 180) return 'Cụm từ tiêu đề quá dài.';
  return null;
}

export function InboxRulesEditor({ rules, onChange, disabled }: { rules: InboxRule[]; onChange: (rules: InboxRule[]) => void; disabled: boolean }) {
  function changeRule(index: number, field: keyof InboxRule, value: string) {
    onChange(rules.map((rule, i) => i === index ? { ...rule, [field]: value || null } : rule));
  }

  return (
    <fieldset className="flex flex-col gap-2" data-testid="project-inbox-rules" disabled={disabled}>
      <legend className="mb-1 text-sm font-semibold">Quy tắc phân loại Inbox</legend>
      <p className="text-xs text-[var(--text-muted)]">Thư phải khớp tất cả điều kiện trong một quy tắc. Nhiều quy tắc là các lựa chọn thay thế. Chỉ chọn một điều kiện người gửi cho mỗi quy tắc.</p>
      {rules.length === 0 && <p className="text-xs text-[var(--text-muted)]">Chưa có quy tắc Inbox.</p>}
      {rules.map((rule, index) => {
        const error = inboxRuleError(rule);
        return (
          <fieldset key={index} data-testid={`project-inbox-rule-${index + 1}`} className="space-y-2 rounded-lg bg-[var(--surface-recessed)] p-3 text-xs">
            <legend className="px-1 font-semibold">Quy tắc {index + 1}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1">Email người gửi
                <input className={fieldClass} inputMode="email" maxLength={255} placeholder="name@example.com" value={rule.senderEmail ?? ''}
                  disabled={!rule.senderEmail?.trim() && Boolean(rule.senderDomain?.trim())} onChange={(event) => changeRule(index, 'senderEmail', event.target.value)} />
              </label>
              <label className="flex min-w-0 flex-col gap-1">Tên miền người gửi
                <input className={fieldClass} maxLength={253} placeholder="example.com" value={rule.senderDomain ?? ''}
                  disabled={!rule.senderDomain?.trim() && Boolean(rule.senderEmail?.trim())} onChange={(event) => changeRule(index, 'senderDomain', event.target.value)} />
              </label>
            </div>
            <label className="flex flex-col gap-1">Tiêu đề chứa
              <input className={fieldClass} maxLength={180} placeholder="Cụm từ trong tiêu đề" value={rule.subjectContains ?? ''}
                onChange={(event) => changeRule(index, 'subjectContains', event.target.value)} />
            </label>
            {error && <p aria-live="polite" className="text-[var(--destroy-fg)]">{error}</p>}
            <button type="button" className={buttonClass} onClick={() => onChange(rules.filter((_, i) => i !== index))}>Xóa quy tắc {index + 1}</button>
          </fieldset>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass} disabled={rules.length >= ruleLimit} onClick={() => onChange([...rules, { ...emptyRule }])}>Thêm quy tắc Inbox</button>
        <span className="text-xs text-[var(--text-muted)]">{rules.length}/{ruleLimit} quy tắc</span>
      </div>
    </fieldset>
  );
}
