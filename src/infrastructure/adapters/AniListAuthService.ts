import { IAnimeClient, IAuthService } from '../../domain';
import { ANILIST_ENDPOINTS } from '../../shared/constants';
import { AuthProfile } from '../../shared/types';
import { ConfigStore } from '../config/ConfigStore';
import { logger } from '../logger';

/**
 * Handles AniList OAuth2 PIN flow, token exchange, and profile verification.
 */
export class AniListAuthService implements IAuthService {
  constructor(
    private readonly configStore: ConfigStore,
    private readonly aniListClient: IAnimeClient,
    private readonly openExternal: (url: string) => Promise<void>,
    private readonly onSessionCleared?: () => void,
  ) {}

  buildAuthorizeUrl(clientId: string, redirectUri: string): string {
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
    });
    return `${ANILIST_ENDPOINTS.OAUTH_AUTHORIZE}?${params.toString()}`;
  }

  async startLogin(): Promise<string> {
    const { anilist } = this.configStore.getSettings();
    if (!anilist.clientId) {
      throw new Error(
        'AniList Client ID is required. Please enter your Client ID first.',
      );
    }

    const url = this.buildAuthorizeUrl(anilist.clientId, anilist.redirectUri);
    await this.openExternal(url);
    return url;
  }

  async exchangeCode(code: string): Promise<AuthProfile> {
    const trimmedCode = code.trim();
    if (!trimmedCode) {
      throw new Error('Authorization code cannot be empty.');
    }

    const { anilist } = this.configStore.getSettings();
    if (!anilist.clientId || !anilist.clientSecret) {
      throw new Error(
        'AniList Client ID and Client Secret are required before verifying the code.',
      );
    }

    const response = await fetch(ANILIST_ENDPOINTS.OAUTH_TOKEN, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: anilist.clientId,
        client_secret: anilist.clientSecret,
        redirect_uri: anilist.redirectUri,
        code: trimmedCode,
      }),
    });

    const data = (await response.json().catch(() => ({}))) as {
      access_token?: string;
      message?: string;
      error?: string;
    };

    if (!response.ok || !data.access_token) {
      throw new Error(
        data.message ||
          data.error ||
          'Failed to exchange authorization code. Check your PIN and Redirect URI.',
      );
    }

    const profile = await this.aniListClient.getViewer(data.access_token);
    this.aniListClient.setAccessToken(data.access_token);

    this.configStore.updateSettings({
      anilist: {
        accessToken: data.access_token,
        userId: profile.userId,
        username: profile.username,
        avatarUrl: profile.avatarUrl,
      },
    });

    logger.info(`Authenticated with AniList as ${profile.username}`);
    return profile;
  }

  async verifySession(): Promise<AuthProfile | null> {
    const { anilist } = this.configStore.getSettings();
    if (!anilist.accessToken) return null;

    if (anilist.userId && anilist.username && anilist.avatarUrl) {
      return {
        userId: anilist.userId,
        username: anilist.username,
        avatarUrl: anilist.avatarUrl,
      };
    }

    try {
      const profile = await this.aniListClient.getViewer(anilist.accessToken);
      this.configStore.updateSettings({
        anilist: {
          userId: profile.userId,
          username: profile.username,
          avatarUrl: profile.avatarUrl,
        },
      });
      return profile;
    } catch (error) {
      logger.warn(
        `AniList session verification failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  logout(): void {
    this.aniListClient.setAccessToken('');
    this.configStore.updateSettings({
      anilist: {
        accessToken: '',
        userId: undefined,
        username: '',
        avatarUrl: undefined,
      },
    });
    this.onSessionCleared?.();
    logger.info('Logged out of AniList session.');
  }
}
