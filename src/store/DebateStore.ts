import { create } from 'zustand';
import { athenaDb, DebatePhase, Message, OperationLease } from '../database/AthenaDb';
import {
  ChatModel,
  calculateCostUSD,
  getProviderAttributionForModel,
  getProviderFormatForModel,
  getRecordedPeakMultiplier,
  getAvailableModels,
  getDefaultModel,
} from '../components/ModelSelector';
import { askLlmStream, LlmMessage } from '../services/llmService';
import { onTopicsDeleted, useTopicStore } from './TopicStore';
import { useNotificationStore } from './NotificationStore';
import { useAuthStore } from './AuthStore';
import { useChatStore } from './ChatStore';
import { rollupAnalytics } from '../services/analyticsRollupService';

import { LATEX_INSTRUCTIONS, SVG_INSTRUCTIONS } from '../constants';

interface DebateState {
  debateModelA: ChatModel | null;
  debateModelB: ChatModel | null;
  debateSending: boolean;
  /** The topic whose round is running; progress and streaming state belong to it alone. */
  debateTopicId: string | null;
  modelAActive: boolean;
  modelBActive: boolean;
  currentPhase: 'idle' | DebatePhase;
  abortController: AbortController | null;
  streamingContentA: string;
  streamingContentB: string;
  streamingConsensus: string;

  setDebateModelA: (model: ChatModel, topicId: string) => void;
  setDebateModelB: (model: ChatModel, topicId: string) => void;
  initDebateModels: (topicId: string) => void;
  sendDebateRound: (question: string, topicId: string) => Promise<void>;
  continueDebate: (topicId: string) => Promise<void>;
  stopDebate: () => void;
  /** Stop the running round if it belongs to one of these (deleted) topics. */
  abortDebateForTopics: (topicIds: string[]) => void;
}

const DEBATE_TEMPERATURE = 1.0;
// A running round refreshes its lease every DEBATE_HEARTBEAT_MS. A lease whose
// heartbeat is older than DEBATE_LEASE_STALE_MS belongs to a tab that was closed
// or reloaded mid-round and can be taken over. The window is longer than one
// minute because browsers throttle timers in background tabs to one per minute.
const DEBATE_HEARTBEAT_MS = 10 * 1000;
const DEBATE_LEASE_STALE_MS = 75 * 1000;

/** `heartbeatAt` is not indexed, so it needs no schema change. Leases written before it existed lack it. */
interface DebateLease extends OperationLease {
  heartbeatAt?: number;
}

/** Thrown when a round finds that its topic was deleted; ends the round quietly. */
class DebateTopicDeletedError extends Error {
  constructor() {
    super('The debate topic was deleted.');
    this.name = 'DebateTopicDeletedError';
  }
}

function isLeaseAlive(lease: DebateLease, now: number): boolean {
  // No heartbeat means the lease was written by a version that could not show
  // it was still alive; treating it as live is what blocked debates for 30 minutes.
  return typeof lease.heartbeatAt === 'number' && now - lease.heartbeatAt < DEBATE_LEASE_STALE_MS;
}

function buildLease(topicId: string, owner: string, now: number): DebateLease {
  return { id: `debate:${topicId}`, topicId, owner, expiresAt: now + DEBATE_LEASE_STALE_MS, heartbeatAt: now };
}

async function acquireDebateLease(topicId: string): Promise<string | null> {
  const leaseId = `debate:${topicId}`;
  const owner = crypto.randomUUID();
  return athenaDb.transaction('rw', athenaDb.operationLeases, async (): Promise<string | null> => {
    const existing: DebateLease | undefined = await athenaDb.operationLeases.get(leaseId);
    const now = Date.now();
    if (existing && isLeaseAlive(existing, now)) return null;
    await athenaDb.operationLeases.put(buildLease(topicId, owner, now));
    return owner;
  });
}

/** Keeps the lease alive while the round runs. Returns the function that stops it. */
function startDebateLeaseHeartbeat(topicId: string, owner: string): () => void {
  const leaseId = `debate:${topicId}`;
  const timer = setInterval(() => {
    void athenaDb
      .transaction('rw', athenaDb.operationLeases, async () => {
        const lease = await athenaDb.operationLeases.get(leaseId);
        if (lease?.owner === owner) await athenaDb.operationLeases.put(buildLease(topicId, owner, Date.now()));
      })
      .catch((err: unknown) => {
        console.error('Failed to refresh debate lease', err);
      });
  }, DEBATE_HEARTBEAT_MS);
  return (): void => {
    clearInterval(timer);
  };
}

