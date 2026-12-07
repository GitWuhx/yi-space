import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { version } from '../package.json';
import { Store } from '../src/main/store';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    app: { isPackaged: true, getPath: () => 'C:\\YiSpace-fixture\\YiSpace.exe' },
    autoUpdater: new EventEmitter(),
    dialog: { showMessageBox: vi.fn() },
  };
});
vi.mock('electron-updater', async () => {
  const { EventEmitter } = await import('node:events');
  class NsisUpdater extends EventEmitter {
    setFeedURL = vi.fn();
    checkForUpdates = vi.fn();
    downloadUpdate = vi.fn();
    quitAndInstall = vi.fn();
  }
  return { NsisUpdater, autoUpdater: new NsisUpdater() };
});
import { autoUpdater } from 'electron-updater';
import { autoUpdater as nativeUpdater, dialog } from 'electron';
import { Service } from '../src/main/service';
import { Updater } from '../src/main/updater';
import { parseDefaultRelease } from '../src/main/release-source';
import { normalizeUpdateSource } from '../src/shared/update-source';
afterEach(() => vi.unstubAllGlobals());

const release = {
  version: '0.2.0',
  releaseDate: '2026-11-14T10:00:00Z',
  releaseNotes: '<h2>更新内容</h2><ul><li>更新体验优化</li></ul>',
  files: [{ url: 'YiSpace-0.2.0-x64-setup.exe', size: 1000, sha512: 'fixture' }],
  path: 'YiSpace-0.2.0-x64-setup.exe',
  sha512: 'fixture',
  downloadedFile: 'C:\\YiSpace-fixture\\update.exe',
};

beforeEach(() => {
  autoUpdater.removeAllListeners();
  nativeUpdater.removeAllListeners();
  vi.resetAllMocks();
  vi.mocked(autoUpdater.checkForUpdates).mockImplementation(async () => {
    autoUpdater.emit('update-available', release);
    return null;
  });
});

