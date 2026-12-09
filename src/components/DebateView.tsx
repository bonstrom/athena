import React, { JSX, useEffect, useMemo, useRef } from 'react';
import { Alert, alpha, Box, Chip, Typography, useMediaQuery, useTheme } from '@mui/material';
import { Message, Topic } from '../database/AthenaDb';
import { useDebateStore } from '../store/DebateStore';
import ModelSelector from './ModelSelector';
import MessageBubble from './MessageBubble';
import DebateComposer from './DebateComposer';
import MarkdownWithCode from './MarkdownWithCode';
import { ChatModel } from './ModelSelector';
import ActivityIndicator from './ActivityIndicator';
import ModeEmptyState from './ModeEmptyState';

interface DebateColumnProps {
  side: 'left' | 'right';
  model: ChatModel | null;
  topicId: string;
  messages: Message[];
  streamingContent: string;
  debateSending: boolean;
  active: boolean;
  currentPhase: 'idle' | 'answer' | 'review' | 'final' | 'consensus';
}

const PHASE_LABELS: Partial<Record<string, string>> = {
  answer: 'Initial Answer',
  review: 'Review',
  final: 'Final Answer',
  consensus: 'Consensus',
};

/** How close to the bottom (px) a column must be to keep following new content. */
const FOLLOW_THRESHOLD_PX = 80;

const DebateColumn = React.memo(function DebateColumn({
  side,
  model,
  topicId,
  messages,
  streamingContent,
  debateSending,
  active,
  currentPhase,
}: DebateColumnProps): JSX.Element {
  const { setDebateModelA, setDebateModelB } = useDebateStore();
  const theme = useTheme();
  const bottomRef = useRef<HTMLDivElement>(null);
  const prevMessageCountRef = useRef(messages.length);
  // Whether the reader is at (or near) the bottom. Recorded on scroll, because by
  // the time new content has rendered the old distance from the bottom is gone.
  const followRef = useRef(true);
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  const handleScroll = (event: React.UIEvent<HTMLDivElement>): void => {
    const el = event.currentTarget;
    followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_THRESHOLD_PX;
  };

  useEffect(() => {
    const isNewMessage = messages.length !== prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;
    // Leave the column where it is once the reader has scrolled up to read.
    if (!followRef.current) return;
    // Use smooth scroll only when a new message arrives; streaming content
    // updates use an instant scroll to avoid overlapping smooth animations.
    bottomRef.current?.scrollIntoView({ behavior: isNewMessage && !reducedMotion ? 'smooth' : 'auto' });
  }, [messages.length, streamingContent, reducedMotion]);

  const handleModelChange = (m: ChatModel): void => {
    if (side === 'left') setDebateModelA(m, topicId);
    else setDebateModelB(m, topicId);
  };

  const isStreaming = debateSending && streamingContent !== '';

  return (
    <Box
      display="flex"
      flexDirection="column"
      flexBasis="50%"
      minWidth={0}
      sx={{
        boxShadow: active ? `inset 0 0 0 2px ${alpha(theme.palette.primary.main, 0.4)}` : 'inset 0 0 0 2px transparent',
        transition: 'box-shadow 200ms ease',
        borderRight: side === 'left' ? `1px solid ${theme.palette.divider}` : 'none',
        height: '100%',
        overflow: 'hidden',
      }}>
      {/* Column header: model selector */}
      <Box
        px={1.5}
        py={1}
        sx={{ borderBottom: `1px solid ${theme.palette.divider}`, flexShrink: 0 }}>
        {model && (
          <ModelSelector
            selectedModel={model}
            onChange={handleModelChange}
          />
        )}
        {active && <ActivityIndicator activity={streamingContent ? 'writing' : 'thinking'} />}
      </Box>

      {/* Message list */}
      <Box
        data-testid={`debate-column-scroll-${side}`}
        onScroll={handleScroll}
        flexGrow={1}
        overflow="auto"
        px={1}
        py={1}>
        {messages.map((msg) => (
          <Box
            key={msg.id}
            mb={1}>
            {msg.type === 'assistant' && msg.debatePhase && (
              <Box mb={0.5}>
                <Chip
                  label={PHASE_LABELS[msg.debatePhase] ?? msg.debatePhase}
                  size="small"
                  variant="outlined"
                  sx={{ fontSize: '0.7rem', height: 20 }}
                />
              </Box>
            )}
            <MessageBubble message={msg} />
          </Box>
        ))}

        {/* Live streaming content */}
        {isStreaming && (
          <Box
            mb={1}
            className="athena-message-enter">
            <Chip
              label={currentPhase !== 'idle' ? (PHASE_LABELS[currentPhase] ?? currentPhase) : ''}
              size="small"
              variant="outlined"
              sx={{ fontSize: '0.7rem', height: 20, mb: 0.5 }}
            />
            <Box
              sx={{
                bgcolor: 'assistant.main',
                borderRadius: 2,
                px: 1.5,
                py: 1,
                fontSize: 'inherit',
              }}>
              <MarkdownWithCode>{streamingContent}</MarkdownWithCode>
            </Box>
          </Box>
        )}

        <div ref={bottomRef} />
      </Box>
    </Box>
  );
});

