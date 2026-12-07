import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  nativeImage,
  dialog,
  Notification,
  session,
} from 'electron';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { Service } from './service';
import { resolveDataRoot } from './data-paths';
import { Diagnostics, errorContext } from './diagnostics';
import { CLIENT_USER_AGENT, clientRequestHeaders, configureClientUserAgent } from '../shared/client-identity';
import { isYiSpaceCallback } from './yxai-auth';

let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let service: Service;
let quitting = false;
let noticed = false;
let changedTimer: NodeJS.Timeout | undefined;
const dataRoot = resolveDataRoot(app.getPath('home'));
app.setName('YiSpace');
app.setAppUserModelId('cn.yispace.desktop');
app.userAgentFallback = configureClientUserAgent(app.userAgentFallback);
// Cover Chromium requests and every Electron session, including the updater's session.
app.on('session-created', (clientSession) => {
  clientSession.setUserAgent(CLIENT_USER_AGENT);
  clientSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, callback) => callback({ requestHeaders: clientRequestHeaders(details.requestHeaders) }),
  );
});
// Tests/dev can use an isolated data directory; packaged user data is never placed under the installation.
app.setPath('userData', join(dataRoot, 'config', 'electron'));
const showMainWindow = () => {
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
};
const receiveAuthCallback = (url: string) => {
  if (!isYiSpaceCallback(url)) return;
  showMainWindow();
  // A callback is only valid while this running instance owns the matching private key.
  if (service) void service.authorization.receive(url).catch(() => {});
};
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    showMainWindow();
    const callback = argv.find(isYiSpaceCallback);
    if (callback) receiveAuthCallback(callback);
  });
  app.on('open-url', (event, url) => {
    event.preventDefault();
    receiveAuthCallback(url);
  });
  app
    .whenReady()
    .then(async () => {
      if (app.isPackaged) app.setAsDefaultProtocolClient('yispace');
      else if (process.defaultApp && process.argv[1])
        app.setAsDefaultProtocolClient('yispace', process.execPath, [resolve(process.argv[1])]);
      const runtime = app.isPackaged
        ? join(process.resourcesPath, 'codex', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe')
        : resolve('node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
      if (!existsSync(runtime)) throw new Error('缺少打包的 Codex 运行时，请重新安装或运行 npm ci');
      service = new Service(dataRoot, runtime);
      Menu.setApplicationMenu(null);
      const iconPath = app.isPackaged ? join(__dirname, '../renderer/icon.png') : resolve('assets/icon.png');
      window = new BrowserWindow({
        width: 1280,
        height: 820,
        minWidth: 940,
        minHeight: 620,
        frame: false,
        backgroundColor: '#0a0a0a',
        title: 'YiSpace · 意空间',
        icon: iconPath,
        show: false,
        webPreferences: {
          preload: join(__dirname, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
        },
      });
      session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event) => event.preventDefault());
      window.once('ready-to-show', () => window?.show());
      const isWindowActive = () =>
        !!window &&
        !window.isDestroyed() &&
        window.isVisible() &&
        window.isFocused() &&
        !window.isMinimized();
      const sendWindowActive = (active: boolean) => {
        if (window && !window.isDestroyed()) window.webContents.send('yispace:window-active', active);
      };
      // Use native window events: Chromium can remain "visible" while Electron is hidden in the tray.
      const inactiveWindow = () => sendWindowActive(false);
      const checkWindowActive = () => sendWindowActive(isWindowActive());
      window.on('blur', inactiveWindow);
      window.on('hide', inactiveWindow);
      window.on('minimize', inactiveWindow);
      window.on('focus', checkWindowActive);
      window.on('show', checkWindowActive);
      window.on('restore', checkWindowActive);
      window.on('close', (event) => {
        if (quitting) return;
        event.preventDefault();
        window?.hide();
        if (!noticed) {
          noticed = true;
          new Notification({
            title: 'YiSpace 已在托盘运行',
            body: '后台任务仍会继续。点击托盘图标打开；托盘菜单可停止任务后退出。',
          }).show();
        }
      });
      const notify = () => {
        if (changedTimer) return;
        changedTimer = setTimeout(() => {
          changedTimer = undefined;
          if (window && !window.isDestroyed()) window.webContents.send('yispace:changed');
        }, 40);
      };
      service.store.on('changed', notify);
      service.terminals.on('changed', notify);
      service.terminals.on('work-update', (id: string) => {
        if (window && !window.isDestroyed()) window.webContents.send('yispace:work', id);
      });
      service.connections.on('changed', notify);
      service.terminals.on('data', (event) => {
        if (window && !window.isDestroyed()) window.webContents.send('yispace:terminal', event);
      });
      service.updater.on('changed', notify);
      service.authorization.on('changed', notify);
      service.updater.on('installing', () => {
        quitting = true;
        service.connections.stop();
        service.plugins.cancel();
        service.scheduler.dispose();
        service.terminals.dispose();
        service.codexImport.dispose();
      });
      service.updater.on('install-failed', () => {
        quitting = false;
        if (!service.store.state.settings.signedOut) service.scheduler.enable();
      });
      service.store.on('fatal', (error: Error) => {
        service.logs.write('error', 'storage.failed', errorContext(error));
        dialog.showErrorBox('YiSpace 保存失败', `操作未可靠保存，执行将停止。${error.message}`);
        void service.scheduler.stopAll();
      });
      ipcMain.handle('yispace:call', async (event, method, input) => {
        if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame)
          return { ok: false, error: 'IPC 来源不允许' };
        if (typeof method !== 'string' || method.length > 80) return { ok: false, error: '无效操作' };
        try {
          if (method === 'window.active') return { ok: true, value: isWindowActive() };
          if (method === 'conversation.read' && !isWindowActive()) return { ok: true, value: true };
          if (method === 'window.minimize') {
            window.minimize();
            return { ok: true };
          }
          if (method === 'window.maximize') {
            window.isMaximized() ? window.unmaximize() : window.maximize();
            return { ok: true };
          }
          if (method === 'window.close') {
            window.close();
            return { ok: true };
          }
          if (method === 'app.quit') {
            void requestQuit();
            return { ok: true };
          }
          const value = await service.call(method, input);
          return { ok: true, value };
        } catch (error) {
          service.logs.write('error', 'operation.failed', {
            method,
            ...errorContext(error),
          });
          return { ok: false, error: error instanceof Error ? error.message : '操作失败' };
        }
      });
      tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 32, height: 32 }));
      tray.setToolTip('YiSpace · 意空间');
      tray.on('click', () => {
        window?.show();
        window?.focus();
      });
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: '打开 YiSpace', click: () => window?.show() },
          { type: 'separator' },
          { label: '退出 YiSpace', click: () => void requestQuit() },
        ]),
      );
      const devUrl = process.env.YISPACE_DEV_URL || process.env.YIBOT_DEV_URL;
      if (devUrl && !app.isPackaged) await window.loadURL(devUrl);
      else await window.loadFile(join(__dirname, '../renderer/index.html'));
      if (app.isPackaged) void service.updater.check().catch(() => {});
    })
    .catch((error) => {
      new Diagnostics(join(dataRoot, 'logs')).write('error', 'app.start_failed', errorContext(error));
      dialog.showErrorBox('YiSpace 启动失败', String(error));
      quitting = true;
      app.quit();
    });
}
async function requestQuit() {
  if (quitting) return;
  if (service?.git.busy || service?.codexImport.busy) {
    await dialog.showMessageBox({
      type: 'info',
      title: service.codexImport.busy ? '会话正在导入' : 'Git 操作进行中',
      message: '请等待当前操作完成后退出。',
      buttons: ['知道了'],
    });
    return;
  }
  if (service?.scheduler.busy || service?.terminals.busy) {
    const result = await dialog.showMessageBox({
      type: 'question',
      title: '任务仍在运行',
      message:
        '任务或终端仍在运行。选择继续后台运行，或停止并保存后退出；终端下次可恢复已记录的 Codex 会话。已完成的文件操作不会撤销。',
      buttons: ['继续后台运行', '停止后退出'],
      defaultId: 0,
      cancelId: 0,
    });
    if (result.response === 0) {
      window?.hide();
      return;
    }
  }
  service?.connections.stop();
  service?.plugins.cancel();
  await service?.scheduler.stopAll();
  service?.logs.write('info', 'app.stopped');
  service?.scheduler.dispose();
  await service?.terminals.dispose();
  service?.codexImport.dispose();
  quitting = true;
  app.quit();
}
app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  void requestQuit();
});
app.on('will-quit', () => {
  service?.authorization.cancel();
  service?.connections.stop();
  service?.store.close();
  tray?.destroy();
});
process.on('uncaughtException', (error) => {
  (service?.logs ?? new Diagnostics(join(dataRoot, 'logs'))).write(
    'error',
    'app.uncaught_exception',
    errorContext(error),
  );
  if (service) void service.scheduler.stopAll();
});
