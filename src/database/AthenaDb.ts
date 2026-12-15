import Dexie, { Table } from 'dexie';
import type { PixelDocument, SavedPixelPalette } from '../pixel/types';
import { normalizePixelDocument } from '../pixel/ops';
import { getLegacyBuiltInAttribution } from '../types/provider';
import type { ProviderMessageFormat } from '../types/provider';
import type { MermaidConfig } from 'mermaid';

/**
 * API IDs of models the user defined themselves. The v23 alias backfill skips
 * these so a custom model that happens to reuse a built-in API ID is not
 * misattributed to a built-in provider.
 */
function readCustomApiModelIds(): Set<string> {
  try {
    const raw = localStorage.getItem('athena_models');
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const ids = new Set<string>();
    for (const entry of parsed) {
      if (typeof entry !== 'object' || entry === null) continue;
      const model = entry as Record<string, unknown>;
      if (model.isBuiltIn === false && typeof model.apiModelId === 'string') ids.add(model.apiModelId);
    }
    return ids;
  } catch {
    return new Set();
  }
}

export class AthenaDatabase extends Dexie {
  topics!: Table<Topic, string>;
  messages!: Table<Message, string>;
  predefinedPrompts!: Table<PredefinedPrompt, string>;
  userSettings!: Table<UserSetting, string>;
  llmOperationUsages!: Table<LlmOperationUsage, string>;
  operationLeases!: Table<OperationLease, string>;

