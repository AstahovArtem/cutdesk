import type { UiEventInput, UiEventType } from "@studio/shared";

const FLUSH_INTERVAL_MS = 4000;
const MAX_QUEUE_SIZE = 15;

const SESSION_ID = `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

let currentScreen = "plan";
let queue: UiEventInput[] = [];
let flushTimer: number | null = null;
let initialized = false;

/**
 * Collapse dynamic per-item IDs inside data-testid so clicks on different items
 * aggregate into one clean UX metric (e.g. "plan-card-tg-123" -> "plan-card-*").
 */
function normalizeTestId(raw: string): string {
  const id = raw.trim();
  const dynamicPrefixes = [
    "reel-project-item-",
    "reel-suggestion-apply-",
    "reel-suggestion-screenshot-",
    "reel-suggestion-",
    "rebuild-choice-",
    "set-primary-take-",
    "plan-item-",
    "kanban-card-",
    "tg-item-",
    "threads-item-",
    "article-item-",
    "reel-item-",
    "inbox-item-",
    "memory-item-",
  ];
  for (const prefix of dynamicPrefixes) {
    if (id.startsWith(prefix) && id.length > prefix.length) {
      return `${prefix}*`;
    }
  }
  return id.slice(0, 120);
}

function cleanLabel(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, 64);
}

function extractElementInfo(el: HTMLElement): { target: string; label: string } | null {
  // Never track text inputs / textareas / passwords (privacy & noise)
  const tag = el.tagName.toLowerCase();
  if (tag === "textarea" || tag === "body" || tag === "html") return null;
  if (tag === "input") {
    const type = ((el as HTMLInputElement).type || "text").toLowerCase();
    if (type !== "checkbox" && type !== "radio" && type !== "submit" && type !== "button") {
      return null;
    }
  }

  const testId = el.getAttribute("data-testid");
  const ariaLabel = cleanLabel(el.getAttribute("aria-label"));
  const titleAttr = cleanLabel(el.getAttribute("title"));

  // Prefer concise visible button/tab text; skip long card bodies
  let text = "";
  if (tag === "button" || tag === "a" || el.getAttribute("role") === "button" || el.getAttribute("role") === "tab") {
    const rawText = cleanLabel(el.innerText || el.textContent);
    if (rawText && rawText.length <= 60) {
      text = rawText;
    }
  } else if (tag === "select") {
    text = ariaLabel || titleAttr || "Выпадающий список";
  } else if (tag === "input") {
    const parentLabel = el.closest("label");
    text = ariaLabel || titleAttr || cleanLabel(parentLabel?.innerText);
  }

  const label = ariaLabel || text || titleAttr || "";

  if (testId) {
    return {
      target: normalizeTestId(testId),
      label: label || normalizeTestId(testId),
    };
  }

  if (label) {
    const prefix = tag === "select" ? "select" : tag === "input" ? "toggle" : "btn";
    return {
      target: `${prefix}:${label.toLowerCase().slice(0, 80)}`,
      label,
    };
  }

  return null;
}

export function flushUiAnalytics(useBeacon = false): void {
  if (queue.length === 0) return;
  const batch = queue.splice(0, queue.length);
  const payload = JSON.stringify({ events: batch });

  if (useBeacon && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
    try {
      const blob = new Blob([payload], { type: "application/json" });
      navigator.sendBeacon("/api/analytics/events", blob);
      return;
    } catch {
      // fall through to fetch
    }
  }

  try {
    void fetch("/api/analytics/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // ignore network errors silently
  }
}

export function trackUiEvent(
  eventType: UiEventType,
  target: string,
  label?: string,
  screenOverride?: string
): void {
  if (!target.trim()) return;
  queue.push({
    sessionId: SESSION_ID,
    eventType,
    screen: screenOverride || currentScreen,
    target: target.slice(0, 140),
    label: cleanLabel(label),
    createdAt: new Date().toISOString(),
  });
  if (queue.length >= MAX_QUEUE_SIZE) {
    flushUiAnalytics(false);
  }
}

export function trackScreenView(screen: string, subView?: string): void {
  currentScreen = screen;
  const target = subView ? `screen:${screen}:${subView}` : `screen:${screen}`;
  const label = subView ? `${screen} · ${subView}` : screen;
  trackUiEvent("nav", target, label, screen);
}

export function initUiAnalytics(): () => void {
  if (initialized) return () => {};
  initialized = true;

  const onClick = (e: MouseEvent) => {
    const rawTarget = e.target;
    if (!(rawTarget instanceof Element)) return;
    const interactive = rawTarget.closest(
      'button, a, [role="button"], [role="tab"], select, input[type="checkbox"], input[type="radio"], [data-testid]'
    );
    if (!(interactive instanceof HTMLElement)) return;
    const info = extractElementInfo(interactive);
    if (!info) return;
    trackUiEvent("click", info.target, info.label);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (key === "k") {
      trackUiEvent("shortcut", "shortcut:cmd+k", "Cmd+K (палитра команд)");
    } else if (key === "s") {
      trackUiEvent("shortcut", "shortcut:cmd+s", "Cmd+S (сохранить)");
    } else if (e.shiftKey && key === "c") {
      trackUiEvent("shortcut", "shortcut:cmd+shift+c", "Cmd+Shift+C (копировать)");
    }
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      flushUiAnalytics(true);
    }
  };

  const onPageHide = () => {
    flushUiAnalytics(true);
  };

  document.addEventListener("click", onClick, { capture: true });
  window.addEventListener("keydown", onKeyDown, { capture: true });
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", onPageHide);
  flushTimer = window.setInterval(() => flushUiAnalytics(false), FLUSH_INTERVAL_MS);

  return () => {
    initialized = false;
    document.removeEventListener("click", onClick, { capture: true });
    window.removeEventListener("keydown", onKeyDown, { capture: true });
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", onPageHide);
    if (flushTimer !== null) {
      window.clearInterval(flushTimer);
      flushTimer = null;
    }
    flushUiAnalytics(true);
  };
}
