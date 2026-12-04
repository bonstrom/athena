import React, { useEffect, useState } from 'react';
import { Box, useMediaQuery, useTheme } from '@mui/material';
import { useParams } from 'react-router-dom';
import { useAuthStore } from '../store/AuthStore';
import { useChatStore } from '../store/ChatStore';
import { useTopicStore } from '../store/TopicStore';
import { Attachment } from '../database/AthenaDb';
import MessageList from '../components/MessageList';
import Composer from '../components/Composer';
import ForkTabs from '../components/ForkTabs';
import DebateView from '../components/DebateView';
import CuratorView from '../components/CuratorView';
import ChecklistView from '../components/ChecklistView';

const ChatView: React.FC = () => {
  const { topicId } = useParams<{ topicId: string }>();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));

  const chatWidth = useAuthStore((s) => s.chatWidth);
  const defaultMaxContextMessages = useAuthStore((s) => s.defaultMaxContextMessages);
  const messagesByTopic = useChatStore((s) => s.messagesByTopic);
  const sending = useChatStore((s) => s.sending);
  const sendMessageStream = useChatStore((s) => s.sendMessageStream);
  const fetchMessages = useChatStore((s) => s.fetchMessages);
  const pendingSuggestions = useChatStore((s) => s.pendingSuggestions);
  const clearSuggestions = useChatStore((s) => s.clearSuggestions);
  const isSuggestionsLoading = useChatStore((s) => s.isSuggestionsLoading);
  const stopSending = useChatStore((s) => s.stopSending);
  const [displayTopicId, setDisplayTopicId] = useState<string | undefined>(topicId);
  const [isVisible, setIsVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forksCollapsed, setForksCollapsed] = useState(false);

  const topic = useTopicStore((state) => state.topics.find((t) => t.id === displayTopicId));
  const topicsLoaded = useTopicStore((state) => state.topicsLoaded);
  const maxContextMessages = topic?.maxContextMessages ?? defaultMaxContextMessages;

  const messages = displayTopicId ? (messagesByTopic[displayTopicId] ?? []) : [];

  useEffect(() => {
    let cancelled = false;
    setError(null);
    clearSuggestions();

    const fetchPromise = topicId ? fetchMessages(topicId) : Promise.resolve();

    void fetchPromise
      .then(() => {
        if (cancelled) return;
        const topicStoreState = useTopicStore.getState();
        const exists = topicId ? topicStoreState.topics.some((t) => t.id === topicId) : true;

        if (!exists && topicStoreState.topics.length > 0) {
          setError('Topic not found');
        } else {
          setDisplayTopicId(topicId);
          setIsVisible(true);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error('Failed to load messages', err);
        setError('Failed to load messages. Please try again or reload the page.');
      });

    return (): void => {
      cancelled = true;
      const chatState = useChatStore.getState();
      if (chatState.sending) {
        void chatState.stopSending();
      }
    };
  }, [fetchMessages, topicId, clearSuggestions, stopSending]);

  useEffect(() => {
    if (topicsLoaded && displayTopicId && !topic) {
      setError('Topic not found');
      setIsVisible(false);
    }
  }, [displayTopicId, topic, topicsLoaded]);

  return (
    <Box
      display="flex"
      flexDirection="column"
      height="100%"
      width="100%"
      sx={{ overflow: 'hidden' }}>
      <Box
        sx={{
          flexGrow: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          width: '100%',
          alignItems: 'center',
          overflow: 'hidden',
        }}>
        <Box
          sx={{
            width: '100%',
            maxWidth: { xs: '100%', md: chatWidth === 'full' ? '100%' : chatWidth },
            flexGrow: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            px: { xs: 1, md: 0 },
          }}>
          {error ? (
            <Box
              display="flex"
              alignItems="center"
              justifyContent="center"
              height="100%"
              color="text.secondary">
              {error}
            </Box>
          ) : (
            // No fade on topic switch: it delayed already-rendered messages by ~150-200 ms on every click.
            // Keyed so each topic still mounts fresh; hidden until the first fetch resolves.
            <Box
              key={displayTopicId}
              sx={{
                display: 'flex',
                flexDirection: 'column',
                flexGrow: 1,
                minHeight: 0,
                visibility: isVisible ? 'visible' : 'hidden',
              }}>
              {topic?.mode === 'debate' ? (
                <DebateView
                  topic={topic}
                  messages={messages}
                />
              ) : topic?.mode === 'curator' ? (
                <CuratorView
                  topic={topic}
                  messages={messages}
                />
              ) : topic?.mode === 'checklist' ? (
                <ChecklistView topic={topic} />
              ) : (
                <MessageList
                  messages={messages}
                  maxContextMessages={maxContextMessages}
                  suggestions={!sending ? (pendingSuggestions ?? []) : []}
                  isSuggestionsLoading={isSuggestionsLoading && !sending && !pendingSuggestions}
                  onSuggestionSelect={(suggestion): void => {
                    clearSuggestions();
                    if (!topicId) return;
                    void sendMessageStream(suggestion, topicId);
                  }}
                />
              )}
            </Box>
          )}
        </Box>
      </Box>

      {(!topic || (topic.mode !== 'debate' && topic.mode !== 'curator' && topic.mode !== 'checklist')) && (
        <>
          {displayTopicId && (
            <ForkTabs
              topicId={displayTopicId}
              collapsed={forksCollapsed}
            />
          )}
          <Composer
            sending={sending}
            onSend={(content: string, attachments?: Attachment[]): void => {
              if (!topicId) return;
              void sendMessageStream(content, topicId, undefined, attachments);
            }}
            isMobile={isMobile}
            forksCollapsed={forksCollapsed}
            onToggleForks={(): void => setForksCollapsed((prev) => !prev)}
          />
        </>
      )}
    </Box>
  );
};

export default ChatView;