  /**
   * `name` is only overridden to open a staged copy of a backup under a
   * temporary name, so the same `version()` upgrades run on it.
   */
  constructor(name = 'AthenaDatabase') {
    super(name);

    this.version(1).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted',
      messages: 'id, topicId, type, created, isDeleted, includeInContext',
      usages: 'id, messageId',
    });

    this.version(2)
      .stores({
        topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId',
        messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext',
      })
      .upgrade(async (trans) => {
        try {
          const DEFAULT_FORK_ID = 'main';

          // Migrate topics
          await trans
            .table('topics')
            .toCollection()
            .modify((topic: Topic) => {
              if (!topic.forks) {
                topic.forks = [
                  {
                    id: DEFAULT_FORK_ID,
                    name: 'Main',
                    createdOn: topic.createdOn,
                  },
                ];
                topic.activeForkId = DEFAULT_FORK_ID;
              }
            });

          // Migrate messages
          await trans
            .table('messages')
            .toCollection()
            .modify((message: Message) => {
              if (!message.forkId) {
                message.forkId = DEFAULT_FORK_ID;
              }
            });
        } catch (err) {
          console.error('[migration-error] AthenaDb v2 migration failed', err);
          throw err;
        }
      });

    // Version 3 was never shipped; this stub ensures a clean upgrade path
    // for any database that somehow landed on schema version 3.
    this.version(3).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext',
    });

    this.version(4).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
    });

    this.version(5)
      .stores({
        messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      })
      .upgrade(async (trans) => {
        try {
          const allMessages = (await trans.table('messages').toArray()) as Message[];

          // Sort by topic and created time
          const sorted = allMessages.sort((a, b) => {
            if (a.topicId !== b.topicId) return a.topicId.localeCompare(b.topicId);
            return new Date(a.created).getTime() - new Date(b.created).getTime();
          });

          const updates: { id: string; parentMessageId: string }[] = [];
          const lastUserMessageByTopic = new Map<string, string>();

          for (const m of sorted) {
            if (m.type === 'user') {
              lastUserMessageByTopic.set(m.topicId, m.id);
            } else if (m.type === 'assistant' && !m.parentMessageId) {
              const parentId = lastUserMessageByTopic.get(m.topicId);
              if (parentId) {
                updates.push({ id: m.id, parentMessageId: parentId });
              }
            }
            // aiNote / system messages do not reset the last-user-message tracking
          }

          for (const update of updates) {
            await trans.table('messages').update(update.id, { parentMessageId: update.parentMessageId });
          }
        } catch (err) {
          console.error('[migration-error] AthenaDb v5 migration failed', err);
          throw err;
        }
      });

    this.version(6).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
    });

    // Version 7: add embedding field to messages (no new index needed)
    this.version(7).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
    });

    // Version 8: add mode index to topics for debate mode
    this.version(8).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
    });

    // Version 9: add modelId index to topics for per-chat model memory,
    // and backfill existing topics from the last assistant message with a model.
    this.version(9)
      .stores({
        topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
        messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
        predefinedPrompts: 'id, name',
        userSettings: 'id',
      })
      .upgrade(async (trans) => {
        try {
          const allMessages = (await trans.table('messages').toArray()) as Message[];

          // Find the last (most recent) assistant message per topic that has a model
          const lastModelByTopic = new Map<string, string>();
          const lastCreatedByTopic = new Map<string, string>();

          for (const m of allMessages) {
            if (m.type === 'assistant' && m.model) {
              const prevCreated = lastCreatedByTopic.get(m.topicId);
              const prevModel = lastModelByTopic.get(m.topicId);
              if (!prevCreated || m.created > prevCreated || (m.created === prevCreated && m.id > (prevModel ?? ''))) {
                lastCreatedByTopic.set(m.topicId, m.created);
                lastModelByTopic.set(m.topicId, m.model);
              }
            }
          }

          // Update only topics that don't already have a modelId
          const allTopics = (await trans.table('topics').toArray()) as Topic[];
          for (const topic of allTopics) {
            const modelId = lastModelByTopic.get(topic.id);
            if (modelId && !topic.modelId) {
              await trans.table('topics').update(topic.id, { modelId });
            }
          }
        } catch (err) {
          console.error('[migration-error] AthenaDb v9 migration failed', err);
          throw err;
        }
      });

    // Version 10: add summaryTokens and summaryCost fields to messages (no new index needed)
    this.version(10).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
    });

    // Version 11: add summaryReadCount field to messages (no new index needed)
    this.version(11)
      .stores({
        topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
        messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
        predefinedPrompts: 'id, name',
        userSettings: 'id',
      })
      .upgrade(async (trans) => {
        try {
          await trans
            .table('messages')
            .toCollection()
            .modify((msg: Message) => {
              if (msg.summary && msg.summaryReadCount === undefined) {
                msg.summaryReadCount = 0;
              }
            });
        } catch (err) {
          console.error('[migration-error] AthenaDb v11 migration failed', err);
          throw err;
        }
      });

    // Version 12: add analyticsSnapshots table for time-based analytics
    this.version(12).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
      analyticsSnapshots: 'date',
    });

    // Version 13: add learningCycles and learningDays tables for Curator mode
    this.version(13).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
      analyticsSnapshots: 'date',
      learningCycles: 'id, topicId, phase, weekStart',
      learningDays: 'id, cycleId, dayNumber',
    });

    // Version 14: convert stored costs from SEK to USD (canonical base currency).
    // The old hardcoded exchange rate was USD_TO_SEK = 10.
    this.version(14)
      .stores({
        topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
        messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
        predefinedPrompts: 'id, name',
        userSettings: 'id',
        analyticsSnapshots: 'date',
        learningCycles: 'id, topicId, phase, weekStart',
        learningDays: 'id, cycleId, dayNumber',
      })
      .upgrade(async (trans) => {
        try {
          const SEK_TO_USD = 1 / 10;
          await trans
            .table('messages')
            .toCollection()
            .modify((msg: Message) => {
              if (typeof msg.totalCost === 'number') {
                msg.totalCost = msg.totalCost * SEK_TO_USD;
              }
              if (typeof msg.summaryCost === 'number') {
                msg.summaryCost = msg.summaryCost * SEK_TO_USD;
              }
            });
          await trans
            .table('analyticsSnapshots')
            .toCollection()
            .modify((snap: AnalyticsSnapshot) => {
              if (typeof snap.cost === 'number') {
                snap.cost = snap.cost * SEK_TO_USD;
              }
              if (snap.providerStats) {
                for (const key of Object.keys(snap.providerStats)) {
                  const stat = snap.providerStats[key];
                  if (typeof stat.cost === 'number') {
                    stat.cost = stat.cost * SEK_TO_USD;
                  }
                }
              }
            });
        } catch (err) {
          console.error('[migration-error] AthenaDb v14 migration failed', err);
          throw err;
        }
      });

    // Version 15: add checklistGroups and checklistItems tables for Checklist mode
    this.version(15).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
      analyticsSnapshots: 'date',
      learningCycles: 'id, topicId, phase, weekStart',
      learningDays: 'id, cycleId, dayNumber',
      checklistGroups: 'id, topicId, sortOrder',
      checklistItems: 'id, groupId, sortOrder',
    });

    // Version 16: add checklistHistory table for checklist instruction continuity
    this.version(16).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
      analyticsSnapshots: 'date',
      learningCycles: 'id, topicId, phase, weekStart',
      learningDays: 'id, cycleId, dayNumber',
      checklistGroups: 'id, topicId, sortOrder',
      checklistItems: 'id, groupId, sortOrder',
      checklistHistory: 'id, topicId, seq',
    });

    // Version 17: track paid LLM operations that do not create chat messages
    this.version(17).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
      analyticsSnapshots: 'date',
      learningCycles: 'id, topicId, phase, weekStart',
      learningDays: 'id, cycleId, dayNumber',
      checklistGroups: 'id, topicId, sortOrder',
      checklistItems: 'id, groupId, sortOrder',
      checklistHistory: 'id, topicId, seq',
      llmOperationUsages: 'id, topicId, created, operationType',
    });

    // Version 18: coordinate long-running operations across browser tabs
    this.version(18).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
      analyticsSnapshots: 'date',
      learningCycles: 'id, topicId, phase, weekStart',
      learningDays: 'id, cycleId, dayNumber',
      checklistGroups: 'id, topicId, sortOrder',
      checklistItems: 'id, groupId, sortOrder',
      checklistHistory: 'id, topicId, seq',
      llmOperationUsages: 'id, topicId, created, operationType',
      operationLeases: 'id, topicId, expiresAt',
    });

    // Version 19: add tabs within checklist topics and assign legacy groups to a Main tab
    this.version(19)
      .stores({
        topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
        messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
        predefinedPrompts: 'id, name',
        userSettings: 'id',
        analyticsSnapshots: 'date',
        learningCycles: 'id, topicId, phase, weekStart',
        learningDays: 'id, cycleId, dayNumber',
        checklistTabs: 'id, topicId, sortOrder',
        checklistGroups: 'id, topicId, tabId, sortOrder',
        checklistItems: 'id, groupId, sortOrder',
        checklistHistory: 'id, topicId, tabId, seq',
        llmOperationUsages: 'id, topicId, created, operationType',
        operationLeases: 'id, topicId, expiresAt',
      })
      .upgrade(async (trans) => {
        try {
          const topics = (await trans.table('topics').toArray()) as Topic[];
          const groups = (await trans.table('checklistGroups').toArray()) as ChecklistGroup[];
          const history = (await trans.table('checklistHistory').toArray()) as ChecklistHistoryEntry[];
          const checklistTopicIds = new Set(
            topics.filter((topic) => topic.mode === 'checklist').map((topic) => topic.id),
          );
          for (const group of groups) checklistTopicIds.add(group.topicId);

          for (const topicId of checklistTopicIds) {
            const tabId = crypto.randomUUID();
            const tab: ChecklistTab = { id: tabId, topicId, name: 'Main', sortOrder: 0 };
            await trans.table('checklistTabs').add(tab);
            await trans.table('topics').update(topicId, { activeChecklistTabId: tabId });
            for (const group of groups.filter((candidate) => candidate.topicId === topicId)) {
              await trans.table('checklistGroups').update(group.id, { tabId });
            }
            for (const entry of history.filter((candidate) => candidate.topicId === topicId)) {
              await trans.table('checklistHistory').update(entry.id, { tabId });
            }
          }
        } catch (err) {
          console.error('[migration-error] AthenaDb v19 migration failed', err);
          throw err;
        }
      });

    // Version 20: pixel art documents (palette-indexed raster, own page/mode)
    this.version(20).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
      analyticsSnapshots: 'date',
      learningCycles: 'id, topicId, phase, weekStart',
      learningDays: 'id, cycleId, dayNumber',
      checklistTabs: 'id, topicId, sortOrder',
      checklistGroups: 'id, topicId, tabId, sortOrder',
      checklistItems: 'id, groupId, sortOrder',
      checklistHistory: 'id, topicId, tabId, seq',
      llmOperationUsages: 'id, topicId, created, operationType',
      operationLeases: 'id, topicId, expiresAt',
      pixelDocuments: 'id, name, updatedOn',
    });

    // Version 21: give every sprite an active palette subset for glyph addressing
    this.version(21)
      .stores({
        topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
        messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
        predefinedPrompts: 'id, name',
        userSettings: 'id',
        analyticsSnapshots: 'date',
        learningCycles: 'id, topicId, phase, weekStart',
        learningDays: 'id, cycleId, dayNumber',
        checklistTabs: 'id, topicId, sortOrder',
        checklistGroups: 'id, topicId, tabId, sortOrder',
        checklistItems: 'id, groupId, sortOrder',
        checklistHistory: 'id, topicId, tabId, seq',
        llmOperationUsages: 'id, topicId, created, operationType',
        operationLeases: 'id, topicId, expiresAt',
        pixelDocuments: 'id, name, updatedOn',
      })
      .upgrade(async (trans) => {
        try {
          const documents = (await trans.table('pixelDocuments').toArray()) as PixelDocument[];
          for (const document of documents) {
            const normalized = normalizePixelDocument(document);
            if (normalized.activeColorIds.length > 0) {
              await trans.table('pixelDocuments').update(document.id, { activeColorIds: normalized.activeColorIds });
            }
          }
        } catch (err) {
          console.error('[migration-error] AthenaDb v21 migration failed', err);
          throw err;
        }
      });

    // Version 22: reusable palette library, so imported .gpl files can be reused
    this.version(22).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
      analyticsSnapshots: 'date',
      learningCycles: 'id, topicId, phase, weekStart',
      learningDays: 'id, cycleId, dayNumber',
      checklistTabs: 'id, topicId, sortOrder',
      checklistGroups: 'id, topicId, tabId, sortOrder',
      checklistItems: 'id, groupId, sortOrder',
      checklistHistory: 'id, topicId, tabId, seq',
      llmOperationUsages: 'id, topicId, created, operationType',
      operationLeases: 'id, topicId, expiresAt',
      pixelDocuments: 'id, name, updatedOn',
      pixelPalettes: 'id, name, updatedOn',
    });

    // Version 23: persist provider attribution and peak-pricing metadata at
    // write time. Existing records get a best-effort built-in alias backfill;
    // custom models and unreported legacy aggregate costs remain unattributed.
    this.version(23)
      .stores({
        topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
        messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
        predefinedPrompts: 'id, name',
        userSettings: 'id',
        analyticsSnapshots: 'date',
        learningCycles: 'id, topicId, phase, weekStart',
        learningDays: 'id, cycleId, dayNumber',
        checklistTabs: 'id, topicId, sortOrder',
        checklistGroups: 'id, topicId, tabId, sortOrder',
        checklistItems: 'id, groupId, sortOrder',
        checklistHistory: 'id, topicId, tabId, seq',
        llmOperationUsages: 'id, topicId, created, operationType',
        operationLeases: 'id, topicId, expiresAt',
        pixelDocuments: 'id, name, updatedOn',
        pixelPalettes: 'id, name, updatedOn',
      })
      .upgrade(async (trans) => {
        try {
          const customApiModelIds = readCustomApiModelIds();

          const messages = (await trans.table('messages').toArray()) as Message[];
          for (const message of messages) {
            if (message.providerName || !message.model || customApiModelIds.has(message.model)) continue;
            const attribution = getLegacyBuiltInAttribution(message.model);
            if (attribution) await trans.table('messages').update(message.id, attribution);
          }

          const operations = (await trans.table('llmOperationUsages').toArray()) as LlmOperationUsage[];
          for (const operation of operations) {
            if (operation.providerName || !operation.model || customApiModelIds.has(operation.model)) continue;
            const attribution = getLegacyBuiltInAttribution(operation.model);
            if (attribution) await trans.table('llmOperationUsages').update(operation.id, attribution);
          }
        } catch (err) {
          console.error('[migration-error] AthenaDb v23 migration failed', err);
          throw err;
        }
      });

    // Version 24: saved diagrams for the Mermaid viewer. New table only, so no
    // data upgrade is needed.
    this.version(24).stores({
      topics: 'id, userId, name, createdOn, updatedOn, isDeleted, activeForkId, maxContextMessages, mode, modelId',
      messages: 'id, topicId, forkId, type, created, isDeleted, includeInContext, parentMessageId',
      predefinedPrompts: 'id, name',
      userSettings: 'id',
      analyticsSnapshots: 'date',
      learningCycles: 'id, topicId, phase, weekStart',
      learningDays: 'id, cycleId, dayNumber',
      checklistTabs: 'id, topicId, sortOrder',
      checklistGroups: 'id, topicId, tabId, sortOrder',
      checklistItems: 'id, groupId, sortOrder',
      checklistHistory: 'id, topicId, tabId, seq',
      llmOperationUsages: 'id, topicId, created, operationType',
      operationLeases: 'id, topicId, expiresAt',
      pixelDocuments: 'id, name, updatedOn',
      pixelPalettes: 'id, name, updatedOn',
      mermaidDiagrams: 'id, name, updatedOn',
    });
  }

  analyticsSnapshots!: Table<AnalyticsSnapshot, string>;
  learningCycles!: Table<LearningCycle, string>;
  learningDays!: Table<LearningDay, string>;
  checklistTabs!: Table<ChecklistTab, string>;
  checklistGroups!: Table<ChecklistGroup, string>;
  checklistItems!: Table<ChecklistItem, string>;
  checklistHistory!: Table<ChecklistHistoryEntry, string>;
  pixelDocuments!: Table<PixelDocument, string>;
  pixelPalettes!: Table<SavedPixelPalette, string>;
  mermaidDiagrams!: Table<MermaidDiagramDocument, string>;
}

