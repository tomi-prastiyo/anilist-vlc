import http from 'http';
import { IMediaPlayerAdapter } from '../../domain';
import { DEFAULTS } from '../../shared/constants';
import {
  ConnectionStatus,
  PlaybackSource,
  PlaybackState,
  PlaybackStatus,
} from '../../shared/types';
import { logger } from '../logger';

export interface WebSyncPayload {
  source?: PlaybackSource;
  title: string;
  episode?: string;
  length: number;
  time: number;
  state: PlaybackState;
}

const SAFE_SOURCE_REGEX = /^[a-z0-9_-]{1,32}$/i;

/**
 * Local HTTP receiver for Chrome Extension playback telemetry with graceful shutdown.
 */
export class WebMediaPlayerAdapter implements IMediaPlayerAdapter {
  private server: http.Server | null = null;
  private isListening = false;
  private currentSource: PlaybackSource = 'web';
  private currentTitle = '';
  private currentEpisode = '';
  private currentLength = 0;
  private currentTime = 0;
  private currentState: PlaybackState = 'stopped';
  private lastPingAt = 0;

  constructor(
    private readonly port: number = DEFAULTS.WEB_SYNC_PORT,
    private readonly onSyncCallback?: () => void,
  ) {}

  async start(): Promise<void> {
    if (this.server) {
      await this.stop();
    }

    return new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        this.handleRequest(req, res);
      });

      server.on('error', (err) => {
        this.isListening = false;
        logger.error(
          `[WebSyncServer] Failed on port ${this.port}: ${err.message}`,
        );
        resolve();
      });

      server.listen(this.port, DEFAULTS.WEB_SYNC_HOST, () => {
        this.server = server;
        this.isListening = true;
        logger.info(
          `[WebSyncServer] Listening on http://${DEFAULTS.WEB_SYNC_HOST}:${this.port}`,
        );
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) return;

    const server = this.server;
    this.server = null;
    this.isListening = false;

    await new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  }

  getActiveSource(): PlaybackSource | undefined {
    if (this.isStale() || this.currentState === 'stopped') return undefined;
    return this.currentSource;
  }

  getHealthStatus(): { status: ConnectionStatus; message: string } {
    if (!this.isListening) {
      return { status: 'offline', message: 'Web extension server offline' };
    }

    const activeSource = this.getActiveSource();
    return {
      status: 'online',
      message: activeSource
        ? `Receiving from ${activeSource} (port ${this.port})`
        : `Ready on port ${this.port}`,
    };
  }

  async getPlaybackStatus(): Promise<PlaybackStatus | null> {
    if (this.isStale()) {
      this.currentState = 'stopped';
    }

    if (this.currentState === 'stopped' || !this.currentTitle) {
      return null;
    }

    return {
      source: this.currentSource,
      rawTitle: this.currentTitle,
      episodeHint: this.currentEpisode || undefined,
      length: this.currentLength,
      time: this.currentTime,
      state: this.currentState,
    };
  }

  private handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          port: this.port,
          activeSource: this.getActiveSource() ?? null,
        }),
      );
      return;
    }

    if (req.method === 'POST' && req.url === '/api/sync') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString();
        if (body.length > 65536) {
          req.destroy();
        }
      });

      req.on('end', () => {
        try {
          const payload = JSON.parse(body) as Partial<WebSyncPayload>;
          if (!payload || typeof payload.title !== 'string') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Missing title' }));
            return;
          }

          const prevState = this.currentState;
          const prevTitle = this.currentTitle;
          this.updateState(payload);

          if (prevState !== this.currentState || prevTitle !== this.currentTitle) {
            this.onSyncCallback?.();
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Invalid JSON' }));
        }
      });
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  }

  private updateState(data: Partial<WebSyncPayload>): void {
    const rawSource =
      typeof data.source === 'string' ? data.source.trim().toLowerCase() : '';
    this.currentSource = SAFE_SOURCE_REGEX.test(rawSource) ? rawSource : 'web';
    this.currentTitle = (data.title ?? '').trim();
    this.currentEpisode =
      data.episode !== undefined ? String(data.episode).trim() : '';
    this.currentLength = Math.max(0, Number(data.length) || 0);
    this.currentTime = Math.max(0, Number(data.time) || 0);
    this.currentState =
      data.state === 'playing' || data.state === 'paused'
        ? data.state
        : 'stopped';
    this.lastPingAt = Date.now();
  }

  private isStale(): boolean {
    return Date.now() - this.lastPingAt > DEFAULTS.WEB_STALE_TIMEOUT_MS;
  }
}
