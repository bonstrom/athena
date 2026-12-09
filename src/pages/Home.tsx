import { Box, useMediaQuery, useTheme } from '@mui/material';
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { NewTopicSettings, useTopicStore } from '../store/TopicStore';
import { useChatStore } from '../store/ChatStore';
import ChatWelcome from '../components/ChatWelcome';
import Composer from '../components/Composer';
import { Attachment } from '../database/AthenaDb';

const Home: React.FC = () => {
  const navigate = useNavigate();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const createTopic = useTopicStore((s) => s.createTopic);
  const sending = useChatStore((s) => s.sending);
  const sendMessageStream = useChatStore((s) => s.sendMessageStream);
  const clearCurrentTopic = useChatStore((s) => s.clearCurrentTopic);

  // No chat is open here. Without this the composer would keep acting on the chat
  // that was open before (prompt selection, context limit, Inspect, Scratchpad).
  useEffect(() => {
    clearCurrentTopic();
  }, [clearCurrentTopic]);

  const handleSend = async (
    content: string,
    attachments?: Attachment[],
    newTopicSettings?: NewTopicSettings,
  ): Promise<void> => {
    const topic = newTopicSettings ? await createTopic('topic', newTopicSettings) : await createTopic();
    if (!topic?.id) return;
    // Navigate immediately so the user lands in the new conversation while the
    // first message streams; the draft is captured in the closure.
    void navigate(`/chat/${topic.id}`);
    void sendMessageStream(content, topic.id, undefined, attachments);
  };

  return (
    <Box
      display="flex"
      flexDirection="column"
      height="100%"
      width="100%"
      overflow="hidden">
      <ChatWelcome showRecentTopics />

      <Composer
        sending={sending}
        onSend={(content, attachments, newTopicSettings): void => {
          void handleSend(content, attachments, newTopicSettings);
        }}
        isMobile={isMobile}
      />
    </Box>
  );
};

export default Home;