/** A diagram saved in the Mermaid viewer. Dates are ISO strings. */
export interface MermaidDiagramDocument {
  id: string;
  name: string;
  definition: string;
  createdOn: string;
  updatedOn: string;
  /** Layout and appearance settings; absent means Mermaid's defaults (and the app's theme). */
  config?: MermaidDiagramConfig;
}

export type MermaidLook = NonNullable<MermaidConfig['look']>;
/** Mermaid's named themes; `null` (no theme CSS) is not offered. */
export type MermaidTheme = Exclude<NonNullable<MermaidConfig['theme']>, 'null'>;
export type MermaidCurve = NonNullable<NonNullable<MermaidConfig['flowchart']>['curve']>;
export type MermaidBackground = 'light' | 'dark';
export type MermaidLayout = 'elk' | 'dagre';

/** The Mermaid options the viewer manages per diagram. Every field is optional. */
export interface MermaidDiagramConfig {
  look?: MermaidLook;
  /** The layout engine. Absent means ELK, Mermaid 12's default. */
  layout?: MermaidLayout;
  /**
   * The viewer's own setting, not a Mermaid option: the colour behind the
   * diagram in the preview and in exports. Absent means "match the app".
   */
  background?: MermaidBackground;
  /** Absent means automatic: `dark` on a dark background, `default` otherwise. */
  theme?: MermaidTheme;
  flowchart?: {
    curve?: MermaidCurve;
    nodeSpacing?: number;
    rankSpacing?: number;
  };
}

