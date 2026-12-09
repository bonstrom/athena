import type { LlmOperationType, Message, MessageType } from '../database/AthenaDb';

/**
 * The analytics rollup's bookkeeping rows in `userSettings`. They describe what
 * this device has already counted into `analyticsSnapshots`, so they must never
 * be copied in from another database without the snapshots they belong to.
 */
export const ROLLUP_MARKER_KEY = 'analyticsRollupMarker';
export const ROLLUP_LAST_ID_KEY = 'analyticsRollupLastId';
export const ROLLUP_LEDGER_KEY = 'analyticsRollupLedger';
export const OWNERSHIP_REBUILT_FLAG = 'analyticsOwnershipRebuilt';

export const ANALYTICS_BOOKKEEPING_SETTING_KEYS: ReadonlySet<string> = new Set([
  ROLLUP_MARKER_KEY,
  ROLLUP_LAST_ID_KEY,
  ROLLUP_LEDGER_KEY,
  OWNERSHIP_REBUILT_FLAG,
]);

/** Shown in the model tables for spend whose record was deleted before its model was recorded. */
export const DELETED_RECORD_MODEL = 'Deleted records (model not recorded)';
export const DELETED_RECORD_OPERATION = 'deleted (type not recorded)';

/** What one message or operation record adds to its day's snapshot. */
export interface RecordContribution {
  date: string;
  failed: boolean;
  promptTokens: number;
  completionTokens: number;
  totalCost: number;
  latencyMs?: number;
  providerName: string | null;
  toolUsage: Record<string, { calls: number; successCount: number; errors: string[] }>;
}

/**
 * What the headline totals (by model, by operation, cache and summary usage)
 * need from a record beyond its snapshot contribution. Kept in the ledger so
 * the totals can still count a record after its row has been deleted.
 */
export interface RecordUsageDetail {
  messageType?: MessageType;
  operationType?: LlmOperationType;
  model?: string;
  providerId?: string;
  /** Prompt tokens the provider and model tables attribute to a message. */
  attributedPromptTokens?: number;
  cachedTokens?: number;
  cacheCreationTokens?: number;
  usageUnknown?: boolean;
  summary?: { model?: string; providerName?: string; providerId?: string; cost: number; tokens: number };
}

export interface ContributionLedgerEntry {
  fingerprint: string;
  contribution: RecordContribution;
  /** Absent on entries written before usage details were recorded. */
  usage?: RecordUsageDetail;
}

export type ContributionLedger = Record<string, ContributionLedgerEntry | undefined>;

const MESSAGE_KEY_PREFIX = 'message:';
const OPERATION_KEY_PREFIX = 'operation:';

export function messageLedgerKey(id: string): string {
  return `${MESSAGE_KEY_PREFIX}${id}`;
}

export function operationLedgerKey(id: string): string {
  return `${OPERATION_KEY_PREFIX}${id}`;
}

export function readLedger(value: unknown): ContributionLedger {
  if (typeof value === 'string') {
    if (!value) return {};
    try {
      return readLedger(JSON.parse(value) as unknown);
    } catch {
      return {};
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const result: ContributionLedger = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const candidate = entry as { fingerprint?: unknown; contribution?: unknown };
    if (typeof candidate.fingerprint !== 'string') continue;
    if (typeof candidate.contribution !== 'object' || candidate.contribution === null) continue;
    result[key] = candidate as unknown as ContributionLedgerEntry;
  }
  return result;
}

/** A rolled-up record whose source row no longer exists. Its spend is permanent. */
export interface RetiredRecord {
  kind: 'message' | 'operation';
  contribution: RecordContribution;
  usage?: RecordUsageDetail;
}

/**
 * Ledger entries whose message or operation row is gone (topic deleted,
 * database clean-up). A record that still exists is never returned, so adding
 * these to sums over the live rows counts every record exactly once.
 */
export function collectRetiredRecords(
  ledger: ContributionLedger,
  liveMessageIds: ReadonlySet<string>,
  liveOperationIds: ReadonlySet<string>,
): RetiredRecord[] {
  const retired: RetiredRecord[] = [];
  for (const [key, entry] of Object.entries(ledger)) {
    if (!entry) continue;
    let kind: RetiredRecord['kind'];
    if (key.startsWith(MESSAGE_KEY_PREFIX)) {
      if (liveMessageIds.has(key.slice(MESSAGE_KEY_PREFIX.length))) continue;
      kind = 'message';
    } else if (key.startsWith(OPERATION_KEY_PREFIX)) {
      if (liveOperationIds.has(key.slice(OPERATION_KEY_PREFIX.length))) continue;
      kind = 'operation';
    } else {
      continue;
    }
    retired.push({ kind, contribution: entry.contribution, ...(entry.usage ? { usage: entry.usage } : {}) });
  }
  return retired;
}

/** Recover split chat usage only when the parent has exactly one response. */
export function attributedPromptTokens(messages: Message[]): Map<string, number> {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const children = new Map<string, number>();
  for (const message of messages) {
    if (message.type === 'assistant' && message.parentMessageId && !message.failed) {
      children.set(message.parentMessageId, (children.get(message.parentMessageId) ?? 0) + 1);
    }
  }
  const result = new Map<string, number>();
  for (const message of messages) {
    if (!message.model || message.failed) continue;
    if (message.usagePromptTokens !== undefined) result.set(message.id, message.usagePromptTokens);
    else if (message.promptTokens > 0) result.set(message.id, message.promptTokens);
    else if (message.parentMessageId && children.get(message.parentMessageId) === 1) {
      const parent = byId.get(message.parentMessageId);
      if (parent?.type === 'user' && parent.promptTokens > 0) result.set(message.id, parent.promptTokens);
    }
  }
  return result;
}
