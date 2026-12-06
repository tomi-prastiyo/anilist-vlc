import { IMediaPlayerAdapter } from '../../domain';
import { ConnectionStatus, PlaybackStatus } from '../../shared/types';

/**
 * Aggregates multiple media player adapters, prioritizing active 'playing' state over 'paused'.
 */
export class MultiMediaPlayerAdapter implements IMediaPlayerAdapter {
  constructor(private readonly adapters: IMediaPlayerAdapter[]) {}

  async getPlaybackStatus(): Promise<PlaybackStatus | null> {
    let pausedStatus: PlaybackStatus | null = null;

    for (const adapter of this.adapters) {
      try {
        const status = await adapter.getPlaybackStatus();
        if (!status) continue;

        if (status.state === 'playing') {
          return status;
        }

        if (status.state === 'paused' && !pausedStatus) {
          pausedStatus = status;
        }
      } catch {
        // Individual adapter failures must not block other sources
      }
    }

    return pausedStatus;
  }

  getHealthStatus(): { status: ConnectionStatus; message: string } {
    const statuses = this.adapters.map((a) => a.getHealthStatus());
    const online = statuses.find((s) => s.status === 'online');
    if (online) return online;
    const warning = statuses.find((s) => s.status === 'warning');
    if (warning) return warning;
    return { status: 'offline', message: 'No active media source' };
  }
}