export type MessageType = 'user' | 'assistant' | 'system' | 'aiNote';

export interface Attachment {
  id: string;
  name: string;
  type: string;
  size: number;
  data: string; // base64
  previewUrl?: string; // for images
}

export interface Fork {
  id: string;
  name: string;
  createdOn: string;
}

export interface PredefinedPrompt {
  id: string;
  name: string;
  content: string;
}

export interface UserSetting {
  id: string;
  value: unknown;
}

export type DebateSide = 'left' | 'right';
export type DebatePhase = 'answer' | 'review' | 'final' | 'consensus';

export interface Message {
  id: string;
  topicId: string;
  forkId?: string;
  type: MessageType;
  content: string;
  model?: string;
  isDeleted: boolean;
  includeInContext: boolean;
  isClarification?: boolean;
  created: string;
  failed: boolean;
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  cacheCreationTokens?: number;
  totalCost: number;
  searchCount?: number;
  latencyMs?: number;
  reasoning?: string;
  toolLogs?: string;
  parentMessageId?: string;
  activeResponseId?: string;
  attachments?: Attachment[];
  summary?: string;
  summaryTokens?: number;
  summaryCost?: number;
  summaryReadCount?: number;
  rawResponse?: string;
  /** Provider identity captured when the response was written. */
  providerId?: string;
  providerName?: string;
  providerFormat?: ProviderMessageFormat;
  /** Request input tokens for attribution; already included in the user message's promptTokens. */
  usagePromptTokens?: number;
  /** DeepSeek peak-price multiplier applied to this record (1 or 2). */
  peakMultiplier?: number;
  /** Summary generation attribution. Summary cost/tokens stay separate from `totalCost`. */
  summaryModel?: string;
  summaryProviderId?: string;
  summaryProviderName?: string;
  summaryProviderFormat?: ProviderMessageFormat;
  summaryPeakMultiplier?: number;
  summaryPromptTokens?: number;
  summaryCompletionTokens?: number;
  summaryCachedTokens?: number;
  summaryCacheCreationTokens?: number;
  // Debate fields
  debateSide?: DebateSide;
  debatePhase?: DebatePhase;
}

