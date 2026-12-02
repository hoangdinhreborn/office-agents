import { z } from 'zod';
import { apiRequest, baseUrl, jsonRequest } from './api-client';

const inboxPath = '/api/emails/inbox';
const settingsSchema = z.object({
  enabled: z.boolean(), connected: z.boolean(), warning: z.string().nullable(),
  ai_classification_enabled: z.boolean().default(false),
});
const gmailLabelSchema = z.object({ id: z.string(), name: z.string() });
const inboxLabelSchema = gmailLabelSchema.extend({ project_id: z.string().nullable(), project_title: z.string().nullable() });
const labelsSchema = z.object({ items: z.array(inboxLabelSchema) });
const previewSchema = z.object({ body: z.string(), truncated: z.boolean(), labels: z.array(gmailLabelSchema) });
const itemSchema = z.object({
  id: z.number().int().positive(), message_id: z.string(), subject: z.string(), sender_email: z.string(),
  received_at: z.string(), status: z.enum(['pending', 'routed', 'labeled', 'needs_review', 'uncertain']),
  detail: z.string().nullable(), project_id: z.string().nullable(), seen_at: z.string().nullable(), gmail_url: z.string(),
  label_id: z.string().nullish(), label_name: z.string().nullish(),
});
const countSchema = z.object({ unseen_count: z.number().int().nonnegative() });
const listSchema = countSchema.extend({
  items: z.array(itemSchema), latest_id: z.number().int().nonnegative(), next_before_id: z.number().int().positive().nullable(),
  account_key: z.string().nullable(),
});
export type InboxSettings = z.infer<typeof settingsSchema>;
export type InboxNotice = z.infer<typeof itemSchema>;
export type InboxPage = z.infer<typeof listSchema>;
export type InboxLabel = z.infer<typeof inboxLabelSchema>;
export type InboxPreview = z.infer<typeof previewSchema>;
export type InboxSettingsPatch = Partial<Pick<InboxSettings, 'enabled' | 'ai_classification_enabled'>>;

function timedSignal(ms: number, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([deadline, signal]) : deadline;
}

export async function getInboxSettings() {
  return settingsSchema.parse(await apiRequest(`${inboxPath}/settings`, { signal: AbortSignal.timeout(10_000), cache: 'no-store' }));
}
export async function putInboxSettings(patch: InboxSettingsPatch) {
  return settingsSchema.parse(await apiRequest(`${inboxPath}/settings`, { ...jsonRequest('PUT', patch), signal: AbortSignal.timeout(15_000) }));
}
export async function listInboxNotices(beforeId?: number, signal?: AbortSignal) {
  const query = new URLSearchParams({ limit: '15' });
  if (beforeId !== undefined) query.set('before_id', String(beforeId));
  return listSchema.parse(await apiRequest(`${inboxPath}/notifications?${query}`, { signal: timedSignal(10_000, signal), cache: 'no-store' }));
}
export async function listInboxLabels(signal: AbortSignal) {
  return labelsSchema.parse(await apiRequest(`${inboxPath}/labels`, { signal: timedSignal(15_000, signal), cache: 'no-store' })).items;
}
export async function getInboxNoticePreview(id: number, signal: AbortSignal) {
  return previewSchema.parse(await apiRequest(`${inboxPath}/notifications/${id}/preview`, { signal: timedSignal(15_000, signal), cache: 'no-store' }));
}
export async function readInboxNotices(input: { ids: number[] } | { all: true }) {
  return countSchema.parse(await apiRequest(`${inboxPath}/notifications/read`, { ...jsonRequest('POST', input), signal: AbortSignal.timeout(15_000) }));
}
export async function routeInboxNotice(id: number, labelId: string) {
  return itemSchema.parse(await apiRequest(`${inboxPath}/notifications/${id}/route`, { ...jsonRequest('POST', { label_id: labelId }), signal: AbortSignal.timeout(30_000) }));
}

export function gmailNoticeUrl(notice: Pick<InboxNotice, 'id'>): string {
  return `${baseUrl}${inboxPath}/notifications/${notice.id}/gmail-link`;
}

export function gmailMailboxUrl(notice?: Pick<InboxNotice, 'gmail_url'>): string {
  const fallback = 'https://mail.google.com/mail/';
  if (notice) {
    try {
      const url = new URL(notice.gmail_url);
      const email = url.searchParams.get('authuser');
      if (url.origin === 'https://mail.google.com' && !url.username && !url.password && url.pathname === '/mail/' && email?.includes('@')) {
        return `${fallback}?authuser=${encodeURIComponent(email)}`;
      }
    } catch { /* Use the Gmail homepage if the server supplied an invalid URL. */ }
  }
  return fallback;
}
