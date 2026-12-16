import { JSX, useState } from 'react';
import { Box, ButtonBase } from '@mui/material';
import { logoSrc, useLogoStore } from '../store/LogoStore';

interface LogoButtonProps {
  /** Width and height of the logo in pixels. */
  size: number;
  alt: string;
}

/** The Athena logo. Clicking it switches to the next logo and saves the choice. */
export const LogoButton = ({ size, alt }: LogoButtonProps): JSX.Element => {
  const logoId = useLogoStore((state) => state.logoId);
  const cycleLogo = useLogoStore((state) => state.cycleLogo);
  // Counts clicks so the swap animation plays on a change but not on first render.
  const [swapCount, setSwapCount] = useState(0);

  return (
    <ButtonBase
      aria-label="Change logo"
      onClick={(): void => {
        cycleLogo();
        setSwapCount((count) => count + 1);
      }}
      disableRipple
      sx={{ borderRadius: 1 }}>
      <Box
        // Remounting on each swap restarts the animation.
        key={swapCount}
        component="img"
        src={logoSrc(logoId)}
        alt={alt}
        sx={{
          width: size,
          height: size,
          display: 'block',
          ...(swapCount > 0 && {
            animation: 'logoSwap 360ms cubic-bezier(0.34, 1.56, 0.64, 1)',
            '@keyframes logoSwap': {
              from: { opacity: 0, transform: 'scale(0.5) rotate(-120deg)' },
              to: { opacity: 1, transform: 'scale(1) rotate(0deg)' },
            },
            '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
          }),
        }}
      />
    </ButtonBase>
  );
};
