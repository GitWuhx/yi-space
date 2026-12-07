import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Bridge } from '../shared/types';
const bridge: Bridge = {
  filePath: (file) => webUtils.getPathForFile(file),
  call: (method, input) =>
    ipcRenderer.invoke('yispace:call', method, input).then((result) => {
      if (!result.ok) throw new Error(result.error);
      return result.value;
    }),
  onChanged(callback) {
    const listener = () => callback();
    ipcRenderer.on('yispace:changed', listener);
    return () => ipcRenderer.removeListener('yispace:changed', listener);
  },
  onWindowActive(callback) {
    const listener = (_event: unknown, active: boolean) => callback(active);
    ipcRenderer.on('yispace:window-active', listener);
    return () => ipcRenderer.removeListener('yispace:window-active', listener);
  },
  onWorkUpdate(callback) {
    const listener = (_event: unknown, id: string) => callback(id);
    ipcRenderer.on('yispace:work', listener);
    return () => ipcRenderer.removeListener('yispace:work', listener);
  },
  onTerminal(callback) {
    const listener = (_event: unknown, data: Parameters<Parameters<Bridge['onTerminal']>[0]>[0]) =>
      callback(data);
    ipcRenderer.on('yispace:terminal', listener);
    return () => ipcRenderer.removeListener('yispace:terminal', listener);
  },
};
contextBridge.exposeInMainWorld('yispace', bridge);
