import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const SERVER_PORT = Number(process.env.PORT || 3847);
const SERVER_HOST = "127.0.0.1";
const SERVER_URL = `http://${SERVER_HOST}:${SERVER_PORT}`;
const DEV_URL = process.env.STUDIO_DEV_URL || "http://127.0.0.1:5173";
const IS_PROD = process.env.STUDIO_PROD === "1";

let mainWindow: BrowserWindow | null = null;
let serverProcess: ChildProcess | null = null;
let isShuttingDown = false;

function resolveNodeBinary(): string {
  if (process.env.STUDIO_NODE_BIN && fs.existsSync(process.env.STUDIO_NODE_BIN)) {
    return process.env.STUDIO_NODE_BIN;
  }
  const candidates = [
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/usr/bin/node",
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "node";
}

function resolveServerEntry(): string {
  // Compiled location: studio/electron/dist/main.js -> studio/server/dist/index.js
  const candidates = [
    path.resolve(__dirname, "../../server/dist/index.js"),
    path.resolve(__dirname, "../server/dist/index.js"),
    path.resolve(process.cwd(), "server/dist/index.js"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function checkHealthOnce(url: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => {
      resolve(false);
    });
  });
}

async function waitForHealth(url: string, maxWaitMs = 15000): Promise<boolean> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < maxWaitMs) {
    if (await checkHealthOnce(url)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

async function ensureProductionServer(): Promise<void> {
  const healthUrl = `${SERVER_URL}/api/health`;
  if (await checkHealthOnce(healthUrl, 800)) {
    return;
  }

  const serverEntry = resolveServerEntry();
  if (!fs.existsSync(serverEntry)) {
    throw new Error(
      `Собранный сервер не найден по пути: ${serverEntry}. Выполните pnpm build.`
    );
  }

  const nodeBin = resolveNodeBinary();
  const basePath = process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin";
  const homeLocalBin = path.join(os.homedir(), ".local", "bin");
  const mergedPath = `/opt/homebrew/bin:/usr/local/bin:${homeLocalBin}:${basePath}`;
  const studioRoot = path.resolve(path.dirname(serverEntry), "../..");

  const child = spawn(nodeBin, [serverEntry], {
    cwd: studioRoot,
    env: {
      ...process.env,
      PATH: mergedPath,
      PORT: String(SERVER_PORT),
      STUDIO_SERVE_STATIC: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  serverProcess = child;

  const stderrBuffer: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => {
    process.stdout.write(`[studio-server] ${chunk.toString()}`);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    stderrBuffer.push(text);
    if (stderrBuffer.length > 40) stderrBuffer.shift();
    process.stderr.write(`[studio-server] ${text}`);
  });

  let exitedEarly: number | null = null;
  child.once("exit", (code) => {
    if (!isShuttingDown) {
      exitedEarly = code ?? 1;
    }
    if (serverProcess === child) {
      serverProcess = null;
    }
  });

  const ready = await waitForHealth(healthUrl, 15000);
  if (!ready) {
    const details = stderrBuffer.join("").trim();
    const exitNote = exitedEarly !== null ? ` (код выхода ${exitedEarly})` : "";
    throw new Error(
      `Не удалось дождаться запуска локального сервера на ${healthUrl}${exitNote}.${
        details ? `\n\n${details.slice(-800)}` : ""
      }`
    );
  }
}

function stopServerProcess(): void {
  if (!serverProcess) return;
  const proc = serverProcess;
  serverProcess = null;
  try {
    proc.kill("SIGTERM");
    setTimeout(() => {
      if (!proc.killed) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }, 2500).unref();
  } catch {
    // ignore
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle("studio:revealInFinder", async (_event, targetPath: unknown) => {
    if (typeof targetPath !== "string" || !targetPath.trim()) {
      return { ok: false, error: "Пустой путь" };
    }
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) {
      return { ok: false, error: `Путь не найден: ${resolved}` };
    }
    try {
      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) {
        const err = await shell.openPath(resolved);
        if (err) {
          shell.showItemInFolder(resolved);
        }
      } else {
        shell.showItemInFolder(resolved);
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle("studio:pickDirectory", async (_event, defaultPath?: unknown) => {
    const owner = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
    const options: Electron.OpenDialogOptions = {
      title: "Выберите папку",
      properties: ["openDirectory", "createDirectory"],
      defaultPath:
        typeof defaultPath === "string" && defaultPath.trim() && fs.existsSync(defaultPath)
          ? defaultPath
          : undefined,
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle("studio:pickVideoFile", async (_event, defaultPath?: unknown) => {
    const owner = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
    const options: Electron.OpenDialogOptions = {
      title: "Выберите видеофайл",
      properties: ["openFile"],
      filters: [{ name: "Video", extensions: ["mov", "mp4", "m4v"] }],
      defaultPath:
        typeof defaultPath === "string" && defaultPath.trim() && fs.existsSync(defaultPath)
          ? defaultPath
          : undefined,
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle("studio:pickVideoFiles", async (_event, defaultPath?: unknown) => {
    const owner = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
    const options: Electron.OpenDialogOptions = {
      title: "Выберите видео (можно несколько дублей)",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Video", extensions: ["mov", "mp4", "m4v"] }],
      defaultPath:
        typeof defaultPath === "string" && defaultPath.trim() && fs.existsSync(defaultPath)
          ? defaultPath
          : undefined,
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return [];
    }
    return result.filePaths;
  });

  ipcMain.handle(
    "studio:pickFile",
    async (
      _event,
      rawOptions?: {
        defaultPath?: string;
        title?: string;
        filters?: Array<{ name: string; extensions: string[] }>;
      }
    ) => {
      const owner = mainWindow ?? BrowserWindow.getFocusedWindow() ?? undefined;
      const defaultPath =
        rawOptions?.defaultPath && fs.existsSync(rawOptions.defaultPath)
          ? rawOptions.defaultPath
          : undefined;
      const options: Electron.OpenDialogOptions = {
        title: rawOptions?.title || "Выберите файл",
        properties: ["openFile"],
        filters: rawOptions?.filters,
        defaultPath,
      };
      const result = owner
        ? await dialog.showOpenDialog(owner, options)
        : await dialog.showOpenDialog(options);
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      return result.filePaths[0];
    }
  );

  ipcMain.handle("studio:readClipboardImage", async () => {
    const img = clipboard.readImage();
    if (!img || img.isEmpty()) {
      return null;
    }
    const size = img.getSize();
    return {
      dataUrl: img.toDataURL(),
      width: size.width,
      height: size.height,
    };
  });

  ipcMain.handle("studio:writeClipboardImage", async (_event, filePath: unknown) => {
    if (typeof filePath !== "string" || !filePath.trim()) {
      return { ok: false, error: "Пустой путь к файлу" };
    }
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      return { ok: false, error: `Файл не найден: ${resolved}` };
    }
    const img = nativeImage.createFromPath(resolved);
    if (img.isEmpty()) {
      return { ok: false, error: "Не удалось прочитать изображение" };
    }
    clipboard.writeImage(img);
    return { ok: true };
  });
}

async function createMainWindow(): Promise<void> {
  const iconPath = path.resolve(__dirname, "../assets/icon.png");
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    title: "Cutdeck",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 14, y: 11 },
    backgroundColor: "#0b1222",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow = win;

  win.once("ready-to-show", () => {
    win.show();
  });

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      const isLocal =
        url.startsWith(SERVER_URL) ||
        url.startsWith(DEV_URL) ||
        url.startsWith("http://127.0.0.1:") ||
        url.startsWith("http://localhost:");
      if (!isLocal) {
        void shell.openExternal(url);
        return { action: "deny" };
      }
    }
    return { action: "allow" };
  });

  const targetUrl = IS_PROD ? SERVER_URL : DEV_URL;
  await win.loadURL(targetUrl);
}

app.setName("Cutdeck");

app.whenReady().then(async () => {
  const iconPath = path.resolve(__dirname, "../assets/icon.png");
  if (process.platform === "darwin" && fs.existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) {
      app.dock?.setIcon(img);
    }
  }

  registerIpcHandlers();

  if (IS_PROD) {
    try {
      await ensureProductionServer();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      dialog.showErrorBox("Ошибка запуска Cutdeck", message);
      app.quit();
      return;
    }
  }

  await createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on("before-quit", () => {
  isShuttingDown = true;
  stopServerProcess();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
