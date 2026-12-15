import {
  Box,
  Button,
  ButtonGroup,
  Divider,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
  IconButton,
  Menu,
  MenuItem,
  Tooltip,
} from '@mui/material';
import { useNavigate } from 'react-router-dom';
import { useUiStore } from '../store/UiStore';
import { useTopicStore } from '../store/TopicStore';
import { useLogout } from '../store/AuthStore';
import { TopicList } from './TopicList';
import { SidebarHeader } from './SiderbarHeader';
import { GlobalSearch } from './GlobalSearch';
import { JSX, useState } from 'react';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import AddIcon from '@mui/icons-material/Add';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import GridOnIcon from '@mui/icons-material/GridOn';
import SettingsIcon from '@mui/icons-material/Settings';
import LogoutIcon from '@mui/icons-material/Logout';
import ModeBadge from './ModeBadge';

export const Sidebar = (): JSX.Element => {
  const navigate = useNavigate();
  const logout = useLogout();
  const { isMobile, closeDrawer } = useUiStore();
  const { createTopic } = useTopicStore();
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);
  const [newTopicMenuAnchor, setNewTopicMenuAnchor] = useState<null | HTMLElement>(null);

  const handleCreate = async (): Promise<void> => {
    const topic = await createTopic();
    if (topic) {
      void navigate(`/chat/${topic.id}`);
      if (isMobile) closeDrawer();
    }
  };

  const handleCreateDebate = async (): Promise<void> => {
    setNewTopicMenuAnchor(null);
    const topic = await createTopic('debate');
    if (topic) {
      void navigate(`/chat/${topic.id}`);
      if (isMobile) closeDrawer();
    }
  };

  const handleCreateCurator = async (): Promise<void> => {
    setNewTopicMenuAnchor(null);
    const topic = await createTopic('curator');
    if (topic) {
      void navigate(`/chat/${topic.id}`);
      if (isMobile) closeDrawer();
    }
  };

  const handleCreateChecklist = async (): Promise<void> => {
    setNewTopicMenuAnchor(null);
    const topic = await createTopic('checklist');
    if (topic) {
      void navigate(`/chat/${topic.id}`);
      if (isMobile) closeDrawer();
    }
  };

  return (
    <Box
      display="flex"
      flexDirection="column"
      height="100%">
      <SidebarHeader />

      <GlobalSearch />

      <Box
        px={2}
        pt={0}>
        <ButtonGroup
          variant="contained"
          fullWidth>
          <Button
            startIcon={<AddIcon />}
            onClick={(): void => {
              void handleCreate();
            }}
            sx={{ flexGrow: 1 }}>
            New Topic
          </Button>
          <Button
            size="small"
            aria-label="More topic options"
            aria-controls={newTopicMenuAnchor ? 'new-topic-menu' : undefined}
            aria-haspopup="true"
            aria-expanded={newTopicMenuAnchor ? 'true' : undefined}
            onClick={(e): void => setNewTopicMenuAnchor(e.currentTarget)}
            sx={{ px: 0, minWidth: 'unset', width: 28, flexShrink: 0 }}>
            <ArrowDropDownIcon />
          </Button>
        </ButtonGroup>
        <Menu
          id="new-topic-menu"
          anchorEl={newTopicMenuAnchor}
          open={Boolean(newTopicMenuAnchor)}
          onClose={(): void => setNewTopicMenuAnchor(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
          transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
          <MenuItem
            dense
            onClick={(): void => {
              setNewTopicMenuAnchor(null);
              void handleCreate();
            }}
            sx={{ fontSize: '0.8rem', minHeight: 'unset', py: 0.5 }}>
            <Box
              component="span"
              sx={{ mr: 1 }}>
              <ModeBadge compact />
            </Box>{' '}
            New Topic
          </MenuItem>
          <MenuItem
            dense
            onClick={(): void => {
              void handleCreateDebate();
            }}
            sx={{ fontSize: '0.8rem', minHeight: 'unset', py: 0.5 }}>
            <Box
              component="span"
              sx={{ mr: 1 }}>
              <ModeBadge
                mode="debate"
                compact
              />
            </Box>{' '}
            New Debate
          </MenuItem>
          <MenuItem
            dense
            onClick={(): void => {
              void handleCreateCurator();
            }}
            sx={{ fontSize: '0.8rem', minHeight: 'unset', py: 0.5 }}>
            <Box
              component="span"
              sx={{ mr: 1 }}>
              <ModeBadge
                mode="curator"
                compact
              />
            </Box>{' '}
            New Course
          </MenuItem>
          <MenuItem
            dense
            onClick={(): void => {
              void handleCreateChecklist();
            }}
            sx={{ fontSize: '0.8rem', minHeight: 'unset', py: 0.5 }}>
            <Box
              component="span"
              sx={{ mr: 1 }}>
              <ModeBadge
                mode="checklist"
                compact
              />
            </Box>{' '}
            New Checklist
          </MenuItem>
        </Menu>
      </Box>

      <Box
        id="sidebar-scroll-container"
        flexGrow={1}
        overflow="auto"
        px={1}
        mt={1}>
        <TopicList />
      </Box>

      <Divider />

      <Box
        component="nav"
        aria-label="App"
        display="flex"
        justifyContent="space-around"
        alignItems="center"
        px={1}
        py={0.5}>
        <Tooltip title="Pixel Art">
          <IconButton
            aria-label="Pixel Art"
            onClick={(): void => {
              if (isMobile) closeDrawer();
              void navigate(`/pixel`);
            }}
            sx={{ color: 'text.secondary' }}>
            <GridOnIcon />
          </IconButton>
        </Tooltip>

        <Tooltip title="Mermaid Viewer">
          <IconButton
            aria-label="Mermaid Viewer"
            onClick={(): void => {
              if (isMobile) closeDrawer();
              void navigate(`/mermaid`);
            }}
            sx={{ color: 'text.secondary' }}>
            <AccountTreeIcon />
          </IconButton>
        </Tooltip>

        <Tooltip title="Settings">
          <IconButton
            aria-label="Settings"
            onClick={(): void => {
              if (isMobile) closeDrawer();
              void navigate(`/settings`);
            }}
            sx={{ color: 'text.secondary' }}>
            <SettingsIcon />
          </IconButton>
        </Tooltip>

        <Tooltip title="Logout">
          <IconButton
            aria-label="Logout"
            onClick={(): void => {
              setConfirmLogoutOpen(true);
            }}
            sx={{ color: 'text.secondary' }}>
            <LogoutIcon />
          </IconButton>
        </Tooltip>
      </Box>

      <Dialog
        open={confirmLogoutOpen}
        onClose={(): void => setConfirmLogoutOpen(false)}>
        <DialogTitle>Confirm Logout</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Are you sure you want to log out? You will need to enter your API key again to return.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={(): void => setConfirmLogoutOpen(false)}>Cancel</Button>
          <Button
            onClick={(): void => {
              setConfirmLogoutOpen(false);
              logout();
            }}
            color="error">
            Logout
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};
