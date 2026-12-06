import { AuthProfile } from '../entities';

/**
 * Port defining OAuth authentication lifecycle operations.
 */
export interface IAuthService {
  startLogin(): Promise<string>;
  exchangeCode(code: string): Promise<AuthProfile>;
  verifySession(): Promise<AuthProfile | null>;
  logout(): void;
}
