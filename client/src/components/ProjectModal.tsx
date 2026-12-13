import { useEffect, useState } from "react";
import type {
  ContentType,
  CreateProjectInput,
  FunnelStage,
  Project,
  ProjectChannelRoles,
  UpdateProjectInput,
} from "@studio/shared";
import { CHANNEL_LABELS, FUNNEL_STAGE_LABELS } from "@studio/shared";
import { AtSign, BookOpen, Check, Clapperboard, Send, Trash2, X } from "lucide-react";

interface ProjectModalProps {
  open: boolean;
  project?: Project | null;
  canDelete?: boolean;
  onClose: () => void;
  onSave: (
    payload: CreateProjectInput | UpdateProjectInput,
    existingId?: string,
  ) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}

const COLOR_PRESETS = [
  "#f59e0b",
  "#6366f1",
  "#10b981",
  "#ec4899",
  "#0ea5e9",
  "#8b5cf6",
  "#f97316",
];

const EMOJI_PRESETS = ["🚀", "⚡", "🧠", "🎯", "🔥", "💎", "🛠️", "📣"];

const ALL_CHANNELS: Array<{ id: ContentType; icon: typeof Send; desc: string }> = [
  { id: "tg", icon: Send, desc: "Канал, база, прогрев" },
  { id: "threads", icon: AtSign, desc: "Разговоры, охваты, тред" },
  { id: "reel", icon: Clapperboard, desc: "Короткое видео, охваты" },
  { id: "article", icon: BookOpen, desc: "Habr / VC.ru, лонгриды" },
];

const FUNNEL_OPTIONS: FunnelStage[] = ["awareness", "trust", "conversion"];

