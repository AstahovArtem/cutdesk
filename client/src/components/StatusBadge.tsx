import type {
  ArticleGoal,
  ArticlePlatform,
  CampaignRole,
  ContentStatus,
  ContentType,
  FunnelStage,
  ReelFormat,
  ReelGoal,
  TgPostRole,
  ThreadsGoal,
} from "@studio/shared";
import {
  ARTICLE_GOAL_SHORT,
  ARTICLE_PLATFORM_LABELS,
  CAMPAIGN_ROLE_LABELS,
  CHANNEL_STATUSES,
  CONTENT_STATUS_LABELS,
  FUNNEL_STAGE_SHORT,
  REEL_FORMAT_LABELS,
  REEL_GOAL_SHORT,
  TG_ROLE_LABELS,
  THREADS_GOAL_SHORT,
} from "@studio/shared";
import { AtSign, BookOpen, Clapperboard, Send } from "lucide-react";

export const ALL_STATUSES: ContentStatus[] = [
  "idea",
  "script",
  "draft",
  "filmed",
  "edited",
  "moderation",
  "scheduled",
  "published",
];

const STATUS_STYLES: Record<ContentStatus, string> = {
  idea: "bg-slate-800/90 text-slate-300 border-slate-600/60",
  script: "bg-violet-500/15 text-violet-300 border-violet-500/35",
  draft: "bg-amber-500/15 text-amber-300 border-amber-500/35",
  filmed: "bg-cyan-500/15 text-cyan-300 border-cyan-500/35",
  edited: "bg-blue-500/15 text-blue-300 border-blue-500/35",
  moderation: "bg-orange-500/15 text-orange-300 border-orange-500/35",
  scheduled: "bg-indigo-500/15 text-indigo-300 border-indigo-500/35",
  published: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
};

const STATUS_DOTS: Record<ContentStatus, string> = {
  idea: "bg-slate-400",
  script: "bg-violet-400",
  draft: "bg-amber-400",
  filmed: "bg-cyan-400",
  edited: "bg-blue-400",
  moderation: "bg-orange-400",
  scheduled: "bg-indigo-400",
  published: "bg-emerald-400",
};

interface StatusBadgeProps {
  status: ContentStatus;
  type?: ContentType;
  onChange?: (next: ContentStatus) => void;
  size?: "xs" | "sm";
  testId?: string;
}

export function StatusBadge({
  status,
  type,
  onChange,
  size = "xs",
  testId,
}: StatusBadgeProps) {
  const sizeClass =
    size === "sm" ? "text-xs px-2.5 py-1" : "text-[11px] px-2 py-0.5";

  const allowedStatuses = type
    ? Array.from(new Set([...CHANNEL_STATUSES[type], status]))
    : ALL_STATUSES;

  if (onChange) {
    return (
      <label
        className={`inline-flex items-center gap-1.5 rounded-full border font-medium cursor-pointer transition-opacity hover:opacity-90 ${STATUS_STYLES[status]} ${sizeClass}`}
        onClick={(e) => e.stopPropagation()}
      >
        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${STATUS_DOTS[status]}`} />
        <select
          data-testid={testId}
          aria-label="Статус"
          value={status}
          onChange={(e) => onChange(e.target.value as ContentStatus)}
          className="bg-transparent text-inherit outline-none cursor-pointer pr-0.5"
        >
          {allowedStatuses.map((st) => (
            <option key={st} value={st} className="bg-[#131e33] text-slate-100">
              {CONTENT_STATUS_LABELS[st]}
            </option>
          ))}
        </select>
      </label>
    );
  }

  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center gap-1.5 rounded-full border font-medium ${STATUS_STYLES[status]} ${sizeClass}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${STATUS_DOTS[status]}`} />
      <span>{CONTENT_STATUS_LABELS[status]}</span>
    </span>
  );
}

