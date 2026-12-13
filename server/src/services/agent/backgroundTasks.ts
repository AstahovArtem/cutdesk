import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import type {
  AgentBackgroundJob,
  AgentStreamEvent,
  LintResult,
} from "@studio/shared";

interface InternalJob {
  job: AgentBackgroundJob;
  abortController: AbortController;
  emitter: EventEmitter;
}

const MAX_HISTORY = 40;

export class BackgroundAgentManager {
  private readonly jobs = new Map<string, InternalJob>();

  listJobs(): AgentBackgroundJob[] {
    return Array.from(this.jobs.values())
      .map((j) => ({ ...j.job }))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  getJob(id: string): AgentBackgroundJob | null {
    const entry = this.jobs.get(id);
    return entry ? { ...entry.job } : null;
  }

  getRunningForSession(sessionId: string): InternalJob | null {
    for (const entry of this.jobs.values()) {
      if (entry.job.sessionId === sessionId && entry.job.status === "running") {
        return entry;
      }
    }
    return null;
  }

  getLatestForItem(
    itemId: string,
    kind?: AgentBackgroundJob["kind"],
  ): AgentBackgroundJob | null {
    let best: AgentBackgroundJob | null = null;
    for (const entry of this.jobs.values()) {
      if (entry.job.itemId !== itemId) continue;
      if (kind && entry.job.kind !== kind) continue;
      if (!best || entry.job.startedAt > best.startedAt) {
        best = { ...entry.job };
      }
    }
    return best;
  }

  createJob(init: {
    kind: AgentBackgroundJob["kind"];
    label: string;
    itemId?: string | null;
    reelSlug?: string | null;
    sessionId?: string | null;
    stage?: string;
  }): InternalJob {
    const id = `ajob-${crypto.randomUUID().slice(0, 12)}`;
    const job: AgentBackgroundJob = {
      id,
      kind: init.kind,
      itemId: init.itemId ?? null,
      resultItemId: null,
      reelSlug: init.reelSlug ?? null,
      sessionId: init.sessionId ?? null,
      label: init.label,
      status: "running",
      stage: init.stage ?? "Запуск...",
      progress: 5,
      partialText: "",
      resultText: null,
      hookTitle: null,
      cheatSheet: null,
      shotNotes: null,
      caption: null,
      reelGoal: null,
      series: null,
      threadsTopicTag: null,
      threadsReply: null,
      threadsReplies: null,
      lintResult: null,
      hooks: null,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };

    const internal: InternalJob = {
      job,
      abortController: new AbortController(),
      emitter: new EventEmitter(),
    };
    internal.emitter.setMaxListeners(30);
    this.jobs.set(id, internal);
    this.pruneOld();
    return internal;
  }

  updateJob(
    id: string,
    patch: Partial<
      Pick<
        AgentBackgroundJob,
        | "status"
        | "stage"
        | "progress"
        | "partialText"
        | "resultText"
        | "resultItemId"
        | "reelSlug"
        | "hookTitle"
        | "cheatSheet"
        | "shotNotes"
        | "caption"
        | "reelGoal"
        | "series"
        | "threadsTopicTag"
        | "threadsReply"
        | "threadsReplies"
        | "lintResult"
        | "hooks"
        | "error"
        | "finishedAt"
      >
    >,
  ): AgentBackgroundJob | null {
    const entry = this.jobs.get(id);
    if (!entry) return null;
    Object.assign(entry.job, patch);
    entry.emitter.emit("update", { ...entry.job });
    return { ...entry.job };
  }

  emitStreamEvent(id: string, event: AgentStreamEvent): void {
    const entry = this.jobs.get(id);
    if (!entry) return;
    if (event.type === "delta" && event.text) {
      entry.job.partialText = (entry.job.partialText ?? "") + event.text;
    }
    entry.emitter.emit("stream", event);
  }

  subscribeStream(
    id: string,
    listener: (ev: AgentStreamEvent) => void,
  ): () => void {
    const entry = this.jobs.get(id);
    if (!entry) return () => undefined;
    entry.emitter.on("stream", listener);
    return () => {
      entry.emitter.off("stream", listener);
    };
  }

  cancelJob(id: string): AgentBackgroundJob | null {
    const entry = this.jobs.get(id);
    if (!entry) return null;
    if (entry.job.status === "running") {
      entry.job.status = "cancelled";
      entry.job.stage = "Остановлено пользователем";
      entry.job.finishedAt = new Date().toISOString();
      entry.abortController.abort();
      entry.emitter.emit("stream", {
        type: "error",
        error: "Задача остановлена пользователем",
        sessionId: entry.job.sessionId ?? undefined,
      } satisfies AgentStreamEvent);
      entry.emitter.emit("update", { ...entry.job });
    }
    return { ...entry.job };
  }

  private pruneOld(): void {
    if (this.jobs.size <= MAX_HISTORY) return;
    const finished = Array.from(this.jobs.values())
      .filter((e) => e.job.status !== "running")
      .sort((a, b) => a.job.startedAt.localeCompare(b.job.startedAt));
    while (this.jobs.size > MAX_HISTORY && finished.length > 0) {
      const oldest = finished.shift();
      if (oldest) this.jobs.delete(oldest.job.id);
    }
  }
}