export function ProjectModal({
  open,
  project,
  canDelete = false,
  onClose,
  onSave,
  onDelete,
}: ProjectModalProps) {
  const isEditing = Boolean(project);

  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("🚀");
  const [color, setColor] = useState("#6366f1");
  const [description, setDescription] = useState("");
  const [audience, setAudience] = useState("");
  const [contentTilt, setContentTilt] = useState("");
  const [toneOfVoice, setToneOfVoice] = useState("");
  const [enabledChannels, setEnabledChannels] = useState<ContentType[]>([
    "tg",
    "threads",
    "reel",
    "article",
  ]);
  const [channelRoles, setChannelRoles] = useState<ProjectChannelRoles>({
    reel: "awareness",
    threads: "awareness",
    article: "awareness",
    tg: "trust",
  });
  const [tgChannel, setTgChannel] = useState("");
  const [seriesPresetsText, setSeriesPresetsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setConfirmDelete(false);
    if (project) {
      setName(project.name);
      setEmoji(project.emoji || "🚀");
      setColor(project.color || "#6366f1");
      setDescription(project.description || "");
      setAudience(project.audience || "");
      setContentTilt(project.contentTilt || "");
      setToneOfVoice(project.toneOfVoice || "");
      setEnabledChannels(
        project.enabledChannels.length > 0
          ? [...project.enabledChannels]
          : ["tg", "threads", "reel", "article"],
      );
      setChannelRoles({
        reel: "awareness",
        threads: "awareness",
        article: "awareness",
        tg: "trust",
        ...(project.channelRoles ?? {}),
      });
      setTgChannel(project.settings?.tgChannel ?? "");
      setSeriesPresetsText((project.settings?.seriesPresets ?? []).join(", "));
    } else {
      setName("");
      setEmoji("🚀");
      setColor("#6366f1");
      setDescription("");
      setAudience("");
      setContentTilt("");
      setToneOfVoice("");
      setEnabledChannels(["tg", "threads", "reel", "article"]);
      setChannelRoles({
        reel: "awareness",
        threads: "awareness",
        article: "awareness",
        tg: "trust",
      });
      setTgChannel("");
      setSeriesPresetsText("");
    }
  }, [open, project]);

  if (!open) return null;

  const toggleChannel = (ch: ContentType) => {
    setEnabledChannels((prev) => {
      if (prev.includes(ch)) {
        if (prev.length === 1) return prev; // Keep at least 1
        return prev.filter((c) => c !== ch);
      }
      return [...prev, ch];
    });
  };

  const applyTemplate = (kind: "startup" | "personal" | "expert") => {
    if (kind === "startup") {
      setEmoji("⚡");
      setColor("#6366f1");
      setEnabledChannels(["tg", "threads", "reel", "article"]);
      setChannelRoles({ reel: "awareness", threads: "awareness", article: "trust", tg: "conversion" });
      if (!audience) setAudience("Фаундеры, продакты и команды, которым нужен инструмент");
      if (!toneOfVoice) setToneOfVoice("Прямой, честный build-in-public без инфоцыганства");
    } else if (kind === "personal") {
      setEmoji("🔥");
      setColor("#f59e0b");
      setEnabledChannels(["tg", "threads", "reel", "article"]);
      setChannelRoles({ reel: "awareness", threads: "awareness", tg: "trust", article: "awareness" });
      if (!audience) setAudience("Разработчики, техлиды и создатели пет-проектов");
      if (!toneOfVoice) setToneOfVoice("Живой разговорный, личный опыт и реальные цифры");
    } else {
      setEmoji("🧠");
      setColor("#10b981");
      setEnabledChannels(["tg", "threads", "article"]);
      setChannelRoles({ article: "awareness", threads: "awareness", tg: "trust" });
      if (!audience) setAudience("Профильная аудитория и клиенты на экспертизу");
      if (!toneOfVoice) setToneOfVoice("Спокойный, структурный, разборы на фактах");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Укажите название проекта");
      return;
    }

    const seriesPresets = seriesPresetsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const payload: CreateProjectInput = {
      name: name.trim(),
      emoji: emoji.trim() || "🚀",
      color,
      description: description.trim(),
      audience: audience.trim(),
      contentTilt: contentTilt.trim(),
      toneOfVoice: toneOfVoice.trim(),
      enabledChannels,
      channelRoles,
      settings: {
        ...(project?.settings ?? {}),
        tgChannel: tgChannel.trim() || undefined,
        seriesPresets: seriesPresets.length > 0 ? seriesPresets : undefined,
      },
    };

    try {
      setSaving(true);
      setError(null);
      await onSave(payload, project?.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить проект");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!project || !onDelete) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    try {
      setSaving(true);
      await onDelete(project.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось удалить проект");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="project-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[#0f192d] border border-[#263a5e] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <h2 className="text-sm font-bold text-white">
            {isEditing ? `Проект: ${project?.name}` : "Новый проект"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {error && (
            <div className="px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200">
              {error}
            </div>
          )}

          {!isEditing && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] text-slate-400">Шаблон:</span>
              <button
                type="button"
                onClick={() => applyTemplate("startup")}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/[0.05] hover:bg-white/[0.1] text-slate-200 border border-white/[0.08] cursor-pointer"
              >
                ⚡ Стартап / SaaS
              </button>
              <button
                type="button"
                onClick={() => applyTemplate("personal")}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/[0.05] hover:bg-white/[0.1] text-slate-200 border border-white/[0.08] cursor-pointer"
              >
                🔥 Личный бренд
              </button>
              <button
                type="button"
                onClick={() => applyTemplate("expert")}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/[0.05] hover:bg-white/[0.1] text-slate-200 border border-white/[0.08] cursor-pointer"
              >
                🧠 Экспертный блог
              </button>
            </div>
          )}

          {/* Name + Emoji + Color */}
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-2">
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                Иконка
              </label>
              <input
                type="text"
                value={emoji}
                onChange={(e) => setEmoji(e.target.value)}
                className="studio-input w-full px-2 py-2 text-center text-base"
              />
            </div>
            <div className="col-span-10">
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                Название
              </label>
              <input
                data-testid="project-name-input"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Например: Morphogen, Moracle, Личный"
                className="studio-input w-full px-3 py-2 text-sm"
                autoFocus
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-1.5">
              {EMOJI_PRESETS.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => setEmoji(em)}
                  className={`h-7 w-7 rounded-lg text-sm flex items-center justify-center cursor-pointer border ${
                    emoji === em
                      ? "bg-white/[0.12] border-amber-400/60"
                      : "bg-white/[0.03] border-white/[0.06] hover:bg-white/[0.08]"
                  }`}
                >
                  {em}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              {COLOR_PRESETS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className={`h-6 w-6 rounded-full flex items-center justify-center cursor-pointer transition-transform ${
                    color === c ? "scale-110 ring-2 ring-white/80" : "opacity-75 hover:opacity-100"
                  }`}
                  style={{ backgroundColor: c }}
                >
                  {color === c && <Check className="h-3 w-3 text-slate-950" />}
                </button>
              ))}
            </div>
          </div>

          {/* Enabled Channels + Funnel Role */}
          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-2">
              Каналы проекта и роль в воронке
            </label>
            <div className="space-y-2">
              {ALL_CHANNELS.map((ch) => {
                const Icon = ch.icon;
                const enabled = enabledChannels.includes(ch.id);
                return (
                  <div
                    key={ch.id}
                    className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border transition-colors ${
                      enabled
                        ? "bg-[#15233d] border-[#2e4672]"
                        : "bg-[#0c1425] border-white/[0.05] opacity-60"
                    }`}
                  >
                    <button
                      type="button"
                      data-testid={`project-channel-toggle-${ch.id}`}
                      onClick={() => toggleChannel(ch.id)}
                      className="flex items-center gap-2.5 text-left cursor-pointer flex-1 min-w-0"
                    >
                      <span
                        className={`h-4 w-4 rounded flex items-center justify-center border ${
                          enabled
                            ? "bg-amber-500 border-amber-400 text-slate-950"
                            : "border-slate-600"
                        }`}
                      >
                        {enabled && <Check className="h-3 w-3" />}
                      </span>
                      <Icon className="h-4 w-4 text-slate-300 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          {CHANNEL_LABELS[ch.id]}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {ch.desc}
                        </div>
                      </div>
                    </button>

                    {enabled && (
                      <select
                        value={channelRoles[ch.id] ?? "awareness"}
                        onChange={(e) =>
                          setChannelRoles((prev) => ({
                            ...prev,
                            [ch.id]: e.target.value as FunnelStage,
                          }))
                        }
                        className="studio-input px-2 py-1 text-[11px]"
                      >
                        {FUNNEL_OPTIONS.map((f) => (
                          <option key={f} value={f}>
                            {FUNNEL_STAGE_LABELS[f]}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Passport fields */}
          <div className="space-y-3 pt-1">
            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                О проекте
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Коротко: что это за продукт или блог"
                className="studio-input w-full px-3 py-2 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  Аудитория
                </label>
                <input
                  type="text"
                  value={audience}
                  onChange={(e) => setAudience(e.target.value)}
                  placeholder="Кто читает и покупает"
                  className="studio-input w-full px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  Уникальный угол (Content Tilt)
                </label>
                <input
                  type="text"
                  value={contentTilt}
                  onChange={(e) => setContentTilt(e.target.value)}
                  placeholder="Чем отличаемся от остальных"
                  className="studio-input w-full px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                Тон голоса
              </label>
              <input
                type="text"
                value={toneOfVoice}
                onChange={(e) => setToneOfVoice(e.target.value)}
                placeholder="Как звучим: живой, технический, без пафоса..."
                className="studio-input w-full px-3 py-2 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {enabledChannels.includes("tg") && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1">
                    Telegram-канал проекта
                  </label>
                  <input
                    type="text"
                    value={tgChannel}
                    onChange={(e) => setTgChannel(e.target.value)}
                    placeholder="@channel_name"
                    className="studio-input w-full px-3 py-2 text-xs"
                  />
                </div>
              )}
              {enabledChannels.includes("reel") && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-400 mb-1">
                    Серии Reels (через запятую)
                  </label>
                  <input
                    type="text"
                    value={seriesPresetsText}
                    onChange={(e) => setSeriesPresetsText(e.target.value)}
                    placeholder="Стартап по вечерам, Разборы..."
                    className="studio-input w-full px-3 py-2 text-xs"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="pt-3 border-t border-white/[0.08] flex items-center justify-between gap-2">
            <div>
              {isEditing && canDelete && onDelete && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleDelete()}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                    confirmDelete
                      ? "bg-rose-600 text-white"
                      : "text-rose-400 hover:bg-rose-500/15"
                  }`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {confirmDelete ? "Точно удалить?" : "Удалить"}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg text-xs font-medium text-slate-300 hover:text-white hover:bg-white/[0.06] cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                data-testid="project-save-btn"
                disabled={saving}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 disabled:opacity-50 cursor-pointer"
              >
                {saving ? "Сохранение..." : isEditing ? "Сохранить" : "Создать проект"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
