import { IMediaPlayerAdapter } from '../../domain';
import { DEFAULTS } from '../../shared/constants';
import {
  ConnectionStatus,
  PlaybackState,
  PlaybackStatus,
  VlcSettings,
  VlcTestResult,
} from '../../shared/types';

interface VlcStatusJson {
  state?: string;
  length?: number;
  time?: number;
  information?: {
    category?: {
      meta?: {
        filename?: string;
        title?: string;
      };
    };
  };
}

/**
 * VLC Media Player adapter using VLC's native /requests/status.json endpoint.
 */
export class VlcPlayerAdapter implements IMediaPlayerAdapter {
  private lastStatus: ConnectionStatus = 'offline';
  private lastMessage = 'Waiting for VLC...';

  constructor(private readonly config: VlcSettings) {}

  static async testConnection(vlc: VlcSettings): Promise<VlcTestResult> {
    const adapter = new VlcPlayerAdapter(vlc);
    await adapter.fetchJson();
    const health = adapter.getHealthStatus();
    return {
      ok: health.status === 'online',
      status: health.status,
      message: health.message,
    };
  }

  getHealthStatus(): { status: ConnectionStatus; message: string } {
    return {
      status: this.lastStatus,
      message: this.lastMessage,
    };
  }

  async getPlaybackStatus(): Promise<PlaybackStatus | null> {
    const data = await this.fetchJson();
    if (!data) return null;

    const rawTitle =
      data.information?.category?.meta?.filename ||
      data.information?.category?.meta?.title ||
      '';

    const state = this.normalizeState(data.state);
    if (!rawTitle || state === 'stopped') {
      return null;
    }

    return {
      source: 'vlc',
      rawTitle,
      length: Number(data.length) || 0,
      time: Number(data.time) || 0,
      state,
    };
  }

  private async fetchJson(): Promise<VlcStatusJson | null> {
    const url = `http://${this.config.host}:${this.config.port}/requests/status.json`;
    const token = Buffer.from(`:${this.config.password || ''}`).toString(
      'base64',
    );

    try {
      const response = await fetch(url, {
        headers: { Authorization: `Basic ${token}` },
        signal: AbortSignal.timeout(DEFAULTS.VLC_TIMEOUT_MS),
      });

      if (response.status === 401) {
        this.lastStatus = 'warning';
        this.lastMessage = 'Authentication failed — check VLC HTTP password';
        return null;
      }

      if (!response.ok) {
        this.lastStatus = 'warning';
        this.lastMessage = `VLC responded with HTTP ${response.status}`;
        return null;
      }

      this.lastStatus = 'online';
      this.lastMessage = `Connected (${this.config.host}:${this.config.port})`;
      return (await response.json()) as VlcStatusJson;
    } catch {
      this.lastStatus = 'offline';
      this.lastMessage = 'VLC not running or Web HTTP interface disabled';
      return null;
    }
  }

  private normalizeState(state?: string): PlaybackState {
    if (state === 'playing' || state === 'paused') return state;
    return 'stopped';
  }
}