async function releaseDebateLease(topicId: string, owner: string): Promise<void> {
  const leaseId = `debate:${topicId}`;
  await athenaDb.transaction('rw', athenaDb.operationLeases, async () => {
    const lease = await athenaDb.operationLeases.get(leaseId);
    if (lease?.owner === owner) await athenaDb.operationLeases.delete(leaseId);
  });
}

function buildSystemMessage(customInstructions: string): LlmMessage | null {
  const parts: string[] = [];
  const trimmed = customInstructions.trim();
  if (trimmed) {
    parts.push(trimmed);
  }
  parts.push(LATEX_INSTRUCTIONS);
  if (useAuthStore.getState().svgGenerationEnabled) {
    parts.push(SVG_INSTRUCTIONS);
  }
  return { role: 'system', content: parts.join('\n\n') };
}

const REVIEW_RUBRIC = `Structure your review with these sections:
1. **Main claim** — restate the answer's central claim in one sentence.
2. **Strongest supported point** — the part best supported by evidence or reasoning.
3. **Errors or unsupported assumptions** — concrete mistakes, missing caveats, or unsupported leaps.
4. **Uncertainty** — what the answer is least confident about or where it overstates.
5. **Highest-value correction** — the single change that would most improve the answer.`;

function buildReviewPrompt(question: string, otherAnswer: string): LlmMessage {
  return {
    role: 'user',
    content: `Here is the original question:\n\n${question}\n\nAnother AI model gave this answer:\n\n${otherAnswer}\n\nPlease review this answer.\n\n${REVIEW_RUBRIC}`,
  };
}

function buildFinalPrompt(question: string, ownAnswer: string, review: string): LlmMessage {
  return {
    role: 'user',
    content: `Here is the original question:\n\n${question}\n\nYour initial answer was:\n\n${ownAnswer}\n\nAnother AI reviewed your answer and said:\n\n${review}\n\nConsidering this review, please provide your final answer. If you find the review helpful, incorporate the feedback. If you disagree, explain why and maintain your position.`,
  };
}

function buildConsensusPrompt(question: string, finalTextA: string, finalTextB: string): LlmMessage {
  return {
    role: 'user',
    content: `Here is the original question:\n\n${question}\n\nTwo AI models debated this question. Here are their final answers:\n\n**Answer 1:**\n${finalTextA}\n\n**Answer 2:**\n${finalTextB}\n\nSynthesize a consensus. Use EXACTLY this format:\n\n**Common ground:** what both answers agree on.\n**Remaining disagreement:** the points they genuinely disagree on. Preserve real disagreements — do not pretend they agree.\n**Bottom line:** the most defensible overall position.`,
  };
}

/**
 * Insert a round's messages, unless the round was stopped or its topic has been
 * deleted (possibly from another tab) since the round started.
 */
async function persistDebateMessages(topicId: string, controller: AbortController, msgs: Message[]): Promise<void> {
  if (controller.signal.aborted) throw new DOMException('The debate was stopped.', 'AbortError');
  await athenaDb.transaction('rw', [athenaDb.topics, athenaDb.messages], async () => {
    const topic = await athenaDb.topics.get(topicId);
    if (!topic) throw new DebateTopicDeletedError();
    await Promise.all(msgs.map((msg) => athenaDb.messages.add(msg)));
  });
}

async function updateMessage(id: string, patch: Partial<Message>): Promise<void> {
  await athenaDb.messages.update(id, patch);
}

async function refreshDebateMessages(topicId: string): Promise<void> {
  await useChatStore.getState().refreshTopicMessages(topicId);
}

