import React, { Suspense, useEffect } from 'react';
import { HashRouter, Routes, Route } from 'react-router-dom';
import { Box, CircularProgress } from '@mui/material';
import ChatLayout from './components/ChatLayout';
import { GlobalErrorSnackbar } from './components/GlobalErrorSnackbar';
import { useAutoBackup } from './hooks/useAutoBackup';
import { useAuthStore } from './store/AuthStore';
import { useChatStore } from './store/ChatStore';
import { usePixelStore } from './store/PixelStore';
import { ErrorBoundary } from './components/ErrorBoundary';
import { idleDeferredRollup, rebuildAnalyticsOwnership } from './services/analyticsRollupService';

useChatStore.getState().initDefaults();

const Home = React.lazy(() => import('./pages/Home'));
const Settings = React.lazy(() => import('./pages/Settings'));
const ChatView = React.lazy(() => import('./pages/ChatView'));
const PixelArt = React.lazy(() => import('./pages/PixelArt'));
const MermaidViewer = React.lazy(() => import('./pages/MermaidViewer'));

const RouteFallback: React.FC = () => (
  <Box
    display="flex"
    alignItems="center"
    justifyContent="center"
    minHeight="100vh">
    <CircularProgress />
  </Box>
);

const App: React.FC = () => {
  const { backupInterval } = useAuthStore();
  useAutoBackup(backupInterval); // Run auto-backup based on user preference

  useEffect(() => {
    // Repair analytics ownership once (if needed), then start the normal
    // deferred rollup loop.
    void rebuildAnalyticsOwnership().then(() => idleDeferredRollup());
  }, []);

  useEffect((): void => {
    // Load sprites once so the pixel tools can be offered without a DB read per turn.
    if (!usePixelStore.getState().isLoaded) void usePixelStore.getState().loadDocuments();
  }, []);

  return (
    <ErrorBoundary>
      <HashRouter>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route
              path="/"
              element={<ChatLayout />}>
              <Route
                index
                element={<Home />}
              />

              <Route
                path="settings"
                element={<Settings />}
              />

              <Route
                path="chat/:topicId"
                element={<ChatView />}
              />

              <Route
                path="pixel"
                element={<PixelArt />}
              />

              <Route
                path="mermaid"
                element={<MermaidViewer />}
              />
            </Route>
          </Routes>
        </Suspense>

        <GlobalErrorSnackbar />
      </HashRouter>
    </ErrorBoundary>
  );
};

export default App;
