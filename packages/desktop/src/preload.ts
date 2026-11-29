import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('afDesktop', {
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pick-folder'),
});
