import { Box, IconButton, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { useUiStore } from '../store/UiStore';
import { LogoButton } from './LogoButton';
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
        <LogoButton
          size={26}
          alt="Athena Icon"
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
