/// <reference types="vite/client" />
import type { ElectronApi } from './shared';

declare global {
  interface Window {
    api: ElectronApi;
  }
}
