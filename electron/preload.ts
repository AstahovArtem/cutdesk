import { contextBridge, ipcRenderer } from "electron";

export interface PickFileOptions {
  defaultPath?: string;
  title?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface StudioNativeApi {
  isElectron: boolean;
  platform: NodeJS.Platform;
  revealInFinder: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  pickDirectory: (defaultPath?: string) => Promise<string | null>;
  pickVideoFile: (defaultPath?: string) => Promise<string | null>;
  pickVideoFiles: (defaultPath?: string) => Promise<string[]>;
  pickFile: (options?: PickFileOptions) => Promise<string | null>;
  readClipboardImage: () => Promise<{ dataUrl: string; width: number; height: number } | null>;
  writeClipboardImage: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
}

const studioNative: StudioNativeApi = {
  isElectron: true,
  platform: process.platform,
  revealInFinder: (targetPath: string) =>
    ipcRenderer.invoke("studio:revealInFinder", targetPath),
  pickDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke("studio:pickDirectory", defaultPath),
  pickVideoFile: (defaultPath?: string) =>
    ipcRenderer.invoke("studio:pickVideoFile", defaultPath),
  pickVideoFiles: (defaultPath?: string) =>
    ipcRenderer.invoke("studio:pickVideoFiles", defaultPath),
  pickFile: (options?: PickFileOptions) =>
    ipcRenderer.invoke("studio:pickFile", options),
  readClipboardImage: () => ipcRenderer.invoke("studio:readClipboardImage"),
  writeClipboardImage: (filePath: string) =>
    ipcRenderer.invoke("studio:writeClipboardImage", filePath),
};

contextBridge.exposeInMainWorld("studioNative", studioNative);