export type TopicMode = 'topic' | 'debate' | 'curator' | 'checklist';

export type CuratorPhase = 'suggesting' | 'active' | 'completed' | 'rated';

export interface ReflectionQuestion {
  question: string;
  answer: string;
}

export interface LearningCycle {
  id: string;
  topicId: string;
  topicName: string;
  hook: string;
  weekStart: string;
  phase: CuratorPhase;
  topicRating?: number;
  contentRating?: number;
  reflections?: string;
  priorKnowledgeLevel?: 'beginner' | 'intermediate' | 'advanced';
}

export interface LearningDay {
  id: string;
  cycleId: string;
  dayNumber: number;
  subTopic: string;
  hook: string;
  opener: string;
  summary: string;
  links: string[];
  bridge: string;
  keyTakeaway: string;
  hookArchetype: string;
  estimatedReadingMinutes: number;
  reflectionQuestions: ReflectionQuestion[];
  isCompleted: boolean;
}

export interface ChecklistGroup {
  id: string;
  topicId: string;
  tabId?: string;
  title: string;
  sortOrder: number;
}

export interface ChecklistTab {
  id: string;
  topicId: string;
  name: string;
  sortOrder: number;
}

export interface ChecklistItem {
  id: string;
  groupId: string;
  content: string;
  details?: string;
  checked: boolean;
  sortOrder: number;
  createdBy?: 'user' | 'assistant';
}