interface DebateViewProps {
  topic: Topic;
  messages: Message[];
}

const PHASE_BANNER: Partial<Record<string, string>> = {
  answer: 'Round 1 — Initial Answers',
  review: 'Round 2 — Peer Reviews',
  final: 'Round 3 — Final Answers',
  consensus: 'Round 4 — Consensus',
};

const DebateView = ({ topic, messages }: DebateViewProps): JSX.Element => {
  const round = useDebateStore();
  const { debateModelA, debateModelB, initDebateModels, sendDebateRound, continueDebate, stopDebate } = round;

  // Round progress in the store is global, but a round belongs to one topic.
  // On any other topic this view shows an idle debate.
  const isRoundTopic = round.debateTopicId === topic.id;
  const debateSending = isRoundTopic && round.debateSending;
  const modelAActive = isRoundTopic && round.modelAActive;
  const modelBActive = isRoundTopic && round.modelBActive;
  const currentPhase = isRoundTopic ? round.currentPhase : 'idle';
  const streamingContentA = isRoundTopic ? round.streamingContentA : '';
  const streamingContentB = isRoundTopic ? round.streamingContentB : '';
  const streamingConsensus = isRoundTopic ? round.streamingConsensus : '';

  useEffect(() => {
    initDebateModels(topic.id);
  }, [topic.id, initDebateModels]);

  const userMessages = messages.filter((m) => m.type === 'user');
  const leftMessages = messages.filter((m) => m.type === 'assistant' && m.debateSide === 'left');
  const rightMessages = messages.filter((m) => m.type === 'assistant' && m.debateSide === 'right');

  // Detect whether the last round is incomplete (can be continued)
  const canContinue = useMemo((): boolean => {
    if (debateSending || userMessages.length === 0) return false;
    const lastUser = userMessages[userMessages.length - 1];
    const lastUserIdx = messages.findIndex((m) => m.id === lastUser.id);
    const roundMsgs = messages.slice(lastUserIdx + 1).filter((m) => m.type === 'assistant');
    const hasFilled = (phase: string, paired: boolean): boolean => {
      const p = roundMsgs.filter((m) => m.debatePhase === phase && m.content.trim() !== '');
      return paired ? p.some((m) => m.debateSide === 'left') && p.some((m) => m.debateSide === 'right') : p.length > 0;
    };
    return !(
      hasFilled('answer', true) &&
      hasFilled('review', true) &&
      hasFilled('final', true) &&
      hasFilled('consensus', false)
    );
  }, [debateSending, messages, userMessages]);

  // Build interleaved columns: for each user question, show its answers grouped
  // For simplicity we just render all left-side and right-side messages independently
  // plus user messages displayed as a header row between rounds.
  // We'll use a flat approach: show user messages inline in each column too.
  const leftWithUsers: Message[] = [];
  const rightWithUsers: Message[] = [];

  for (const userMsg of userMessages) {
    leftWithUsers.push(userMsg);
    rightWithUsers.push(userMsg);

    const leftForRound = leftMessages.filter((m) => {
      // messages associated to this round are those that appeared after this user message
      // and before the next user message
      const userIdx = messages.findIndex((x) => x.id === userMsg.id);
      const nextUserIdx = messages.findIndex((x) => x.type === 'user' && messages.indexOf(x) > userIdx);
      const msgIdx = messages.findIndex((x) => x.id === m.id);
      return msgIdx > userIdx && (nextUserIdx === -1 || msgIdx < nextUserIdx);
    });

    const rightForRound = rightMessages.filter((m) => {
      const userIdx = messages.findIndex((x) => x.id === userMsg.id);
      const nextUserIdx = messages.findIndex((x) => x.type === 'user' && messages.indexOf(x) > userIdx);
      const msgIdx = messages.findIndex((x) => x.id === m.id);
      return msgIdx > userIdx && (nextUserIdx === -1 || msgIdx < nextUserIdx);
    });

    leftWithUsers.push(...leftForRound);
    rightWithUsers.push(...rightForRound);
  }

  return (
    <Box
      display="flex"
      flexDirection="column"
      height="100%"
      overflow="hidden">
      {/* Info banner for empty debates */}
      {messages.length === 0 && !debateSending && (
        <Box sx={{ overflowY: 'auto', maxHeight: '45%', flexShrink: 0 }}>
          <ModeEmptyState
            mode="debate"
            title="Compare two perspectives"
            description="Choose two models below, then ask a question to compare their answers, reviews, and consensus."
            actionLabel="Write a debate question"
            onAction={(): void => document.getElementById('athena-debate-input')?.focus()}
          />
          <Alert
            severity="info"
            variant="outlined"
            sx={{ mx: 2, mt: 1, flexShrink: 0 }}>
            Debates run 4 rounds (answer, review, final, consensus) and cost roughly 8× a single question. This can take
            a while.
          </Alert>
        </Box>
      )}

      {/* Phase banner */}
      {currentPhase !== 'idle' && (
        <Box
          px={2}
          py={0.75}
          sx={{
            bgcolor: 'primary.main',
            color: 'primary.contrastText',
            textAlign: 'center',
            flexShrink: 0,
          }}>
          <Typography
            variant="caption"
            fontWeight="bold">
            {PHASE_BANNER[currentPhase] ?? currentPhase}
          </Typography>
        </Box>
      )}

      {/* Two columns */}
      <Box
        display="flex"
        flexGrow={1}
        minHeight={0}
        sx={{ flexDirection: { xs: 'column', md: 'row' } }}>
        <DebateColumn
          side="left"
          model={debateModelA}
          topicId={topic.id}
          messages={leftWithUsers}
          streamingContent={streamingContentA}
          debateSending={debateSending}
          active={debateSending && modelAActive}
          currentPhase={currentPhase}
        />
        <DebateColumn
          side="right"
          model={debateModelB}
          topicId={topic.id}
          messages={rightWithUsers}
          streamingContent={streamingContentB}
          debateSending={debateSending}
          active={debateSending && modelBActive}
          currentPhase={currentPhase}
        />
      </Box>

      {/* Consensus */}
      {(messages.some((m) => m.debatePhase === 'consensus') || currentPhase === 'consensus') && (
        <Box
          px={3}
          py={2}
          sx={{
            borderTop: (t) => `1px solid ${t.palette.divider}`,
            flexShrink: 0,
            maxHeight: '40%',
            overflow: 'auto',
            boxShadow:
              debateSending && currentPhase === 'consensus'
                ? (t): string => `inset 0 2px 0 ${alpha(t.palette.primary.main, 0.5)}`
                : 'none',
          }}>
          <Chip
            label="Consensus"
            size="small"
            color="primary"
            sx={{ mb: 1, fontSize: '0.75rem' }}
          />
          {debateSending && currentPhase === 'consensus' && (
            <ActivityIndicator activity={streamingConsensus ? 'writing' : 'thinking'} />
          )}
          {messages
            .filter((m) => m.debatePhase === 'consensus')
            .map((msg) => (
              <Box key={msg.id}>
                <MessageBubble message={msg} />
              </Box>
            ))}
          {currentPhase === 'consensus' && streamingConsensus && (
            <Box sx={{ bgcolor: 'assistant.main', borderRadius: 2, px: 1.5, py: 1 }}>
              <MarkdownWithCode>{streamingConsensus}</MarkdownWithCode>
            </Box>
          )}
        </Box>
      )}

      {/* Composer */}
      <DebateComposer
        sending={debateSending}
        canContinue={canContinue}
        onSend={(content): void => {
          void sendDebateRound(content, topic.id);
        }}
        onStop={stopDebate}
        onContinue={(): void => {
          void continueDebate(topic.id);
        }}
      />
    </Box>
  );
};

export default DebateView;
