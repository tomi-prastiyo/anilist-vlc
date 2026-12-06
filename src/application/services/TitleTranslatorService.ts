import { DEFAULTS, TRANSLATE_ENDPOINT } from '../../shared/constants';

/**
 * Translates localized anime titles to English with session-level caching.
 */
export class TitleTranslatorService {
  private readonly cache = new Map<string, string>();

  async toEnglish(title: string): Promise<string> {
    const normalizedKey = title.trim().toLowerCase();
    if (!normalizedKey) return title;

    const cached = this.cache.get(normalizedKey);
    if (cached !== undefined) return cached;

    try {
      const params = new URLSearchParams({
        client: 'gtx',
        sl: 'auto',
        tl: 'en',
        dt: 't',
        q: title,
      });

      const response = await fetch(`${TRANSLATE_ENDPOINT}?${params.toString()}`, {
        signal: AbortSignal.timeout(DEFAULTS.TRANSLATE_TIMEOUT_MS),
      });

      if (!response.ok) return title;

      const json = (await response.json()) as unknown[][][];
      const translated = json?.[0]?.[0]?.[0];
      if (typeof translated === 'string' && translated.trim()) {
        const result = translated.trim();
        this.cache.set(normalizedKey, result);
        return result;
      }
    } catch {
      // Non-fatal fallback: return original title when offline or timed out
    }

    return title;
  }
}
