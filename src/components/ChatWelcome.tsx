import { Box, Typography, Alert, Button, ButtonBase } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/AuthStore';
import { useProviderStore } from '../store/ProviderStore';
import { useTopicStore } from '../store/TopicStore';
import { usePixelStore } from '../store/PixelStore';
import { withoutSpriteChats } from '../utils/spriteChats';
import ModeBadge from './ModeBadge';

const RECENT_TOPIC_COUNT = 4;

interface ChatWelcomeProps {
  /** Show shortcuts to the most recently updated topics (home page only). */
  showRecentTopics?: boolean;
}

/** Shared welcome content for the home page and empty conversations. */
const ChatWelcome: React.FC<ChatWelcomeProps> = ({ showRecentTopics = false }) => {
  const navigate = useNavigate();
  const userName = useAuthStore((s) => s.userName);
  const hasApiKey = useProviderStore((s) => s.hasAnyApiKey());
  const topics = useTopicStore((s) => s.topics);
  const pixelDocuments = usePixelStore((s) => s.documents);
  const recentTopics = showRecentTopics
    ? withoutSpriteChats(topics, pixelDocuments)
        .filter((t) => !t.isDeleted)
        .slice(0, RECENT_TOPIC_COUNT)
    : [];

  return (
    <Box
      sx={{
        flexGrow: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        p: 3,
        textAlign: 'center',
        overflow: 'hidden',
      }}>
      <Box sx={{ mb: 2 }}>
        <Box
          component="img"
          src={`${process.env.PUBLIC_URL ?? ''}/icons/android-chrome-192x192.png`}
          alt="Athena Logo"
          sx={{ width: 88, height: 88, display: 'block' }}
        />
      </Box>
      <Typography
        variant="h5"
        fontWeight="bold"
        gutterBottom>
        {userName ? `Hi, ${userName}` : 'Welcome to Athena'}
      </Typography>
      <Typography
        variant="body1"
        color="text.secondary"
        gutterBottom>
        What would you like to talk about?
      </Typography>
      {!hasApiKey && (
        <Alert
          severity="info"
          icon={false}
          sx={{ mt: 2, maxWidth: 480, textAlign: 'left' }}
          action={
            <Button
              color="inherit"
              size="small"
              onClick={(): void => void navigate('/settings')}>
              Open Settings
            </Button>
          }>
          Add a provider and API key to start chatting. You can return to this draft afterwards.
        </Alert>
      )}
      {recentTopics.length > 0 && (
        <Box
          component="nav"
          aria-label="Recent topics"
          sx={{ mt: 4, width: '100%', maxWidth: 560 }}>
          <Typography
            variant="overline"
            color="text.secondary"
            sx={{ display: 'block', mb: 1, letterSpacing: '0.08em' }}>
            Pick up where you left off
          </Typography>
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
              gap: 1,
            }}>
            {recentTopics.map((topic) => (
              <ButtonBase
                key={topic.id}
                onClick={(): void => void navigate(`/chat/${topic.id}`)}
                focusRipple
                sx={{
                  justifyContent: 'flex-start',
                  gap: 1,
                  px: 1.5,
                  py: 1.25,
                  borderRadius: 2,
                  border: 1,
                  borderColor: 'divider',
                  bgcolor: 'background.paper',
                  textAlign: 'left',
                  minWidth: 0,
                  transition: 'border-color 0.15s ease, background-color 0.15s ease',
                  '&:hover': {
                    borderColor: (theme) => alpha(theme.palette.primary.main, 0.5),
                    bgcolor: (theme) => alpha(theme.palette.primary.main, 0.06),
                  },
                }}>
                {topic.mode && topic.mode !== 'topic' && (
                  <ModeBadge
                    mode={topic.mode}
                    compact
                  />
                )}
                <Typography
                  variant="body2"
                  noWrap
                  sx={{ minWidth: 0 }}>
                  {topic.name || 'New Topic'}
                </Typography>
              </ButtonBase>
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
};

export default ChatWelcome;
