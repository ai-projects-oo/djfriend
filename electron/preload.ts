import { contextBridge, ipcRenderer, webUtils } from 'electron'

contextBridge.exposeInMainWorld('electronAPI', {
  selectFolder: (): Promise<string | null> =>
    ipcRenderer.invoke('select-folder'),
  // File.path was removed in Electron 32 — needed to resolve relative paths in imported playlists
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
})
