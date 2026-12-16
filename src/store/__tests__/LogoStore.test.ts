import type { LogoId } from '../LogoStore';

interface LogoStoreState {
  logoId: LogoId;
  cycleLogo: () => void;
}

interface LogoModule {
  useLogoStore: { getState: () => LogoStoreState };
  LOGOS: readonly { id: LogoId; file: string }[];
  logoSrc: (id: LogoId) => string;
}

function loadLogoModule(): LogoModule {
  let loaded!: LogoModule;

  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    loaded = require('../LogoStore') as LogoModule;
  });

  return loaded;
}

describe('LogoStore', () => {
  beforeEach(() => {
    jest.resetModules();
    localStorage.removeItem('athena_logo');
  });

  it('starts on the classic logo when nothing is saved', () => {
    const { useLogoStore, logoSrc } = loadLogoModule();

    expect(useLogoStore.getState().logoId).toBe('classic');
    expect(logoSrc('classic')).toBe('/icons/android-chrome-192x192.png');
  });

  it('cycles through every logo, saves each choice and wraps around', () => {
    const { useLogoStore, LOGOS } = loadLogoModule();
    const seen: LogoId[] = [];

    for (let i = 0; i < LOGOS.length; i++) {
      useLogoStore.getState().cycleLogo();
      seen.push(useLogoStore.getState().logoId);
      expect(localStorage.getItem('athena_logo')).toBe(useLogoStore.getState().logoId);
    }

    expect(seen).toEqual([...LOGOS.slice(1).map((logo) => logo.id), 'classic']);
  });

  it('restores the saved logo on load', () => {
    localStorage.setItem('athena_logo', 'peek');

    const { useLogoStore, logoSrc } = loadLogoModule();

    expect(useLogoStore.getState().logoId).toBe('peek');
    expect(logoSrc(useLogoStore.getState().logoId)).toBe('/icons/logos/peek.svg');
  });

  it('falls back to the classic logo when the saved value is unknown', () => {
    localStorage.setItem('athena_logo', 'not-a-logo');

    expect(loadLogoModule().useLogoStore.getState().logoId).toBe('classic');
  });
});
