import React, { useEffect } from 'react';
import { Box, CssBaseline, Drawer, useMediaQuery, useTheme, IconButton, Typography, alpha } from '@mui/material';
import MenuIcon from '@mui/icons-material/Menu';
import { Outlet, useLocation, useParams } from 'react-router-dom';
import { useUiStore } from '../store/UiStore';
import { useChatStore } from '../store/ChatStore';
import { useTopicStore } from '../store/TopicStore';
import { useProviderStore } from '../store/ProviderStore';
import { Sidebar } from './Sidebar';
import ModelSelector from './ModelSelector';
import ModeBadge from './ModeBadge';

const drawerWidth = 300;

const ChatLayout: React.FC = () => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));

  const { drawerOpen, openDrawer, closeDrawer, setMobile } = useUiStore();
  const { topicId } = useParams();
  const { pathname } = useLocation();
  const selectedModel = useChatStore((state) => state.selectedModel);
  const setSelectedModel = useChatStore((state) => state.setSelectedModel);
  const topicStore = useTopicStore();
  const topic = topicStore.topics.find((t) => t.id === topicId);
  const isHome = pathname === '/';
  const isMermaid = pathname === '/mermaid';
  // Pages that call a model get a header with the title and model picker; other pages only need it to reopen the drawer.
  // The Mermaid viewer only asks a model when an API key is configured.
  const hasAnyApiKey = useProviderStore((state) => state.hasAnyApiKey());
  const hasModelPicker = Boolean(topic) || isHome || (isMermaid && hasAnyApiKey);
  const showHeader = hasModelPicker || isMermaid || !drawerOpen;
  const headerTitle = topic ? topic.name || 'New Topic' : isHome ? 'New chat' : isMermaid ? 'Mermaid Viewer' : '';

  useEffect(() => {
    setMobile(isMobile);
  }, [isMobile, setMobile]);

  return (
    <Box sx={{ display: 'flex', height: '100dvh', overflow: 'hidden' }}>
      <CssBaseline />

      {/* Drawer */}

      <Drawer
        variant={isMobile ? 'temporary' : 'persistent'}
        open={drawerOpen}
        onClose={closeDrawer}
        sx={{
          [`& .MuiDrawer-paper`]: {
            width: drawerWidth,
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            borderTopLeftRadius: 0,
            borderBottomLeftRadius: 0,
          },
        }}>
        <Sidebar />
      </Drawer>

      {/* Main content */}

      <Box
        component="main"
        sx={{
          flexGrow: 1,
          bgcolor: 'background.default',
          ml: isMobile ? 0 : drawerOpen ? `${drawerWidth}px` : 0,
          transition: theme.transitions.create('margin', {
            easing: drawerOpen ? theme.transitions.easing.easeOut : theme.transitions.easing.sharp,
            duration: drawerOpen ? theme.transitions.duration.enteringScreen : theme.transitions.duration.leavingScreen,
          }),
          display: 'flex',
          flexDirection: 'column',
          maxWidth: { xs: '100%', sm: '100%', md: '100%' },
          overflow: 'hidden',
        }}>
        <Box
          sx={{
            flexGrow: 1,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}>
          {showHeader && (
            <Box
              component="header"
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                px: { xs: 1, sm: 2 },
                minHeight: 52,
                bgcolor: (theme) => alpha(theme.palette.background.default, 0.85),
                backdropFilter: 'blur(12px)',
                borderBottom: (theme) => `1px solid ${theme.palette.divider}`,
                flexShrink: 0,
                position: 'relative',
                zIndex: 10,
              }}>
              {!drawerOpen && (
                <IconButton
                  onClick={(): void => openDrawer()}
                  aria-label="Open menu"
                  edge="start">
                  <MenuIcon />
                </IconButton>
              )}
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flex: 1, minWidth: 0 }}>
                {topic && topic.mode && topic.mode !== 'topic' && <ModeBadge mode={topic.mode} />}
                <Typography
                  component="h1"
                  variant="subtitle1"
                  fontWeight={600}
                  noWrap
                  title={headerTitle}
                  sx={{ minWidth: 0, fontSize: { xs: '0.95rem', sm: '1.05rem' } }}>
                  {headerTitle}
                </Typography>
              </Box>
              {hasModelPicker && (
                <Box sx={{ flexShrink: 0, minWidth: 0, display: 'flex', alignItems: 'center' }}>
                  <ModelSelector
                    variant="compact"
                    selectedModel={selectedModel}
                    onChange={setSelectedModel}
                  />
                </Box>
              )}
            </Box>
          )}

          <Outlet />
        </Box>
      </Box>
    </Box>
  );
};

export default ChatLayout;
