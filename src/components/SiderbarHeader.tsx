import { Box, IconButton, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { useUiStore } from '../store/UiStore';
import { JSX } from 'react';

export const SidebarHeader = (): JSX.Element => {
  const { isMobile, closeDrawer } = useUiStore();

  return (
    <Box
      display="flex"
      alignItems="center"
      justifyContent="space-between"
      px={2}
      pt={1.5}
      pb={1}
      minHeight={52}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          userSelect: 'none',
        }}>
        <Box
          component="img"
          src={`${process.env.PUBLIC_URL ?? ''}/icons/android-chrome-192x192.png`}
          alt="Athena Icon"
          sx={{
            width: 26,
            height: 26,
          }}
        />

        <Typography
          variant="h6"
          noWrap
          sx={{ fontSize: 20, fontWeight: 600 }}>
          Athena
        </Typography>
      </Box>

      {isMobile && (
        <IconButton
          aria-label="Close sidebar"
          onClick={closeDrawer}>
          <CloseIcon />
        </IconButton>
      )}
    </Box>
  );
};
