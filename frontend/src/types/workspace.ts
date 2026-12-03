export type MemberRole = 'nội bộ' | 'khách';

export type ThemeMode = 'light' | 'dark' | 'system';

export type ProjectIconCode =
  | 'briefcase'
  | 'file-text'
  | 'scale'
  | 'building'
  | 'users'
  | 'calendar-event'
  | 'chart-bar'
  | 'folder'
  | 'mail'
  | 'receipt'
  | 'clipboard-list'
  | 'target'
  | 'database'
  | 'bulb'
  | 'shield-check'
  | 'rocket'
  | 'book'
  | 'calculator'
  | 'presentation'
  | 'world';

export interface ProjectMember {
  id: string;
  email: string;
  role: MemberRole;
}

export type MailUrgency = 'Thấp' | 'Trung bình' | 'Cao' | 'Khẩn cấp';

export interface PendingMailRoute {
  messageId: string;
  senderEmail: string;
  subject: string;
  candidateProjectIds: string[];
}

export interface SolutionOption {
  id: string;
  titleMarkdown: string;
  prosConsMarkdown: string;
  constraintHistory?: string[];
}

export type RepeatOption =
  | 'Does not repeat'
  | 'Daily'
  | 'Weekly on Wednesday'
  | 'Monthly on the fourth Wednesday'
  | 'Monthly on the last Wednesday'
  | 'Annually on November 25'
  | 'Every weekday (Monday to Friday)'
  | 'Custom...';

export type RepeatUnit = 'ngày' | 'tuần' | 'tháng' | 'năm';
export type RepeatEndType = 'never' | 'on_date' | 'after_count';

export interface CustomRecurrence {
  interval: number;
  unit: RepeatUnit;
  weekdays: number[]; // 0=S, 1=M, 2=T, 3=W, 4=T, 5=F, 6=S
  endType: RepeatEndType;
  endDate: string; // YYYY-MM-DD
  endCount: number;
}

export interface ScheduleDraft {
  title: string;
  date: string; // YYYY-MM-DD
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  allDay: boolean;
  repeat: RepeatOption;
  customRepeat: CustomRecurrence;
  hasDeadline: boolean;
  deadlineDate: string; // YYYY-MM-DD
  deadlineAt?: string; // Exact source deadline including timezone
  description: string;
  isApproved: boolean;
  approvedEventId?: string;
  needsConfirmation?: boolean;
  confidence?: number;
}

export interface CalendarDraftItem {
  id: string;
  resourceId: string | null;
  sessionId: string | null;
  revision: number;
  eventId: string | null;
  operationStatus: string | null;
  googleLink?: string | null;
  googleAccountEmail?: string | null;
  draft: ScheduleDraft;
}

export interface CalendarConflict {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  source: 'google' | 'local';
}

export interface CalendarEvent {
  id: string;
  googleLink?: string;
  googleAccountEmail?: string;
  projectId: string;
  resourceId: string;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  repeatSummary: string;
  deadlineDate?: string;
  description: string;
  reminderMinutes: number;
  createdAt: string;
}

export interface ReplyAttachmentFile {
  id: string;
  name: string;
  sizeLabel: string;
  source: 'upload' | 'resource';
  sizeBytes?: number;
  file?: File;
  resourceId?: string;
}

export interface ReplyAttachmentLink {
  id: string;
  label: string;
  url: string;
}

export interface SentMailRecord {
  id: string;
  projectId: string;
  resourceId: string;
  solutionId: string;
  toEmails: string[];
  ccEmails: string[];
  subject: string;
  body: string;
  files: ReplyAttachmentFile[];
  links: ReplyAttachmentLink[];
  sentAt: string;
}

export type ResourceType = 'pdf' | 'mail';

export interface BaseResource {
  id: string;
  type: ResourceType;
  createdAt: string; // ISO string
  selected: boolean;
  summaryMarkdown: string;
  solutions: SolutionOption[];
  constraintHistory?: string[];
  solutionRevision?: number;
  selectedSolutionId?: string;
  repliedAt?: string;
  schedule: ScheduleDraft;
  scheduleDrafts?: CalendarDraftItem[];
}

export interface PdfSection {
  id: string;
  heading?: string;
  paragraphs: string[];
  table?: {
    headers: string[];
    rows: string[][];
  };
  citationTag?: string;
}

export interface PdfPage {
  pageNumber: number;
  headerTitle: string;
  sections: PdfSection[];
}

export interface PdfViewerState {
  projectId: string;
  resourceId: string;
  targetPage: number;
  highlightSectionId?: string;
  citationLabel?: string;
  citationQuote?: string;
  citationTokenizedQuote?: string;
  focusNonce: number;
}

export interface PdfResource extends BaseResource {
  type: 'pdf';
  fileName: string;
  sizeBytes?: number;
  fileSize: string; // e.g., "2,4 MB"
  pageCount: number;
  isOcr?: boolean;
  isMapReduce?: boolean;
  documentCode?: string;
  issuedDate?: string;
  fileUrl?: string;
  pages?: PdfPage[];
  processingWarning?: string;
}

