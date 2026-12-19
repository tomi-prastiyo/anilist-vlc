import hiyoriAnimeStand from '../assets/hiyori-anime-stand.png';
import hiyoriLibrary from '../assets/hiyori-library.jpg';
import hiyoriLnStand from '../assets/hiyori-ln-stand.png';
import hiyoriSakura from '../assets/hiyori-shiina.jpg';
import hiyoriSunset from '../assets/hiyori-sunset.jpg';

export type HiyoriBackdropId = 'ln-stand' | 'sakura' | 'sunset' | 'anime-stand';

export type HiyoriBackdropSelection = HiyoriBackdropId | 'custom';

export type HiyoriThemeMode = 'light' | 'dark' | 'system';

export interface HiyoriBackdropOption {
  id: HiyoriBackdropId;
  label: string;
  subtitle: string;
  src: string;
  variant: 'stand' | 'stand-anime' | 'scene' | 'scene-wide';
  thumbPosition: string;
}

export interface HiyoriVisualPrefs {
  hiyoriThemeEnabled: boolean;
  themeMode: HiyoriThemeMode;
  backdropId: HiyoriBackdropSelection;
  backdropOpacity: number;
  sakuraPetalsEnabled: boolean;
  customBackdropDataUrl: string | null;
}

export const HIYORI_ASSETS = {
  sakura: hiyoriSakura,
  lnStand: hiyoriLnStand,
  animeStand: hiyoriAnimeStand,
  sunset: hiyoriSunset,
  library: hiyoriLibrary,
} as const;

export const HIYORI_BACKDROPS: readonly HiyoriBackdropOption[] = [
  {
    id: 'ln-stand',
    label: 'School Uniform',
    subtitle: 'Official LN Visual',
    src: hiyoriLnStand,
    variant: 'stand',
    thumbPosition: '52% 2%',
  },
  {
    id: 'sakura',
    label: 'Sakura Garden',
    subtitle: 'Reference Art',
    src: hiyoriSakura,
    variant: 'scene',
    thumbPosition: '34% 22%',
  },
  {
    id: 'sunset',
    label: 'Twilight Breeze',
    subtitle: 'LN Y2 Vol. 9.5',
    src: hiyoriSunset,
    variant: 'scene-wide',
    thumbPosition: '72% 24%',
  },
  {
    id: 'anime-stand',
    label: 'Anime Visual',
    subtitle: 'Official 2nd Year',
    src: hiyoriAnimeStand,
    variant: 'stand-anime',
    thumbPosition: '50% 10%',
  },
];

export const DEFAULT_HIYORI_BACKDROP: HiyoriBackdropId = 'ln-stand';

export const DEFAULT_HIYORI_VISUAL_PREFS: HiyoriVisualPrefs = {
  hiyoriThemeEnabled: true,
  themeMode: 'light',
  backdropId: DEFAULT_HIYORI_BACKDROP,
  backdropOpacity: 0.22,
  sakuraPetalsEnabled: false,
  customBackdropDataUrl: null,
};

const LEGACY_STORAGE_KEY = 'anilist-vlc.hiyori.backdrop';
const PREFS_STORAGE_KEY = 'anilist-vlc.hiyori.prefs';

function clampOpacity(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_HIYORI_VISUAL_PREFS.backdropOpacity;
  return Math.min(0.6, Math.max(0.1, Math.round(num * 100) / 100));
}

function isValidThemeMode(value: unknown): value is HiyoriThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

function isValidBackdropSelection(
  value: unknown,
): value is HiyoriBackdropSelection {
  return (
    value === 'custom' || HIYORI_BACKDROPS.some((item) => item.id === value)
  );
}

export function loadHiyoriVisualPrefs(): HiyoriVisualPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<HiyoriVisualPrefs>;
      const customDataUrl =
        typeof parsed.customBackdropDataUrl === 'string' &&
        parsed.customBackdropDataUrl.startsWith('data:image/')
          ? parsed.customBackdropDataUrl
          : null;
      const requestedId = isValidBackdropSelection(parsed.backdropId)
        ? parsed.backdropId
        : DEFAULT_HIYORI_BACKDROP;
      return {
        hiyoriThemeEnabled:
          typeof parsed.hiyoriThemeEnabled === 'boolean'
            ? parsed.hiyoriThemeEnabled
            : DEFAULT_HIYORI_VISUAL_PREFS.hiyoriThemeEnabled,
        themeMode: isValidThemeMode(parsed.themeMode)
          ? parsed.themeMode
          : DEFAULT_HIYORI_VISUAL_PREFS.themeMode,
        backdropId:
          requestedId === 'custom' && !customDataUrl
            ? DEFAULT_HIYORI_BACKDROP
            : requestedId,
        backdropOpacity: clampOpacity(parsed.backdropOpacity),
        sakuraPetalsEnabled:
          typeof parsed.sakuraPetalsEnabled === 'boolean'
            ? parsed.sakuraPetalsEnabled
            : DEFAULT_HIYORI_VISUAL_PREFS.sakuraPetalsEnabled,
        customBackdropDataUrl: customDataUrl,
      };
    }

    const legacyBackdrop = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (HIYORI_BACKDROPS.some((item) => item.id === legacyBackdrop)) {
      return {
        ...DEFAULT_HIYORI_VISUAL_PREFS,
        backdropId: legacyBackdrop as HiyoriBackdropId,
      };
    }
  } catch {
    // Ignore storage read failures in restricted webviews.
  }
  return { ...DEFAULT_HIYORI_VISUAL_PREFS };
}

export function saveHiyoriVisualPrefs(prefs: HiyoriVisualPrefs): void {
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    if (prefs.backdropId !== 'custom') {
      window.localStorage.setItem(LEGACY_STORAGE_KEY, prefs.backdropId);
    }
  } catch {
    // Ignore storage quota or restricted webview write failures.
  }
}

export function getHiyoriBackdrop(
  id: HiyoriBackdropSelection,
): HiyoriBackdropOption {
  return (
    HIYORI_BACKDROPS.find((item) => item.id === id) ?? HIYORI_BACKDROPS[0]
  );
}

export function resolveEffectiveTheme(
  mode: HiyoriThemeMode,
): 'light' | 'dark' {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  } catch {
    return 'light';
  }
}

export function getTimeOfDayHiyoriQuote(): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 11) {
    return 'Good morning — the library is peaceful for an episode.';
  }
  if (hour >= 11 && hour < 17) {
    return 'Quiet afternoon reading room, waiting for your next episode...';
  }
  if (hour >= 17 && hour < 21) {
    return 'Twilight has arrived — ready for a cozy evening watch?';
  }
  return 'Late-night quiet hours — take your time with the next chapter.';
}

export function compressBackdropImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please select a valid image file.'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Failed to decode selected image.'));
      img.onload = () => {
        const maxDim = 1600;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable for image compression.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.86));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
