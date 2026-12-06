import { RATE_LIMIT_DEFAULTS } from '../../shared/constants';
import { RateLimitInfo } from '../../shared/types';
import { logger } from '../logger';
import { sleep } from '../utils/async';

type RateLimitListener = (info: RateLimitInfo) => void;

/**
 * Singleton rate limit coordinator for AniList API requests.
 * Serializes requests, enforces burst protection, and tracks X-RateLimit headers.
 */
export class RateLimitManager {
  private limit: number = RATE_LIMIT_DEFAULTS.REQUESTS_PER_MINUTE;
  private remaining: number = RATE_LIMIT_DEFAULTS.REQUESTS_PER_MINUTE;
  private resetAt: number = Date.now() + RATE_LIMIT_DEFAULTS.WINDOW_MS;
  private lastRequestTime = 0;
  private readonly queue: Array<() => Promise<void>> = [];
  private isProcessing = false;
  private readonly listeners = new Set<RateLimitListener>();

  subscribe(listener: RateLimitListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getInfo(): RateLimitInfo {
    const now = Date.now();
    if (now >= this.resetAt) {
      this.resetAt = now + RATE_LIMIT_DEFAULTS.WINDOW_MS;
      this.remaining = this.limit;
    }

    return {
      remaining: this.remaining,
      limit: this.limit,
      resetAt: this.resetAt,
      isWarning:
        this.remaining < this.limit * RATE_LIMIT_DEFAULTS.WARNING_RATIO,
      isCritical:
        this.remaining < this.limit * RATE_LIMIT_DEFAULTS.CRITICAL_RATIO,
    };
  }

  updateFromHeaders(headers: Headers): void {
    const limitHeader = headers.get('X-RateLimit-Limit');
    const remainingHeader = headers.get('X-RateLimit-Remaining');
    const resetHeader = headers.get('X-RateLimit-Reset');

    if (limitHeader) {
      const parsed = parseInt(limitHeader, 10);
      if (Number.isFinite(parsed) && parsed > 0) this.limit = parsed;
    }

    if (remainingHeader) {
      const parsed = parseInt(remainingHeader, 10);
      if (Number.isFinite(parsed) && parsed >= 0) this.remaining = parsed;
    }

    if (resetHeader) {
      const resetTimestamp = parseInt(resetHeader, 10);
      if (Number.isFinite(resetTimestamp)) {
        this.resetAt = resetTimestamp * 1000;
      }
    }

    this.lastRequestTime = Date.now();
    this.notify();
  }

  async handleRateLimitError(headers: Headers): Promise<void> {
    const retryAfter = headers.get('Retry-After');
    const resetHeader = headers.get('X-RateLimit-Reset');

    let waitSeconds = 60;
    if (retryAfter) {
      const parsed = parseInt(retryAfter, 10);
      if (Number.isFinite(parsed) && parsed > 0) waitSeconds = parsed;
    } else if (resetHeader) {
      const resetTimestamp = parseInt(resetHeader, 10);
      if (Number.isFinite(resetTimestamp)) {
        waitSeconds = Math.max(
          1,
          resetTimestamp - Math.floor(Date.now() / 1000),
        );
      }
    }

    this.remaining = 0;
    this.resetAt = Date.now() + waitSeconds * 1000;
    this.notify();

    logger.warn(
      `[RateLimit] Limit exceeded. Waiting ${waitSeconds}s before retrying.`,
    );
    await sleep(waitSeconds * 1000);
  }

  async queueRequest<T>(requestFn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push(async () => {
        try {
          const result = await requestFn();
          resolve(result);
        } catch (error) {
          reject(error);
        }
      });
      void this.processQueue();
    });
  }

  private async waitForAvailableSlot(): Promise<void> {
    const now = Date.now();
    if (now >= this.resetAt) {
      this.resetAt = now + RATE_LIMIT_DEFAULTS.WINDOW_MS;
      this.remaining = this.limit;
    }

    if (this.remaining > 0) {
      const elapsed = now - this.lastRequestTime;
      if (elapsed < RATE_LIMIT_DEFAULTS.MIN_INTERVAL_MS) {
        await sleep(RATE_LIMIT_DEFAULTS.MIN_INTERVAL_MS - elapsed);
      }
      return;
    }

    const waitMs = Math.max(100, this.resetAt - now + 100);
    logger.warn(
      `[RateLimit] Quota exhausted. Waiting ${Math.ceil(waitMs / 1000)}s until reset.`,
    );
    await sleep(waitMs);
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    while (this.queue.length > 0) {
      const task = this.queue.shift();
      if (!task) continue;
      await this.waitForAvailableSlot();
      await task();
    }

    this.isProcessing = false;
  }

  private notify(): void {
    const info = this.getInfo();
    for (const listener of this.listeners) {
      listener(info);
    }
  }
}

export const rateLimitManager = new RateLimitManager();