export function TypeBadge({
  type,
  platform,
}: {
  type: ContentType;
  platform?: ArticlePlatform | null;
}) {
  if (type === "tg") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 text-[11px] font-medium text-sky-300">
        <Send className="h-3 w-3" />
        ТГ
      </span>
    );
  }
  if (type === "threads") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[11px] font-medium text-emerald-300">
        <AtSign className="h-3 w-3" />
        Threads
      </span>
    );
  }
  if (type === "article") {
    const isHabr = platform === "habr";
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
          isHabr
            ? "bg-teal-500/15 border-teal-500/30 text-teal-300"
            : "bg-rose-500/15 border-rose-500/30 text-rose-300"
        }`}
      >
        <BookOpen className="h-3 w-3" />
        {platform ? ARTICLE_PLATFORM_LABELS[platform] : "Статья"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-fuchsia-500/15 border border-fuchsia-500/30 px-1.5 py-0.5 text-[11px] font-medium text-fuchsia-300">
      <Clapperboard className="h-3 w-3" />
      Рилс
    </span>
  );
}

const FUNNEL_STYLES: Record<FunnelStage, string> = {
  awareness: "bg-emerald-500/15 border-emerald-500/30 text-emerald-300",
  trust: "bg-violet-500/15 border-violet-500/30 text-violet-300",
  conversion: "bg-amber-500/15 border-amber-500/35 text-amber-300",
};

const FUNNEL_DOTS: Record<FunnelStage, string> = {
  awareness: "bg-emerald-400",
  trust: "bg-violet-400",
  conversion: "bg-amber-400",
};

export function FunnelStageBadge({ stage }: { stage?: FunnelStage | null }) {
  if (!stage) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium ${FUNNEL_STYLES[stage]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${FUNNEL_DOTS[stage]}`} />
      {FUNNEL_STAGE_SHORT[stage]}
    </span>
  );
}

export function CampaignRoleBadge({ role }: { role?: CampaignRole | null }) {
  if (!role) return null;
  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
        role === "hub"
          ? "bg-indigo-500/20 border-indigo-400/40 text-indigo-200"
          : "bg-white/[0.05] border-white/[0.1] text-slate-300"
      }`}
    >
      {CAMPAIGN_ROLE_LABELS[role]}
    </span>
  );
}

export function ThreadsGoalBadge({ goal }: { goal?: ThreadsGoal | null }) {
  if (!goal) return null;
  const styleMap: Record<ThreadsGoal, string> = {
    reach: "bg-emerald-500/15 border-emerald-500/30 text-emerald-300",
    trust: "bg-violet-500/15 border-violet-500/30 text-violet-300",
    convert: "bg-amber-500/15 border-amber-500/35 text-amber-300",
  };
  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${styleMap[goal]}`}
    >
      {THREADS_GOAL_SHORT[goal]}
    </span>
  );
}

export function ArticleGoalBadge({ goal }: { goal?: ArticleGoal | null }) {
  if (!goal) return null;
  const styleMap: Record<ArticleGoal, string> = {
    useful: "bg-emerald-500/15 border-emerald-500/30 text-emerald-300",
    case: "bg-blue-500/15 border-blue-500/30 text-blue-300",
    native_promo: "bg-amber-500/15 border-amber-500/35 text-amber-300",
  };
  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${styleMap[goal]}`}
    >
      {ARTICLE_GOAL_SHORT[goal]}
    </span>
  );
}

export function RoleBadge({ role }: { role?: TgPostRole | null }) {
  if (!role) return null;
  const isForYou = role === "for_you";
  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
        isForYou
          ? "bg-amber-500/15 border-amber-500/35 text-amber-300"
          : "bg-slate-700/60 border-slate-600/60 text-slate-300"
      }`}
    >
      {isForYou ? "Для вас" : "Дневник"}
    </span>
  );
}

const FORMAT_STYLES: Record<ReelFormat, string> = {
  story: "bg-purple-500/15 border-purple-500/30 text-purple-300",
  contrast: "bg-purple-500/15 border-purple-500/30 text-purple-300",
  kitchen: "bg-purple-500/15 border-purple-500/30 text-purple-300",
  skit: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  replica: "bg-purple-500/15 border-purple-500/30 text-purple-300",
};

const REEL_GOAL_STYLES: Record<ReelGoal, string> = {
  reach: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  trust: "bg-violet-500/15 text-violet-300 border-violet-500/30",
  convert: "bg-amber-500/15 text-amber-300 border-amber-500/30",
};

const REEL_GOAL_DOTS: Record<ReelGoal, string> = {
  reach: "bg-emerald-400",
  trust: "bg-violet-400",
  convert: "bg-amber-400",
};

export function FormatBadge({ format }: { format?: ReelFormat | null }) {
  if (!format) return null;
  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${FORMAT_STYLES[format]}`}
    >
      {REEL_FORMAT_LABELS[format]}
    </span>
  );
}

export function ReelGoalBadge({ goal }: { goal?: ReelGoal | null }) {
  if (!goal) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${REEL_GOAL_STYLES[goal]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${REEL_GOAL_DOTS[goal]}`} />
      <span>{REEL_GOAL_SHORT[goal]}</span>
    </span>
  );
}

export function getRoleLongLabel(role?: TgPostRole | null): string {
  if (!role) return "";
  return TG_ROLE_LABELS[role];
}