describe('official release updates', () => {
  it('lets the user defer or stop running work and update, while waiting for active writes', async () => {
    const scheduler = { busy: true, stopAll: vi.fn(async () => {}), enable: vi.fn() };
    const updater = { state: { status: 'downloaded' }, install: vi.fn() };
    const git = { busy: false };
    const service = Object.assign(Object.create(Service.prototype), {
      store: { state: { settings: {} } }, scheduler, updater, git,
      terminals: { busy: true }, codexImport: { busy: false },
    });
    const install = () => service.call('update.install');
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 0, checkboxChecked: false });
    expect(await install()).toBe(false);
    expect(scheduler.stopAll).not.toHaveBeenCalled();
    expect(updater.install).not.toHaveBeenCalled();
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 1, checkboxChecked: false });
    expect(await install()).toBe(true);
    expect(scheduler.stopAll).toHaveBeenCalledTimes(1);
    expect(updater.install).toHaveBeenCalledTimes(1);
    git.busy = true;
    await expect(install()).rejects.toThrow('Git');
    expect(updater.install).toHaveBeenCalledTimes(1);
  });
  const cnbRelease = {
    tag_name: 'v0.2.0',
    body: '## 默认线路更新\n\n发布说明',
    published_at: release.releaseDate,
    assets: ['latest.yml', 'YiSpace-0.2.0-x64-setup.exe', 'YiSpace-0.2.0-x64-setup.exe.blockmap'].map(
      (name) => ({ name, size: 1000 }),
    ),
  };
  const mockDefault = () => {
    const request = vi.fn().mockResolvedValue({ ok: true, json: async () => cnbRelease });
    vi.stubGlobal('fetch', request);
    return request;
  };
  it('defaults to the anonymous public route and pins its manifest to the selected release', async () => {
    const request = mockDefault();
    vi.mocked(autoUpdater.checkForUpdates).mockImplementationOnce(async () => {
      autoUpdater.emit('update-available', { ...release, releaseNotes: undefined });
      return null;
    });
    const updater = new Updater();
    expect(updater.state.source).toBe('default');
    await updater.check();
    expect(request).toHaveBeenCalledWith(
      'https://cnb.cool/yxai_chat/yi-space/-/releases/latest',
      expect.objectContaining({
        headers: expect.objectContaining({
          accept: 'application/vnd.cnb.api+json',
          'X-YiSpace-Version': version,
        }),
      }),
    );
    expect(autoUpdater.setFeedURL).toHaveBeenLastCalledWith({
      provider: 'generic',
      url: 'https://cnb.cool/yxai_chat/yi-space/-/releases/download/v0.2.0/',
      useMultipleRangeRequest: false,
    });
    expect(autoUpdater.disableDifferentialDownload).toBe(true);
    expect(updater.state).toMatchObject({
      source: 'default',
      status: 'available',
      releaseNotes: cnbRelease.body,
    });
    expect(JSON.stringify(updater.state)).not.toContain('cnb.cool');
  });

  it('rejects incomplete or unsafe releases and mismatched manifests', async () => {
    for (const invalid of [
      null,
      { ...cnbRelease, tag_name: '../../evil' },
      { ...cnbRelease, prerelease: true },
      { ...cnbRelease, draft: true },
      { ...cnbRelease, assets: cnbRelease.assets.slice(1) },
    ]) {
      expect(() => parseDefaultRelease(invalid)).toThrow();
    }
    mockDefault();
    vi.mocked(autoUpdater.checkForUpdates).mockImplementationOnce(async () => {
      autoUpdater.emit('update-available', { ...release, version: '0.2.1' });
      return null;
    });
    const updater = new Updater();
    await updater.check();
    expect(updater.state).toMatchObject({ status: 'error', retry: 'check' });
    await expect(updater.download()).rejects.toThrow();
  });

  it('allows switching after a failed check and discards stale downloaded state', async () => {
    mockDefault().mockRejectedValueOnce(new Error('Network https://cnb.cool/example'));
    const updater = new Updater();
    await updater.check();
    expect(updater.state.status).toBe('error');
    expect(updater.state.error).not.toContain('cnb');
    updater.changeSource('github');
    await updater.check();
    expect(autoUpdater.disableDifferentialDownload).toBe(false);
    autoUpdater.emit('update-downloaded', release);
    updater.changeSource('default');
    expect(updater.state).toEqual({ status: 'idle', source: 'default' });
    expect(() => updater.install()).toThrow();
    await expect(updater.download()).rejects.toThrow();
  });

  it('blocks source changes while checking or downloading', async () => {
    let resolveRequest!: (value: unknown) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveRequest = resolve;
          }),
      ),
    );
    const updater = new Updater();
    const checking = updater.check();
    expect(updater.check()).toBe(checking);
    expect(() => updater.changeSource('github')).toThrow('请等待');
    resolveRequest({ ok: true, json: async () => cnbRelease });
    await checking;
    let finish!: () => void;
    vi.mocked(autoUpdater.downloadUpdate).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([]);
        }),
    );
    const downloading = updater.download();
    expect(() => updater.changeSource('github')).toThrow('请等待');
    autoUpdater.emit('update-downloaded', release);
    finish();
    await downloading;
    updater.changeSource('github');
    expect(updater.state.source).toBe('github');
  });
  it('uses a fixed public repository and preserves client request headers', () => {
    const updater = new Updater('github');
    expect(autoUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: 'github',
      owner: 'ccnetcore',
      repo: 'yi-space',
      private: false,
    });
    expect(autoUpdater.allowPrerelease).toBe(false);
    expect(autoUpdater.allowDowngrade).toBe(false);
    expect(autoUpdater.autoDownload).toBe(false);
    expect(autoUpdater.requestHeaders?.['X-YiSpace-Version']).toBe(version);
    expect(updater.state.status).toBe('idle');
    expect(updater).not.toHaveProperty('configure');
  });

  it('shares concurrent checks and carries release notes to the UI', async () => {
    const updater = new Updater('github');
    const first = updater.check();
    expect(updater.check()).toBe(first);
    const state = await first;
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({
      status: 'available',
      version: release.version,
      releaseNotes: release.releaseNotes,
      total: 1000,
    });
  });

  it('starts progress immediately, prevents duplicate downloads and retains notes after completion', async () => {
    let finish!: () => void;
    vi.mocked(autoUpdater.downloadUpdate).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([]);
        }),
    );
    const updater = new Updater('github');
    await updater.check();
    const download = updater.download();
    expect(updater.state).toMatchObject({ status: 'downloading', percent: 0 });
    expect(updater.download()).toBe(download);
    await updater.check();
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    autoUpdater.emit('download-progress', {
      percent: 42,
      transferred: 420,
      total: 1000,
      bytesPerSecond: 120,
      delta: 420,
    });
    expect(updater.state).toMatchObject({
      status: 'downloading',
      percent: 42,
      transferred: 420,
      bytesPerSecond: 120,
    });
    autoUpdater.emit('update-downloaded', { ...release, releaseNotes: undefined });
    finish();
    await download;
    expect(updater.state).toMatchObject({
      status: 'downloaded',
      percent: 100,
      releaseNotes: release.releaseNotes,
    });
    await updater.check();
    expect(updater.state.status).toBe('downloaded');
    expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('allows retry after download failures without exposing the source address', async () => {
    const error = new Error('Failed https://github.com/ccnetcore/yi-space/releases/download/test/file.exe');
    vi.mocked(autoUpdater.downloadUpdate)
      .mockImplementationOnce(async () => {
        autoUpdater.emit('error', error);
        throw error;
      })
      .mockImplementationOnce(async () => {
        autoUpdater.emit('update-downloaded', release);
        return [];
      });
    const updater = new Updater('github');
    const diagnostic = vi.fn();
    updater.on('failed', diagnostic);
    await updater.check();
    await updater.download();
    expect(updater.state).toMatchObject({
      status: 'error',
      retry: 'download',
      releaseNotes: release.releaseNotes,
    });
    expect(JSON.stringify(updater.state)).not.toContain('github.com');
    expect(diagnostic).toHaveBeenCalledTimes(1);
    await updater.download();
    expect(updater.state.status).toBe('downloaded');
  });

  it('recovers from failed checks and clears obsolete release data when up to date', async () => {
    vi.mocked(autoUpdater.checkForUpdates).mockRejectedValueOnce(
      new Error('Network https://github.com/ccnetcore/yi-space/releases.atom'),
    );
    const updater = new Updater('github');
    await updater.check();
    expect(updater.state).toMatchObject({ status: 'error', retry: 'check' });
    expect(updater.state.error).not.toContain('https:');
    await updater.check();
    expect(updater.state.status).toBe('available');
    vi.mocked(autoUpdater.checkForUpdates).mockImplementationOnce(async () => {
      autoUpdater.emit('update-not-available', release);
      return null;
    });
    await updater.check();
    expect(updater.state.status).toBe('idle');
    expect(updater.state.version).toBeUndefined();
    expect(updater.state.checkedAt).toBeGreaterThan(0);
  });

  it('installs only a verified download and preserves retry state on installer failure', () => {
    const updater = new Updater('github');
    expect(() => updater.install()).toThrow('尚未完整下载');
    const installing = vi.fn();
    const failed = vi.fn();
    updater.on('installing', installing);
    updater.on('install-failed', failed);
    autoUpdater.emit('update-downloaded', release);
    vi.mocked(autoUpdater.quitAndInstall).mockImplementationOnce(() => {
      throw new Error('fixture installer failure');
    });
    updater.install();
    expect(installing).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledOnce();
    expect(updater.state).toMatchObject({ status: 'downloaded', error: '安装未能启动，请稍后重试。' });
    updater.install();
    expect(updater.state.status).toBe('installing');
    nativeUpdater.emit('before-quit-for-update');
    expect(installing).toHaveBeenCalledOnce();
    expect(autoUpdater.quitAndInstall).toHaveBeenLastCalledWith(true, true);
  });

  it('removes legacy update settings on reopen while preserving other settings', () => {
    const root = mkdtempSync(join(tmpdir(), 'yispace-update-settings-'));
    let store = new Store(root);
    try {
      store.mutate((s) =>
        Object.assign(s.settings, {
          updateUrl: 'https://example.invalid/old/',
          autoUpdate: false,
          fontSize: 17,
        }),
      );
      store.close();
      store = new Store(root);
      expect(store.state.settings).not.toHaveProperty('updateUrl');
      expect(store.state.settings).not.toHaveProperty('autoUpdate');
      expect(store.state.settings.fontSize).toBe(17);
      expect(store.state.settings.updateSource).toBe('default');
      store.mutate((s) => {
        s.settings.updateSource = 'github';
      });
      store.close();
      store = new Store(root);
      expect(store.state.settings.updateSource).toBe('github');
      expect(normalizeUpdateSource('https://example.invalid')).toBe('default');
    } finally {
      store.close();
    }
  });
});
