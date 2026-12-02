import type { ProjectSecret, SecretCategory } from '../types/workspace';

export const EMPTY_SECRETS: ProjectSecret[] = [];
const TOKEN_PATTERN = /\[\[SEC:([A-Z][A-Z0-9_]{2,63})\]\]/g;
const NUMERIC_CATEGORIES = new Set<SecretCategory>(['phone', 'cccd_passport', 'bank_finance', 'tax_insurance']);
const SEPARATOR = String.raw`[\s.\-]*`;

export const SECRET_CATEGORY_LABELS: Record<SecretCategory, string> = {
  cccd_passport: 'CCCD / Hộ chiếu',
  phone: 'Số điện thoại',
  email_personal: 'Email cá nhân',
  bank_finance: 'Tài chính / Ngân hàng',
  tax_insurance: 'Mã số thuế / BHXH',
  address_location: 'Địa chỉ / Vị trí',
  health_biometric: 'Sức khỏe / Sinh trắc',
  contract_secret: 'Bí mật hợp đồng',
  custom: 'Tùy chỉnh',
};

export function formatSecretKeyInput(raw: string): string {
  const key = raw.replace(/[đĐ]/g, 'D').normalize('NFKD').replace(/[^\x00-\x7F]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();
  if (!key) return '';
  return (key.length < 3 || /^[0-9]/.test(key) ? `SEC_${key}` : key).slice(0, 64).replace(/_+$/, '');
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function replacementPatterns({ value, category }: ProjectSecret): RegExp[] {
  const exact = escapeRegex(value);
  const digits = value.replace(/[^0-9]/g, '');
  if (!/^\+?[0-9](?:[\s.\-]*[0-9])*$/.test(value) || (!NUMERIC_CATEGORIES.has(category) && digits.length < 8)) {
    return [new RegExp(exact, 'g')];
  }
  const compact = category === 'phone' && /^84[0-9]{9}$/.test(digits) ? `0${digits.slice(2)}` : digits;
  const variants = [compact.split('').join(SEPARATOR)];
  if (category === 'phone' && /^0[35789][0-9]{8}$/.test(compact)) {
    variants.push(String.raw`\+?8${SEPARATOR}4${SEPARATOR}` + compact.slice(1).split('').join(SEPARATOR));
  }
  return [new RegExp(exact, 'g'), new RegExp(`(?<![0-9])(?:${variants.join('|')})(?![0-9])`, 'g')];
}

export function redactTextWithSecrets(text: string, secrets: ProjectSecret[]): string {
  if (!text || !secrets.length) return text;
  const patterns = secrets.filter((secret) => secret.value).flatMap((secret) =>
    replacementPatterns(secret).map((pattern) => ({ token: secret.token, pattern })));
  const replace = (segment: string) => {
    const matches = patterns.flatMap(({ pattern, token }) =>
      Array.from(segment.matchAll(pattern), (match) => ({ start: match.index, end: match.index + match[0].length, token })));
    if (!matches.length) return segment;
    matches.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
    const occupied = new Uint8Array(segment.length);
    const accepted = matches.filter(({ start, end }) => {
      for (let index = start; index < end; index++) {
        if (occupied[index]) return false;
      }
      occupied.fill(1, start, end);
      return true;
    });
    let position = 0;
    const parts = accepted.sort((a, b) => a.start - b.start).map(({ start, end, token }) => {
      const part = segment.slice(position, start) + token;
      position = end;
      return part;
    });
    return parts.join('') + segment.slice(position);
  };
  const result: string[] = [];
  let position = 0;
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    result.push(replace(text.slice(position, match.index)), match[0]);
    position = match.index + match[0].length;
  }
  return result.join('') + replace(text.slice(position));
}

export function redactChatInput(text: string, secrets: ProjectSecret[]): string {
  return text.split(/((?<!\S)@all(?=\s|$))/gi).map((part, index) =>
    index % 2 ? part : redactTextWithSecrets(part, secrets)).join('');
}

export function detokenizeText(text: string, secrets: ProjectSecret[]): string {
  if (!text || !secrets.length) return text;
  const values = new Map(secrets.map(({ key, value }) => [key, value]));
  return text.replace(TOKEN_PATTERN, (token, key: string) => values.get(key) ?? token);
}

export function detokenizeEmailBody<T extends { text: string; html?: string | null }>(body: T, secrets: ProjectSecret[]): T {
  const text = detokenizeText(body.text, secrets);
  if (!body.html?.includes('[[SEC:') || !secrets.length || typeof DOMParser === 'undefined') {
    return text === body.text ? body : { ...body, text };
  }
  const document = new DOMParser().parseFromString(body.html, 'text/html');
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    node.nodeValue = detokenizeText(node.nodeValue ?? '', secrets);
  }
  return { ...body, text, html: document.body.innerHTML };
}

export function resolveOriginalCitation(pageText: string, tokenizedQuote: string, secrets: ProjectSecret[]): string | undefined {
  const values = new Map(secrets.map((secret) => [secret.key, secret]));
  const literal = (text: string) => text.split(/\s+/).map(escapeRegex).join(String.raw`\s+`);
  const parts: string[] = [];
  let position = 0;
  for (const token of tokenizedQuote.matchAll(TOKEN_PATTERN)) {
    const secret = values.get(token[1]);
    if (!secret) return undefined;
    const variants = replacementPatterns(secret).map((pattern) => pattern.source).reverse();
    parts.push(literal(tokenizedQuote.slice(position, token.index)), `(?:${variants.join('|')})`);
    position = token.index + token[0].length;
  }
  if (!parts.length) return undefined;
  parts.push(literal(tokenizedQuote.slice(position)));
  const matches = pageText.match(new RegExp(parts.join(''), 'g'));
  if (matches && matches.length > 1) return '';
  return matches?.[0];
}


export function clipTokenizedText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    if (match.index >= limit) break;
    if (match.index + match[0].length > limit) return text.slice(0, match.index).trimEnd();
  }
  return text.slice(0, limit);
}
