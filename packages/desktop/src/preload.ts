import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('afDesktop', {
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pick-folder'),
  /** Absolute path of a dropped File (the renderer's File has no path since Electron 32). */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
});
