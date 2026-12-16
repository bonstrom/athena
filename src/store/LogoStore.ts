import { create } from 'zustand';

const STORAGE_KEY = 'athena_logo';

/** Logos the sidebar icon cycles through, in order. The first one is the default. */
export const LOGOS = [
  { id: 'classic', file: 'android-chrome-192x192.png' },
  { id: 'stare', file: 'logos/stare.svg' },
  { id: 'peek', file: 'logos/peek.svg' },
  { id: 'classic-red', file: 'logos/original-red.png' },
  { id: 'cute', file: 'logos/cute.svg' },
  { id: 'happy', file: 'logos/happy.svg' },
] as const;

export type LogoId = (typeof LOGOS)[number]['id'];

const DEFAULT_LOGO_ID: LogoId = LOGOS[0].id;

function isLogoId(value: string | null): value is LogoId {
  return LOGOS.some((logo) => logo.id === value);
}

function readStoredLogoId(): LogoId {
  const stored = localStorage.getItem(STORAGE_KEY);
  return isLogoId(stored) ? stored : DEFAULT_LOGO_ID;
}

export function logoSrc(id: LogoId): string {
  const logo = LOGOS.find((entry) => entry.id === id) ?? LOGOS[0];
  return `${process.env.PUBLIC_URL ?? ''}/icons/${logo.file}`;
}

interface LogoState {
  logoId: LogoId;
  cycleLogo: () => void;
}

export const useLogoStore = create<LogoState>((set, get) => ({
  logoId: readStoredLogoId(),

  cycleLogo: (): void => {
    const index = LOGOS.findIndex((logo) => logo.id === get().logoId);
    const next = LOGOS[(index + 1) % LOGOS.length].id;
    localStorage.setItem(STORAGE_KEY, next);
    set({ logoId: next });
  },
}));