async function runDebatePhase(
  phase: DebatePhase,
  messagesA: LlmMessage[],
  messagesB: LlmMessage[],
  parentIdA: string,
  parentIdB: string,
  debateModelA: ChatModel,
  debateModelB: ChatModel,
  topicId: string,
  controller: AbortController,
  setStore: (partial: Partial<DebateState>) => void,
): Promise<{ msgIdA: string; msgIdB: string; contentA: string; contentB: string }> {
  const msgIdA = crypto.randomUUID();
  const msgIdB = crypto.randomUUID();
  const phaseNow = new Date().toISOString();

  const placeholderA: Message = {
    id: msgIdA,
    topicId,
    forkId: 'main',
    type: 'assistant',
    content: '',
    created: phaseNow,
    isDeleted: false,
    includeInContext: false,
    failed: false,
    promptTokens: 0,
    completionTokens: 0,
    totalCost: 0,
    model: debateModelA.apiModelId,
    debateSide: 'left',
    debatePhase: phase,
    parentMessageId: parentIdA,
  };
  const placeholderB: Message = {
    id: msgIdB,
    topicId,
    forkId: 'main',
    type: 'assistant',
    content: '',
    created: phaseNow,
    isDeleted: false,
    includeInContext: false,
    failed: false,
    promptTokens: 0,
    completionTokens: 0,
    totalCost: 0,
    model: debateModelB.apiModelId,
    debateSide: 'right',
    debatePhase: phase,
    parentMessageId: parentIdB,
  };

  await persistDebateMessages(topicId, controller, [placeholderA, placeholderB]);

  // Stopping the round aborts both sides; one side failing aborts only this
  // phase, so the round's own signal still tells a failure from a user stop.
  const phaseController = new AbortController();
  const abortPhase = (): void => {
    phaseController.abort();
  };
  if (controller.signal.aborted) abortPhase();
  else controller.signal.addEventListener('abort', abortPhase, { once: true });

  let accA = '';
  let accB = '';

  let resultA: {
    content: string;
    promptTokens: number;
    completionTokens: number;
    promptTokensDetails?: { cached_tokens?: number; cache_creation_tokens?: number };
    reasoning?: string;
  };
  let resultB: {
    content: string;
    promptTokens: number;
    completionTokens: number;
    promptTokensDetails?: { cached_tokens?: number; cache_creation_tokens?: number };
    reasoning?: string;
  };

  try {
    setStore({ modelAActive: true, modelBActive: true });
    [resultA, resultB] = await Promise.all([
      askLlmStream(
        debateModelA,
        DEBATE_TEMPERATURE,
        messagesA,
        (token) => {
          if (phaseController.signal.aborted) return;
          accA += token;
          setStore({ streamingContentA: accA });
        },
        undefined,
        undefined,
        phaseController.signal,
        // buildSystemMessage already carries the custom instructions.
        { includeCustomInstructions: false },
      ).finally(() => setStore({ modelAActive: false })),
      askLlmStream(
        debateModelB,
        DEBATE_TEMPERATURE,
        messagesB,
        (token) => {
          if (phaseController.signal.aborted) return;
          accB += token;
          setStore({ streamingContentB: accB });
        },
        undefined,
        undefined,
        phaseController.signal,
        // buildSystemMessage already carries the custom instructions.
        { includeCustomInstructions: false },
      ).finally(() => setStore({ modelBActive: false })),
    ]);
  } catch (err) {
    // The other side's answer is useless without this one: stop paying for it.
    abortPhase();
    await Promise.all([updateMessage(msgIdA, { failed: true }), updateMessage(msgIdB, { failed: true })]);
    throw err;
  } finally {
    controller.signal.removeEventListener('abort', abortPhase);
  }

  const peakA = getRecordedPeakMultiplier(debateModelA);
  const peakB = getRecordedPeakMultiplier(debateModelB);
  const attributionA = getProviderAttributionForModel(debateModelA);
  const attributionB = getProviderAttributionForModel(debateModelB);
  const costA = calculateCostUSD(
    debateModelA,
    resultA.promptTokens,
    resultA.completionTokens,
    resultA.promptTokensDetails,
    peakA,
    getProviderFormatForModel(debateModelA),
  );
  const costB = calculateCostUSD(
    debateModelB,
    resultB.promptTokens,
    resultB.completionTokens,
    resultB.promptTokensDetails,
    peakB,
    getProviderFormatForModel(debateModelB),
  );

  await Promise.all([
    updateMessage(msgIdA, {
      content: resultA.content,
      promptTokens: resultA.promptTokens,
      completionTokens: resultA.completionTokens,
      totalCost: costA,
      reasoning: resultA.reasoning,
      ...(attributionA
        ? {
            providerId: attributionA.providerId,
            providerName: attributionA.providerName,
            providerFormat: attributionA.providerFormat,
          }
        : {}),
      ...(peakA !== undefined ? { peakMultiplier: peakA } : {}),
    }),
    updateMessage(msgIdB, {
      content: resultB.content,
      promptTokens: resultB.promptTokens,
      completionTokens: resultB.completionTokens,
      totalCost: costB,
      reasoning: resultB.reasoning,
      ...(attributionB
        ? {
            providerId: attributionB.providerId,
            providerName: attributionB.providerName,
            providerFormat: attributionB.providerFormat,
          }
        : {}),
      ...(peakB !== undefined ? { peakMultiplier: peakB } : {}),
    }),
  ]);

  return { msgIdA, msgIdB, contentA: resultA.content, contentB: resultB.content };
}

