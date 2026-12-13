import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentBackgroundJob,
  ArticleAsset,
  ArticleGoal,
  ArticlePlatform,
  ArticlePublishMeta,
  ContentItem,
  ContentStatus,
  HabrDifficulty,
  HabrFormat,
  HookVariant,
  LintResult,
  PostVersion,
  ProviderStatus,
  PublisherStatusResponse,
  Topic,
  VcCommentsPolicy,
} from "@studio/shared";
import {
  ARTICLE_GOAL_LABELS,
  ARTICLE_PLATFORM_LABELS,
  CONTENT_STATUS_LABELS,
  HABR_AUDIENCES,
  HABR_DIFFICULTY_LABELS,
  HABR_FORMAT_LABELS,
  VC_SUBSITES,
} from "@studio/shared";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Bold,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  Heading2,
  History,
  Image as ImageIcon,
  ImagePlus,
  Italic,
  Loader2,
  LogIn,
  MessageSquare,
  Mic,
  Plus,
  RotateCcw,
  Save,
  Scissors,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { api, revealPath } from "../api/client";
import {
  AgentChatPanel,
  type ExternalChatTrigger,
  type QuickAction,
} from "../components/AgentChatPanel";
import {
  ArticleGoalBadge,
  StatusBadge,
  TypeBadge,
} from "../components/StatusBadge";

interface ArticlesPageProps {
  topics: Topic[];
  items: ContentItem[];
  selectedItemId: string | null;
  onSelectItemId: (id: string | null) => void;
  onRefreshPlan: () => Promise<void>;
  providerStatus: ProviderStatus | null;
  backgroundJobs?: AgentBackgroundJob[];
  onRefreshJobs?: () => Promise<void>;
}

const HABR_STATUS_STEPS: ContentStatus[] = [
  "idea",
  "draft",
  "moderation",
  "published",
];

const VC_STATUS_STEPS: ContentStatus[] = [
  "idea",
  "draft",
  "scheduled",
  "published",
];

const ARTICLE_QUICK_ACTIONS: QuickAction[] = [
  {
    id: "art-livelier",
    label: "Живее",
    prompt:
      "Перепиши статью живее и проще, без канцелярита и штампов, сохранив факты и скриншоты.",
    action: "humanize",
  },
  {
    id: "art-mod",
    label: "Проверка модерации",
    prompt:
      "Проверь статью глазами строгого модератора площадки (для Habr — Песочница и правила ред. 08.07.2026: §1 самопиар/Telegram-ссылки, §2 жалобы на сервисы в заголовке и тексте, §3 типографика/абзацы 3-5 предложений/списки < 50%/спойлеры для длинного кода/без <cut />, §4 признаки ИИ/GigaCheck и наличие реальных технических артефактов; для VC.ru — политика коммерческих аккаунтов). Выдай конкретный список рисков и как их убрать.",
    action: "chat",
  },
  {
    id: "art-cut",
    label: "Усилить лид",
    prompt:
      "Предложи более сильные первые 2 абзаца (лид), чтобы читатель сразу зацепился и раскрыл статью.",
    action: "draft_article",
  },
];

function countWords(text: string): number {
  return text
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/<cut\s*\/?>/gi, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function estimateReadMinutes(words: number): number {
  return Math.max(1, Math.round(words / 180));
}

function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function extractClarifications(text: string): string[] {
  const matches: string[] = [];
  const seen = new Set<string>();
  const re = /\[уточнить:\s*([^\]]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const q = m[1].trim();
    if (q && !seen.has(q)) {
      seen.add(q);
      matches.push(q);
    }
  }
  return matches;
}

function prepareMarkdownForHabr(body: string): string {
  return body
    .replace(/\n*<cut\s*\/?>\n*/gi, "\n\n")
    .replace(
      /!\[([^\]]*)\]\(asset:([^)]+)\)/g,
      (_m, alt: string, fileName: string) =>
        `![${alt || fileName}](${fileName}) <!-- Вставить скриншот: ${fileName} -->`,
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function inlineMdToHtml(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/\*([^*\n]+)\*/g, "<i>$1</i>")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
}

function isMdTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(trimmed);
}

function parseMdTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function stripInlineMd(text: string): string {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1 ($2)");
}

function markdownToVcHtml(body: string): string {
  const lines = body.replace(/<cut\s*\/?>/gi, "").split("\n");
  const out: string[] = [];
  let listKind: "ul" | "ol" | null = null;
  let codeBuf: string[] | null = null;

  const closeList = () => {
    if (listKind) {
      out.push(listKind === "ul" ? "</ul>" : "</ol>");
      listKind = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();

    if (line.startsWith("```")) {
      closeList();
      if (codeBuf === null) {
        codeBuf = [];
      } else {
        out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
        codeBuf = null;
      }
      continue;
    }
    if (codeBuf !== null) {
      codeBuf.push(raw);
      continue;
    }

    if (!line) {
      closeList();
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      closeList();
      continue;
    }

    // Markdown table -> clean structured bullet list (VC.ru editor breaks raw | ... | pipes)
    if (line.includes("|") && i + 1 < lines.length && isMdTableSeparator(lines[i + 1])) {
      closeList();
      const headers = parseMdTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes("|")) {
        const parsed = parseMdTableRow(lines[i]);
        if (parsed.some(Boolean)) {
          rows.push(parsed);
        }
        i++;
      }
      i--; // compensate for loop increment

      if (rows.length > 0) {
        out.push("<ul>");
        for (const row of rows) {
          const titleCell = row[0] || "";
          const restPairs: string[] = [];
          for (let c = 1; c < row.length; c++) {
            const val = row[c];
            if (!val) continue;
            const colHead = headers[c] ? `<i>${inlineMdToHtml(headers[c])}</i>: ` : "";
            restPairs.push(`${colHead}${inlineMdToHtml(val)}`);
          }
          if (restPairs.length === 0) {
            out.push(`<li><b>${inlineMdToHtml(titleCell)}</b></li>`);
          } else {
            out.push(
              `<li><b>${inlineMdToHtml(titleCell)}</b>: ${restPairs.join("; ")}</li>`,
            );
          }
        }
        out.push("</ul>");
      }
      continue;
    }

    const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      closeList();
      const target = imgMatch[2].trim();
      const fileName = target.startsWith("asset:") ? target.slice(6) : target;
      out.push(`<p><i>[Картинка: ${escapeHtml(fileName)}]</i></p>`);
      continue;
    }
    if (line.startsWith("### ")) {
      closeList();
      out.push(`<h3>${inlineMdToHtml(line.slice(4))}</h3>`);
      continue;
    }
    if (line.startsWith("## ")) {
      closeList();
      out.push(`<h2>${inlineMdToHtml(line.slice(3))}</h2>`);
      continue;
    }
    if (line.startsWith("# ")) {
      closeList();
      out.push(`<h2>${inlineMdToHtml(line.slice(2))}</h2>`);
      continue;
    }
    if (line.startsWith("- ") || line.startsWith("* ")) {
      if (listKind !== "ul") {
        closeList();
        out.push("<ul>");
        listKind = "ul";
      }
      out.push(`<li>${inlineMdToHtml(line.slice(2))}</li>`);
      continue;
    }
    const olMatch = line.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listKind !== "ol") {
        closeList();
        out.push("<ol>");
        listKind = "ol";
      }
      out.push(`<li>${inlineMdToHtml(olMatch[1])}</li>`);
      continue;
    }
    if (line.startsWith("> ")) {
      closeList();
      out.push(`<blockquote>${inlineMdToHtml(line.slice(2))}</blockquote>`);
      continue;
    }
    closeList();
    out.push(`<p>${inlineMdToHtml(line)}</p>`);
  }
  if (codeBuf !== null && codeBuf.length > 0) {
    out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
  }
  closeList();
  return out.join("\n");
}

function markdownToVcPlain(body: string): string {
  const lines = body.replace(/<cut\s*\/?>/gi, "").split("\n");
  const out: string[] = [];
  let inCode = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (line.startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      out.push(raw);
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && isMdTableSeparator(lines[i + 1])) {
      const headers = parseMdTableRow(line);
      i += 2;
      while (i < lines.length && lines[i].trim().includes("|")) {
        const row = parseMdTableRow(lines[i]);
        if (row.some(Boolean)) {
          const titleCell = stripInlineMd(row[0] || "");
          const parts: string[] = [];
          for (let c = 1; c < row.length; c++) {
            if (!row[c]) continue;
            const head = headers[c] ? `${stripInlineMd(headers[c])}: ` : "";
            parts.push(`${head}${stripInlineMd(row[c])}`);
          }
          out.push(parts.length > 0 ? `• ${titleCell} — ${parts.join(" | ")}` : `• ${titleCell}`);
        }
        i++;
      }
      i--;
      continue;
    }
    const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      const target = imgMatch[2].trim();
      const fileName = target.startsWith("asset:") ? target.slice(6) : target;
      out.push(`[Картинка: ${fileName}]`);
      continue;
    }
    if (/^#{1,3}\s+/.test(line)) {
      out.push(stripInlineMd(line.replace(/^#{1,3}\s+/, "")));
      continue;
    }
    out.push(stripInlineMd(raw));
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function copyArticleForPlatform(
  body: string,
  platform: ArticlePlatform,
): Promise<void> {
  if (platform === "habr") {
    const md = prepareMarkdownForHabr(body);
    await navigator.clipboard.writeText(md);
    return;
  }

  const plain = markdownToVcPlain(body);
  const html = markdownToVcHtml(body);

  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([plain], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
      return;
    } catch {
      // Fallback to plain text
    }
  }
  await navigator.clipboard.writeText(plain);
}

async function copyAssetImageToClipboard(asset: ArticleAsset): Promise<void> {
  if (window.studioNative?.writeClipboardImage && asset.filePath) {
    const res = await window.studioNative.writeClipboardImage(asset.filePath);
    if (res.ok) return;
  }
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    const resp = await fetch(asset.url);
    if (!resp.ok) throw new Error("Не удалось загрузить файл");
    const blob = await resp.blob();
    const pngBlob =
      blob.type === "image/png" ? blob : await convertBlobToPng(blob);
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": pngBlob }),
    ]);
    return;
  }
  throw new Error("Копирование картинок недоступно в этом браузере");
}

async function convertBlobToPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return blob;
  ctx.drawImage(bitmap, 0, 0);
  return await new Promise<Blob>((resolve) =>
    canvas.toBlob((out) => resolve(out || blob), "image/png"),
  );
}

