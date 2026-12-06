import { app, BrowserWindow, ipcMain, Menu, Tray } from 'electron';
import path from 'path';
import { logger } from '../../infrastructure/logger';
import { bootstrap } from '../../main/bootstrap';
import { serviceManager } from '../../main/ServiceManager';
import { APP_INFO, DEFAULTS, IPC_CHANNELS } from '../../shared/constants';
import { AppSettingsPatch, VlcSettings } from '../../shared/types';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let isCleanedUp = false;
let unsubscribeSnapshots: (() => void) | null = null;

const isDev = !app.isPackaged;
const ICON_PATH = path.join(__dirname, '../../../assets/icon.png');

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 920,
    height: 700,
    minWidth: 760,
    minHeight: 580,
    show: false,
    title: APP_INFO.NAME,
    icon: ICON_PATH,
    autoHideMenuBar: true,
    backgroundColor: '#0b1120',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
  });

  if (isDev) {
    void mainWindow.loadURL(DEFAULTS.DEV_UI_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../../../ui/dist/index.html'));
  }

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function createTray(): void {
  try {
    tray = new Tray(ICON_PATH);
  } catch {
    logger.warn('Tray icon not found at assets/icon.png');
    return;
  }

  const contextMenu = Menu.buildFromTemplate([
    { label: 'Open Dashboard', click: () => mainWindow?.show() },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setToolTip(APP_INFO.NAME);
  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => mainWindow?.show());
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.CONFIG_GET, () => serviceManager.getSettings());
  ipcMain.handle(
    IPC_CHANNELS.CONFIG_UPDATE,
    (_event, patch: AppSettingsPatch) => serviceManager.updateSettings(patch),
  );

  ipcMain.handle(IPC_CHANNELS.AUTH_START_LOGIN, () =>
    serviceManager.startLogin(),
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_EXCHANGE_CODE, (_event, code: string) =>
    serviceManager.exchangeCode(code),
  );
  ipcMain.handle(IPC_CHANNELS.AUTH_LOGOUT, () => serviceManager.logout());

  ipcMain.handle(IPC_CHANNELS.STATE_GET_SNAPSHOT, () =>
    serviceManager.getSnapshot(),
  );
  ipcMain.handle(IPC_CHANNELS.SYNC_MANUAL, () => serviceManager.manualSync());
  ipcMain.handle(IPC_CHANNELS.VLC_TEST_CONNECTION, (_event, vlc: VlcSettings) =>
    serviceManager.testVlcConnection(vlc),
  );
  ipcMain.handle(IPC_CHANNELS.SERVICE_RESTART, () => serviceManager.restart());

  ipcMain.on(IPC_CHANNELS.APP_QUIT, () => {
    isQuitting = true;
    app.quit();
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    registerIpcHandlers();
    createWindow();
    createTray();

    unsubscribeSnapshots = serviceManager.onSnapshotChange((snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.STATE_UPDATED, snapshot);
      }
    });

    mainWindow?.once('ready-to-show', () => {
      mainWindow?.show();
    });

    void bootstrap();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      } else {
        mainWindow?.show();
      }
    });
  });

  app.on('before-quit', (event) => {
    isQuitting = true;

    if (unsubscribeSnapshots) {
      unsubscribeSnapshots();
      unsubscribeSnapshots = null;
    }

    if (!isCleanedUp) {
      isCleanedUp = true;
      event.preventDefault();
      void serviceManager.stop().finally(() => {
        app.quit();
      });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