type RoundState = Pick<
  DebateState,
  | 'debateSending'
  | 'debateTopicId'
  | 'modelAActive'
  | 'modelBActive'
  | 'currentPhase'
  | 'abortController'
  | 'streamingContentA'
  | 'streamingContentB'
  | 'streamingConsensus'
>;

/** State when no round is running, including no leftover streamed text. */
const ROUND_IDLE: RoundState = {
  debateSending: false,
  debateTopicId: null,
  modelAActive: false,
  modelBActive: false,
  currentPhase: 'idle',
  abortController: null,
  streamingContentA: '',
  streamingContentB: '',
  streamingConsensus: '',
};

const ROUND_STARTED: Omit<RoundState, 'debateTopicId' | 'abortController'> = {
  debateSending: true,
  modelAActive: false,
  modelBActive: false,
  currentPhase: 'idle',
  streamingContentA: '',
  streamingContentB: '',
  streamingConsensus: '',
};

/** Only one round runs at a time. Say so when the running one is on another topic. */
function notifyIfOtherDebateRunning(runningTopicId: string | null, requestedTopicId: string): void {
  if (runningTopicId === requestedTopicId) return;
  useNotificationStore
    .getState()
    .addNotification(
      'Debate already running',
      'Wait for another debate to finish, or stop it, before starting one here.',
    );
}

