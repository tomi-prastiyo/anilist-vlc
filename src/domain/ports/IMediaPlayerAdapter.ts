import { ConnectionStatus, PlaybackStatus } from '../../shared/types';

/**
 * Port defining media player status inspection.
 */
export interface IMediaPlayerAdapter {
  getPlaybackStatus(): Promise<PlaybackStatus | null>;
  getHealthStatus(): { status: ConnectionStatus; message: string };
}
