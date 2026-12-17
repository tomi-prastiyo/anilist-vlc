import hiyoriAnimeStand from '../assets/hiyori-anime-stand.png';
import hiyoriLibrary from '../assets/hiyori-library.jpg';
import hiyoriLnStand from '../assets/hiyori-ln-stand.png';
import hiyoriSakura from '../assets/hiyori-shiina.jpg';
import hiyoriSunset from '../assets/hiyori-sunset.jpg';

export type HiyoriBackdropId = 'ln-stand' | 'sakura' | 'sunset' | 'anime-stand';

export interface HiyoriBackdropOption {
  id: HiyoriBackdropId;
  label: string;
  subtitle: string;
  src: string;
  variant: 'stand' | 'stand-anime' | 'scene' | 'scene-wide';
  thumbPosition: string;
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

const STORAGE_KEY = 'anilist-vlc.hiyori.backdrop';

export function loadHiyoriBackdrop(): HiyoriBackdropId {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (HIYORI_BACKDROPS.some((item) => item.id === raw)) {
      return raw as HiyoriBackdropId;
    }
  } catch {
    // Ignore storage read failures in restricted webviews.
  }
  return DEFAULT_HIYORI_BACKDROP;
}

export function saveHiyoriBackdrop(id: HiyoriBackdropId): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Ignore storage write failures in restricted webviews.
  }
}

export function getHiyoriBackdrop(id: HiyoriBackdropId): HiyoriBackdropOption {
  return (
    HIYORI_BACKDROPS.find((item) => item.id === id) ?? HIYORI_BACKDROPS[0]
  );
}