export const useDebateStore = create<DebateState>((set, get) => ({
  debateModelA: null,
  debateModelB: null,
  debateSending: false,
  debateTopicId: null,
  modelAActive: false,
  modelBActive: false,
  currentPhase: 'idle',
  abortController: null,
  streamingContentA: '',
  streamingContentB: '',
  streamingConsensus: '',

  setDebateModelA: (model, topicId): void => {
    set({ debateModelA: model });
    void athenaDb.topics.update(topicId, { debateModelAId: model.id });
    useTopicStore.setState((s) => ({
      topics: s.topics.map((t) => (t.id === topicId ? { ...t, debateModelAId: model.id } : t)),
    }));
  },

  setDebateModelB: (model, topicId): void => {
    set({ debateModelB: model });
    void athenaDb.topics.update(topicId, { debateModelBId: model.id });
    useTopicStore.setState((s) => ({
      topics: s.topics.map((t) => (t.id === topicId ? { ...t, debateModelBId: model.id } : t)),
    }));
  },

  initDebateModels: (topicId): void => {
    const topic = useTopicStore.getState().topics.find((t) => t.id === topicId);
    const available = getAvailableModels();
    if (available.length === 0) return;

    const defaultModel = getDefaultModel();
    const findModel = (id: string | undefined): ChatModel =>
      (id ? available.find((m) => m.id === id) : undefined) ?? defaultModel;

    set({
      debateModelA: findModel(topic?.debateModelAId),
      debateModelB: findModel(topic?.debateModelBId),
    });
  },

  sendDebateRound: async (question, topicId): Promise<void> => {
    if (get().debateSending) {
      notifyIfOtherDebateRunning(get().debateTopicId, topicId);
      return;
    }

    const { debateModelA, debateModelB } = get();
    if (!debateModelA || !debateModelB) return;

    // Mark the round as running before the first await, so a double submit is
    // ignored by the guard above instead of losing the race for the lease.
    const controller = new AbortController();
    listenForTopicDeletions();
    set({ ...ROUND_STARTED, debateTopicId: topicId, abortController: controller });

    let leaseOwner: string | null = null;
    let stopHeartbeat: (() => void) | null = null;
    try {
      leaseOwner = await acquireDebateLease(topicId);
      if (!leaseOwner) {
        useNotificationStore
          .getState()
          .addNotification('Debate already running', 'Another tab is updating this debate.');
        return;
      }
      if (controller.signal.aborted) return;
      stopHeartbeat = startDebateLeaseHeartbeat(topicId, leaseOwner);

      const now = new Date().toISOString();
      const baseMessages = (msgs: LlmMessage[]): LlmMessage[] => {
        const instructions = useAuthStore.getState().customInstructions;
        const systemMsg = buildSystemMessage(instructions);
        return systemMsg ? [systemMsg, ...msgs] : msgs;
      };

      const userMessageId = crypto.randomUUID();
      const userMessage: Message = {
        id: userMessageId,
        topicId,
        forkId: 'main',
        type: 'user',
        content: question.trim(),
        created: now,
        isDeleted: false,
        includeInContext: false,
        failed: false,
        promptTokens: 0,
        completionTokens: 0,
        totalCost: 0,
      };
      await persistDebateMessages(topicId, controller, [userMessage]);

      // Update topic store so UI sees the new message immediately
      useTopicStore.setState((s) => ({
        topics: s.topics.map((t) => (t.id === topicId ? { ...t, updatedOn: now } : t)),
      }));

      const runPhase = (
        phase: DebatePhase,
        messagesA: LlmMessage[],
        messagesB: LlmMessage[],
        parentIdA: string,
        parentIdB: string,
      ): Promise<{ msgIdA: string; msgIdB: string; contentA: string; contentB: string }> =>
        runDebatePhase(
          phase,
          messagesA,
          messagesB,
          parentIdA,
          parentIdB,
          debateModelA,
          debateModelB,
          topicId,
          controller,
          set,
        );

      // Refresh messages so the user message is visible immediately
      await refreshDebateMessages(topicId);

      // --- Phase 1: Answer ---
      set({ currentPhase: 'answer' });
      const questionMsg: LlmMessage = { role: 'user', content: question.trim() };
      const {
        msgIdA: answerIdA,
        msgIdB: answerIdB,
        contentA: answerA,
        contentB: answerB,
      } = await runPhase(
        'answer',
        baseMessages([questionMsg]),
        baseMessages([questionMsg]),
        userMessageId,
        userMessageId,
      );
      set({ streamingContentA: '', streamingContentB: '' });
      await refreshDebateMessages(topicId);

      // --- Phase 2: Review (each model reviews the other's answer) ---
      set({ currentPhase: 'review' });
      const reviewPromptA = buildReviewPrompt(question.trim(), answerB);
      const reviewPromptB = buildReviewPrompt(question.trim(), answerA);
      const {
        msgIdA: reviewIdA,
        msgIdB: reviewIdB,
        contentA: reviewForB,
        contentB: reviewForA,
      } = await runPhase('review', baseMessages([reviewPromptA]), baseMessages([reviewPromptB]), answerIdA, answerIdB);
      set({ streamingContentA: '', streamingContentB: '' });
      await refreshDebateMessages(topicId);

      // --- Phase 3: Final answer (each model incorporates the review it received) ---
      set({ currentPhase: 'final' });
      const finalPromptA = buildFinalPrompt(question.trim(), answerA, reviewForA);
      const finalPromptB = buildFinalPrompt(question.trim(), answerB, reviewForB);
      await runPhase('final', baseMessages([finalPromptA]), baseMessages([finalPromptB]), reviewIdA, reviewIdB);
      set({ streamingContentA: '', streamingContentB: '' });
      await refreshDebateMessages(topicId);

      // --- Phase 4: Consensus ---
      set({ currentPhase: 'consensus' });
      const allFinalMsgs = await athenaDb.messages
        .where('topicId')
        .equals(topicId)
        .and((m) => m.debatePhase === 'final' && !m.isDeleted)
        .sortBy('created');
      const latestFinalA = allFinalMsgs.filter((m) => m.debateSide === 'left').pop();
      const latestFinalB = allFinalMsgs.filter((m) => m.debateSide === 'right').pop();
      const finalTextA = latestFinalA?.content ?? answerA;
      const finalTextB = latestFinalB?.content ?? answerB;

      const consensusId = crypto.randomUUID();
      const consensusPlaceholder: Message = {
        id: consensusId,
        topicId,
        forkId: 'main',
        type: 'assistant',
        content: '',
        created: new Date().toISOString(),
        isDeleted: false,
        includeInContext: false,
        failed: false,
        promptTokens: 0,
        completionTokens: 0,
        totalCost: 0,
        model: debateModelA.apiModelId,
        debatePhase: 'consensus',
        parentMessageId: userMessageId,
      };
      await persistDebateMessages(topicId, controller, [consensusPlaceholder]);

      let accConsensus = '';
      const consensusPrompt = buildConsensusPrompt(question.trim(), finalTextA, finalTextB);
      const consensusResult = await askLlmStream(
        debateModelA,
        DEBATE_TEMPERATURE,
        baseMessages([consensusPrompt]),
        (token) => {
          accConsensus += token;
          set({ streamingConsensus: accConsensus });
        },
        undefined,
        undefined,
        controller.signal,
        { includeCustomInstructions: false },
      );
      const consensusPeak = getRecordedPeakMultiplier(debateModelA);
      const consensusAttribution = getProviderAttributionForModel(debateModelA);
      const consensusCost = calculateCostUSD(
        debateModelA,
        consensusResult.promptTokens,
        consensusResult.completionTokens,
        consensusResult.promptTokensDetails,
        consensusPeak,
        getProviderFormatForModel(debateModelA),
      );
      await updateMessage(consensusId, {
        content: consensusResult.content,
        promptTokens: consensusResult.promptTokens,
        completionTokens: consensusResult.completionTokens,
        totalCost: consensusCost,
        reasoning: consensusResult.reasoning,
        ...(consensusAttribution
          ? {
              providerId: consensusAttribution.providerId,
              providerName: consensusAttribution.providerName,
              providerFormat: consensusAttribution.providerFormat,
            }
          : {}),
        ...(consensusPeak !== undefined ? { peakMultiplier: consensusPeak } : {}),
      });
      set({ streamingConsensus: '' });
      await refreshDebateMessages(topicId);

      // Update topic timestamp and generate name
      const doneNow = new Date().toISOString();
      await athenaDb.topics.update(topicId, { updatedOn: doneNow });
      const topicStoreState = useTopicStore.getState();
      useTopicStore.setState((s) => ({
        topics: s.topics.map((t) => (t.id === topicId ? { ...t, updatedOn: doneNow } : t)),
      }));

      // Generate topic name from the user's question (only for the first round)
      const topic = topicStoreState.topics.find((t) => t.id === topicId);
      if (topic?.name === 'New Debate') {
        void topicStoreState.generateTopicName(topicId, question.trim());
      }

      void rollupAnalytics();
    } catch (err) {
      if (controller.signal.aborted || err instanceof DebateTopicDeletedError) return;
      console.error('Debate round failed', err);
      const message = err instanceof Error ? err.message : String(err);
      useNotificationStore.getState().addNotification('Debate failed', message);
    } finally {
      stopHeartbeat?.();
      // A stopped round has already been reset; do not touch a round started since.
      if (get().abortController === controller) set(ROUND_IDLE);
      if (leaseOwner) await releaseDebateLease(topicId, leaseOwner);
    }
  },

  continueDebate: async (topicId): Promise<void> => {
    if (get().debateSending) {
      notifyIfOtherDebateRunning(get().debateTopicId, topicId);
      return;
    }

    const { debateModelA, debateModelB } = get();
    if (!debateModelA || !debateModelB) return;

    const controller = new AbortController();
    listenForTopicDeletions();
    set({ ...ROUND_STARTED, debateTopicId: topicId, abortController: controller });

    let leaseOwner: string | null = null;
    let stopHeartbeat: (() => void) | null = null;
    try {
      leaseOwner = await acquireDebateLease(topicId);
      if (!leaseOwner) {
        useNotificationStore
          .getState()
          .addNotification('Debate already running', 'Another tab is updating this debate.');
        return;
      }
      if (controller.signal.aborted) return;
      stopHeartbeat = startDebateLeaseHeartbeat(topicId, leaseOwner);

      // Load all messages for this topic's last round
      const allMessages = await athenaDb.messages
        .where('topicId')
        .equals(topicId)
        .and((m) => m.forkId === 'main' && !m.isDeleted)
        .sortBy('created');
      const userMessages = allMessages.filter((m) => m.type === 'user');
      if (userMessages.length === 0) return;

      const lastUserMsg = userMessages[userMessages.length - 1];
      const question = lastUserMsg.content;
      const userMessageId = lastUserMsg.id;

      // Get assistant messages for this round (after the last user message)
      const lastUserIdx = allMessages.findIndex((m) => m.id === lastUserMsg.id);
      const roundMessages = allMessages.slice(lastUserIdx + 1).filter((m) => m.type === 'assistant');

      // Helpers to check phase completion
      const phaseMessages = (phase: DebatePhase): Message[] =>
        roundMessages.filter((m) => m.debatePhase === phase && m.content.trim() !== '');
      const isPairedDone = (phase: DebatePhase): boolean => {
        const msgs = phaseMessages(phase);
        return msgs.some((m) => m.debateSide === 'left') && msgs.some((m) => m.debateSide === 'right');
      };

      const answerDone = isPairedDone('answer');
      const reviewDone = isPairedDone('review');
      const finalDone = isPairedDone('final');
      const consensusDone = phaseMessages('consensus').length > 0;

      if (answerDone && reviewDone && finalDone && consensusDone) return;

      // Delete messages from the first incomplete phase onward (dependent phases are invalid)
      const allPhases: DebatePhase[] = ['answer', 'review', 'final', 'consensus'];
      const doneFlags = [answerDone, reviewDone, finalDone, consensusDone];
      const firstIncomplete = doneFlags.indexOf(false);
      const phasesToClean = new Set<string>(allPhases.slice(firstIncomplete));
      const msgsToDelete = roundMessages.filter((m) => m.debatePhase != null && phasesToClean.has(m.debatePhase));
      await Promise.all(msgsToDelete.map((m) => athenaDb.messages.delete(m.id)));

      const baseMessages = (msgs: LlmMessage[]): LlmMessage[] => {
        const instructions = useAuthStore.getState().customInstructions;
        const systemMsg = buildSystemMessage(instructions);
        return systemMsg ? [systemMsg, ...msgs] : msgs;
      };

      const runPhase = (
        phase: DebatePhase,
        msgsA: LlmMessage[],
        msgsB: LlmMessage[],
        parentA: string,
        parentB: string,
      ): Promise<{ msgIdA: string; msgIdB: string; contentA: string; contentB: string }> =>
        runDebatePhase(phase, msgsA, msgsB, parentA, parentB, debateModelA, debateModelB, topicId, controller, set);

      // Extract data from completed phases
      const answerLeft = phaseMessages('answer').find((m) => m.debateSide === 'left');
      const answerRight = phaseMessages('answer').find((m) => m.debateSide === 'right');
      const reviewLeft = phaseMessages('review').find((m) => m.debateSide === 'left');
      const reviewRight = phaseMessages('review').find((m) => m.debateSide === 'right');

      let answerA = answerLeft?.content ?? '';
      let answerB = answerRight?.content ?? '';
      let answerIdA = answerLeft?.id ?? userMessageId;
      let answerIdB = answerRight?.id ?? userMessageId;
      let reviewForA = reviewRight?.content ?? ''; // B reviewed A
      let reviewForB = reviewLeft?.content ?? ''; // A reviewed B
      let reviewIdA = reviewLeft?.id ?? answerIdA;
      let reviewIdB = reviewRight?.id ?? answerIdB;

      await refreshDebateMessages(topicId);

      if (!answerDone) {
        set({ currentPhase: 'answer' });
        const questionMsg: LlmMessage = { role: 'user', content: question.trim() };
        const result = await runPhase(
          'answer',
          baseMessages([questionMsg]),
          baseMessages([questionMsg]),
          userMessageId,
          userMessageId,
        );
        answerA = result.contentA;
        answerB = result.contentB;
        answerIdA = result.msgIdA;
        answerIdB = result.msgIdB;
        set({ streamingContentA: '', streamingContentB: '' });
        await refreshDebateMessages(topicId);
      }

      if (!reviewDone) {
        set({ currentPhase: 'review' });
        const reviewPromptA = buildReviewPrompt(question.trim(), answerB);
        const reviewPromptB = buildReviewPrompt(question.trim(), answerA);
        const result = await runPhase(
          'review',
          baseMessages([reviewPromptA]),
          baseMessages([reviewPromptB]),
          answerIdA,
          answerIdB,
        );
        reviewForB = result.contentA;
        reviewForA = result.contentB;
        reviewIdA = result.msgIdA;
        reviewIdB = result.msgIdB;
        set({ streamingContentA: '', streamingContentB: '' });
        await refreshDebateMessages(topicId);
      }

      if (!finalDone) {
        set({ currentPhase: 'final' });
        const finalPromptA = buildFinalPrompt(question.trim(), answerA, reviewForA);
        const finalPromptB = buildFinalPrompt(question.trim(), answerB, reviewForB);
        await runPhase('final', baseMessages([finalPromptA]), baseMessages([finalPromptB]), reviewIdA, reviewIdB);
        set({ streamingContentA: '', streamingContentB: '' });
        await refreshDebateMessages(topicId);
      }

      if (!consensusDone) {
        set({ currentPhase: 'consensus' });
        const allFinalMsgs = await athenaDb.messages
          .where('topicId')
          .equals(topicId)
          .and((m) => m.debatePhase === 'final' && !m.isDeleted)
          .sortBy('created');
        const latestFinalA = allFinalMsgs.filter((m) => m.debateSide === 'left').pop();
        const latestFinalB = allFinalMsgs.filter((m) => m.debateSide === 'right').pop();
        const finalTextA = latestFinalA?.content ?? answerA;
        const finalTextB = latestFinalB?.content ?? answerB;

        const consensusId = crypto.randomUUID();
        const consensusPlaceholder: Message = {
          id: consensusId,
          topicId,
          forkId: 'main',
          type: 'assistant',
          content: '',
          created: new Date().toISOString(),
          isDeleted: false,
          includeInContext: false,
          failed: false,
          promptTokens: 0,
          completionTokens: 0,
          totalCost: 0,
          model: debateModelA.apiModelId,
          debatePhase: 'consensus',
          parentMessageId: userMessageId,
        };
        await persistDebateMessages(topicId, controller, [consensusPlaceholder]);

        let accConsensus = '';
        const consensusPrompt = buildConsensusPrompt(question.trim(), finalTextA, finalTextB);
        const consensusResult = await askLlmStream(
          debateModelA,
          DEBATE_TEMPERATURE,
          baseMessages([consensusPrompt]),
          (token) => {
            accConsensus += token;
            set({ streamingConsensus: accConsensus });
          },
          undefined,
          undefined,
          controller.signal,
          { includeCustomInstructions: false },
        );
        const consensusPeak = getRecordedPeakMultiplier(debateModelA);
        const consensusAttribution = getProviderAttributionForModel(debateModelA);
        const consensusCost = calculateCostUSD(
          debateModelA,
          consensusResult.promptTokens,
          consensusResult.completionTokens,
          consensusResult.promptTokensDetails,
          consensusPeak,
          getProviderFormatForModel(debateModelA),
        );
        await updateMessage(consensusId, {
          content: consensusResult.content,
          promptTokens: consensusResult.promptTokens,
          completionTokens: consensusResult.completionTokens,
          totalCost: consensusCost,
          reasoning: consensusResult.reasoning,
          ...(consensusAttribution
            ? {
                providerId: consensusAttribution.providerId,
                providerName: consensusAttribution.providerName,
                providerFormat: consensusAttribution.providerFormat,
              }
            : {}),
          ...(consensusPeak !== undefined ? { peakMultiplier: consensusPeak } : {}),
        });
        set({ streamingConsensus: '' });
        await refreshDebateMessages(topicId);
      }

      // Update topic timestamp
      const doneNow = new Date().toISOString();
      await athenaDb.topics.update(topicId, { updatedOn: doneNow });
      useTopicStore.setState((s) => ({
        topics: s.topics.map((t) => (t.id === topicId ? { ...t, updatedOn: doneNow } : t)),
      }));

      void rollupAnalytics();
    } catch (err) {
      if (controller.signal.aborted || err instanceof DebateTopicDeletedError) return;
      console.error('Debate continuation failed', err);
      const message = err instanceof Error ? err.message : String(err);
      useNotificationStore.getState().addNotification('Debate continuation failed', message);
    } finally {
      stopHeartbeat?.();
      if (get().abortController === controller) set(ROUND_IDLE);
      if (leaseOwner) await releaseDebateLease(topicId, leaseOwner);
    }
  },

  stopDebate: (): void => {
    const { abortController } = get();
    abortController?.abort();
    set(ROUND_IDLE);
  },

  abortDebateForTopics: (topicIds): void => {
    const { debateTopicId } = get();
    if (debateTopicId !== null && topicIds.includes(debateTopicId)) get().stopDebate();
  },
}));

let listeningForTopicDeletions = false;

/**
 * A deleted topic must not keep a round running (and paying) in the background.
 * Subscribed when the first round starts rather than at import, so merely loading
 * this module has no side effect on the topic store.
 */
function listenForTopicDeletions(): void {
  if (listeningForTopicDeletions) return;
  listeningForTopicDeletions = true;
  onTopicsDeleted((topicIds) => {
    useDebateStore.getState().abortDebateForTopics(topicIds);
  });
}