export interface MailResource extends BaseResource {
  type: 'mail';
  senderEmail: string;
  senderRole: MemberRole;
  subject: string;
  folderName: string;
  hasPdfAttachment?: boolean;
  urgency?: MailUrgency;
  hasIssueToSolve?: boolean;
  hasCalendarEvent?: boolean;
  attachedPdfs?: PdfResource[];
  processingStatus?: string;
  processingStage?: string;
  processingError?: string;
}

export type ResourceItem = PdfResource | MailResource;

export interface MailboxLabel {
  id: string;
  name: string;
  messageCount?: number;
  source: 'gmail' | 'created';
}

export interface InboxRule {
  senderEmail: string | null;
  senderDomain: string | null;
  subjectContains: string | null;
}

export const SECRET_CATEGORIES = [
  'cccd_passport', 'phone', 'email_personal', 'bank_finance', 'tax_insurance',
  'address_location', 'health_biometric', 'contract_secret', 'custom',
] as const;

export type SecretCategory = typeof SECRET_CATEGORIES[number];

export interface ProjectSecretInput {
  key: string;
  value: string;
  category: SecretCategory;
  description: string;
}

export interface ProjectSecret extends ProjectSecretInput {
  id: string;
  token: string;
  source: 'manual' | 'auto_pdf' | 'auto_email';
  createdAt: string;
  updatedAt: string;
}

export interface ProjectConfig {
  imapFolder: string;
  inboxRules?: InboxRule[];
  mailLabelId?: string;
  mailLabelName?: string;
  mailSyncIntervalMinutes: number;
  defaultReminderMinutes: number;
  collectRlFeedback: boolean;
  secretBoxModelId?: string | null;
  secretBoxAutoScan?: boolean;
}

export interface DailyOverview {
  date: string;
  markdown: string;
  email_count: number;
  highlight_ids: string[];
  max_words: number;
  is_updating?: boolean;
}

export interface Project {
  id: string;
  title: string;
  icon: ProjectIconCode;
  createdAt: string; // ISO string
  members: ProjectMember[];
  resources: ResourceItem[];
  dailyOverview?: DailyOverview | null;
  config: ProjectConfig;
}

export type ChatToolName = 'search_sources' | 'read_source' | 'propose_calendar_drafts' | 'update_calendar_draft_time' | 'compose_email_draft';

export interface ChatAttachments {
  recipientEmails?: string[];
  resourceIds?: string[];
  tools?: ChatToolName[];
  allProjectMembers?: boolean;
  inlineReferences?: string[];
}

export interface ChatEmailDraft {
  id: string;
  to: string[];
  subject: string;
  body: string;
  body_html?: string | null;
  all_project_members?: boolean;
  files?: { id: string; name: string; size_bytes: number }[];
  status: 'draft' | 'sending' | 'sent' | 'failed' | 'uncertain';
  error: string | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'agent';
  content: string;
  reasoning?: string;
  reasoningDurationSec?: number;
  timestamp: string;
  referencedSourceNames?: string[];
  modelId?: string;
  providerId?: string;
  fallbackUsed?: boolean;
  feedback?: 'up' | 'down' | null;
  calendarDrafts?: CalendarDraftItem[];
  emailDraft?: ChatEmailDraft;
  inlineReferences?: string[];
  processingSteps?: string[];
  streamStatus?: 'streaming' | 'complete' | 'error';
  streamError?: string;
}

export interface ChatSession {
  id: string;
  projectId: string;
  title: string;
  updatedAt: string;
  messages: ChatMessage[];
  isLocal?: boolean;
}

export type ApiProtocol =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'ollama-native';

export type ProviderSourceType = 'builtin' | 'custom';

export interface ModelItem {
  id: string;
  modelId?: string;
  name: string;
  provider: string;
  providerId?: string;
  contextWindow: string;
  maxOutputTokens?: string;
  quantization: string;
  supportsText?: boolean;
  supportsImage?: boolean;
  supportsReasoning?: boolean;
  isRlTuned?: boolean;
}

export interface ModelProviderConfig {
  id: string;
  sourceType: ProviderSourceType;
  builtinKey?: string;
  displayName: string;
  baseUrl: string;
  protocol: ApiProtocol;
  authEnvVar?: string;
  authMode?: 'api-key' | 'environment' | 'none';
  apiKey?: string;
  hasApiKey?: boolean;
  isLocalRuntime?: boolean;
  connectionStatus?: 'connected' | 'unconfigured' | 'error';
  models: ModelItem[];
}

export interface LocalLlmConfig {
  endpointUrl: string;
  activeAdapterVersion: string;
  previousAdapterVersion: string;
  quantizationFallback: string;
}

export type SortMode = 'date_desc' | 'date_asc' | 'name_asc' | 'name_desc';
export type ResourceViewMode = 'default' | 'week' | 'input';
export type ToolbarTab = 'summarize' | 'solution' | 'schedule';

export type ToastVariant = 'info' | 'success' | 'warning' | 'destroy';

export interface ToastItem {
  id: string;
  variant: ToastVariant;
  message: string;
  undoLabel?: string;
  onUndo?: () => void;
}