export interface ChecklistHistoryEntry {
  id: string;
  topicId: string;
  tabId?: string;
  role: 'user' | 'assistant';
  content: string;
  created: string;
  seq: number;
}

export interface Topic {
  id: string;
  name: string;
  createdOn: string;
  updatedOn: string;
  isDeleted: boolean;
  scratchpad?: string;
  forks?: Fork[];
  activeForkId?: string;
  maxContextMessages?: number;
  selectedPromptIds?: string[];
  modelId?: string;
  activeChecklistTabId?: string;
  // Debate fields
  mode?: TopicMode;
  debateModelAId?: string;
  debateModelBId?: string;
}

export interface AnalyticsSnapshot {
  date: string; // 'YYYY-MM-DD'
  messageCount: number;
  failedCount: number;
  promptTokens: number;
  completionTokens: number;
  cost: number;
  latencySamples?: number[];
  providerStats?: Record<string, { cost: number; tokens: number; messageCount: number }>;
  toolStats?: Record<string, { calls: number; successCount: number; errors: string[] }>;
}

export type LlmOperationType =
  | 'checklist_generate'
  | 'checklist_edit'
  | 'pixel_edit'
  | 'pixel_review'
  | 'mermaid_generate'
  | 'topic_name'
  | 'reply_prediction'
  | 'curator_course'
  | 'curator_question'
  | 'curator_teacher'
  | 'media_image'
  | 'media_music'
  | 'media_speech';

export interface LlmOperationUsage {
  id: string;
  topicId: string;
  operationType: LlmOperationType;
  model?: string;
  created: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  cacheCreationTokens?: number;
  totalCost: number;
  searchCount?: number;
  latencyMs?: number;
  failed: boolean;
  rawResponse?: string;
  /** Provider identity captured when the operation ran. */
  providerId?: string;
  providerName?: string;
  providerFormat?: ProviderMessageFormat;
  /** DeepSeek peak-price multiplier applied to this record (1 or 2). */
  peakMultiplier?: number;
  /**
   * True when the provider did not report token/cost usage (for example the
   * MiniMax media endpoints). Such records still count as operations.
   */
  usageUnknown?: boolean;
}

export interface OperationLease {
  id: string;
  topicId: string;
  owner: string;
  expiresAt: number;
}

export const athenaDb = new AthenaDatabase();
