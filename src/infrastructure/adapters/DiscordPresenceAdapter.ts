import { Client } from '@xhayper/discord-rpc';
import { DiscordActivity, IPresenceService } from '../../domain';
import { DEFAULTS } from '../../shared/constants';
import { ConnectionStatus } from '../../shared/types';
import { logger } from '../logger';

/**
 * Discord Rich Presence adapter with diff-aware updates and exponential backoff reconnect.
 */
export class DiscordPresenceAdapter implements IPresenceService {
  private client: Client | null = null;
  private isConnecting = false;
  private isConnected = false;
  private hasActivePresence = false;
  private lastError?: string;
  private lastSentActivity: DiscordActivity | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectDelayMs: number = DEFAULTS.DISCORD_RECONNECT_BASE_MS;
  private disposed = false;

  constructor(
    private readonly clientId: string,
    private readonly enabled: boolean = true,
    private readonly onStatusChange?: () => void,
  ) {}

  async connect(): Promise<void> {
    this.disposed = false;
    if (!this.enabled || !this.clientId) return;

    this.ensureClient();
    await this.tryConnect();
  }

  async disconnect(): Promise<void> {
    this.disposed = true;
    this.clearReconnectTimer();

    if (this.client && (this.isConnected || this.isConnecting)) {
      try {
        if (this.hasActivePresence) {
          await this.client.user?.clearActivity().catch(() => {});
        }
        await this.client.destroy();
      } catch (error) {
        logger.warn(
          `[DiscordRPC] Error during disconnect: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    this.client = null;
    this.isConnected = false;
    this.isConnecting = false;
    this.hasActivePresence = false;
    this.lastSentActivity = null;
    this.onStatusChange?.();
  }

  async setActivity(activity: DiscordActivity): Promise<void> {
    if (!this.enabled || !this.clientId) return;

    if (!this.isConnected) {
      if (!this.isConnecting && !this.reconnectTimer) {
        await this.tryConnect();
      }
      if (!this.isConnected) return;
    }

    if (!this.hasActivityChanged(activity)) {
      return;
    }

    try {
      await this.client?.user?.setActivity(activity);
      this.hasActivePresence = true;
      this.lastSentActivity = { ...activity };
      this.lastError = undefined;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      logger.error(`[DiscordRPC] Failed to set activity: ${this.lastError}`);
    }
  }

  async clearActivity(): Promise<void> {
    if (!this.isConnected || !this.hasActivePresence) return;

    try {
      await this.client?.user?.clearActivity();
    } catch (error) {
      logger.warn(
        `[DiscordRPC] Failed to clear activity: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.hasActivePresence = false;
      this.lastSentActivity = null;
    }
  }

  getHealthStatus(): {
    status: ConnectionStatus;
    message: string;
    username?: string;
    enabled: boolean;
  } {
    if (!this.enabled) {
      return {
        status: 'unconfigured',
        message: 'Disabled in settings',
        enabled: false,
      };
    }

    if (!this.clientId) {
      return {
        status: 'unconfigured',
        message: 'Discord Client ID not configured',
        enabled: true,
      };
    }

    if (this.isConnected) {
      const username = this.client?.user?.username;
      return {
        status: 'online',
        message: username ? `Connected as ${username}` : 'Connected to Discord',
        username,
        enabled: true,
      };
    }

    return {
      status: 'offline',
      message: this.lastError || 'Waiting for Discord desktop client...',
      enabled: true,
    };
  }

  private ensureClient(): void {
    if (this.client) return;

    const client = new Client({ clientId: this.clientId });
    client.on('ready', () => {
      this.isConnected = true;
      this.isConnecting = false;
      this.lastError = undefined;
      this.reconnectDelayMs = DEFAULTS.DISCORD_RECONNECT_BASE_MS;
      this.clearReconnectTimer();
      logger.info(`[DiscordRPC] Connected as ${client.user?.username}`);
      this.onStatusChange?.();
    });

    client.on('disconnected', () => {
      this.isConnected = false;
      this.hasActivePresence = false;
      this.lastSentActivity = null;
      logger.warn('[DiscordRPC] Disconnected');
      this.onStatusChange?.();
      this.scheduleReconnect();
    });

    this.client = client;
  }

  private async tryConnect(): Promise<void> {
    if (this.disposed || this.isConnecting || this.isConnected || !this.client) {
      return;
    }

    this.isConnecting = true;
    try {
      await this.client.login();
      this.isConnected = true;
      this.lastError = undefined;
      this.reconnectDelayMs = DEFAULTS.DISCORD_RECONNECT_BASE_MS;
    } catch (error) {
      this.lastError =
        error instanceof Error ? error.message : 'Discord not detected';
      logger.debug(`[DiscordRPC] Connection attempt failed: ${this.lastError}`);
      this.onStatusChange?.();
      this.scheduleReconnect();
    } finally {
      this.isConnecting = false;
    }
  }

  private scheduleReconnect(): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.clientId ||
      this.isConnected ||
      this.reconnectTimer
    ) {
      return;
    }

    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(
      DEFAULTS.DISCORD_RECONNECT_MAX_MS,
      this.reconnectDelayMs * 2,
    );

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.ensureClient();
      void this.tryConnect();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private hasActivityChanged(next: DiscordActivity): boolean {
    const prev = this.lastSentActivity;
    if (!prev) return true;

    if (
      prev.details !== next.details ||
      prev.state !== next.state ||
      prev.statusDisplayType !== next.statusDisplayType ||
      prev.detailsUrl !== next.detailsUrl ||
      prev.largeImageKey !== next.largeImageKey ||
      prev.largeImageText !== next.largeImageText ||
      prev.smallImageKey !== next.smallImageKey ||
      prev.smallImageText !== next.smallImageText ||
      (prev.buttons?.length ?? 0) !== (next.buttons?.length ?? 0)
    ) {
      return true;
    }

    const prevHasTime = prev.startTimestamp !== undefined;
    const nextHasTime = next.startTimestamp !== undefined;
    if (prevHasTime !== nextHasTime) return true;

    const prevHasEnd = prev.endTimestamp !== undefined;
    const nextHasEnd = next.endTimestamp !== undefined;
    if (prevHasEnd !== nextHasEnd) return true;

    if (prevHasTime && nextHasTime) {
      const startDrift = Math.abs(
        (next.startTimestamp ?? 0) - (prev.startTimestamp ?? 0),
      );
      if (startDrift > DEFAULTS.DISCORD_SEEK_DRIFT_SECONDS) {
        return true;
      }
    }

    if (prevHasEnd && nextHasEnd) {
      const endDrift = Math.abs(
        (next.endTimestamp ?? 0) - (prev.endTimestamp ?? 0),
      );
      if (endDrift > DEFAULTS.DISCORD_SEEK_DRIFT_SECONDS) {
        return true;
      }
    }

    return false;
  }
}
