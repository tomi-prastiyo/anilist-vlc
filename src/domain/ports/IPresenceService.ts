import { ConnectionStatus } from '../../shared/types';
import { DiscordActivity } from '../entities';

/**
 * Port defining Rich Presence integration.
 */
export interface IPresenceService {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  setActivity(activity: DiscordActivity): Promise<void>;
  clearActivity(): Promise<void>;
  getHealthStatus(): {
    status: ConnectionStatus;
    message: string;
    username?: string;
    enabled: boolean;
  };
}