function renderInlinePreview(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let k = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={k++} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      parts.push(
        <em key={k++} className="italic text-slate-200">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code
          key={k++}
          className="px-1.5 py-0.5 rounded bg-slate-900 text-teal-300 font-mono text-[12px]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("[")) {
      const m = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (m) {
        parts.push(
          <span key={k++} className="text-sky-400 underline">
            {m[1]}
          </span>,
        );
      } else {
        parts.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function ArticlePreview({
  title,
  body,
  platform,
  hubs,
  assets,
  onCopyAsset,
}: {
  title: string;
  body: string;
  platform: ArticlePlatform;
  hubs: string;
  assets: ArticleAsset[];
  onCopyAsset?: (asset: ArticleAsset) => void;
}) {
  const assetsByName = useMemo(() => {
    const map = new Map<string, ArticleAsset>();
    for (const a of assets) {
      map.set(a.fileName, a);
    }
    return map;
  }, [assets]);

  const blocks = useMemo(() => {
    const lines = body.split("\n");
    const rendered: React.ReactNode[] = [];
    let codeBuf: string[] | null = null;
    let listBuf: string[] = [];
    let listKind: "ul" | "ol" = "ul";
    let keyIdx = 0;

    const flushList = () => {
      if (listBuf.length === 0) return;
      if (listKind === "ol") {
        rendered.push(
          <ol key={`ol-${keyIdx++}`} className="list-decimal pl-5 space-y-1.5 text-[14.5px] text-slate-200">
            {listBuf.map((li, i) => (
              <li key={i}>{renderInlinePreview(li)}</li>
            ))}
          </ol>,
        );
      } else {
        rendered.push(
          <ul key={`ul-${keyIdx++}`} className="list-disc pl-5 space-y-1.5 text-[14.5px] text-slate-200">
            {listBuf.map((li, i) => (
              <li key={i}>{renderInlinePreview(li)}</li>
            ))}
          </ul>,
        );
      }
      listBuf = [];
    };

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();
      if (trimmed.startsWith("```")) {
        flushList();
        if (codeBuf === null) {
          codeBuf = [];
        } else {
          rendered.push(
            <pre
              key={`code-${keyIdx++}`}
              className="rounded-xl bg-[#090f1d] border border-white/[0.08] p-3.5 overflow-x-auto text-xs font-mono text-slate-200 leading-relaxed"
            >
              <code>{codeBuf.join("\n")}</code>
            </pre>,
          );
          codeBuf = null;
        }
        continue;
      }

      if (codeBuf !== null) {
        codeBuf.push(rawLine);
        continue;
      }

      if (!trimmed) {
        flushList();
        continue;
      }

      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        flushList();
        rendered.push(<hr key={`hr-${keyIdx++}`} className="border-white/[0.08] my-2" />);
        continue;
      }

      if (trimmed.includes("|") && i + 1 < lines.length && isMdTableSeparator(lines[i + 1])) {
        flushList();
        const headers = parseMdTableRow(trimmed);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim().includes("|")) {
          const parsed = parseMdTableRow(lines[i]);
          if (parsed.some(Boolean)) rows.push(parsed);
          i++;
        }
        i--;
        rendered.push(
          <div
            key={`tbl-${keyIdx++}`}
            className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#0b1222]"
          >
            <table className="w-full text-left text-[13px] border-collapse">
              <thead>
                <tr className="border-b border-white/[0.08] bg-[#131e33]">
                  {headers.map((h, hi) => (
                    <th key={hi} className="px-3 py-2 font-semibold text-slate-200">
                      {renderInlinePreview(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, ri) => (
                  <tr key={ri} className="border-b border-white/[0.05] last:border-b-0">
                    {r.map((cell, ci) => (
                      <td
                        key={ci}
                        className={`px-3 py-2 align-top text-slate-300 ${ci === 0 ? "font-medium text-white" : ""}`}
                      >
                        {renderInlinePreview(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }

      if (/^<cut\s*\/?>$/i.test(trimmed)) {
        flushList();
        rendered.push(
          <div
            key={`cut-${keyIdx++}`}
            className="flex items-center gap-3 py-1 text-[11px] font-mono text-teal-400"
          >
            <span className="flex-1 h-px bg-teal-500/35" />
            <span>&lt;cut /&gt; — граница превью в ленте Habr</span>
            <span className="flex-1 h-px bg-teal-500/35" />
          </div>,
        );
        continue;
      }

      const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (imgMatch) {
        flushList();
        const alt = imgMatch[1];
        const target = imgMatch[2].trim();
        const fileName = target.startsWith("asset:") ? target.slice(6) : target;
        const found = assetsByName.get(fileName);
        rendered.push(
          <figure
            key={`img-${keyIdx++}`}
            className="rounded-xl border border-white/[0.08] bg-[#0b1222] overflow-hidden"
          >
            {found ? (
              <img
                src={found.url}
                alt={alt || found.caption || found.fileName}
                className="w-full max-h-[420px] object-contain bg-black/30"
              />
            ) : (
              <div className="px-4 py-6 text-center text-xs text-slate-400">
                Скриншот не найден: {fileName}
              </div>
            )}
            <figcaption className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs text-slate-400 border-t border-white/[0.06]">
              <span className="truncate">{alt || found?.caption || fileName}</span>
              {found && onCopyAsset && (
                <button
                  type="button"
                  onClick={() => onCopyAsset(found)}
                  className="inline-flex items-center gap-1 shrink-0 px-2 py-0.5 rounded bg-[#162440] hover:bg-[#22365c] text-[11px] text-slate-200 cursor-pointer"
                >
                  <Copy className="h-3 w-3" />
                  Копировать PNG
                </button>
              )}
            </figcaption>
          </figure>,
        );
        continue;
      }

      if (trimmed.startsWith("### ")) {
        flushList();
        rendered.push(
          <h3 key={`h3-${keyIdx++}`} className="text-base font-semibold text-white pt-2">
            {renderInlinePreview(trimmed.slice(4))}
          </h3>,
        );
        continue;
      }

      if (trimmed.startsWith("## ")) {
        flushList();
        rendered.push(
          <h2 key={`h2-${keyIdx++}`} className="text-lg font-bold text-white pt-3">
            {renderInlinePreview(trimmed.slice(3))}
          </h2>,
        );
        continue;
      }

      if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
        if (listBuf.length > 0 && listKind !== "ul") flushList();
        listKind = "ul";
        listBuf.push(trimmed.slice(2));
        continue;
      }

      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        if (listBuf.length > 0 && listKind !== "ol") flushList();
        listKind = "ol";
        listBuf.push(olMatch[1]);
        continue;
      }

      if (trimmed.startsWith("> ")) {
        flushList();
        rendered.push(
          <blockquote
            key={`q-${keyIdx++}`}
            className="border-l-2 border-amber-400/70 pl-3.5 py-0.5 text-[14px] text-slate-300 italic"
          >
            {renderInlinePreview(trimmed.slice(2))}
          </blockquote>,
        );
        continue;
      }

      flushList();
      rendered.push(
        <p key={`p-${keyIdx++}`} className="text-[14.5px] leading-relaxed text-slate-200">
          {renderInlinePreview(trimmed)}
        </p>,
      );
    }

    flushList();
    return rendered;
  }, [body, assetsByName, onCopyAsset]);

  return (
    <div
      data-testid="article-preview"
      className="max-w-3xl mx-auto py-6 px-6 space-y-4"
    >
      <div className="flex items-center gap-2 text-xs text-slate-400">
        <span
          className={`px-2 py-0.5 rounded-md font-medium border ${
            platform === "habr"
              ? "bg-teal-500/15 border-teal-500/30 text-teal-300"
              : "bg-rose-500/15 border-rose-500/30 text-rose-300"
          }`}
        >
          {ARTICLE_PLATFORM_LABELS[platform]}
        </span>
        {hubs && <span className="truncate">{hubs}</span>}
      </div>
      <h1 className="text-2xl font-bold text-white leading-tight">
        {title || "Без заголовка"}
      </h1>
      <div className="space-y-3.5 pt-2">
        {blocks.length > 0 ? (
          blocks
        ) : (
          <p className="text-sm text-slate-500">Текст статьи пока пуст.</p>
        )}
      </div>
    </div>
  );
}

export function ArticlesPage({
  topics,
  items,
  selectedItemId,
  onSelectItemId,
  onRefreshPlan,
  providerStatus,
  backgroundJobs = [],
  onRefreshJobs,
}: ArticlesPageProps) {
  const articleItems = useMemo(
    () => items.filter((i) => i.type === "article"),
    [items],
  );

  const [platformFilter, setPlatformFilter] = useState<"all" | ArticlePlatform>(
    "all",
  );
  const [showArchive, setShowArchive] = useState(false);

  const visibleList = useMemo(() => {
    return articleItems
      .filter((i) => (showArchive ? true : i.status !== "published"))
      .filter((i) =>
        platformFilter === "all" ? true : (i.platform ?? "vc") === platformFilter,
      )
      .sort((a, b) => {
        const aDate = a.date || "9999-99-99";
        const bDate = b.date || "9999-99-99";
        if (aDate !== bDate) return aDate.localeCompare(bDate);
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [articleItems, showArchive, platformFilter]);

  const activeItem = useMemo(() => {
    if (selectedItemId) {
      const exact = articleItems.find((i) => i.id === selectedItemId);
      if (exact) return exact;
    }
    return visibleList[0] ?? articleItems[0] ?? null;
  }, [articleItems, visibleList, selectedItemId]);

  // Editor state
  const [title, setTitle] = useState("");
  const [platform, setPlatform] = useState<ArticlePlatform>("vc");
  const [articleGoal, setArticleGoal] = useState<ArticleGoal>("case");
  const [hubs, setHubs] = useState("");
  const [status, setStatus] = useState<ContentStatus>("idea");
  const [date, setDate] = useState("");
  const [notes, setNotes] = useState("");
  const [body, setBody] = useState("");
  const [publishMeta, setPublishMeta] = useState<ArticlePublishMeta>({
    language: "ru",
    audience: "",
    keywords: "",
    pubFormat: "",
    difficulty: "",
    isTranslation: false,
    leadText: "",
    readMoreText: "Читать далее",
    coverHint: "",
  });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  // Panels & Progressive Disclosure
  const [notesOpen, setNotesOpen] = useState(true);
  const [viewTab, setViewTab] = useState<"edit" | "preview" | "publish">("edit");
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [autoIllustrations, setAutoIllustrations] = useState<boolean>(true);
  const [chatOpen, setChatOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<PostVersion[]>([]);
  const [copied, setCopied] = useState(false);
  const [customRefineText, setCustomRefineText] = useState("");
  const [clarificationAnswers, setClarificationAnswers] = useState<
    Record<string, string>
  >({});
  const [titleVariants, setTitleVariants] = useState<HookVariant[] | null>(null);

  // Assets (Screenshots)
  const [assets, setAssets] = useState<ArticleAsset[]>([]);
  const [assetsDir, setAssetsDir] = useState<string>("");
  const [uploadingAssets, setUploadingAssets] = useState(false);
  const [dragOverAssets, setDragOverAssets] = useState(false);
  const [captionDrafts, setCaptionDrafts] = useState<Record<string, string>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Voice recording directly into Notes
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  // Linter
  const [lintResult, setLintResult] = useState<LintResult | null>(null);
  const [lintLoading, setLintLoading] = useState(false);
  const [lintOpen, setLintOpen] = useState(false);

  // Notice
  const [notice, setNotice] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);

  // Local browser publisher (VC.ru / future Habr, TG, Reels)
  const [publisherStatus, setPublisherStatus] = useState<PublisherStatusResponse | null>(null);
  const [publishingVc, setPublishingVc] = useState(false);

  const refreshPublisherStatus = useCallback(() => {
    void api
      .getPublisherStatus()
      .then(setPublisherStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshPublisherStatus();
  }, [refreshPublisherStatus]);

  const showNotice = useCallback((kind: "ok" | "err", text: string) => {
    setNotice({ kind, text });
    window.setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 3500);
  }, []);

  const handleOpenVcLogin = useCallback(async () => {
    try {
      const res = await api.openPublisherLogin("vc");
      showNotice("ok", res.message);
      window.setTimeout(() => refreshPublisherStatus(), 3000);
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось открыть окно VC.ru",
      );
    }
  }, [refreshPublisherStatus, showNotice]);

  const handleCreateVcDraft = useCallback(async () => {
    if (!activeItem || publishingVc) return;
    if (!body.trim()) {
      showNotice("err", "Текст статьи пуст");
      return;
    }
    setPublishingVc(true);
    try {
      if (dirty) {
        await api.updateItem(activeItem.id, {
          title: title.trim() || "Без заголовка",
          platform,
          articleGoal,
          hubs: hubs.trim(),
          publishMeta,
          status,
          date: date.trim() || null,
          notes,
          body,
        });
        setDirty(false);
        await onRefreshPlan();
      }
      const res = await api.createVcDraft({
        itemId: activeItem.id,
        subsite: publishMeta.vcSubsite || hubs.split(",")[0]?.trim() || "AI",
        comments: publishMeta.vcComments || "all",
      });
      refreshPublisherStatus();
      showNotice(res.ok ? "ok" : "err", res.message);
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось собрать черновик в VC.ru",
      );
    } finally {
      setPublishingVc(false);
    }
  }, [
    activeItem,
    articleGoal,
    body,
    date,
    dirty,
    hubs,
    notes,
    onRefreshPlan,
    platform,
    publishMeta,
    publishingVc,
    refreshPublisherStatus,
    showNotice,
    status,
    title,
  ]);

  // Sync local state when switching article
  const lastLoadedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeItem) {
      lastLoadedIdRef.current = null;
      return;
    }
    const isNewItem = lastLoadedIdRef.current !== activeItem.id;
    lastLoadedIdRef.current = activeItem.id;

    if (isNewItem || !dirty) {
      setTitle(activeItem.title);
      setPlatform(activeItem.platform ?? "vc");
      setArticleGoal(activeItem.articleGoal ?? "case");
      setHubs(activeItem.hubs ?? "");
      setStatus(activeItem.status);
      setDate(activeItem.date ?? "");
      setNotes(activeItem.notes ?? "");
      setBody(activeItem.body ?? "");
      setPublishMeta({
        language: activeItem.publishMeta?.language ?? "ru",
        audience: activeItem.publishMeta?.audience ?? "",
        keywords: activeItem.publishMeta?.keywords ?? "",
        pubFormat: activeItem.publishMeta?.pubFormat ?? "",
        difficulty: activeItem.publishMeta?.difficulty ?? "",
        isTranslation: Boolean(activeItem.publishMeta?.isTranslation),
        leadText: activeItem.publishMeta?.leadText ?? "",
        readMoreText:
          activeItem.publishMeta?.readMoreText ??
          ((activeItem.platform ?? "vc") === "habr" ? "Читать далее" : ""),
        coverHint: activeItem.publishMeta?.coverHint ?? "",
      });
      setDirty(false);
      if (isNewItem) {
        setNotesOpen(!activeItem.body?.trim());
        setTitleVariants(null);
        setClarificationAnswers({});
        setLintResult(null);
      }
    }
  }, [activeItem, dirty]);

  // Load assets & versions for active article
  const loadAssets = useCallback(async (itemId: string) => {
    try {
      const res = await api.getArticleAssets(itemId);
      setAssets(res.assets);
      setAssetsDir(res.assetsDir);
      const drafts: Record<string, string> = {};
      for (const a of res.assets) drafts[a.id] = a.caption;
      setCaptionDrafts(drafts);
    } catch {
      setAssets([]);
    }
  }, []);

  const loadVersions = useCallback(async (itemId: string) => {
    try {
      const list = await api.getPostVersions(itemId);
      setVersions(list);
    } catch {
      setVersions([]);
    }
  }, []);

  useEffect(() => {
    if (!activeItem) {
      setAssets([]);
      setVersions([]);
      return;
    }
    void loadAssets(activeItem.id);
    void loadVersions(activeItem.id);
  }, [activeItem?.id, loadAssets, loadVersions]);

  // Cleanup recorder on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        mediaRecorderRef.current.stop();
      }
    };
  }, []);

  // Track background jobs for this article
  const activeJob = useMemo(() => {
    if (!activeItem) return null;
    return (
      backgroundJobs.find(
        (j) =>
          j.itemId === activeItem.id &&
          j.status === "running" &&
          (j.kind === "article_pipeline" ||
            j.kind === "article_refine" ||
            j.kind === "article_titles" ||
            j.kind === "article_publish_meta" ||
            j.kind === "article_illustrations"),
      ) ?? null
    );
  }, [backgroundJobs, activeItem]);

  const seenCompletedJobsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!activeItem) return;
    const finished = backgroundJobs.filter(
      (j) =>
        j.itemId === activeItem.id &&
        (j.status === "success" || j.status === "error") &&
        !seenCompletedJobsRef.current.has(j.id) &&
        (j.kind === "article_pipeline" ||
          j.kind === "article_refine" ||
          j.kind === "article_titles" ||
          j.kind === "article_publish_meta" ||
          j.kind === "article_illustrations"),
    );
    for (const job of finished) {
      seenCompletedJobsRef.current.add(job.id);
      if (job.status === "error") {
        showNotice("err", job.error || "Ошибка генерации статьи. Попробуй ещё раз.");
        continue;
      }
      if (job.kind === "article_titles" && job.hooks?.length) {
        setTitleVariants(job.hooks);
      } else if (job.kind === "article_publish_meta") {
        if (job.resultText) {
          try {
            const parsed = JSON.parse(job.resultText) as {
              hubs?: string;
              publishMeta?: ArticlePublishMeta;
            };
            if (parsed.hubs) setHubs(parsed.hubs);
            if (parsed.publishMeta) {
              setPublishMeta((prev) => ({ ...prev, ...parsed.publishMeta }));
            }
          } catch {
            // fallback to refreshPlan below
          }
        }
        setDirty(false);
        void onRefreshPlan();
        showNotice("ok", "Настройки публикации заполнены");
      } else if (job.kind === "article_illustrations") {
        if (job.resultText) {
          setBody(job.resultText);
          setDirty(false);
        }
        void loadAssets(activeItem.id);
        void loadVersions(activeItem.id);
        void onRefreshPlan();
        showNotice("ok", job.stage || "Иллюстрации готовы и вшиты в статью");
      } else if (job.resultText) {
        setBody(job.resultText);
        setDirty(false);
        setNotesOpen(false);
        if (job.lintResult) setLintResult(job.lintResult);
        void loadAssets(activeItem.id);
        void loadVersions(activeItem.id);
        void onRefreshPlan();
        showNotice("ok", "Статья собрана");
      }
    }
  }, [backgroundJobs, activeItem, loadAssets, loadVersions, onRefreshPlan, showNotice]);

  // Live lint (debounced) — includes deterministic Habr compliance rules when platform === "habr"
  useEffect(() => {
    const trimmed = body.trim();
    if (!trimmed) {
      setLintResult(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      setLintLoading(true);
      try {
        const res = await api.checkLinter(trimmed, { platform, title });
        setLintResult(res);
      } catch {
        // ignore transient errors
      } finally {
        setLintLoading(false);
      }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [body, platform, title]);

  const handleSave = useCallback(async () => {
    if (!activeItem) return;
    setSaving(true);
    try {
      await api.updateItem(activeItem.id, {
        title: title.trim() || activeItem.title,
        platform,
        articleGoal,
        hubs: hubs.trim(),
        publishMeta,
        status,
        date: date.trim() || null,
        notes,
        body,
      });
      setDirty(false);
      await onRefreshPlan();
      showNotice("ok", "Сохранено");
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось сохранить",
      );
    } finally {
      setSaving(false);
    }
  }, [
    activeItem,
    title,
    platform,
    articleGoal,
    hubs,
    publishMeta,
    status,
    date,
    notes,
    body,
    onRefreshPlan,
    showNotice,
  ]);

  // Cmd+S / Cmd+Shift+C shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      } else if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "c"
      ) {
        e.preventDefault();
        if (body.trim()) {
          void copyArticleForPlatform(body, platform).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
          });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave, body, platform]);

  const handleCreateArticle = async () => {
    const defaultTopic =
      topics.find((t) => t.id === "articles")?.id ||
      topics[0]?.id ||
      "general";
    const nextPlatform: ArticlePlatform =
      platformFilter === "habr" ? "habr" : "vc";
    try {
      const created = await api.createItem({
        title: nextPlatform === "habr" ? "Новая статья на Habr" : "Новая статья на VC.ru",
        type: "article",
        topicId: defaultTopic,
        status: "idea",
        platform: nextPlatform,
        articleGoal: "case",
        hubs: nextPlatform === "habr" ? "Искусственный интеллект" : "ИИ",
        body: "",
      });
      await onRefreshPlan();
      onSelectItemId(created.id);
      setNotesOpen(true);
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось создать статью",
      );
    }
  };

  // Voice dictation directly into notes
  const startVoice = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      showNotice("err", "Запись с микрофона недоступна");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setRecording(false);
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        if (blob.size < 100) return;
        setTranscribing(true);
        try {
          const res = await api.transcribeVoice(blob, "article-idea.webm");
          if (res.text.trim()) {
            setNotes((prev) =>
              prev.trim() ? `${prev.trim()}\n\n${res.text.trim()}` : res.text.trim(),
            );
            setDirty(true);
            setNotesOpen(true);
            showNotice("ok", "Голос расшифрован в набросок");
          }
        } catch (err) {
          showNotice(
            "err",
            err instanceof Error ? err.message : "Ошибка расшифровки",
          );
        } finally {
          setTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      setRecSeconds(0);
      setRecording(true);
      recorder.start();
      timerRef.current = window.setInterval(() => {
        setRecSeconds((s) => s + 1);
      }, 1000);
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Нет доступа к микрофону",
      );
    }
  };

  const stopVoice = () => {
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      mediaRecorderRef.current.stop();
    }
  };

  // Screenshot upload (file picker, drag-and-drop, global Cmd+V clipboard paste)
  const uploadFiles = useCallback(
    async (files: File[], opts?: { insertAtCursor?: boolean }) => {
      if (!activeItem || files.length === 0) return;
      const images = files.filter(
        (f) =>
          f.type.startsWith("image/") ||
          /\.(png|jpe?g|webp|gif)$/i.test(f.name),
      );
      if (images.length === 0) {
        showNotice("err", "Поддерживаются только изображения (PNG, JPG, WebP)");
        return;
      }
      setUploadingAssets(true);
      try {
        const res = await api.uploadArticleAssets(activeItem.id, images);
        setAssets(res.assets);
        setAssetsDir(res.assetsDir);
        const drafts: Record<string, string> = {};
        for (const a of res.assets) drafts[a.id] = a.caption;
        setCaptionDrafts(drafts);

        if (opts?.insertAtCursor && res.added.length > 0) {
          const snippets = res.added
            .map((a) => `![${a.caption || "Скриншот"}](asset:${a.fileName})`)
            .join("\n\n");
          const el = textareaRef.current;
          const start = el?.selectionStart ?? body.length;
          const end = el?.selectionEnd ?? body.length;
          const prefix =
            start > 0 && !body.slice(0, start).endsWith("\n\n")
              ? body.slice(0, start).endsWith("\n")
                ? "\n"
                : "\n\n"
              : "";
          const suffix =
            end < body.length && !body.slice(end).startsWith("\n")
              ? "\n\n"
              : "\n";
          const nextBody =
            body.slice(0, start) + prefix + snippets + suffix + body.slice(end);
          setBody(nextBody);
          try {
            await api.updateItem(activeItem.id, { body: nextBody });
            setDirty(false);
            await onRefreshPlan();
            showNotice(
              "ok",
              res.added.length === 1
                ? "Скриншот вставлен и сохранён"
                : `Вставлено и сохранено скриншотов: ${res.added.length}`,
            );
          } catch {
            setDirty(true);
            showNotice("ok", "Скриншот вставлен в текст");
          }
          window.setTimeout(() => {
            if (!el) return;
            el.focus();
            const pos = start + prefix.length + snippets.length + suffix.length;
            el.setSelectionRange(pos, pos);
          }, 15);
        } else {
          setNotesOpen(true);
          showNotice(
            "ok",
            res.added.length === 1
              ? "Скриншот сохранён"
              : `Сохранено скриншотов: ${res.added.length}`,
          );
        }
      } catch (err) {
        showNotice(
          "err",
          err instanceof Error ? err.message : "Ошибка загрузки скриншота",
        );
      } finally {
        setUploadingAssets(false);
      }
    },
    [activeItem, body, onRefreshPlan, showNotice],
  );

  // Global paste listener (works anywhere on the article page: editor, notes, preview, or no focus)
  const lastPasteTsRef = useRef<number>(0);
  useEffect(() => {
    if (!activeItem) return;

    const extractClipboardImages = (cd: DataTransfer | null): File[] => {
      if (!cd) return [];
      const found: File[] = [];
      const seen = new Set<string>();
      const pushFile = (f: File | null) => {
        if (!f) return;
        const isImg =
          f.type.startsWith("image/") ||
          /\.(png|jpe?g|webp|gif)$/i.test(f.name);
        if (!isImg) return;
        const key = `${f.name}:${f.size}:${f.type}`;
        if (seen.has(key)) return;
        seen.add(key);
        const safeName =
          f.name && f.name !== "image.png"
            ? f.name
            : `screenshot-${Date.now().toString(36)}.png`;
        found.push(new File([f], safeName, { type: f.type || "image/png" }));
      };
      for (const it of Array.from(cd.items || [])) {
        if (it.kind === "file") pushFile(it.getAsFile());
      }
      for (const f of Array.from(cd.files || [])) {
        pushFile(f);
      }
      return found;
    };

    const onWindowPaste = (e: ClipboardEvent) => {
      const imageFiles = extractClipboardImages(e.clipboardData);
      if (imageFiles.length === 0) return;
      e.preventDefault();
      lastPasteTsRef.current = Date.now();
      const inBodyEditor =
        document.activeElement === textareaRef.current && viewTab === "edit";
      void uploadFiles(imageFiles, { insertAtCursor: inBodyEditor });
    };

    // Electron macOS fallback: when focus is outside inputs, Cmd+V may not fire DOM paste
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "v") return;
      if (!window.studioNative?.readClipboardImage) return;
      const activeEl = document.activeElement;
      const isTextField =
        activeEl instanceof HTMLTextAreaElement ||
        activeEl instanceof HTMLInputElement ||
        (activeEl instanceof HTMLElement && activeEl.isContentEditable);
      if (isTextField) {
        // Let DOM paste fire first; if clipboard has an image but DOM paste didn't catch it, fallback after 40ms
        window.setTimeout(() => {
          if (Date.now() - lastPasteTsRef.current < 200) return;
          void window.studioNative?.readClipboardImage?.().then(async (img) => {
            if (!img?.dataUrl) return;
            const blob = await (await fetch(img.dataUrl)).blob();
            const file = new File(
              [blob],
              `screenshot-${Date.now().toString(36)}.png`,
              { type: "image/png" },
            );
            const inBodyEditor =
              document.activeElement === textareaRef.current &&
              viewTab === "edit";
            void uploadFiles([file], { insertAtCursor: inBodyEditor });
          });
        }, 40);
        return;
      }
      e.preventDefault();
      void window.studioNative.readClipboardImage().then(async (img) => {
        if (!img?.dataUrl) return;
        const blob = await (await fetch(img.dataUrl)).blob();
        const file = new File(
          [blob],
          `screenshot-${Date.now().toString(36)}.png`,
          { type: "image/png" },
        );
        void uploadFiles([file], { insertAtCursor: false });
      });
    };

    window.addEventListener("paste", onWindowPaste);
    window.addEventListener("keydown", onWindowKeyDown);
    return () => {
      window.removeEventListener("paste", onWindowPaste);
      window.removeEventListener("keydown", onWindowKeyDown);
    };
  }, [activeItem, uploadFiles, viewTab]);

  const insertIntoBody = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      setBody((prev) => (prev ? `${prev}\n\n${snippet}` : snippet));
      setDirty(true);
      return;
    }
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const next = body.slice(0, start) + snippet + body.slice(end);
    setBody(next);
    setDirty(true);
    window.setTimeout(() => {
      el.focus();
      const pos = start + snippet.length;
      el.setSelectionRange(pos, pos);
    }, 10);
  };

  const wrapSelection = (before: string, after = before) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const selected = body.slice(start, end) || "текст";
    const next =
      body.slice(0, start) + before + selected + after + body.slice(end);
    setBody(next);
    setDirty(true);
  };

  // AI pipeline actions
  const handleRunPipeline = async () => {
    if (!activeItem) return;
    if (!notes.trim() && !body.trim()) {
      showNotice("err", "Напиши или надиктуй идею в наброске");
      return;
    }
    try {
      await api.runArticlePipeline({
        itemId: activeItem.id,
        ideaText: notes.trim() || body.trim(),
        title: title.trim() || activeItem.title,
        platform,
        articleGoal,
        hubs: hubs.trim(),
        generateIllustrations: autoIllustrations,
        maxIllustrationRounds: 3,
      });
      setDirty(false);
      await onRefreshJobs?.();
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось запустить сборку",
      );
    }
  };

  const handleRunRefine = async (
    mode: "livelier" | "anti_promo" | "deeper" | "weave_assets" | "clarify" | "custom",
    extra?: { instruction?: string; clarifications?: Array<{ question: string; answer: string }> },
  ) => {
    if (!activeItem || !body.trim()) return;
    try {
      const refineRes = await api.runArticleRefine({
        itemId: activeItem.id,
        mode,
        currentBody: body,
        instruction: extra?.instruction,
        clarifications: extra?.clarifications,
        saveToMemory: true,
      });
      if (mode === "custom") setCustomRefineText("");
      if (refineRes.learnedMemories && refineRes.learnedMemories.length > 0) {
        const names = refineRes.learnedMemories.map((m) => m.key).join(", ");
        showNotice("ok", `Запомнил в Память: ${names}`);
      }
      await onRefreshJobs?.();
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось запустить правку",
      );
    }
  };

  const handleRunTitles = async () => {
    if (!activeItem) return;
    try {
      await api.runArticleTitles({
        itemId: activeItem.id,
        currentBody: body.trim() || notes.trim(),
      });
      await onRefreshJobs?.();
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось подобрать заголовки",
      );
    }
  };

  const handleRunIllustrations = async () => {
    if (!activeItem) return;
    if (!body.trim()) {
      showNotice("err", "Сначала собери или напиши текст статьи");
      return;
    }
    try {
      if (dirty) {
        await api.updateItem(activeItem.id, { body, notes, title: title.trim() || activeItem.title });
        setDirty(false);
      }
      await api.runArticleIllustrations({
        itemId: activeItem.id,
        maxRounds: 3,
        maxImages: 3,
      });
      await onRefreshJobs?.();
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось запустить генерацию иллюстраций",
      );
    }
  };

  const handleQuickStatusStep = async (nextStatus: ContentStatus) => {
    if (!activeItem) return;
    setStatus(nextStatus);
    try {
      await api.updateItem(activeItem.id, { status: nextStatus });
      await onRefreshPlan();
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось обновить статус",
      );
    }
  };

  const handleRunPublishMeta = async () => {
    if (!activeItem) return;
    if (!body.trim() && !notes.trim()) {
      showNotice("err", "Сначала напиши текст или набросок статьи");
      return;
    }
    try {
      await api.runArticlePublishMeta({
        itemId: activeItem.id,
        currentBody: body.trim() || notes.trim(),
        platform,
      });
      setDirty(false);
      await onRefreshJobs?.();
    } catch (err) {
      showNotice(
        "err",
        err instanceof Error ? err.message : "Не удалось подобрать настройки",
      );
    }
  };

  const copyFieldValue = (key: string, value: string) => {
    if (!value.trim()) return;
    void navigator.clipboard.writeText(value.trim()).then(() => {
      setCopiedField(key);
      window.setTimeout(() => {
        setCopiedField((curr) => (curr === key ? null : curr));
      }, 1500);
    });
  };

  const updateMeta = (patch: Partial<ArticlePublishMeta>) => {
    setPublishMeta((prev) => ({ ...prev, ...patch }));
    setDirty(true);
  };

  const hasPublishMeta = Boolean(
    publishMeta.audience?.trim() ||
      publishMeta.keywords?.trim() ||
      publishMeta.leadText?.trim() ||
      publishMeta.pubFormat,
  );

  const clarifications = useMemo(() => extractClarifications(body), [body]);
  const wordsCount = useMemo(() => countWords(body), [body]);
  const readMins = useMemo(() => estimateReadMinutes(wordsCount), [wordsCount]);
  const archivedCount = useMemo(
    () => articleItems.filter((i) => i.status === "published").length,
    [articleItems],
  );

  return (
    <div
      data-testid="articles-page"
      className="h-full w-full flex overflow-hidden bg-[#0b1222]"
    >
      {/* Left list of articles */}
      <div className="w-72 shrink-0 h-full border-r border-[#1c2b47] bg-[#0d1629] flex flex-col">
        <div className="px-3.5 py-3 border-b border-[#1c2b47] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-sm font-semibold text-white">Статьи</h1>
            <button
              type="button"
              data-testid="article-new-btn"
              onClick={() => void handleCreateArticle()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Новая
            </button>
          </div>

          <div className="flex items-center gap-1 bg-[#131e33] border border-[#243657] rounded-lg p-0.5 text-[11px]">
            {(
              [
                { id: "all", label: "Все" },
                { id: "vc", label: "VC.ru" },
                { id: "habr", label: "Habr" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`articles-filter-${opt.id}`}
                onClick={() => setPlatformFilter(opt.id)}
                className={`flex-1 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  platformFilter === opt.id
                    ? "bg-[#22355a] text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {archivedCount > 0 && (
            <button
              type="button"
              onClick={() => setShowArchive((v) => !v)}
              className="w-full flex items-center justify-between px-2 py-1 rounded-md text-[11px] text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Archive className="h-3 w-3" />
                Опубликованные
              </span>
              <span className="tabular-nums">{archivedCount}</span>
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
          {visibleList.length === 0 ? (
            <div className="px-3 py-8 text-center space-y-2">
              <p className="text-xs text-slate-400">Статей пока нет</p>
              <button
                type="button"
                onClick={() => void handleCreateArticle()}
                className="px-3 py-1.5 rounded-lg bg-[#1b2b48] hover:bg-[#24385c] text-xs text-slate-200 cursor-pointer"
              >
                Создать статью
              </button>
            </div>
          ) : (
            visibleList.map((item) => {
              const selected = activeItem?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`article-list-item-${item.id}`}
                  onClick={() => onSelectItemId(item.id)}
                  className={`w-full text-left rounded-xl p-2.5 border transition-colors cursor-pointer space-y-1.5 ${
                    selected
                      ? "bg-[#1a2b4b] border-[#36548a] text-white"
                      : "bg-[#111b30] border-transparent hover:border-[#243657] text-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1 min-w-0">
                      <TypeBadge type="article" platform={item.platform ?? "vc"} />
                      <ArticleGoalBadge goal={item.articleGoal} />
                    </div>
                    {item.date && (
                      <span className="text-[10.5px] text-slate-400 tabular-nums shrink-0">
                        {item.date.slice(5, 10)}
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-medium leading-snug line-clamp-2">
                    {item.title}
                  </div>
                  <div className="flex items-center justify-between">
                    <StatusBadge status={item.status} />
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Main Workspace */}
      {!activeItem ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 text-slate-400">
          <BookOpen className="h-8 w-8 text-slate-600" />
          <p className="text-sm">Выбери статью или создай новую</p>
          <button
            type="button"
            onClick={() => void handleCreateArticle()}
            className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold cursor-pointer"
          >
            Создать статью
          </button>
        </div>
      ) : (
        <div className="flex-1 min-w-0 h-full flex overflow-hidden">
          <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
            {/* Top metadata header */}
            <div className="px-5 py-3 border-b border-[#1c2b47] bg-[#0e172a] space-y-2.5 shrink-0">
              <div className="flex items-center gap-2">
                <input
                  data-testid="article-title-input"
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="Заголовок статьи..."
                  className="flex-1 min-w-0 bg-transparent text-base font-semibold text-white placeholder:text-slate-500 outline-none"
                />

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-testid="article-open-assets-btn"
                    onClick={() => {
                      void api
                        .openArticleAssetsFolder(activeItem.id)
                        .then((r) => {
                          setAssetsDir(r.assetsDir);
                          showNotice("ok", "Папка открыта");
                        })
                        .catch(() => {
                          if (assetsDir) void revealPath(assetsDir);
                        });
                    }}
                    title={assetsDir || "Открыть папку иллюстраций и скриншотов"}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#131e33] hover:bg-[#1e3156] border border-[#243657] text-xs font-medium text-slate-200 cursor-pointer"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-amber-400" />
                    Папка{assets.length > 0 ? ` (${assets.length})` : ""}
                  </button>

                  <button
                    type="button"
                    data-testid="article-copy-btn"
                    disabled={!body.trim()}
                    onClick={() => {
                      void copyArticleForPlatform(body, platform).then(() => {
                        setCopied(true);
                        showNotice(
                          "ok",
                          platform === "habr"
                            ? "Скопировано для Habr"
                            : assets.length > 0
                              ? "Скопировано для VC.ru — картинки в «Папка» или «Копировать PNG»"
                              : "Скопировано для VC.ru",
                        );
                        window.setTimeout(() => setCopied(false), 1800);
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#162440] hover:bg-[#1e3156] border border-[#29406b] text-xs font-medium text-slate-200 disabled:opacity-40 cursor-pointer"
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {platform === "habr" ? "Для Habr" : "Для VC.ru"}
                  </button>

                  {platform === "vc" && (
                    <button
                      type="button"
                      data-testid="article-publish-vc-btn"
                      disabled={!body.trim() || publishingVc}
                      onClick={() => void handleCreateVcDraft()}
                      title="Собрать черновик с картинками в локальном окне VC.ru"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-600/85 hover:bg-rose-500 border border-rose-400/30 text-xs font-semibold text-white disabled:opacity-40 cursor-pointer"
                    >
                      {publishingVc ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      В VC.ru
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="article-save-btn"
                    disabled={saving || !dirty}
                    onClick={() => void handleSave()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-[#1a2844] disabled:text-slate-500 text-slate-950 text-xs font-semibold cursor-pointer"
                  >
                    {saving ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    Сохранить
                  </button>

                  <button
                    type="button"
                    data-testid="article-versions-btn"
                    onClick={() => setVersionsOpen((v) => !v)}
                    className={`p-1.5 rounded-lg border text-xs cursor-pointer ${
                      versionsOpen
                        ? "bg-[#22355a] border-[#38578f] text-white"
                        : "bg-[#131e33] border-[#243657] text-slate-400 hover:text-white"
                    }`}
                    title="История версий"
                  >
                    <History className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    data-testid="article-chat-toggle"
                    onClick={() => setChatOpen((v) => !v)}
                    className={`p-1.5 rounded-lg border text-xs cursor-pointer ${
                      chatOpen
                        ? "bg-blue-600/25 border-blue-500/40 text-blue-300"
                        : "bg-[#131e33] border-[#243657] text-slate-400 hover:text-white"
                    }`}
                    title="Чат с ИИ"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Compact meta controls */}
              <div className="flex items-center gap-2 flex-wrap text-xs">
                <div className="inline-flex rounded-lg bg-[#131e33] border border-[#243657] p-0.5">
                  {(["vc", "habr"] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      data-testid={`article-platform-${p}`}
                      onClick={() => {
                        setPlatform(p);
                        setDirty(true);
                      }}
                      className={`px-2.5 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
                        platform === p
                          ? p === "habr"
                            ? "bg-teal-600 text-white"
                            : "bg-rose-600 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {ARTICLE_PLATFORM_LABELS[p]}
                    </button>
                  ))}
                </div>

                <select
                  data-testid="article-goal-select"
                  value={articleGoal}
                  onChange={(e) => {
                    setArticleGoal(e.target.value as ArticleGoal);
                    setDirty(true);
                  }}
                  className="studio-input px-2 py-1 text-xs"
                >
                  {(["useful", "case", "native_promo"] as const).map((g) => (
                    <option key={g} value={g}>
                      {ARTICLE_GOAL_LABELS[g]}
                    </option>
                  ))}
                </select>

                <div
                  data-testid="article-status-stepper"
                  className="inline-flex items-center rounded-lg bg-[#131e33] border border-[#243657] p-0.5 text-[11px]"
                >
                  {(platform === "habr" ? HABR_STATUS_STEPS : VC_STATUS_STEPS).map(
                    (st, idx) => {
                      const active = status === st;
                      return (
                        <button
                          key={st}
                          type="button"
                          data-testid={`article-status-step-${st}`}
                          onClick={() => void handleQuickStatusStep(st)}
                          className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
                            active
                              ? st === "moderation"
                                ? "bg-orange-500/25 text-orange-200 border border-orange-400/40"
                                : st === "published"
                                  ? "bg-emerald-500/25 text-emerald-200 border border-emerald-400/40"
                                  : "bg-[#22355a] text-white"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {idx > 0 && <span className="text-slate-600 mr-1">·</span>}
                          {CONTENT_STATUS_LABELS[st]}
                        </button>
                      );
                    },
                  )}
                </div>

                <input
                  type="date"
                  value={date.slice(0, 10)}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setDirty(true);
                  }}
                  className="studio-input px-2 py-1 text-xs"
                />

                <input
                  data-testid="article-hubs-input"
                  type="text"
                  value={hubs}
                  onChange={(e) => {
                    setHubs(e.target.value);
                    setDirty(true);
                  }}
                  placeholder={
                    platform === "habr" ? "Хабы Habr..." : "Подсайт VC.ru..."
                  }
                  className="studio-input px-2.5 py-1 text-xs flex-1 min-w-[140px]"
                />
              </div>

              {notice && (
                <div
                  className={`px-3 py-1.5 rounded-lg text-xs border ${
                    notice.kind === "ok"
                      ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
                      : "bg-rose-500/15 border-rose-500/35 text-rose-200"
                  }`}
                >
                  {notice.text}
                </div>
              )}
            </div>

            {/* Active background job banner */}
            {activeJob && (
              <div className="bg-amber-500/10 border-b border-amber-500/30 shrink-0">
                <div className="px-5 py-2 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs text-amber-200 min-w-0">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400 shrink-0" />
                    <span className="truncate">
                      {activeJob.stage}
                      {activeJob.partialText
                        ? ` · ${activeJob.partialText.length} симв.`
                        : ""}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] font-mono text-amber-300/80 tabular-nums">
                      {activeJob.progress}%
                    </span>
                    <button
                      type="button"
                      onClick={() => void api.cancelAgentJob(activeJob.id)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-[11px] text-amber-200 cursor-pointer"
                    >
                      <Square className="h-2.5 w-2.5" />
                      Стоп
                    </button>
                  </div>
                </div>
                <div className="h-0.5 w-full bg-amber-500/15">
                  <div
                    className="h-full bg-amber-400 transition-all duration-300"
                    style={{ width: `${Math.max(4, Math.min(100, activeJob.progress))}%` }}
                  />
                </div>
              </div>
            )}

            {/* Collapsible Step 1: Voice Notes + Screenshots + Assemble */}
            <div className="border-b border-[#1c2b47] bg-[#0c1425] shrink-0">
              <div className="px-5 py-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  data-testid="article-notes-toggle"
                  onClick={() => setNotesOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
                >
                  {notesOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  Набросок и скриншоты
                  {assets.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10.5px] text-slate-300 tabular-nums">
                      {assets.length} скрин.
                    </span>
                  )}
                </button>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="article-voice-btn"
                    disabled={transcribing}
                    onClick={() => (recording ? stopVoice() : void startVoice())}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      recording
                        ? "bg-rose-500/20 border-rose-500/45 text-rose-200"
                        : "bg-[#131e33] hover:bg-[#1a2a47] border-[#243657] text-slate-300"
                    }`}
                  >
                    {transcribing ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                        Расшифровка...
                      </>
                    ) : recording ? (
                      <>
                        <Square className="h-3 w-3 fill-current" />
                        Стоп {formatSeconds(recSeconds)}
                      </>
                    ) : (
                      <>
                        <Mic className="h-3.5 w-3.5 text-amber-400" />
                        Голосом
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="article-upload-btn"
                    disabled={uploadingAssets}
                    onClick={() => fileInputRef.current?.click()}
                    title="Выбрать файлы или вставить скриншот через ⌘V в любом месте"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#131e33] hover:bg-[#1a2a47] border border-[#243657] text-xs font-medium text-slate-300 cursor-pointer"
                  >
                    {uploadingAssets ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ImagePlus className="h-3.5 w-3.5 text-teal-400" />
                    )}
                    Скриншоты
                    <kbd className="text-[10px] font-mono px-1 py-0.2 rounded bg-white/[0.06] text-slate-400">
                      ⌘V
                    </kbd>
                  </button>
                  <input
                    ref={fileInputRef}
                    data-testid="article-file-input"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      const list = Array.from(e.target.files || []);
                      e.target.value = "";
                      void uploadFiles(list);
                    }}
                  />

                  <button
                    type="button"
                    data-testid="article-gen-illustrations-btn"
                    disabled={Boolean(activeJob) || !body.trim()}
                    onClick={() => void handleRunIllustrations()}
                    title="Агент сам спланирует схемы, отрендерит PNG и проверит глазами (до 3 кругов)"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 disabled:opacity-40 border border-teal-500/35 text-xs font-medium text-teal-200 cursor-pointer"
                  >
                    <ImageIcon className="h-3.5 w-3.5" />
                    Иллюстрации
                  </button>

                  <label
                    title="Автоматически сгенерировать и проверить схемы при сборке статьи (до 3 кругов)"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#131e33] border border-[#243657] text-[11px] text-slate-300 cursor-pointer select-none"
                  >
                    <input
                      type="checkbox"
                      data-testid="article-auto-illustrations-toggle"
                      checked={autoIllustrations}
                      onChange={(e) => setAutoIllustrations(e.target.checked)}
                      className="rounded border-slate-600 bg-[#0d1629]"
                    />
                    + Схемы
                  </label>

                  <button
                    type="button"
                    data-testid="article-assemble-btn"
                    disabled={Boolean(activeJob)}
                    onClick={() => void handleRunPipeline()}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Собрать статью
                  </button>
                </div>
              </div>

              {notesOpen && (
                <div
                  className={`px-5 pb-3.5 space-y-2.5 ${
                    dragOverAssets ? "ring-2 ring-inset ring-teal-400/60 bg-teal-500/5" : ""
                  }`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverAssets(true);
                  }}
                  onDragLeave={() => setDragOverAssets(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOverAssets(false);
                    const files = Array.from(e.dataTransfer.files || []);
                    void uploadFiles(files);
                  }}
                >
                  <textarea
                    data-testid="article-notes-input"
                    rows={3}
                    value={notes}
                    onChange={(e) => {
                      setNotes(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="Надиктуй голосом или набросай тезисы, цифры, грабли и факты. Скриншоты можно перетащить сюда или вставить через ⌘V..."
                    className="studio-input w-full px-3 py-2 text-xs leading-relaxed resize-y"
                  />

                  {/* Screenshots gallery strip */}
                  {assets.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span className="inline-flex items-center gap-1.5">
                          <ImageIcon className="h-3 w-3 text-teal-400" />
                          Скриншоты ({assets.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            void api
                              .openArticleAssetsFolder(activeItem.id)
                              .then((r) => setAssetsDir(r.assetsDir))
                              .catch(() => {
                                if (assetsDir) void revealPath(assetsDir);
                              });
                          }}
                          className="inline-flex items-center gap-1 text-slate-400 hover:text-white cursor-pointer"
                        >
                          <FolderOpen className="h-3 w-3" />
                          Открыть папку
                        </button>
                      </div>

                      <div
                        data-testid="article-assets-strip"
                        className="flex gap-2.5 overflow-x-auto pb-1"
                      >
                        {assets.map((asset) => (
                          <div
                            key={asset.id}
                            data-testid={`article-asset-${asset.id}`}
                            className="w-48 shrink-0 rounded-xl bg-[#131e33] border border-[#243657] overflow-hidden flex flex-col"
                          >
                            <div className="relative h-24 bg-black/40 group">
                              <img
                                src={asset.url}
                                alt={asset.caption || asset.fileName}
                                className="w-full h-full object-cover"
                              />
                              <div className="absolute top-1 right-1 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  title="Копировать картинку (⌘V в VC.ru / Habr)"
                                  onClick={() => {
                                    void copyAssetImageToClipboard(asset)
                                      .then(() =>
                                        showNotice("ok", `Картинка скопирована: ${asset.fileName}`),
                                      )
                                      .catch((err) =>
                                        showNotice(
                                          "err",
                                          err instanceof Error
                                            ? err.message
                                            : "Не удалось скопировать картинку",
                                        ),
                                      );
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-slate-950/85 text-[10px] text-amber-300 hover:text-white cursor-pointer"
                                >
                                  PNG
                                </button>
                                <button
                                  type="button"
                                  title="Вставить в текст"
                                  onClick={() =>
                                    insertIntoBody(
                                      `\n\n![${captionDrafts[asset.id] || asset.caption || asset.fileName}](asset:${asset.fileName})\n\n`,
                                    )
                                  }
                                  className="px-1.5 py-0.5 rounded bg-slate-950/85 text-[10px] text-teal-300 hover:text-white cursor-pointer"
                                >
                                  В текст
                                </button>
                                <button
                                  type="button"
                                  title="Удалить"
                                  onClick={() =>
                                    void api
                                      .deleteArticleAsset(activeItem.id, asset.id)
                                      .then((r) => setAssets(r.assets))
                                  }
                                  className="p-1 rounded bg-slate-950/85 text-rose-400 hover:text-rose-200 cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                            <div className="p-1.5 space-y-1">
                              <div className="text-[10px] text-slate-500 font-mono truncate">
                                {asset.fileName}
                              </div>
                              <input
                                type="text"
                                value={captionDrafts[asset.id] ?? asset.caption}
                                onChange={(e) =>
                                  setCaptionDrafts((prev) => ({
                                    ...prev,
                                    [asset.id]: e.target.value,
                                  }))
                                }
                                onBlur={() => {
                                  const nextCap = (captionDrafts[asset.id] ?? "").trim();
                                  if (nextCap !== asset.caption) {
                                    void api
                                      .updateArticleAssetCaption(
                                        activeItem.id,
                                        asset.id,
                                        nextCap,
                                      )
                                      .then((updated) =>
                                        setAssets((prev) =>
                                          prev.map((a) =>
                                            a.id === updated.id ? updated : a,
                                          ),
                                        ),
                                      );
                                  }
                                }}
                                placeholder="Подпись для ИИ..."
                                className="w-full bg-[#0d1629] border border-[#223354] rounded px-1.5 py-0.5 text-[11px] text-slate-200 placeholder:text-slate-500 outline-none focus:border-teal-500/60"
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Interactive [уточнить: ...] bar */}
            {clarifications.length > 0 && (
              <div className="px-5 py-2.5 bg-amber-500/10 border-b border-amber-500/25 space-y-2 shrink-0">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-amber-200">
                    Нужны факты ({clarifications.length})
                  </span>
                  <button
                    type="button"
                    disabled={Boolean(activeJob)}
                    onClick={() => {
                      const pairs = clarifications
                        .map((q) => ({
                          question: q,
                          answer: (clarificationAnswers[q] || "").trim(),
                        }))
                        .filter((p) => p.answer.length > 0);
                      if (pairs.length === 0) return;
                      void handleRunRefine("clarify", { clarifications: pairs });
                    }}
                    className="px-2.5 py-1 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-semibold cursor-pointer"
                  >
                    Вшить ответы
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {clarifications.slice(0, 4).map((q) => (
                    <input
                      key={q}
                      type="text"
                      value={clarificationAnswers[q] ?? ""}
                      onChange={(e) =>
                        setClarificationAnswers((prev) => ({
                          ...prev,
                          [q]: e.target.value,
                        }))
                      }
                      placeholder={q}
                      className="studio-input px-2.5 py-1 text-xs"
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Generated 3 title variants */}
            {titleVariants && titleVariants.length > 0 && (
              <div className="px-5 py-2.5 bg-[#101a30] border-b border-[#223557] space-y-1.5 shrink-0">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">
                    Варианты заголовка
                  </span>
                  <button
                    type="button"
                    onClick={() => setTitleVariants(null)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  {titleVariants.map((v, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setTitle(v.hook);
                        setDirty(true);
                        setTitleVariants(null);
                      }}
                      className="text-left p-2.5 rounded-xl bg-[#16233d] hover:bg-[#1d2f52] border border-[#2a4069] space-y-1 cursor-pointer"
                    >
                      <div className="text-[10.5px] font-medium text-amber-300">
                        {v.angle}
                      </div>
                      <div className="text-xs font-semibold text-white leading-snug">
                        {v.hook}
                      </div>
                      {v.why && (
                        <div className="text-[10.5px] text-slate-400 leading-snug">
                          {v.why}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Version history drawer */}
            {versionsOpen && (
              <div className="px-5 py-2.5 bg-[#0e172a] border-b border-[#1c2b47] space-y-1.5 shrink-0 max-h-44 overflow-y-auto">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">
                    История версий ({versions.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setVersionsOpen(false)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {versions.length === 0 ? (
                  <p className="text-xs text-slate-500">Сохранённых версий пока нет</p>
                ) : (
                  <div className="space-y-1">
                    {versions.map((v) => (
                      <div
                        key={v.id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#131e33] text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-slate-200">{v.label}</span>
                          <span className="ml-2 text-[11px] text-slate-500">
                            {new Date(v.createdAt).toLocaleString("ru-RU", {
                              day: "2-digit",
                              month: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            void api
                              .restorePostVersion(activeItem.id, v.id)
                              .then((res) => {
                                setBody(res.item.body);
                                setVersions(res.versions);
                                setDirty(false);
                                showNotice("ok", "Версия восстановлена");
                              })
                          }
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1d2d4d] hover:bg-[#273d68] text-slate-200 text-[11px] cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Откатить
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Editor toolbar */}
            <div className="px-5 py-2 border-b border-[#192642] bg-[#0c1425] flex items-center justify-between gap-2 flex-wrap shrink-0">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => insertIntoBody("\n\n## Подзаголовок\n\n")}
                  className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                  title="Заголовок H2"
                >
                  <Heading2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => wrapSelection("**")}
                  className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                  title="Жирный"
                >
                  <Bold className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => wrapSelection("*")}
                  className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                  title="Курсив"
                >
                  <Italic className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => wrapSelection("`")}
                  className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                  title="Код"
                >
                  <Code className="h-3.5 w-3.5" />
                </button>
                {platform === "habr" && (
                  <button
                    type="button"
                    onClick={() =>
                      insertIntoBody(
                        '\n\n<spoiler title="Код или конфиг">\n```bash\n\n```\n</spoiler>\n\n',
                      )
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-teal-300 hover:bg-teal-500/15 cursor-pointer"
                    title="Скрыть длинный код или лог в спойлер"
                  >
                    <Scissors className="h-3 w-3" />
                    Спойлер
                  </button>
                )}

                <span className="mx-1 h-4 w-px bg-white/[0.08]" />

                <div className="inline-flex rounded-lg bg-[#131e33] border border-[#243657] p-0.5 text-[11px]">
                  <button
                    type="button"
                    data-testid="article-mode-edit"
                    onClick={() => setViewTab("edit")}
                    className={`px-2 py-0.5 rounded-md font-medium cursor-pointer ${
                      viewTab === "edit"
                        ? "bg-[#22355a] text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Редактор
                  </button>
                  <button
                    type="button"
                    data-testid="article-mode-preview"
                    onClick={() => setViewTab("preview")}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-medium cursor-pointer ${
                      viewTab === "preview"
                        ? "bg-[#22355a] text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {viewTab === "preview" ? (
                      <Eye className="h-3 w-3" />
                    ) : (
                      <EyeOff className="h-3 w-3" />
                    )}
                    Превью
                  </button>
                  <button
                    type="button"
                    data-testid="article-mode-publish"
                    onClick={() => setViewTab("publish")}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-medium cursor-pointer ${
                      viewTab === "publish"
                        ? "bg-[#22355a] text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    Публикация
                    {hasPublishMeta && (
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2.5 text-[11px] text-slate-400">
                <span className="tabular-nums">
                  {wordsCount} слов · ~{readMins} мин
                </span>
                <button
                  type="button"
                  data-testid="article-lint-pill"
                  onClick={() => setLintOpen((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border cursor-pointer ${
                    lintLoading
                      ? "bg-slate-800 border-slate-700 text-slate-300"
                      : !lintResult
                        ? "bg-slate-800/70 border-slate-700/70 text-slate-400"
                        : lintResult.errors > 0
                          ? "bg-rose-500/15 border-rose-500/35 text-rose-300"
                          : lintResult.warnings > 0
                            ? "bg-amber-500/15 border-amber-500/35 text-amber-300"
                            : "bg-emerald-500/15 border-emerald-500/35 text-emerald-300"
                  }`}
                >
                  {lintLoading ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : !lintResult ? (
                    <ShieldCheck className="h-3 w-3" />
                  ) : lintResult.errors > 0 ? (
                    <AlertCircle className="h-3 w-3" />
                  ) : lintResult.warnings > 0 ? (
                    <AlertTriangle className="h-3 w-3" />
                  ) : (
                    <CheckCircle2 className="h-3 w-3" />
                  )}
                  {!lintResult
                    ? "Проверка стиля"
                    : lintResult.errors === 0 && lintResult.warnings === 0
                      ? "Чисто"
                      : `${lintResult.errors} ош · ${lintResult.warnings} зам`}
                </button>
              </div>
            </div>

            {/* Expandable style check findings */}
            {lintOpen && lintResult && lintResult.findings.length > 0 && (
              <div className="px-5 py-2 bg-[#0e172a] border-b border-[#1c2b47] max-h-36 overflow-y-auto space-y-1 shrink-0">
                {lintResult.findings.slice(0, 12).map((f, idx) => (
                  <div
                    key={idx}
                    className="text-[11px] flex items-start gap-2 text-slate-300"
                  >
                    <span
                      className={`px-1 rounded font-mono text-[10px] shrink-0 ${
                        f.kind === "ERROR"
                          ? "bg-rose-500/20 text-rose-300"
                          : "bg-amber-500/20 text-amber-300"
                      }`}
                    >
                      {f.kind}
                    </span>
                    <span className="truncate">
                      {f.line ? `стр. ${f.line}: ` : ""}
                      {f.rule} — {f.context}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Main writing / preview canvas (70-80% of screen) */}
            <div className="flex-1 min-h-0 overflow-y-auto">
              {viewTab === "edit" ? (
                <textarea
                  ref={textareaRef}
                  data-testid="article-body-editor"
                  value={body}
                  onChange={(e) => {
                    setBody(e.target.value);
                    setDirty(true);
                  }}
                  placeholder={
                    platform === "habr"
                      ? "Начни с лида, поставь <cut /> и разложи инженерную суть. Или надиктуй идею выше и нажми «Собрать статью»..."
                      : "Начни с боли руководителя, добавь цифры и скриншоты. Или надиктуй идею выше и нажми «Собрать статью»..."
                  }
                  className="w-full h-full min-h-full bg-transparent px-6 py-5 text-[14.5px] leading-relaxed text-slate-100 placeholder:text-slate-600 outline-none resize-none font-sans"
                />
              ) : viewTab === "preview" ? (
                <ArticlePreview
                  title={title}
                  body={body}
                  platform={platform}
                  hubs={hubs}
                  assets={assets}
                  onCopyAsset={(asset) => {
                    void copyAssetImageToClipboard(asset)
                      .then(() =>
                        showNotice("ok", `Картинка скопирована: ${asset.fileName}`),
                      )
                      .catch((err) =>
                        showNotice(
                          "err",
                          err instanceof Error
                            ? err.message
                            : "Не удалось скопировать картинку",
                        ),
                      );
                  }}
                />
              ) : (
                <div
                  data-testid="article-publish-panel"
                  className="max-w-3xl mx-auto py-5 px-6 space-y-5"
                >
                  <div className="flex items-center justify-between gap-3 pb-3 border-b border-white/[0.08]">
                    <div>
                      <h2 className="text-base font-semibold text-white">
                        Настройки публикации · {ARTICLE_PLATFORM_LABELS[platform]}
                      </h2>
                    </div>
                    <button
                      type="button"
                      data-testid="article-generate-meta-btn"
                      disabled={Boolean(activeJob)}
                      onClick={() => void handleRunPublishMeta()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-xs font-semibold cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Подобрать ИИ
                    </button>
                  </div>

                  {platform === "habr" && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Язык публикации */}
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-300">
                          Язык публикации
                        </label>
                        <div className="inline-flex rounded-lg bg-[#131e33] border border-[#243657] p-0.5 text-xs">
                          {(
                            [
                              { id: "ru", label: "Русский" },
                              { id: "en", label: "Английский" },
                            ] as const
                          ).map((lang) => (
                            <button
                              key={lang.id}
                              type="button"
                              onClick={() => updateMeta({ language: lang.id })}
                              className={`px-3 py-1 rounded-md font-medium cursor-pointer ${
                                (publishMeta.language ?? "ru") === lang.id
                                  ? "bg-[#22355a] text-white"
                                  : "text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              {lang.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Целевая аудитория */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-medium text-slate-300">
                            Целевая аудитория
                          </label>
                          {publishMeta.audience && (
                            <button
                              type="button"
                              onClick={() =>
                                copyFieldValue("audience", publishMeta.audience || "")
                              }
                              className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                            >
                              {copiedField === "audience" ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              Копировать
                            </button>
                          )}
                        </div>
                        <input
                          data-testid="publish-audience-input"
                          type="text"
                          list="habr-audiences-list"
                          value={publishMeta.audience ?? ""}
                          onChange={(e) => updateMeta({ audience: e.target.value })}
                          placeholder="AI и ML"
                          className="studio-input w-full px-3 py-1.5 text-xs"
                        />
                        <datalist id="habr-audiences-list">
                          {HABR_AUDIENCES.map((aud) => (
                            <option key={aud} value={aud} />
                          ))}
                        </datalist>
                      </div>
                    </div>
                  )}

                  {platform === "vc" && (
                    <div className="space-y-4">
                      {/* VC.ru local browser publisher */}
                      <div className="rounded-xl border border-rose-500/25 bg-[#121c31] p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-white">
                              Публикация в VC.ru
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${
                                publisherStatus?.platforms.vc.connected
                                  ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
                                  : "bg-amber-500/15 border-amber-500/30 text-amber-300"
                              }`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  publisherStatus?.platforms.vc.connected
                                    ? "bg-emerald-400"
                                    : "bg-amber-400"
                                }`}
                              />
                              {publisherStatus?.platforms.vc.connected
                                ? "Сессия сохранена"
                                : "Нужен вход"}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              data-testid="vc-login-btn"
                              onClick={() => void handleOpenVcLogin()}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1a2844] hover:bg-[#23365b] border border-[#2d446f] text-xs font-medium text-slate-200 cursor-pointer"
                            >
                              <LogIn className="h-3.5 w-3.5 text-amber-400" />
                              Войти в VC.ru
                            </button>

                            <button
                              type="button"
                              data-testid="vc-draft-btn"
                              disabled={!body.trim() || publishingVc}
                              onClick={() => void handleCreateVcDraft()}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-45 text-xs font-semibold text-white cursor-pointer"
                            >
                              {publishingVc ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Send className="h-3.5 w-3.5" />
                              )}
                              Собрать черновик в VC.ru
                            </button>
                          </div>
                        </div>

                        <p className="text-[11px] text-slate-400 leading-relaxed">
                          Открывает локальный браузер с твоей сессией, выбирает подсайт, заполняет заголовок и блоки, загружает все PNG-картинки с подписями и оставляет готовый черновик перед кнопкой «Опубликовать».
                        </p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        {/* Подсайт VC.ru */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-slate-300">
                            Подсайт VC.ru
                          </label>
                          <select
                            data-testid="vc-subsite-select"
                            value={publishMeta.vcSubsite || hubs.split(",")[0]?.trim() || "AI"}
                            onChange={(e) => {
                              const next = e.target.value;
                              updateMeta({ vcSubsite: next });
                              setHubs(next);
                              setDirty(true);
                            }}
                            className="studio-input w-full px-3 py-1.5 text-xs"
                          >
                            {VC_SUBSITES.map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Кто может комментировать */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-slate-300">
                            Комментарии
                          </label>
                          <select
                            data-testid="vc-comments-select"
                            value={publishMeta.vcComments || "all"}
                            onChange={(e) =>
                              updateMeta({ vcComments: e.target.value as VcCommentsPolicy })
                            }
                            className="studio-input w-full px-3 py-1.5 text-xs"
                          >
                            <option value="all">Все (по умолчанию)</option>
                            <option value="subscribers">Только подписчики блога</option>
                            <option value="plus">Только Plus-подписчики</option>
                            <option value="none">Никто</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Хабы (Habr) */}
                  {platform === "habr" && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-slate-300">
                        Хабы ({hubs.split(",").map((s) => s.trim()).filter(Boolean).length} / 5)
                      </label>
                      {hubs.trim() && (
                        <button
                          type="button"
                          onClick={() => copyFieldValue("hubs", hubs)}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                        >
                          {copiedField === "hubs" ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Копировать
                        </button>
                      )}
                    </div>
                    <input
                      data-testid="publish-hubs-input"
                      type="text"
                      value={hubs}
                      onChange={(e) => {
                        setHubs(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="Искусственный интеллект, Программирование, Управление разработкой"
                      className="studio-input w-full px-3 py-1.5 text-xs"
                    />
                    {hubs.trim() && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {hubs
                          .split(",")
                          .map((h) => h.trim())
                          .filter(Boolean)
                          .map((h, i) => (
                            <button
                              key={`${h}-${i}`}
                              type="button"
                              onClick={() => copyFieldValue(`hub-${i}`, h)}
                              title="Нажми, чтобы скопировать хаб"
                              className="px-2 py-0.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-[11px] text-sky-200 cursor-pointer"
                            >
                              {copiedField === `hub-${i}` ? `✓ ${h}` : h}
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                  )}

                  {/* Ключевые слова (Habr) */}
                  {platform === "habr" && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-slate-300">
                        Ключевые слова (
                        {(publishMeta.keywords ?? "")
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean).length}{" "}
                        / 10)
                      </label>
                      {publishMeta.keywords?.trim() && (
                        <button
                          type="button"
                          onClick={() =>
                            copyFieldValue("keywords", publishMeta.keywords || "")
                          }
                          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                        >
                          {copiedField === "keywords" ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Копировать
                        </button>
                      )}
                    </div>
                    <input
                      data-testid="publish-keywords-input"
                      type="text"
                      value={publishMeta.keywords ?? ""}
                      onChange={(e) => updateMeta({ keywords: e.target.value })}
                      placeholder="ии агенты, claude, llm, автоматизация разработки"
                      className="studio-input w-full px-3 py-1.5 text-xs"
                    />
                  </div>
                  )}

                  {platform === "habr" && (
                    <>
                      {/* Формат публикации */}
                      <div className="space-y-2">
                        <label className="block text-xs font-medium text-slate-300">
                          Формат публикации
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {(Object.keys(HABR_FORMAT_LABELS) as HabrFormat[]).map(
                            (fmt) => (
                              <button
                                key={fmt || "none"}
                                type="button"
                                data-testid={`publish-format-${fmt || "none"}`}
                                onClick={() => updateMeta({ pubFormat: fmt })}
                                className={`px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                                  (publishMeta.pubFormat ?? "") === fmt
                                    ? "bg-blue-600/25 border-blue-400/60 text-white font-medium"
                                    : "bg-[#131e33] border-[#243657] text-slate-400 hover:text-slate-200"
                                }`}
                              >
                                {HABR_FORMAT_LABELS[fmt]}
                              </button>
                            ),
                          )}
                        </div>
                      </div>

                      {/* Сложность + Перевод */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-slate-300">
                            Уровень сложности
                          </label>
                          <div className="inline-flex rounded-lg bg-[#131e33] border border-[#243657] p-0.5 text-xs">
                            {(
                              Object.keys(HABR_DIFFICULTY_LABELS) as HabrDifficulty[]
                            ).map((diff) => (
                              <button
                                key={diff || "none"}
                                type="button"
                                data-testid={`publish-difficulty-${diff || "none"}`}
                                onClick={() => updateMeta({ difficulty: diff })}
                                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                                  (publishMeta.difficulty ?? "") === diff
                                    ? "bg-[#22355a] text-white"
                                    : "text-slate-400 hover:text-slate-200"
                                }`}
                              >
                                {HABR_DIFFICULTY_LABELS[diff]}
                              </button>
                            ))}
                          </div>
                        </div>

                        <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-4">
                          <input
                            type="checkbox"
                            checked={Boolean(publishMeta.isTranslation)}
                            onChange={(e) =>
                              updateMeta({ isTranslation: e.target.checked })
                            }
                            className="rounded border-slate-600 bg-[#131e33]"
                          />
                          Публикация является переводом
                        </label>
                      </div>
                    </>
                  )}

                  {/* Анонс в ленте */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-slate-300">
                        Анонс в ленте{" "}
                        <span
                          className={`ml-1 tabular-nums text-[11px] ${
                            (publishMeta.leadText?.length ?? 0) >= 100 &&
                            (publishMeta.leadText?.length ?? 0) <= 3000
                              ? "text-emerald-400"
                              : "text-slate-500"
                          }`}
                        >
                          ({publishMeta.leadText?.length ?? 0} / 100–3000)
                        </span>
                      </label>
                      {publishMeta.leadText?.trim() && (
                        <button
                          type="button"
                          onClick={() =>
                            copyFieldValue("leadText", publishMeta.leadText || "")
                          }
                          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                        >
                          {copiedField === "leadText" ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Копировать
                        </button>
                      )}
                    </div>
                    <textarea
                      data-testid="publish-lead-input"
                      rows={4}
                      value={publishMeta.leadText ?? ""}
                      onChange={(e) => updateMeta({ leadText: e.target.value })}
                      placeholder="1-2 абзаца для карточки статьи в ленте..."
                      className="studio-input w-full px-3 py-2 text-xs leading-relaxed resize-y"
                    />
                  </div>

                  {/* Кнопка «Читать далее» + Обложка */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {platform === "habr" && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-medium text-slate-300">
                            Кнопка «Читать далее»{" "}
                            <span className="text-[11px] text-slate-500 tabular-nums">
                              ({publishMeta.readMoreText?.length ?? 0} / 30)
                            </span>
                          </label>
                          {publishMeta.readMoreText?.trim() && (
                            <button
                              type="button"
                              onClick={() =>
                                copyFieldValue(
                                  "readMore",
                                  publishMeta.readMoreText || "",
                                )
                              }
                              className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                            >
                              {copiedField === "readMore" ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              Копировать
                            </button>
                          )}
                        </div>
                        <input
                          data-testid="publish-readmore-input"
                          type="text"
                          maxLength={30}
                          value={publishMeta.readMoreText ?? ""}
                          onChange={(e) =>
                            updateMeta({ readMoreText: e.target.value.slice(0, 30) })
                          }
                          placeholder="Читать далее"
                          className="studio-input w-full px-3 py-1.5 text-xs"
                        />
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Обложка (КДПВ)
                      </label>
                      <input
                        data-testid="publish-cover-input"
                        type="text"
                        value={publishMeta.coverHint ?? ""}
                        onChange={(e) => updateMeta({ coverHint: e.target.value })}
                        placeholder="Какую схему или скрин поставить на обложку..."
                        className="studio-input w-full px-3 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Bottom inline AI polish bar */}
            <div className="px-5 py-2.5 border-t border-[#1c2b47] bg-[#0e172a] flex items-center gap-2 flex-wrap shrink-0">
              <button
                type="button"
                disabled={Boolean(activeJob)}
                onClick={() => void handleRunTitles()}
                className="px-2.5 py-1 rounded-lg bg-[#162440] hover:bg-[#1e3156] border border-[#29406b] text-xs text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                3 заголовка
              </button>
              <button
                type="button"
                disabled={Boolean(activeJob) || !body.trim()}
                onClick={() => void handleRunRefine("livelier")}
                className="px-2.5 py-1 rounded-lg bg-[#162440] hover:bg-[#1e3156] border border-[#29406b] text-xs text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                Живее
              </button>
              <button
                type="button"
                disabled={Boolean(activeJob) || !body.trim()}
                onClick={() => void handleRunRefine("anti_promo")}
                className="px-2.5 py-1 rounded-lg bg-[#162440] hover:bg-[#1e3156] border border-[#29406b] text-xs text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                Мягче по рекламе
              </button>
              <button
                type="button"
                disabled={Boolean(activeJob) || !body.trim()}
                onClick={() => void handleRunRefine("deeper")}
                className="px-2.5 py-1 rounded-lg bg-[#162440] hover:bg-[#1e3156] border border-[#29406b] text-xs text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                {platform === "habr" ? "Глубже технически" : "Больше экономики"}
              </button>
              {assets.length > 0 && (
                <button
                  type="button"
                  disabled={Boolean(activeJob) || !body.trim()}
                  onClick={() => void handleRunRefine("weave_assets")}
                  className="px-2.5 py-1 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/35 text-xs text-teal-200 disabled:opacity-40 cursor-pointer"
                >
                  Вшить скрины
                </button>
              )}

              <form
                className="flex-1 min-w-[200px] flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!customRefineText.trim() || !body.trim()) return;
                  void handleRunRefine("custom", {
                    instruction: customRefineText.trim(),
                  });
                }}
              >
                <input
                  type="text"
                  value={customRefineText}
                  onChange={(e) => setCustomRefineText(e.target.value)}
                  placeholder="Быстрая правка в 1 строку..."
                  className="studio-input flex-1 px-2.5 py-1 text-xs"
                />
                <button
                  type="submit"
                  disabled={
                    Boolean(activeJob) ||
                    !body.trim() ||
                    !customRefineText.trim()
                  }
                  className="p-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white cursor-pointer"
                  title="Применить правку"
                >
                  <Wand2 className="h-3.5 w-3.5" />
                </button>
              </form>
            </div>
          </div>

          {/* Optional AI chat side drawer */}
          {chatOpen && (
            <div className="w-96 shrink-0 border-l border-[#1c2b47] bg-[#0d1629] h-full overflow-hidden">
              <AgentChatPanel
                scope="article"
                itemId={activeItem.id}
                title="Редактор статей"
                providerStatus={providerStatus}
                quickActions={ARTICLE_QUICK_ACTIONS}
                itemContext={{
                  id: activeItem.id,
                  title,
                  platform,
                  articleGoal,
                  hubs,
                  status,
                  notes,
                  body,
                }}
                onApplyText={(text: string) => {
                  setBody(text);
                  setDirty(true);
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
