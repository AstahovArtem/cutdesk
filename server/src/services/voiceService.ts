import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { SettingsService } from "./settingsService.js";

const execFileAsync = promisify(execFile);

const ALLOWED_AUDIO_EXTS = new Set([".webm", ".m4a", ".wav", ".mp3", ".ogg", ".mp4", ".mov"]);
const DEFAULT_WHISPER_MODEL = "mlx-community/whisper-large-v3-turbo";

const TRANSCRIBE_PY = [
  "import json, sys, mlx_whisper",
  "res = mlx_whisper.transcribe(sys.argv[1], path_or_hf_repo=sys.argv[2], language='ru')",
  "print(json.dumps({'text': (res.get('text') or '').strip()}, ensure_ascii=False))",
].join("; ");

function sanitizeExt(originalFilename: string): string {
  const ext = path.extname(originalFilename || "").toLowerCase();
  if (ALLOWED_AUDIO_EXTS.has(ext)) {
    return ext;
  }
  return ".webm";
}

function parseTranscriptStdout(stdout: string): string {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]) as { text?: unknown };
      if (parsed && typeof parsed.text === "string") {
        return parsed.text.trim();
      }
    } catch {
      // Skip non-JSON progress/warning lines
    }
  }

  return lines.join(" ").trim();
}

export class VoiceService {
  constructor(private readonly settingsService: SettingsService) {}

  async transcribeAudio(
    buffer: Buffer,
    originalFilename: string,
  ): Promise<{ text: string; audioPath: string }> {
    if (!buffer || buffer.length === 0) {
      const err = new Error("Пустой аудиофайл") as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }

    const settings = this.settingsService.getSettings();
    const audioDir = path.resolve(settings.workspaceRoot, "studio", "data", "inbox-audio");
    fs.mkdirSync(audioDir, { recursive: true });

    const ext = sanitizeExt(originalFilename);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const token = crypto.randomBytes(4).toString("hex");
    const baseName = `${stamp}-${token}`;
    const audioPath = path.join(audioDir, `${baseName}${ext}`);
    const wavPath = path.join(audioDir, `${baseName}.16k.wav`);

    fs.writeFileSync(audioPath, buffer);

    const model = this.readWhisperModel(settings.reelConfigPath);

    try {
      await execFileAsync(
        "ffmpeg",
        ["-y", "-i", audioPath, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wavPath],
        { timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
      );

      const { stdout } = await execFileAsync(
        "uv",
        ["run", "--with", "mlx-whisper", "python", "-c", TRANSCRIBE_PY, wavPath, model],
        {
          timeout: 5 * 60 * 1000,
          maxBuffer: 10 * 1024 * 1024,
        },
      );

      const text = parseTranscriptStdout(stdout);
      return { text, audioPath };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Ошибка локальной транскрибации: ${message}`);
    } finally {
      try {
        if (fs.existsSync(wavPath)) {
          fs.unlinkSync(wavPath);
        }
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  private readWhisperModel(reelConfigPath: string): string {
    try {
      if (reelConfigPath && fs.existsSync(reelConfigPath)) {
        const parsed = JSON.parse(fs.readFileSync(reelConfigPath, "utf8")) as {
          whisper_model?: unknown;
        };
        if (typeof parsed.whisper_model === "string" && parsed.whisper_model.trim()) {
          return parsed.whisper_model.trim();
        }
      }
    } catch {
      // Fall back to default model
    }
    return DEFAULT_WHISPER_MODEL;
  }
}
