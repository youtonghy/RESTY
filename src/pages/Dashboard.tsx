import {
  ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { CSSProperties, SVGProps } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../store";
import type { TimerPhase } from "../types";
import * as api from "../utils/api";
import {
  DRAG_INTENT_THRESHOLD_PX,
  DRAG_REORDER_DELAY_MS,
  getDragReorderCandidate,
  type DragLayoutSnapshot,
  type GridMetrics,
  type LayoutItem,
} from "./dashboardDrag";
import { XIcon } from "../components/Common/Icons";
import "./Dashboard.css";

type SlotType = Extract<TimerPhase, "work" | "break">;

interface PlaceholderSlot {
  id: string;
  type: SlotType;
  start: Date;
}

interface NextSlot {
  type: SlotType;
  start: Date;
  source: "timer" | "schedule";
}

const SHIFT_BLUEPRINT: Array<{ type: SlotType; hour: number; minute: number }> =
  [
    { type: "work", hour: 9, minute: 0 },
    { type: "break", hour: 11, minute: 30 },
    { type: "work", hour: 13, minute: 30 },
    { type: "break", hour: 16, minute: 0 },
  ];

type LocalTipSource = "local" | "health";

// 仪表盘默认贴士文案（i18n 资源缺失时回退）
const TIP_LIBRARY_FALLBACK: Record<
  "zh" | "en",
  Record<LocalTipSource, string[]>
> = {
  zh: {
    local: [
      "遵循20-20-20法则，每20分钟远眺20秒。",
      "显示器亮度略高于环境，减少瞳孔疲劳。",
      "每小时起身伸展肩颈，缓解肌肉紧绷。",
      "保持眨眼频率，每次眨眼都让角膜滋润。",
      "饮水分散在全天，维持泪膜稳定。",
      "屏幕顶部略低于视线，放松颈部发力。",
      "午后开启暖色温模式，柔化蓝光刺激。",
      "阅读合适字号，避免眼睛长时间聚焦。",
    ],
    health: [
      "拒绝久坐，每45分钟起身活动2到3分钟。",
      "每小时喝一杯水，别等口渴才补水。",
      "耳朵与肩膀保持一线，防止脖子前倾。",
      "键盘靠近身体，手肘约90度减轻肩腕负担。",
      "双脚平放地面，让腰背获得稳定支撑。",
      "午休闭目10分钟，缓解大脑与眼部疲劳。",
      "接电话时别夹手机，避免颈侧肌肉紧张。",
      "下班前做肩胛后缩训练，舒缓圆肩驼背。",
    ],
  },
  en: {
    local: [
      "Follow the 20-20-20 rule; focus far regularly.",
      "Align screen brightness with ambient light levels.",
      "Blink deliberately ten times each hour to refresh tears.",
      "Keep monitor top slightly below relaxed eye level.",
      "Stand and stretch every 60 minutes to relax posture.",
      "Sip water often to keep your tear film stable.",
      "Enable night mode after sunset to soften blue light.",
      "Increase text size to avoid squinting or leaning in.",
    ],
    health: [
      "Avoid prolonged sitting; stand up for 2-3 minutes every 45 minutes.",
      "Drink water each hour instead of waiting to feel thirsty.",
      "Keep ears aligned over shoulders to prevent forward-head posture.",
      "Keep the keyboard close and elbows near 90 degrees.",
      "Keep both feet flat on the floor to support your lower back.",
      "Take a 10-minute eye-closed break at lunch to reset fatigue.",
      "Do not cradle your phone between shoulder and neck during calls.",
      "Do scapular retraction stretches before ending the workday.",
    ],
  },
};

// 时间/进度计算工具：倒计时显示、进度比例等
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

const joinParts = (parts: Array<string | null | undefined>) =>
  parts.filter(Boolean).join(" · ");

const pad2 = (n: number) => String(n).padStart(2, "0");

const formatCountdown = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${pad2(minutes)}:${pad2(seconds)}`;
};

interface CountdownDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const getDaysInMonth = (year: number, month: number) =>
  new Date(year, month, 0).getDate();

const getDefaultCountdownDate = () => {
  const date = new Date();
  date.setHours(date.getHours() + 1);
  date.setSeconds(0, 0);
  return date;
};

const getCountdownPartsFromTarget = (
  targetAt: string | null,
): CountdownDateTimeParts => {
  const parsed = targetAt ? new Date(targetAt) : getDefaultCountdownDate();
  const date = Number.isNaN(parsed.getTime()) ? getDefaultCountdownDate() : parsed;
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: Math.min(55, Math.round(date.getMinutes() / 5) * 5),
  };
};

const buildCountdownTargetAt = (parts: CountdownDateTimeParts) => {
  const safeDay = Math.min(parts.day, getDaysInMonth(parts.year, parts.month));
  return new Date(
    parts.year,
    parts.month - 1,
    safeDay,
    parts.hour,
    parts.minute,
    0,
    0,
  ).toISOString();
};

const getCountdownProgress = (
  startedAt: string | null | undefined,
  targetAt: string | null | undefined,
  now: Date,
) => {
  if (!startedAt || !targetAt) return undefined;
  const startTime = new Date(startedAt).getTime();
  const targetTime = new Date(targetAt).getTime();
  if (
    !Number.isFinite(startTime) ||
    !Number.isFinite(targetTime) ||
    targetTime <= startTime
  ) {
    return 0;
  }
  const remaining = targetTime - now.getTime();
  return clamp01(remaining / (targetTime - startTime));
};

const formatCountdownTargetLabel = (
  targetAt: string | null,
  language: string,
  fallback: string,
) => {
  if (!targetAt) return fallback;
  const target = new Date(targetAt);
  if (Number.isNaN(target.getTime())) return fallback;
  return new Intl.DateTimeFormat(language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(target);
};

const getCountdownParts = (targetAt: string | null, now: Date) => {
  if (!targetAt) return null;
  const target = new Date(targetAt);
  if (Number.isNaN(target.getTime())) return null;
  const diffMs = target.getTime() - now.getTime();
  const totalSeconds = Math.max(0, Math.floor(diffMs / 1000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  return {
    days,
    hours,
    minutes,
    isExpired: diffMs <= 0,
  };
};

const getStartOfWeek = (date: Date) => {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const day = start.getDay();
  const diff = (day + 6) % 7; // ISO week: Monday = 0
  start.setDate(start.getDate() - diff);
  return start;
};

const addDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

const getProgressBetween = (start: Date, end: Date, current: Date) => {
  const total = end.getTime() - start.getTime();
  if (total <= 0) {
    return 0;
  }
  return clamp01((current.getTime() - start.getTime()) / total);
};

const generatePlaceholderSlots = (reference: Date): PlaceholderSlot[] => {
  const startOfDay = new Date(reference);
  startOfDay.setHours(0, 0, 0, 0);

  const slots: PlaceholderSlot[] = [];
  for (let dayOffset = 0; dayOffset < 4; dayOffset += 1) {
    SHIFT_BLUEPRINT.forEach((blueprint, index) => {
      const start = new Date(startOfDay);
      start.setDate(start.getDate() + dayOffset);
      start.setHours(blueprint.hour, blueprint.minute, 0, 0);
      slots.push({
        id: `${blueprint.type}-${dayOffset}-${index}`,
        type: blueprint.type,
        start,
      });
    });
  }
  return slots.sort((a, b) => a.start.getTime() - b.start.getTime());
};

const normalizeTipPool = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter((item) => item.length > 0);
};

const generateTip = (pool: string[], fallback: string): string => {
  if (!pool.length) {
    return fallback;
  }
  const randomIndex = Math.floor(Math.random() * pool.length);
  return pool[randomIndex] ?? fallback;
};

type CardId = "status" | "next" | "progress" | "tips" | "clock" | "countdown";

type ProgressScope = "day" | "week" | "month" | "year";
type ProgressPalette = "warm" | "cool";

// 进度卡片配色范围（用于生成渐变）
const PROGRESS_TONE_RANGES: Record<
  ProgressPalette,
  { min: number; max: number }
> = {
  warm: { min: 8, max: 48 },
  cool: { min: 180, max: 240 },
};

const createSeededRandom = (seed: string) => {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h += 0x6d2b79f5;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const clampHue = (value: number) => {
  let hue = value % 360;
  if (hue < 0) hue += 360;
  return hue;
};

const toHsl = (hue: number, saturation: number, lightness: number) =>
  `hsl(${Math.round(hue)}, ${Math.round(saturation)}%, ${Math.round(lightness)}%)`;

const toHsla = (
  hue: number,
  saturation: number,
  lightness: number,
  alpha: number,
) =>
  `hsla(${Math.round(hue)}, ${Math.round(saturation)}%, ${Math.round(lightness)}%, ${alpha.toFixed(
    2,
  )})`;

const generateProgressGradient = (seed: string, tone: ProgressPalette) => {
  const rng = createSeededRandom(`${tone}:${seed}`);
  const range = PROGRESS_TONE_RANGES[tone];
  const baseHue = range.min + rng() * (range.max - range.min);
  const accentHue = clampHue(baseHue + (rng() - 0.5) * 45); // 增加渐变色相偏移，提高对比度
  const baseSaturation = 85 + rng() * 15; // 85-100 更饱满
  const accentSaturation = 90 + rng() * 10; // 90-100
  const baseLightness = 45 + rng() * 15; // 45-60 更鲜明，避免过白
  const accentLightness = 45 + rng() * 15; // 45-60

  const colorStart = toHsl(baseHue, baseSaturation, baseLightness);
  const colorEnd = toHsl(accentHue, accentSaturation, accentLightness);
  
  // 为 SVG 图标单独生成一个对比色（稍微偏移色相，提高饱和度，降低亮度）
  const iconHue = clampHue(accentHue + (rng() > 0.5 ? 30 : -30));
  const iconColor = toHsl(iconHue, 100, 40);

  const glow = toHsla(
    accentHue,
    (baseSaturation + accentSaturation) / 2,
    accentLightness,
    0.32,
  );

  return {
    gradient: `linear-gradient(90deg, ${colorStart} 0%, ${colorEnd} 100%)`,
    glow,
    accent: iconColor,
  };
};

interface ClockCardSettings {
  timeZone: string | null;
  use12Hour: boolean;
}

interface TipsCardSettings {
  source: "local" | "health" | "hitokoto";
}

interface ProgressCardSettings {
  scope: ProgressScope;
  palette?: ProgressPalette;
}

interface CountdownCardSettings {
  title: string;
  targetAt: string | null;
  startedAt?: string | null;
}

interface CardSettings {
  clock?: ClockCardSettings;
  tips?: TipsCardSettings;
  progress?: ProgressCardSettings;
  countdown?: CountdownCardSettings;
}

interface CardInstance {
  instanceId: string;
  type: CardId;
  layout: LayoutItem;
  styleId?: string | null;
  settings?: CardSettings;
}

// 网格/卡片布局基础配置
const GRID_COLUMNS = 12;
const BASE_SPAN = 2;
const FALLBACK_TRACK_SIZE = 120;
const DRAG_SETTLE_ANIMATION_MS = 520;
const CARD_ORDER: CardId[] = [
  "status",
  "next",
  "progress",
  "tips",
  "clock",
  "countdown",
];
const MAX_GRID_ROWS = 120;
const CARD_STORAGE_KEY = "resty.dashboard.cards.v2";
interface CardStylePreset {
  id: string;
  name: string;
}

// 读取时区下拉：过滤不可用的时区
const SUPPORTED_TIMEZONES: Set<string> | null = (() => {
  const supportedValuesOf = (
    Intl as { supportedValuesOf?: (key: string) => string[] }
  ).supportedValuesOf;
  if (typeof supportedValuesOf !== "function") {
    return null;
  }
  try {
    const timeZones = supportedValuesOf("timeZone");
    return Array.isArray(timeZones) && timeZones.length
      ? new Set(timeZones)
      : null;
  } catch (error) {
    return null;
  }
})();

const sanitizeTimeZone = (zone: unknown): string | null => {
  if (typeof zone !== "string" || zone.trim() === "") return null;
  const normalized = zone.trim();
  if (SUPPORTED_TIMEZONES && !SUPPORTED_TIMEZONES.has(normalized)) {
    return null;
  }
  try {
    const formatter = new Intl.DateTimeFormat(undefined, {
      timeZone: normalized,
    });
    formatter.format(Date.now());
    return normalized;
  } catch (error) {
    return null;
  }
};

const sanitizeClockSettings = (
  settings: unknown,
): ClockCardSettings | undefined => {
  if (!settings || typeof settings !== "object") return undefined;
  const clock = settings as Partial<ClockCardSettings> &
    Record<string, unknown>;
  const timeZone = sanitizeTimeZone(clock.timeZone);
  const use12Hour =
    clock.use12Hour === undefined ? false : Boolean(clock.use12Hour);
  if (timeZone === null && !use12Hour) {
    return undefined;
  }
  return {
    timeZone,
    use12Hour,
  };
};

const sanitizeTipsSettings = (
  settings: unknown,
): TipsCardSettings | undefined => {
  if (!settings || typeof settings !== "object") return undefined;
  const source = (settings as TipsCardSettings).source;
  if (source === "hitokoto") {
    return { source: "hitokoto" };
  }
  if (source === "health") {
    return { source: "health" };
  }
  return undefined;
};

const sanitizeProgressSettings = (
  settings: unknown,
): ProgressCardSettings | undefined => {
  if (!settings || typeof settings !== "object") return undefined;
  const raw = settings as ProgressCardSettings;
  const scope =
    raw.scope === "week" ||
    raw.scope === "month" ||
    raw.scope === "year" ||
    raw.scope === "day"
      ? raw.scope
      : "day";
  const palette: ProgressPalette = raw.palette === "warm" ? "warm" : "cool";
  return { scope, palette };
};

const sanitizeCountdownSettings = (
  settings: unknown,
): CountdownCardSettings | undefined => {
  if (!settings || typeof settings !== "object") return undefined;
  const raw = settings as Partial<CountdownCardSettings> &
    Record<string, unknown>;
  const title =
    typeof raw.title === "string" ? raw.title.trim().slice(0, 80) : "";
  const targetAt =
    typeof raw.targetAt === "string" &&
    !Number.isNaN(new Date(raw.targetAt).getTime())
      ? raw.targetAt
      : null;
  const startedAt =
    typeof raw.startedAt === "string" &&
    !Number.isNaN(new Date(raw.startedAt).getTime())
      ? raw.startedAt
      : null;
  if (!title && !targetAt) {
    return undefined;
  }
  return {
    title,
    targetAt,
    startedAt: startedAt ?? (targetAt ? new Date().toISOString() : null),
  };
};

const sanitizeCardSettings = (settings: unknown): CardSettings | undefined => {
  if (!settings || typeof settings !== "object") return undefined;
  const clock = sanitizeClockSettings((settings as CardSettings).clock);
  const tips = sanitizeTipsSettings((settings as CardSettings).tips);
  const progress = sanitizeProgressSettings(
    (settings as CardSettings).progress,
  );
  const countdown = sanitizeCountdownSettings(
    (settings as CardSettings).countdown,
  );
  if (!clock && !tips && !progress && !countdown) {
    return undefined;
  }
  return {
    ...(clock ? { clock } : undefined),
    ...(tips ? { tips } : undefined),
    ...(progress ? { progress } : undefined),
    ...(countdown ? { countdown } : undefined),
  };
};
const CARD_LIMITS: Record<
  CardId,
  { minW: number; minH: number; initial: LayoutItem }
> = {
  status: {
    minW: BASE_SPAN,
    minH: BASE_SPAN,
    initial: { x: 0, y: 0, w: BASE_SPAN, h: BASE_SPAN },
  },
  next: {
    minW: BASE_SPAN,
    minH: BASE_SPAN,
    initial: { x: BASE_SPAN, y: 0, w: BASE_SPAN, h: BASE_SPAN },
  },
  progress: {
    minW: BASE_SPAN,
    minH: BASE_SPAN,
    initial: { x: BASE_SPAN * 2, y: 0, w: BASE_SPAN, h: BASE_SPAN },
  },
  tips: {
    minW: BASE_SPAN * 2,
    minH: BASE_SPAN,
    initial: { x: 0, y: BASE_SPAN, w: BASE_SPAN * 2, h: BASE_SPAN },
  },
  clock: {
    minW: BASE_SPAN * 2,
    minH: BASE_SPAN,
    initial: { x: BASE_SPAN * 2, y: BASE_SPAN, w: BASE_SPAN * 2, h: BASE_SPAN },
  },
  countdown: {
    minW: BASE_SPAN * 2,
    minH: BASE_SPAN,
    initial: { x: BASE_SPAN * 4, y: BASE_SPAN, w: BASE_SPAN * 2, h: BASE_SPAN },
  },
};
const CARD_STYLE_PRESETS: Record<CardId, CardStylePreset[]> = {
  status: [],
  next: [],
  progress: [],
  tips: [],
  clock: [],
  countdown: [],
};
const PROGRESS_PRESETS: Array<{ scope: ProgressScope; layout: LayoutItem }> = [
  {
    scope: "day",
    layout: { x: BASE_SPAN * 2, y: 0, w: BASE_SPAN, h: BASE_SPAN },
  },
  {
    scope: "week",
    layout: { x: BASE_SPAN * 3, y: 0, w: BASE_SPAN, h: BASE_SPAN },
  },
  {
    scope: "month",
    layout: { x: BASE_SPAN * 4, y: 0, w: BASE_SPAN, h: BASE_SPAN },
  },
  {
    scope: "year",
    layout: { x: BASE_SPAN * 5, y: 0, w: BASE_SPAN, h: BASE_SPAN },
  },
];

// 网格布局计算：限制尺寸并寻找可放置位置
const clampLayout = (type: CardId, candidate: LayoutItem): LayoutItem => {
  const limits = CARD_LIMITS[type];

  let width = Math.max(limits.minW, Math.min(candidate.w, GRID_COLUMNS));
  let x = Math.max(0, Math.min(candidate.x, GRID_COLUMNS - width));
  width = Math.min(width, GRID_COLUMNS - x);

  const height = Math.max(limits.minH, candidate.h);
  const y = Math.max(0, candidate.y);

  return { x, y, w: width, h: height };
};

const rectanglesOverlap = (a: LayoutItem, b: LayoutItem) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

const findSlot = (
  width: number,
  height: number,
  preferredX: number,
  preferredY: number,
  occupied: LayoutItem[],
): LayoutItem => {
  const safeWidth = Math.min(width, GRID_COLUMNS);
  const safeHeight = Math.max(1, height);
  const startRow = Math.max(0, preferredY);
  const maxStartX = Math.max(0, GRID_COLUMNS - safeWidth);
  const clampPreferredX = Math.max(0, Math.min(preferredX, maxStartX));

  for (let y = startRow; y < MAX_GRID_ROWS; y += 1) {
    const orderedColumns: number[] = [];
    for (let x = clampPreferredX; x <= maxStartX; x += 1)
      orderedColumns.push(x);
    for (let x = 0; x < clampPreferredX; x += 1) orderedColumns.push(x);

    for (const x of orderedColumns) {
      const rect = { x, y, w: safeWidth, h: safeHeight };
      const hasCollision = occupied.some((item) =>
        rectanglesOverlap(rect, item),
      );
      if (!hasCollision) {
        return rect;
      }
    }
  }

  for (let y = 0; y < startRow; y += 1) {
    for (let x = 0; x <= maxStartX; x += 1) {
      const rect = { x, y, w: safeWidth, h: safeHeight };
      const hasCollision = occupied.some((item) =>
        rectanglesOverlap(rect, item),
      );
      if (!hasCollision) {
        return rect;
      }
    }
  }

  return { x: clampPreferredX, y: startRow, w: safeWidth, h: safeHeight };
};

const resolveInstances = (
  instances: CardInstance[],
  targetId: string,
  candidate: LayoutItem,
): CardInstance[] => {
  const ordered = [...instances].sort((a, b) =>
    a.instanceId === targetId ? -1 : b.instanceId === targetId ? 1 : 0,
  );

  const occupied: LayoutItem[] = [];
  const placements = new Map<string, LayoutItem>();

  for (const card of ordered) {
    const desired = clampLayout(
      card.type,
      card.instanceId === targetId ? candidate : card.layout,
    );
    const slot = findSlot(desired.w, desired.h, desired.x, desired.y, occupied);
    occupied.push(slot);
    placements.set(card.instanceId, slot);
  }

  return instances.map((card) => ({
    ...card,
    layout: placements.get(card.instanceId) ?? card.layout,
  }));
};

const createInitialInstances = (): CardInstance[] => {
  const instances: CardInstance[] = [
    {
      instanceId: "status-0",
      type: "status",
      layout: { ...CARD_LIMITS.status.initial },
      styleId: null,
      settings: undefined,
    },
    {
      instanceId: "next-0",
      type: "next",
      layout: { ...CARD_LIMITS.next.initial },
      styleId: null,
      settings: undefined,
    },
  ];

  PROGRESS_PRESETS.forEach((preset, index) => {
    instances.push({
      instanceId: `progress-${index}`,
      type: "progress",
      layout: clampLayout("progress", preset.layout),
      styleId: null,
      settings: { progress: { scope: preset.scope, palette: "cool" } },
    });
  });

  instances.push(
    {
      instanceId: "tips-0",
      type: "tips",
      layout: { ...CARD_LIMITS.tips.initial },
      styleId: null,
      settings: undefined,
    },
    {
      instanceId: "clock-0",
      type: "clock",
      layout: { ...CARD_LIMITS.clock.initial },
      styleId: null,
      settings: undefined,
    },
    {
      instanceId: "countdown-0",
      type: "countdown",
      layout: { ...CARD_LIMITS.countdown.initial },
      styleId: null,
      settings: undefined,
    },
  );

  return instances;
};

const createCardInstance = (
  type: CardId,
  existing: CardInstance[],
): CardInstance => {
  const limits = CARD_LIMITS[type];
  const occupied = existing.map((item) => item.layout);
  const preferred = limits.initial;
  const slot = findSlot(
    limits.initial.w,
    limits.initial.h,
    preferred.x,
    preferred.y,
    occupied,
  );
  let settings: CardSettings | undefined;
  if (type === "progress") {
    settings = { progress: { scope: "day", palette: "cool" } };
  }
  return {
    instanceId: `${type}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`,
    type,
    layout: clampLayout(type, slot),
    styleId: null,
    settings,
  };
};

const settingsEqual = (a?: CardSettings, b?: CardSettings) => {
  const ac = a?.clock;
  const bc = b?.clock;
  const aZone = ac?.timeZone ?? null;
  const bZone = bc?.timeZone ?? null;
  const aMode = ac?.use12Hour ?? false;
  const bMode = bc?.use12Hour ?? false;
  const at = a?.tips;
  const bt = b?.tips;
  const aSource = at?.source ?? "local";
  const bSource = bt?.source ?? "local";
  const ap = a?.progress;
  const bp = b?.progress;
  const aScope = ap?.scope ?? null;
  const bScope = bp?.scope ?? null;
  const aPalette = ap?.palette ?? "cool";
  const bPalette = bp?.palette ?? "cool";
  const ad = a?.countdown;
  const bd = b?.countdown;
  const aCountdownTitle = ad?.title ?? "";
  const bCountdownTitle = bd?.title ?? "";
  const aCountdownTarget = ad?.targetAt ?? null;
  const bCountdownTarget = bd?.targetAt ?? null;
  const aCountdownStart = ad?.startedAt ?? null;
  const bCountdownStart = bd?.startedAt ?? null;
  return (
    aZone === bZone &&
    aMode === bMode &&
    aSource === bSource &&
    aScope === bScope &&
    aPalette === bPalette &&
    aCountdownTitle === bCountdownTitle &&
    aCountdownTarget === bCountdownTarget &&
    aCountdownStart === bCountdownStart
  );
};

const cardsEqual = (a: CardInstance[], b: CardInstance[]) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const lhs = a[i];
    const rhs = b[i];
    if (lhs.instanceId !== rhs.instanceId || lhs.type !== rhs.type)
      return false;
    if ((lhs.styleId ?? null) !== (rhs.styleId ?? null)) return false;
    if (!settingsEqual(lhs.settings, rhs.settings)) return false;
    const la = lhs.layout;
    const lb = rhs.layout;
    if (la.x !== lb.x || la.y !== lb.y || la.w !== lb.w || la.h !== lb.h)
      return false;
  }
  return true;
};

const loadPersistedCards = (): CardInstance[] | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(CARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CardInstance[];
    const sanitized: CardInstance[] = [];
    for (const item of parsed) {
      if (!item || !item.instanceId || typeof item.type !== "string") continue;
      let rawType = item.type as CardId | ProgressScope;
      let inferredScope: ProgressScope | undefined;
      if (
        rawType === "day" ||
        rawType === "week" ||
        rawType === "month" ||
        rawType === "year"
      ) {
        inferredScope = rawType;
        rawType = "progress";
      }
      const type = rawType as CardId;
      if (!CARD_LIMITS[type]) continue;
      let settings = sanitizeCardSettings((item as CardInstance).settings);
      if (inferredScope) {
        const scope = settings?.progress?.scope ?? inferredScope;
        const palette: ProgressPalette =
          settings?.progress?.palette === "warm" ? "warm" : "cool";
        settings = {
          ...(settings ?? {}),
          progress: { scope, palette },
        };
      }
      sanitized.push({
        instanceId: item.instanceId,
        type,
        layout: clampLayout(type, item.layout),
        styleId: item.styleId ?? null,
        settings,
      });
    }
    return sanitized.length ? sanitized : null;
  } catch (error) {
    console.warn("Failed to load dashboard cards:", error);
    return null;
  }
};

const migrateLegacyLayout = (): CardInstance[] | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem("resty.dashboard.layout.v1");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<
      Record<CardId | ProgressScope, LayoutItem>
    >;
    const fallback = createInitialInstances();
    return fallback.map((card) => ({
      ...card,
      layout: clampLayout(
        card.type,
        card.type === "progress"
          ? (parsed?.[
              (card.settings?.progress?.scope ?? "day") as
                | CardId
                | ProgressScope
            ] ?? card.layout)
          : (parsed?.[card.type] ?? card.layout),
      ),
      styleId: null,
      settings: card.type === "progress" ? card.settings : undefined,
    }));
  } catch (error) {
    console.warn("Failed to migrate legacy dashboard layout:", error);
    return null;
  }
};

const persistCards = (cards: CardInstance[]) => {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CARD_STORAGE_KEY, JSON.stringify(cards));
  } catch (error) {
    console.warn("Failed to persist dashboard cards:", error);
  }
};

// 进入视口时触发淡入动画（卡片出现动效）
function useFadeInOnScroll<T extends HTMLElement>(delay: number) {
  const ref = useRef<T | null>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.style.setProperty("--tile-delay", `${delay}ms`);

    if (isVisible) return;

    const rect = node.getBoundingClientRect();
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    const viewportHeight =
      window.innerHeight || document.documentElement.clientHeight;
    if (
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < viewportHeight &&
      rect.left < viewportWidth
    ) {
      setIsVisible(true);
      return;
    }

    if (typeof IntersectionObserver === "undefined") {
      setIsVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setIsVisible(true);
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.2 },
    );

    observer.observe(node);

    return () => {
      observer.disconnect();
    };
  }, [delay, isVisible]);

  return { ref, isVisible };

}

// 卡片图标：状态/下一段/进度/时钟



const WorkFocusIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    width="100%"
    height="100%"
    stroke="currentColor"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    {...props}
  >
    <path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16" />
  </svg>
);

const BreakFocusIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    width="100%"
    height="100%"
    stroke="currentColor"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    {...props}
  >
    <path d="M10 2v2" />
    <path d="M14 2v2" />
    <path d="M16 8a1 1 0 0 1 1 1v2a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h12Z" />
    <path d="M6 2v2" />
    <path d="M17 11h1a2 2 0 0 0 0-4h-1" />
    <path d="M4 19h14" />
  </svg>
);

interface ClockIconProps extends SVGProps<SVGSVGElement> {
  hour?: number;
  minute?: number;
}

const ClockIcon = ({ hour = 3, minute = 0, ...props }: ClockIconProps) => {
  const hourRotation = (hour % 12) * 30 + minute * 0.5;
  const minuteRotation = minute * 6;

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      width="100%"
      height="100%"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="12" x2="12" y2="7" transform={`rotate(${hourRotation} 12 12)`} />
      <line x1="12" y1="12" x2="12" y2="5" transform={`rotate(${minuteRotation} 12 12)`} />
    </svg>
  );
};

interface ProgressIconProps extends SVGProps<SVGSVGElement> {
  progress?: number;
}

const ProgressIcon = ({ progress = 0, ...props }: ProgressIconProps) => {
  const stepProgress = Math.round(progress * 10) / 10;
  const rotation = stepProgress * 360;

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      width="100%"
      height="100%"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <circle cx="12" cy="12" r="9" strokeDasharray="56.5" strokeDashoffset={56.5 * (1 - clamp01(progress))} strokeLinecap="round" opacity={0.3} />
      <path d="M12 6V12" transform={`rotate(${rotation} 12 12)`} />
      <circle cx="12" cy="12" r="10" opacity={0.2} />
    </svg>
  );
};

const CountdownIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    width="100%"
    height="100%"
    stroke="currentColor"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    {...props}
  >
    <path d="M5 22h14" />
    <path d="M5 2h14" />
    <path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" />
    <path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
  </svg>
);

const NextSessionIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    width="100%"
    height="100%"
    stroke="currentColor"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    {...props}
  >
    <line x1="10" x2="14" y1="2" y2="2" />
    <line x1="12" x2="15" y1="14" y2="11" />
    <circle cx="12" cy="14" r="8" />
  </svg>
);

interface FeatureCardProps {
  primary: string;
  label: string;
  icon?: ReactNode;
  iconTone?:
    | "focus"
    | "break"
    | "paused"
    | "idle"
    | "offline"
    | "clock"
    | "progress"
    | "countdown"
    | "neutral";
  delay?: number;
  children?: ReactNode;
  progress?: number; // 0..1 (optional) — when provided, card background fills as progress
  className?: string;
  style?: CSSProperties;
  tabIndex?: number;
  role?: string;
  ariaLabel?: string;
  onClick?: () => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onBlur?: (event: ReactFocusEvent<HTMLElement>) => void;
}

// 卡片基础容器：统一标题、图标与进度背景
function FeatureCard({
  primary,
  label,
  icon,
  iconTone,
  delay = 0,
  children,
  progress,
  className,
  style,
  tabIndex = 0,
  role = "listitem",
  ariaLabel,
  onClick,
  onKeyDown,
  onBlur,
}: FeatureCardProps) {
  const { ref, isVisible } = useFadeInOnScroll<HTMLElement>(delay);
  const classes = [
    `tile-card`,
    className,
    progress !== undefined ? "has-progress" : undefined,
    isVisible ? "is-visible" : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  const computedStyle =
    progress !== undefined
      ? ({
          ["--progress" as any]: String(clamp01(progress)),
          ...(style as CSSProperties | undefined),
        } as CSSProperties)
      : (style as CSSProperties | undefined);

  return (
    <section
      ref={ref}
      className={classes}
      style={computedStyle}
      tabIndex={tabIndex}
      role={role}
      aria-label={ariaLabel}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    >
      <div className="tile-primary-row">
        {icon && (
          <span
            className={[
              "tile-icon",
              iconTone ? `tile-icon--${iconTone}` : undefined,
            ]
              .filter(Boolean)
              .join(" ")}
            aria-hidden="true"
          >
            {icon}
          </span>
        )}
        <span className="tile-primary">{primary}</span>
      </div>
      <div className="tile-label">{label}</div>
      {children}
    </section>
  );
}

interface PercentCardProps {
  value: number;
  label: string;
  info?: string;
  formatted: string;
  delay?: number;
  gradient?: string;
  glow?: string;
  accent?: string;
  tabIndex?: number;
}

// 百分比进度卡片（复用 FeatureCard）
function PercentCard({
  value,
  label,
  info,
  formatted,
  delay = 0,
  gradient,
  glow,
  accent,
  tabIndex,
}: PercentCardProps) {
  const progressStyle =
    gradient || glow || accent
      ? ({
          ...(gradient ? { ["--progress-gradient" as any]: gradient } : null),
          ...(glow ? { ["--progress-glow" as any]: glow } : null),
          ...(accent ? { ["--progress-icon-color" as any]: accent } : null),
        } as CSSProperties)
      : undefined;

  return (
    <FeatureCard
      primary={formatted}
      label={joinParts([label, info])}
      icon={<ProgressIcon progress={clamp01(value)} />}
      iconTone="progress"
      progress={clamp01(value)}
      delay={delay}
      style={progressStyle}
      tabIndex={tabIndex}
    />
  );
}

interface NextSlotCardProps {
  primary: string;
  secondary: string;
  delay?: number;
  tabIndex?: number;
  onActivate?: () => void;
  actionLabel?: string;
  splitActions?: {
    enabled: boolean;
    left: {
      label: string;
      onClick: () => void | Promise<void>;
      disabled?: boolean;
      title?: string;
      ariaLabel?: string;
    };
    right: {
      label: string;
      onClick: () => void | Promise<void>;
      disabled?: boolean;
      title?: string;
      ariaLabel?: string;
    };
    revealMode?: "hover" | "manual";
    touchFallback?: boolean;
  };
}

// 下一段提醒卡片（可选点击动作）
function NextSlotCard({
  primary,
  secondary,
  delay = 0,
  tabIndex,
  onActivate,
  actionLabel,
  splitActions,
}: NextSlotCardProps) {
  const leftActionRef = useRef<HTMLButtonElement | null>(null);
  const [supportsHover, setSupportsHover] = useState(() => {
    if (typeof window === "undefined") return true;
    return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  });
  const [isTouchActionsOpen, setTouchActionsOpen] = useState(false);
  const isSplitEnabled = splitActions?.enabled === true;
  const usesManualReveal = splitActions?.revealMode === "manual";
  const supportsTouchFallback = splitActions?.touchFallback !== false;
  const canUseTouchFallback =
    isSplitEnabled &&
    (usesManualReveal || (supportsTouchFallback && !supportsHover));
  const isActionable = typeof onActivate === "function";

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(hover: hover) and (pointer: fine)");
    const handleChange = () => setSupportsHover(media.matches);
    handleChange();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", handleChange);
      return () => media.removeEventListener("change", handleChange);
    }
    media.addListener(handleChange);
    return () => media.removeListener(handleChange);
  }, []);

  useEffect(() => {
    if (!isTouchActionsOpen) return;
    if (!canUseTouchFallback) {
      setTouchActionsOpen(false);
    }
  }, [canUseTouchFallback, isTouchActionsOpen]);

  useEffect(() => {
    if (!isTouchActionsOpen) return;
    leftActionRef.current?.focus();
  }, [isTouchActionsOpen]);

  const runSplitAction = useCallback(
    (action: NonNullable<NextSlotCardProps["splitActions"]>["left"]) => {
      if (action.disabled) return;
      if (canUseTouchFallback) {
        setTouchActionsOpen(false);
      }
      void action.onClick();
    },
    [canUseTouchFallback],
  );

  const handleSplitButtonClick = useCallback(
    (
      event: ReactMouseEvent<HTMLButtonElement>,
      action: NonNullable<NextSlotCardProps["splitActions"]>["left"],
    ) => {
      event.preventDefault();
      event.stopPropagation();
      runSplitAction(action);
      // Pointer clicks keep focus on the button and can pin :focus-within.
      // Blur in this case so the overlay can close after hover ends.
      if (event.detail > 0) {
        event.currentTarget.blur();
      }
    },
    [runSplitAction],
  );

  const handleCardBlur = (event: ReactFocusEvent<HTMLElement>) => {
    if (!canUseTouchFallback || !isTouchActionsOpen) return;
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget && event.currentTarget.contains(nextTarget)) return;
    setTouchActionsOpen(false);
  };

  const handleCardClick = () => {
    if (isSplitEnabled) {
      if (canUseTouchFallback) {
        setTouchActionsOpen((open) => !open);
      }
      return;
    }
    if (isActionable) {
      onActivate?.();
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (isSplitEnabled) {
      if (event.key === "Escape") {
        event.preventDefault();
        setTouchActionsOpen(false);
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        if (canUseTouchFallback) {
          setTouchActionsOpen((open) => !open);
        } else {
          leftActionRef.current?.focus();
        }
      }
      return;
    }
    if (!isActionable) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onActivate?.();
    }
  };
  const resolvedTabIndex = isActionable || isSplitEnabled ? 0 : tabIndex;
  const cardClassName = [
    isActionable || isSplitEnabled ? "tile-card-actionable" : undefined,
    isSplitEnabled ? "tile-card-next-split" : undefined,
    usesManualReveal ? "tile-card-next-split-manual" : undefined,
    canUseTouchFallback && isTouchActionsOpen
      ? "is-touch-actions-open"
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <FeatureCard
      primary={primary}
      label={secondary}
      icon={<NextSessionIcon />}
      iconTone="neutral"
      delay={delay}
      tabIndex={resolvedTabIndex}
      className={cardClassName || undefined}
      role={isActionable ? "button" : undefined}
      ariaLabel={
        isActionable || isSplitEnabled ? (actionLabel ?? secondary) : undefined
      }
      onClick={isActionable || isSplitEnabled ? handleCardClick : undefined}
      onKeyDown={isActionable || isSplitEnabled ? handleKeyDown : undefined}
      onBlur={isSplitEnabled ? handleCardBlur : undefined}
    >
      {isSplitEnabled && splitActions && (
        <div className="next-split-overlay" aria-hidden={false}>
          <button
            ref={leftActionRef}
            type="button"
            className="next-split-action next-split-action-left"
            onClick={(event) => handleSplitButtonClick(event, splitActions.left)}
            disabled={splitActions.left.disabled}
            title={splitActions.left.title}
            aria-label={splitActions.left.ariaLabel ?? splitActions.left.label}
          >
            {splitActions.left.label}
          </button>
          <button
            type="button"
            className="next-split-action next-split-action-right"
            onClick={(event) =>
              handleSplitButtonClick(event, splitActions.right)
            }
            disabled={splitActions.right.disabled}
            title={splitActions.right.title}
            aria-label={
              splitActions.right.ariaLabel ?? splitActions.right.label
            }
          >
            {splitActions.right.label}
          </button>
        </div>
      )}
    </FeatureCard>
  );
}

interface TipsCardProps {
  tip: string;
  delay?: number;
  tabIndex?: number;
}

// 贴士卡片：只展示文案
function TipsCard({ tip, delay = 0, tabIndex = 0 }: TipsCardProps) {
  const { ref, isVisible } = useFadeInOnScroll<HTMLElement>(delay);

  return (
    <section
      ref={ref}
      className={`tile-card tips-card${isVisible ? " is-visible" : ""}`}
      tabIndex={tabIndex}
      role="listitem"
    >
      <span className="tips-text">{tip}</span>
    </section>
  );
}

interface TipsCardRendererProps {
  instance: CardInstance;
  delay?: number;
  tabIndex?: number;
}

// 贴士数据来源：本地随机或一言（中文）/ Viewbits（非中文）
function TipsCardRenderer({
  instance,
  delay = 0,
  tabIndex,
}: TipsCardRendererProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language.startsWith("zh");
  const source = instance.settings?.tips?.source ?? "local";
  const languageBucket: "zh" | "en" = isZh ? "zh" : "en";
  const loadingText = t("dashboard.tips.state.loading", {
    defaultValue: isZh ? "加载中…" : "Loading…",
  });
  const emptyQuoteText = t("dashboard.tips.state.empty", {
    defaultValue: isZh
      ? "暂时没有一言，稍后再试。"
      : "No quote available right now.",
  });
  const failedText = t("dashboard.tips.state.failed", {
    defaultValue: isZh
      ? "加载失败，稍后再试。"
      : "Failed to load. Please try again.",
  });
  const resolveLocalTip = useCallback(
    (localSource: LocalTipSource) => {
      const fallbackPool = TIP_LIBRARY_FALLBACK[languageBucket][localSource];
      const tipKey =
        localSource === "health"
          ? "dashboard.tips.library.health"
          : "dashboard.tips.library.eyeCare";
      const localizedPool = normalizeTipPool(
        t(tipKey, { returnObjects: true }) as unknown,
      );
      const pool = localizedPool.length ? localizedPool : fallbackPool;
      return generateTip(pool, fallbackPool[0] ?? "");
    },
    [languageBucket, t],
  );
  const localSource: LocalTipSource = source === "health" ? "health" : "local";
  const [content, setContent] = useState(() =>
    source === "hitokoto" ? loadingText : resolveLocalTip(localSource),
  );

  useEffect(() => {
    if (source === "hitokoto") {
      let ignore = false;
      setContent(loadingText);
      api
        .fetchTipQuote(i18n.language)
        .then((text) => {
          if (ignore) return;
          const normalized = typeof text === "string" ? text.trim() : "";
          setContent(normalized.length ? normalized : emptyQuoteText);
        })
        .catch((error: unknown) => {
          if (ignore) return;
          setContent(failedText);
          if (error instanceof Error) {
            console.warn("Quote fetch failed:", error);
          }
        });
      return () => {
        ignore = true;
      };
    }

    setContent(resolveLocalTip(localSource));
    return undefined;
  }, [
    source,
    i18n.language,
    loadingText,
    emptyQuoteText,
    failedText,
    resolveLocalTip,
    localSource,
  ]);

  return <TipsCard tip={content} delay={delay} tabIndex={tabIndex} />;
}

interface ProgressCardRendererProps {
  instance: CardInstance;
  scopes: Record<
    ProgressScope,
    { value: number; formatted: string; label: string; info?: string }
  >;
  delay?: number;
  tabIndex?: number;
}

// 进度卡片：根据范围与配色渲染
function ProgressCardRenderer({
  instance,
  scopes,
  delay = 0,
  tabIndex,
}: ProgressCardRendererProps) {
  const progressSettings = instance.settings?.progress;
  const scope = progressSettings?.scope ?? "day";
  const palette: ProgressPalette =
    progressSettings?.palette === "warm" ? "warm" : "cool";
  const gradientTheme = useMemo(
    () => generateProgressGradient(instance.instanceId, palette),
    [instance.instanceId, palette],
  );
  const config = scopes[scope] ?? scopes.day;
  return (
    <PercentCard
      value={config.value}
      formatted={config.formatted}
      label={config.label}
      info={config.info}
      delay={delay}
      gradient={gradientTheme.gradient}
      glow={gradientTheme.glow}
      accent={gradientTheme.accent}
      tabIndex={tabIndex}
    />
  );
}

interface ClockCardProps {
  time: string;
  date: string;
  timezone: string;
  hour?: number;
  minute?: number;
  delay?: number;
  tabIndex?: number;
}

// 时钟卡片：展示指定时区时间
function ClockCard({
  time,
  date,
  timezone,
  hour = 3,
  minute = 0,
  delay = 0,
  tabIndex,
}: ClockCardProps) {
  return (
    <FeatureCard
      primary={time}
      label={joinParts([date, timezone])}
      icon={<ClockIcon hour={hour} minute={minute} />}
      iconTone="clock"
      delay={delay}
      className="clock-card"
      tabIndex={tabIndex}
    />
  );
}

interface ClockCardRendererProps {
  instance: CardInstance;
  now: Date;
  systemTimeZone: string;
  language: string;
  delay?: number;
  tabIndex?: number;
}

function ClockCardRenderer({
  instance,
  now,
  systemTimeZone,
  language,
  delay = 0,
  tabIndex,
}: ClockCardRendererProps) {
  const settings = instance.settings?.clock;
  const timeZone = settings?.timeZone ?? systemTimeZone;
  const use12Hour = settings?.use12Hour ?? false;
  const formatters = useMemo(
    () => ({
      time: new Intl.DateTimeFormat(language, {
        hour: "2-digit",
        minute: "2-digit",
        hour12: use12Hour,
        timeZone,
      }),
      date: new Intl.DateTimeFormat(language, {
        weekday: "long",
        month: "long",
        day: "numeric",
        timeZone,
      }),
      parts: new Intl.DateTimeFormat("en-US", {
        hour: "numeric",
        minute: "numeric",
        hour12: false,
        timeZone,
      }),
    }),
    [language, timeZone, use12Hour],
  );
  const clockParts = formatters.parts.formatToParts(now);
  const hour = Number(
    clockParts.find((part) => part.type === "hour")?.value ?? 0,
  );
  const minute = Number(
    clockParts.find((part) => part.type === "minute")?.value ?? 0,
  );

  return (
    <ClockCard
      time={formatters.time.format(now)}
      date={formatters.date.format(now)}
      timezone={timeZone}
      hour={Number.isFinite(hour) ? hour : 0}
      minute={Number.isFinite(minute) ? minute : 0}
      delay={delay}
      tabIndex={tabIndex}
    />
  );
}

interface CountdownCardRendererProps {
  instance: CardInstance;
  now: Date;
  language: string;
  delay?: number;
  tabIndex?: number;
  onActivate?: () => void;
}

function CountdownCardRenderer({
  instance,
  now,
  language,
  delay = 0,
  tabIndex,
  onActivate,
}: CountdownCardRendererProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language.startsWith("zh");
  const settings = instance.settings?.countdown;
  const title = settings?.title?.trim();
  const parts = getCountdownParts(settings?.targetAt ?? null, now);
  const progress = getCountdownProgress(
    settings?.startedAt,
    settings?.targetAt,
    now,
  );
  const titleFallback = t("dashboard.countdown.defaultTitle", {
    defaultValue: isZh ? "倒计时" : "Countdown",
  });
  const unsetLabel = t("dashboard.countdown.unset", {
    defaultValue: isZh ? "点击设置日期时间" : "Click to set date and time",
  });
  const expiredLabel = t("dashboard.countdown.expired", {
    defaultValue: isZh ? "已到期" : "Expired",
  });
  const targetLabel = formatCountdownTargetLabel(
    settings?.targetAt ?? null,
    language,
    unsetLabel,
  );

  const primary = parts
    ? parts.isExpired
      ? expiredLabel
      : t("dashboard.countdown.remaining", {
          defaultValue: isZh
            ? "{{days}}天 {{hours}}小时 {{minutes}}分"
            : "{{days}}d {{hours}}h {{minutes}}m",
          days: parts.days,
          hours: parts.hours,
          minutes: parts.minutes,
        })
    : unsetLabel;

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!onActivate) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onActivate();
    }
  };

  return (
    <FeatureCard
      primary={primary}
      label={joinParts([title || titleFallback, targetLabel])}
      icon={<CountdownIcon />}
      iconTone="countdown"
      delay={delay}
      className="countdown-card tile-card-actionable"
      progress={progress}
      style={
        progress !== undefined
          ? ({
              ["--progress-gradient" as any]:
                "linear-gradient(90deg, #f97316 0%, #facc15 48%, #22c55e 100%)",
              ["--progress-glow" as any]: "rgba(249, 115, 22, 0.34)",
            } as CSSProperties)
          : undefined
      }
      tabIndex={tabIndex}
      role="button"
      ariaLabel={t("dashboard.countdown.openSettings", {
        defaultValue: isZh ? "设置倒计时" : "Configure countdown",
      })}
      onClick={onActivate}
      onKeyDown={handleKeyDown}
    />
  );
}

interface DashboardProps {
  isReadOnly?: boolean;
  nextCardAction?: {
    primary?: string;
    secondary?: string;
    onActivate?: () => void;
    actionLabel?: string;
    splitActions?: NextSlotCardProps["splitActions"];
  };
}

/**
 * 仪表盘页面：苹果发布会信息卡拼贴风格的番茄工作状态总览。
 */
export function Dashboard({
  isReadOnly = false,
  nextCardAction,
}: DashboardProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language.startsWith("zh");
  const timerPhase = useAppStore((state) => state.timerInfo.phase);
  const timerState = useAppStore((state) => state.timerInfo.state);
  const nextBreakTime = useAppStore((state) => state.timerInfo.nextBreakTime);
  const setTimerInfo = useAppStore((state) => state.setTimerInfo);
  const flowModeEnabled = useAppStore((state) => state.settings.flowModeEnabled);
  const [now, setNow] = useState(() => new Date());
  const hasLiveSecondTick = timerState === "running" || Boolean(nextBreakTime);
  const cardTabIndex = isReadOnly ? -1 : 0;

  const [cardInstances, setCardInstances] = useState<CardInstance[]>(
    () =>
      loadPersistedCards() ?? migrateLegacyLayout() ?? createInitialInstances(),
  );
  const [metrics, setMetrics] = useState<GridMetrics>(() => ({
    trackWidth: FALLBACK_TRACK_SIZE,
    trackHeight: FALLBACK_TRACK_SIZE,
    columnGap: 24,
    rowGap: 24,
    columnSpan: FALLBACK_TRACK_SIZE + 24,
    rowSpan: FALLBACK_TRACK_SIZE + 24,
  }));
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [isAddMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const [activeSettingsCardId, setActiveSettingsCardId] = useState<
    string | null
  >(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      (window as any).__setActiveSettingsCardId = setActiveSettingsCardId;
    }
  }, []);

  useEffect(() => {
    persistCards(cardInstances);
  }, [cardInstances]);

  useEffect(() => {
    api
      .getTimerInfo()
      .then(setTimerInfo)
      .catch((error) => {
        console.error("Failed to load timer info:", error);
      });
  }, [setTimerInfo]);

  useEffect(() => {
    if (hasLiveSecondTick) {
      const id = window.setInterval(() => {
        setNow(new Date());
      }, 1_000);
      return () => window.clearInterval(id);
    }

    let timeoutId: number | undefined;
    const scheduleNextMinute = () => {
      const current = new Date();
      const delayMs = Math.max(
        1_000,
        60_000 - current.getSeconds() * 1_000 - current.getMilliseconds(),
      );
      timeoutId = window.setTimeout(() => {
        setNow(new Date());
        scheduleNextMinute();
      }, delayMs);
    };

    scheduleNextMinute();
    return () => {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [hasLiveSecondTick]);

  const handleTogglePause = useCallback(() => {
    const request =
      timerState === "paused" ? api.resumeTimer() : api.pauseTimer();
    request
      .then(() => api.getTimerInfo())
      .then(setTimerInfo)
      .catch((error) => {
        console.error("Failed to toggle timer pause state:", error);
      });
  }, [setTimerInfo, timerState]);

  const canTogglePause =
    timerState === "paused" ||
    (timerState === "running" && timerPhase !== "idle");
  const pauseToggleLabel =
    timerState === "paused"
      ? t("dashboard.actions.resume", {
          defaultValue: isZh ? "继续" : "Resume",
        })
      : t("dashboard.actions.pause", {
          defaultValue: isZh ? "暂停" : "Pause",
        });

  const dateKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;

  const placeholderSlots = useMemo(
    () => generatePlaceholderSlots(now),
    [dateKey],
  );

  // 计算“下次休息”的时间：优先使用后端提供的 nextBreakTime（已考虑抑制逻辑），否则回退到占位日程中的下一段 break
  const nextBreakSlot = useMemo<NextSlot | null>(() => {
    if (flowModeEnabled) {
      return null;
    }

    const raw = nextBreakTime as unknown as string | null | undefined;
    if (raw) {
      const start = new Date(raw);
      if (!Number.isNaN(start.getTime())) {
        return { type: "break", start, source: "timer" };
      }
    }
    // fallback: use the next placeholder break slot after now
    const upcomingBreak = placeholderSlots.find(
      (slot) => slot.type === "break" && slot.start.getTime() > now.getTime(),
    );
    return upcomingBreak
      ? { type: "break", start: upcomingBreak.start, source: "schedule" }
      : null;
  }, [flowModeEnabled, nextBreakTime, placeholderSlots, now]);

  const dayProgress = useMemo(() => {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const end = addDays(start, 1);
    return getProgressBetween(start, end, now);
  }, [now]);

  const weekProgress = useMemo(() => {
    const start = getStartOfWeek(now);
    const end = addDays(start, 7);
    return getProgressBetween(start, end, now);
  }, [now]);

  const monthProgress = useMemo(() => {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return getProgressBetween(start, end, now);
  }, [now]);

  const yearProgress = useMemo(() => {
    const start = new Date(now.getFullYear(), 0, 1);
    const end = new Date(now.getFullYear() + 1, 0, 1);
    return getProgressBetween(start, end, now);
  }, [now]);

  const percentFormatter = useMemo(
    () =>
      new Intl.NumberFormat(i18n.language, {
        style: "percent",
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }),
    [i18n.language],
  );

  const statusContent = useMemo((): {
    primary: string;
    label: string;
    icon: ReactNode;
    tone?: FeatureCardProps["iconTone"];
  } => {
    if (timerState === "running" && timerPhase === "work") {
      return {
        primary: t("dashboard.status.work.primary", {
          defaultValue: isZh ? "工作中" : "In focus",
        }),
        label: t("dashboard.status.work.label", {
          defaultValue: isZh
            ? "保持专注，完成当下任务。"
            : "Deep focus in progress.",
        }),
        icon: <WorkFocusIcon />,
        tone: "focus",
      };
    }
    if (timerState === "running" && timerPhase === "break") {
      return {
        primary: t("dashboard.status.break.primary", {
          defaultValue: isZh ? "休息中" : "On break",
        }),
        label: t("dashboard.status.break.label", {
          defaultValue: isZh
            ? "舒展肩颈，喝口水补充能量。"
            : "Loosen up and hydrate.",
        }),
        icon: <BreakFocusIcon />,
        tone: "break",
      };
    }
    if (timerState === "paused") {
      return {
        primary: t("dashboard.status.paused.primary", {
          defaultValue: isZh ? "已暂停" : "Paused",
        }),
        label: t("dashboard.status.paused.label", {
          defaultValue: isZh
            ? "随时继续，别忘记调整状态。"
            : "Ready to resume when you are.",
        }),
        icon: "🟡",
        tone: "paused",
      };
    }
    if (timerState === "stopped" && timerPhase === "idle") {
      return {
        primary: t("dashboard.status.idle.primary", {
          defaultValue: isZh ? "待命" : "Idle",
        }),
        label: t("dashboard.status.idle.label", {
          defaultValue: isZh
            ? "下一段节奏尚未开始。"
            : "Awaiting the next rhythm.",
        }),
        icon: "⚪",
        tone: "idle",
      };
    }
    return {
      primary: t("dashboard.status.offline.primary", {
        defaultValue: isZh ? "离线" : "Offline",
      }),
      label: t("dashboard.status.offline.label", {
        defaultValue: isZh
          ? "番茄钟静默，随时准备启动。"
          : "Pomodoro is standing by.",
      }),
      icon: "⚫",
      tone: "offline",
    };
  }, [t, timerState, timerPhase, isZh]);

  const systemTimeZone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    [],
  );

  const timeZoneOptions = useMemo(() => {
    if (!SUPPORTED_TIMEZONES) return [] as string[];
    return Array.from(SUPPORTED_TIMEZONES).sort((a, b) => a.localeCompare(b));
  }, []);

  const filteredTimeZones = useMemo(
    () => timeZoneOptions.filter((zone) => zone !== systemTimeZone),
    [timeZoneOptions, systemTimeZone],
  );

  // Next break display: show countdown instead of absolute time
  const nextPrimary = nextBreakSlot
    ? formatCountdown(nextBreakSlot.start.getTime() - now.getTime())
    : "—";
  const slotTypeLabel = nextBreakSlot
    ? t("dashboard.next.break", {
        defaultValue: isZh ? "下次休息" : "Next break",
      })
    : t("dashboard.next.none", {
        defaultValue: isZh ? "未计划" : "No schedule",
      });
  // Only show the label (e.g., Next break), hide source/relative/timezone
  const nextSecondary = slotTypeLabel;
  const nextCardPrimary = nextCardAction?.primary ?? nextPrimary;
  const nextCardSecondary = nextCardAction?.secondary ?? nextSecondary;
  const hasNextSplitActions = nextCardAction?.splitActions?.enabled === true;
  const nextCardTabIndex =
    typeof nextCardAction?.onActivate === "function" || hasNextSplitActions
      ? 0
      : cardTabIndex;

  const dayLabel = t("dashboard.progress.day.label", {
    defaultValue: isZh ? "今天进度" : "Today progress",
  });
  const weekLabel = t("dashboard.progress.week.label", {
    defaultValue: isZh ? "本周进度" : "Week progress",
  });
  const monthLabel = t("dashboard.progress.month.label", {
    defaultValue: isZh ? "本月进度" : "Month progress",
  });
  const yearLabel = t("dashboard.progress.year.label", {
    defaultValue: isZh ? "今年进度" : "Year progress",
  });

  const progressScopeData = useMemo(
    () => ({
      day: {
        value: dayProgress,
        formatted: percentFormatter.format(dayProgress),
        label: dayLabel,
      },
      week: {
        value: weekProgress,
        formatted: percentFormatter.format(weekProgress),
        label: weekLabel,
      },
      month: {
        value: monthProgress,
        formatted: percentFormatter.format(monthProgress),
        label: monthLabel,
      },
      year: {
        value: yearProgress,
        formatted: percentFormatter.format(yearProgress),
        label: yearLabel,
      },
    }),
    [
      dayProgress,
      dayLabel,
      monthLabel,
      monthProgress,
      percentFormatter,
      weekLabel,
      weekProgress,
      yearLabel,
      yearProgress,
    ],
  );

  const attemptUpdate = useCallback(
    (instanceId: string, candidate: LayoutItem) => {
      let applied = false;
      setCardInstances((prev) => {
        if (!prev.some((card) => card.instanceId === instanceId)) {
          return prev;
        }
        const resolved = resolveInstances(prev, instanceId, candidate);
        if (cardsEqual(prev, resolved)) {
          return prev;
        }
        applied = true;
        return resolved;
      });
      return applied;
    },
    [],
  );

  const handleRemoveCard = useCallback((instanceId: string) => {
    setCardInstances((prev) =>
      prev.filter((card) => card.instanceId !== instanceId),
    );
  }, []);

  const handleAddCard = useCallback((type: CardId) => {
    setCardInstances((prev) => {
      const created = createCardInstance(type, prev);
      const withNew = [...prev, created];
      return resolveInstances(withNew, created.instanceId, created.layout);
    });
  }, []);

  const handleSelectStyle = useCallback(
    (instanceId: string, styleId: string | null) => {
      setCardInstances((prev) =>
        prev.map((card) =>
          card.instanceId === instanceId
            ? {
                ...card,
                styleId,
              }
            : card,
        ),
      );
    },
    [],
  );

  const handleUpdateSettings = useCallback(
    (
      instanceId: string,
      updater: (prev: CardSettings | undefined) => CardSettings | undefined,
    ) => {
      setCardInstances((prev) =>
        prev.map((card) =>
          card.instanceId === instanceId
            ? {
                ...card,
                settings: updater(card.settings),
              }
            : card,
        ),
      );
    },
    [],
  );

  useEffect(() => {
    if (!isAddMenuOpen) return;
    const handleClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (addMenuRef.current?.contains(target)) return;
      if (addButtonRef.current?.contains(target)) return;
      setAddMenuOpen(false);
    };
    window.addEventListener("mousedown", handleClick);
    return () => {
      window.removeEventListener("mousedown", handleClick);
    };
  }, [isAddMenuOpen]);

  useEffect(() => {
    const node = gridRef.current;
    if (!node) {
      return;
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;

      const width = entry.contentRect.width;
      if (width <= 0) return;

      const viewportWidth =
        typeof window !== "undefined" ? window.innerWidth : width;
      const viewportHeight =
        typeof window !== "undefined" ? window.innerHeight : 900;
      const gap = Math.round(
        Math.max(12, Math.min(26, viewportWidth * 0.016)),
      );
      const columnGap = gap;
      const rowGap = gap;
      const baseWidth = (width - columnGap * (GRID_COLUMNS - 1)) / GRID_COLUMNS;

      setMetrics((previous) => {
        const candidate =
          Number.isFinite(baseWidth) && baseWidth > 0
            ? baseWidth
            : previous.trackWidth || FALLBACK_TRACK_SIZE;
        const trackWidth = Math.max(1, Math.floor(candidate));

        let trackHeight = trackWidth;
        if (isReadOnly) {
          const maxRows = 4;
          const availableHeight = Math.max(240, viewportHeight - 140);
          const maxTrackHeightByViewport = Math.floor(
            (availableHeight - rowGap * (maxRows - 1)) / maxRows,
          );
          if (
            maxTrackHeightByViewport > 30 &&
            maxTrackHeightByViewport < trackHeight
          ) {
            trackHeight = maxTrackHeightByViewport;
          }
        }

        const next = {
          trackWidth,
          trackHeight,
          columnGap,
          rowGap,
          columnSpan: trackWidth + columnGap,
          rowSpan: trackHeight + rowGap,
        };

        return previous.trackWidth === next.trackWidth &&
          previous.trackHeight === next.trackHeight &&
          previous.columnGap === next.columnGap &&
          previous.rowGap === next.rowGap &&
          previous.columnSpan === next.columnSpan &&
          previous.rowSpan === next.rowSpan
          ? previous
          : next;
      });
    });

    observer.observe(node);

    return () => observer.disconnect();
  }, [isReadOnly]);

  const gridStyle: CSSProperties = useMemo(
    () => ({
      gridTemplateColumns: `repeat(${GRID_COLUMNS}, ${Math.max(1, metrics.trackWidth)}px)`,
      gridAutoRows: `${Math.max(1, metrics.trackHeight)}px`,
      columnGap: `${metrics.columnGap}px`,
      rowGap: `${metrics.rowGap}px`,
    }),
    [metrics],
  );

  const cardCatalog = useMemo<
    Record<
      CardId,
      {
        minW: number;
        minH: number;
        render: (instance: CardInstance, delay: number) => ReactNode;
      }
    >
  >(
    () => ({
      status: {
        minW: CARD_LIMITS.status.minW,
        minH: CARD_LIMITS.status.minH,
        render: (_instance, delay: number) => (
          <FeatureCard
            primary={statusContent.primary}
            label={statusContent.label}
            icon={statusContent.icon}
            iconTone={statusContent.tone}
            delay={delay}
            tabIndex={cardTabIndex}
          />
        ),
      },
      next: {
        minW: CARD_LIMITS.next.minW,
        minH: CARD_LIMITS.next.minH,
        render: (_instance, delay: number) => (
          <NextSlotCard
            primary={nextCardPrimary}
            secondary={nextCardSecondary}
            delay={delay}
            tabIndex={nextCardTabIndex}
            onActivate={nextCardAction?.onActivate}
            actionLabel={nextCardAction?.actionLabel}
            splitActions={nextCardAction?.splitActions}
          />
        ),
      },
      progress: {
        minW: CARD_LIMITS.progress.minW,
        minH: CARD_LIMITS.progress.minH,
        render: (instance, delay: number) => (
          <ProgressCardRenderer
            instance={instance}
            scopes={progressScopeData}
            delay={delay}
            tabIndex={cardTabIndex}
          />
        ),
      },
      tips: {
        minW: CARD_LIMITS.tips.minW,
        minH: CARD_LIMITS.tips.minH,
        render: (instance, delay: number) => (
          <TipsCardRenderer
            instance={instance}
            delay={delay}
            tabIndex={cardTabIndex}
          />
        ),
      },
      clock: {
        minW: CARD_LIMITS.clock.minW,
        minH: CARD_LIMITS.clock.minH,
        render: (instance, delay: number) => (
          <ClockCardRenderer
            instance={instance}
            now={now}
            systemTimeZone={systemTimeZone}
            language={i18n.language}
            delay={delay}
            tabIndex={cardTabIndex}
          />
        ),
      },
      countdown: {
        minW: CARD_LIMITS.countdown.minW,
        minH: CARD_LIMITS.countdown.minH,
        render: (instance, delay: number) => (
          <CountdownCardRenderer
            instance={instance}
            now={now}
            language={i18n.language}
            delay={delay}
            tabIndex={cardTabIndex}
            onActivate={() => setActiveSettingsCardId(instance.instanceId)}
          />
        ),
      },
    }),
    [
      cardTabIndex,
      i18n.language,
      nextCardAction?.actionLabel,
      nextCardAction?.onActivate,
      nextCardAction?.splitActions,
      nextCardPrimary,
      nextCardSecondary,
      nextCardTabIndex,
      now,
      progressScopeData,
      statusContent,
      systemTimeZone,
      setActiveSettingsCardId,
    ],
  );

  const cardLabels = useMemo<Record<CardId, string>>(
    () => ({
      status: t("dashboard.cardNames.status", {
        defaultValue: isZh ? "专注状态" : "Focus status",
      }),
      next: t("dashboard.cardNames.next", {
        defaultValue: isZh ? "下次节奏" : "Next session",
      }),
      progress: t("dashboard.cardNames.progress", {
        defaultValue: isZh ? "进度卡片" : "Progress card",
      }),
      tips: t("dashboard.cardNames.tips", {
        defaultValue: isZh ? "贴士卡片" : "Tips card",
      }),
      clock: t("dashboard.cardNames.clock", {
        defaultValue: isZh ? "当前时间" : "Clock",
      }),
      countdown: t("dashboard.cardNames.countdown", {
        defaultValue: isZh ? "倒计时" : "Countdown",
      }),
    }),
    [t, isZh],
  );

  const layoutSnapshots = useMemo(
    () =>
      cardInstances.map((instance) => ({
        id: instance.instanceId,
        layout: instance.layout,
      })),
    [cardInstances],
  );

  const renderedCards = cardInstances.map((card, index) => {
    const config = cardCatalog[card.type];
    if (!config) return null;
    const delay = Math.min(index * 60, 420);
    const removeLabel = isZh
      ? `移除 ${cardLabels[card.type]}`
      : `Remove ${cardLabels[card.type]}`;
    const noStyleLabel = isZh ? "暂无更多样式" : "No additional styles";
    const resetStyleLabel = isZh ? "恢复默认样式" : "Use default style";
    const styleModalTitle =
      card.type === "countdown"
        ? t("dashboard.countdown.settingsTitle", {
            defaultValue: isZh ? "设置倒计时" : "Configure countdown",
          })
        : isZh
          ? "自定义卡片样式"
          : "Customize card style";
    const styleModalCloseLabel = isZh ? "关闭" : "Close";
    const isActionable =
      isReadOnly &&
      ((card.type === "next" &&
        (typeof nextCardAction?.onActivate === "function" ||
          nextCardAction?.splitActions?.enabled === true)) ||
        card.type === "countdown");
    let renderCustomContent: ((close: () => void) => ReactNode) | undefined;

    if (card.type === "countdown") {
      const countdownSettings = card.settings?.countdown;
      const dateTimeParts = getCountdownPartsFromTarget(
        countdownSettings?.targetAt ?? null,
      );
      const currentYear = new Date().getFullYear();
      const yearOptions = Array.from(
        new Set([
          dateTimeParts.year,
          ...Array.from({ length: 8 }, (_item, index) => currentYear + index),
        ]),
      ).sort((a, b) => a - b);
      const dayOptions = Array.from(
        { length: getDaysInMonth(dateTimeParts.year, dateTimeParts.month) },
        (_item, index) => index + 1,
      );
      const hourOptions = Array.from({ length: 24 }, (_item, index) => index);
      const minuteOptions = Array.from({ length: 12 }, (_item, index) => index * 5);
      const titleLabel = t("dashboard.countdown.fields.title", {
        defaultValue: isZh ? "标题" : "Title",
      });
      const targetLabel = t("dashboard.countdown.fields.targetAt", {
        defaultValue: isZh ? "到期日期和时间" : "Target date and time",
      });
      const dateLabel = t("dashboard.countdown.fields.date", {
        defaultValue: isZh ? "日期" : "Date",
      });
      const timeLabel = t("dashboard.countdown.fields.time", {
        defaultValue: isZh ? "时间" : "Time",
      });
      const placeholderTitle = t("dashboard.countdown.defaultTitle", {
        defaultValue: isZh ? "倒计时" : "Countdown",
      });
      const clearLabel = t("dashboard.countdown.clear", {
        defaultValue: isZh ? "清除倒计时" : "Clear countdown",
      });
      const countdownDefaults: CountdownCardSettings = {
        title: "",
        targetAt: null,
        startedAt: null,
      };
      const updateCountdownTarget = (
        patch: Partial<CountdownDateTimeParts>,
      ) => {
        const nextParts = { ...dateTimeParts, ...patch };
        const normalizedParts = {
          ...nextParts,
          day: Math.min(
            nextParts.day,
            getDaysInMonth(nextParts.year, nextParts.month),
          ),
        };
        const targetAt = buildCountdownTargetAt(normalizedParts);
        updateCountdownSettings((prevCountdown) => ({
          ...prevCountdown,
          targetAt,
          startedAt:
            targetAt === prevCountdown.targetAt
              ? (prevCountdown.startedAt ?? new Date().toISOString())
              : new Date().toISOString(),
        }));
      };

      const updateCountdownSettings = (
        updater: (prev: CountdownCardSettings) => CountdownCardSettings,
      ) => {
        handleUpdateSettings(card.instanceId, (prev) => {
          const base = prev?.countdown ?? countdownDefaults;
          const next = updater({ ...base });
          const normalized: CountdownCardSettings = {
            title: next.title.trim().slice(0, 80),
            targetAt:
              next.targetAt && !Number.isNaN(new Date(next.targetAt).getTime())
                ? next.targetAt
                : null,
            startedAt:
              next.startedAt &&
              !Number.isNaN(new Date(next.startedAt).getTime())
                ? next.startedAt
                : next.targetAt
                  ? new Date().toISOString()
                  : null,
          };
          if (!normalized.title && !normalized.targetAt) {
            if (!prev) return undefined;
            const { countdown: _omit, ...rest } = prev;
            return Object.keys(rest).length ? rest : undefined;
          }
          return { ...(prev ?? {}), countdown: normalized };
        });
      };

      renderCustomContent = (close) => (
        <div className="card-style-custom">
          <label className="card-style-field">
            <span className="card-style-field-label">{titleLabel}</span>
            <input
              className="card-style-input"
              type="text"
              value={countdownSettings?.title ?? ""}
              maxLength={80}
              placeholder={placeholderTitle}
              onChange={(event) => {
                updateCountdownSettings((prevCountdown) => ({
                  ...prevCountdown,
                  title: event.target.value,
                }));
              }}
            />
          </label>
          <label className="card-style-field">
            <span className="card-style-field-label">{targetLabel}</span>
            <div className="countdown-date-time-picker">
              <div className="countdown-picker-group">
                <span className="countdown-picker-label">{dateLabel}</span>
                <div className="countdown-picker-row countdown-picker-row-date">
                  <select
                    className="card-style-select countdown-picker-select"
                    value={dateTimeParts.year}
                    onChange={(event) =>
                      updateCountdownTarget({
                        year: Number(event.target.value),
                      })
                    }
                    aria-label={isZh ? "年份" : "Year"}
                  >
                    {yearOptions.map((year) => (
                      <option key={year} value={year}>
                        {year}
                      </option>
                    ))}
                  </select>
                  <select
                    className="card-style-select countdown-picker-select"
                    value={dateTimeParts.month}
                    onChange={(event) =>
                      updateCountdownTarget({
                        month: Number(event.target.value),
                      })
                    }
                    aria-label={isZh ? "月份" : "Month"}
                  >
                    {Array.from({ length: 12 }, (_item, index) => index + 1).map(
                      (month) => (
                        <option key={month} value={month}>
                          {isZh ? `${month}月` : month}
                        </option>
                      ),
                    )}
                  </select>
                  <select
                    className="card-style-select countdown-picker-select"
                    value={Math.min(dateTimeParts.day, dayOptions.length)}
                    onChange={(event) =>
                      updateCountdownTarget({
                        day: Number(event.target.value),
                      })
                    }
                    aria-label={isZh ? "日期" : "Day"}
                  >
                    {dayOptions.map((day) => (
                      <option key={day} value={day}>
                        {isZh ? `${day}日` : day}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="countdown-picker-group">
                <span className="countdown-picker-label">{timeLabel}</span>
                <div className="countdown-picker-row countdown-picker-row-time">
                  <select
                    className="card-style-select countdown-picker-select"
                    value={dateTimeParts.hour}
                    onChange={(event) =>
                      updateCountdownTarget({
                        hour: Number(event.target.value),
                      })
                    }
                    aria-label={isZh ? "小时" : "Hour"}
                  >
                    {hourOptions.map((hour) => (
                      <option key={hour} value={hour}>
                        {pad2(hour)}
                      </option>
                    ))}
                  </select>
                  <span className="countdown-picker-separator">:</span>
                  <select
                    className="card-style-select countdown-picker-select"
                    value={Math.min(55, Math.round(dateTimeParts.minute / 5) * 5)}
                    onChange={(event) =>
                      updateCountdownTarget({
                        minute: Number(event.target.value),
                      })
                    }
                    aria-label={isZh ? "分钟" : "Minute"}
                  >
                    {minuteOptions.map((minute) => (
                      <option key={minute} value={minute}>
                        {pad2(minute)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </label>
          <button
            type="button"
            className="card-style-menu-item"
            onClick={() => {
              handleUpdateSettings(card.instanceId, (prev) => {
                if (!prev) return undefined;
                const { countdown: _omit, ...rest } = prev;
                return Object.keys(rest).length ? rest : undefined;
              });
              close();
            }}
          >
            {clearLabel}
          </button>
        </div>
      );
    }

    if (card.type === "clock") {
      const clockSettings = card.settings?.clock;
      const selectedZone = clockSettings?.timeZone ?? null;
      const use12Hour = clockSettings?.use12Hour ?? false;
      const timezoneLabel = isZh ? "时区" : "Time zone";
      const formatLabel = isZh ? "时间格式" : "Time format";
      const option12Label = isZh ? "12 小时制" : "12-hour";
      const option24Label = isZh ? "24 小时制" : "24-hour";
      const systemOptionLabel = isZh
        ? `跟随系统（${systemTimeZone}）`
        : `System default (${systemTimeZone})`;
      const clockDefaults: ClockCardSettings = {
        timeZone: null,
        use12Hour: false,
      };

      const updateClockSettings = (
        updater: (prev: ClockCardSettings) => ClockCardSettings,
      ) => {
        handleUpdateSettings(card.instanceId, (prev) => {
          const base = prev?.clock ?? clockDefaults;
          const next = updater({ ...base });
          const normalized: ClockCardSettings = {
            timeZone: next.timeZone ?? null,
            use12Hour: next.use12Hour ?? false,
          };
          const hasCustom =
            normalized.timeZone !== null || normalized.use12Hour !== false;
          if (!hasCustom) {
            if (!prev) return undefined;
            const { clock: _omit, ...rest } = prev;
            return Object.keys(rest).length ? rest : undefined;
          }
          return { ...(prev ?? {}), clock: normalized };
        });
      };

      renderCustomContent = () => (
        <div className="card-style-custom">
          <label className="card-style-field">
            <span className="card-style-field-label">{timezoneLabel}</span>
            <select
              className="card-style-select"
              value={selectedZone ?? "system"}
              onChange={(event) => {
                const value = event.target.value;
                const nextZone =
                  value === "system" ? null : (sanitizeTimeZone(value) ?? null);
                updateClockSettings((prevClock) => ({
                  ...prevClock,
                  timeZone: nextZone,
                }));
              }}
            >
              <option value="system">{systemOptionLabel}</option>
              {filteredTimeZones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="card-style-field">
            <legend className="card-style-field-label">{formatLabel}</legend>
            <div className="card-style-radio-group">
              <label
                className={`card-style-choice${!use12Hour ? " is-selected" : ""}`}
                htmlFor={`${card.instanceId}-clock-format-24`}
              >
                <input
                  id={`${card.instanceId}-clock-format-24`}
                  className="card-style-choice-input"
                  type="radio"
                  name={`${card.instanceId}-clock-format`}
                  value="24"
                  checked={!use12Hour}
                  onChange={() => {
                    updateClockSettings((prevClock) => ({
                      ...prevClock,
                      use12Hour: false,
                    }));
                  }}
                />
                <span className="card-style-choice-marker" aria-hidden="true" />
                <span className="card-style-choice-text">{option24Label}</span>
              </label>
              <label
                className={`card-style-choice${use12Hour ? " is-selected" : ""}`}
                htmlFor={`${card.instanceId}-clock-format-12`}
              >
                <input
                  id={`${card.instanceId}-clock-format-12`}
                  className="card-style-choice-input"
                  type="radio"
                  name={`${card.instanceId}-clock-format`}
                  value="12"
                  checked={use12Hour}
                  onChange={() => {
                    updateClockSettings((prevClock) => ({
                      ...prevClock,
                      use12Hour: true,
                    }));
                  }}
                />
                <span className="card-style-choice-marker" aria-hidden="true" />
                <span className="card-style-choice-text">{option12Label}</span>
              </label>
            </div>
          </fieldset>
        </div>
      );
    }

    if (card.type === "progress") {
      const progressSettings = card.settings?.progress;
      const selectedScope = progressSettings?.scope ?? "day";
      const selectedPalette: ProgressPalette =
        progressSettings?.palette === "warm" ? "warm" : "cool";
      const scopeLabel = isZh ? "统计范围" : "Scope";
      const paletteLabel = isZh ? "色调" : "Tone";
      const progressDefaults: ProgressCardSettings = {
        scope: "day",
        palette: "cool",
      };
      const scopeOptions: Array<{ value: ProgressScope; label: string }> = [
        { value: "day", label: dayLabel },
        { value: "week", label: weekLabel },
        { value: "month", label: monthLabel },
        { value: "year", label: yearLabel },
      ];
      const paletteOptions: Array<{ value: ProgressPalette; label: string }> = [
        { value: "cool", label: isZh ? "冷色调" : "Cool" },
        { value: "warm", label: isZh ? "暖色调" : "Warm" },
      ];

      const updateProgressSettings = (
        updater: (prev: ProgressCardSettings) => ProgressCardSettings,
      ) => {
        handleUpdateSettings(card.instanceId, (prev) => {
          const base = prev?.progress ?? progressDefaults;
          const next = updater({ ...base });
          const normalizedScope: ProgressScope =
            next.scope === "week" ||
            next.scope === "month" ||
            next.scope === "year"
              ? next.scope
              : "day";
          const normalizedPalette: ProgressPalette =
            next.palette === "warm" ? "warm" : "cool";
          const normalized: ProgressCardSettings = {
            scope: normalizedScope,
            palette: normalizedPalette,
          };
          const isDefault =
            normalized.scope === progressDefaults.scope &&
            (normalized.palette ?? "cool") === progressDefaults.palette;
          if (isDefault) {
            if (!prev) return undefined;
            const { progress: _omit, ...rest } = prev;
            return Object.keys(rest).length ? rest : undefined;
          }
          return { ...(prev ?? {}), progress: normalized };
        });
      };

      renderCustomContent = () => (
        <div className="card-style-custom">
          <fieldset className="card-style-field">
            <legend className="card-style-field-label">{scopeLabel}</legend>
            <div className="card-style-radio-group">
              {scopeOptions.map((option) => (
                <label
                  key={option.value}
                  className={`card-style-choice${selectedScope === option.value ? " is-selected" : ""}`}
                  htmlFor={`${card.instanceId}-progress-scope-${option.value}`}
                >
                  <input
                    id={`${card.instanceId}-progress-scope-${option.value}`}
                    className="card-style-choice-input"
                    type="radio"
                    name={`${card.instanceId}-progress-scope`}
                    value={option.value}
                    checked={selectedScope === option.value}
                    onChange={() => {
                      updateProgressSettings((prevProgress) => ({
                        ...prevProgress,
                        scope: option.value,
                      }));
                    }}
                  />
                  <span
                    className="card-style-choice-marker"
                    aria-hidden="true"
                  />
                  <span className="card-style-choice-text">{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="card-style-field">
            <legend className="card-style-field-label">{paletteLabel}</legend>
            <div className="card-style-radio-group">
              {paletteOptions.map((option) => (
                <label
                  key={option.value}
                  className={`card-style-choice${selectedPalette === option.value ? " is-selected" : ""}`}
                  htmlFor={`${card.instanceId}-progress-palette-${option.value}`}
                >
                  <input
                    id={`${card.instanceId}-progress-palette-${option.value}`}
                    className="card-style-choice-input"
                    type="radio"
                    name={`${card.instanceId}-progress-palette`}
                    value={option.value}
                    checked={selectedPalette === option.value}
                    onChange={() => {
                      updateProgressSettings((prevProgress) => ({
                        ...prevProgress,
                        palette: option.value,
                      }));
                    }}
                  />
                  <span
                    className="card-style-choice-marker"
                    aria-hidden="true"
                  />
                  <span className="card-style-choice-text">{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      );
    }

    if (card.type === "tips") {
      const tipsSettings = card.settings?.tips;
      const selectedSource = tipsSettings?.source ?? "local";
      const sourceLabel = t("dashboard.tips.sourceLabel", {
        defaultValue: isZh ? "内容来源" : "Content source",
      });
      const localOptionLabel = t("dashboard.tips.source.eyeCare", {
        defaultValue: isZh ? "护眼贴士" : "Eye care tips",
      });
      const healthOptionLabel = t("dashboard.tips.source.health", {
        defaultValue: isZh ? "健康" : "Health",
      });
      const hitokotoOptionLabel = t("dashboard.tips.source.quote", {
        defaultValue: isZh ? "一言" : "Quote",
      });
      const tipsDefaults: TipsCardSettings = { source: "local" };

      const updateTipsSettings = (
        updater: (prev: TipsCardSettings) => TipsCardSettings,
      ) => {
        handleUpdateSettings(card.instanceId, (prev) => {
          const base = prev?.tips ?? tipsDefaults;
          const next = updater({ ...base });
          const normalized: TipsCardSettings = (() => {
            if (next.source === "hitokoto") return { source: "hitokoto" };
            if (next.source === "health") return { source: "health" };
            return { source: "local" };
          })();
          if (normalized.source === "local") {
            if (!prev) return undefined;
            const { tips: _omit, ...rest } = prev;
            return Object.keys(rest).length ? rest : undefined;
          }
          return { ...(prev ?? {}), tips: normalized };
        });
      };

      renderCustomContent = () => (
        <div className="card-style-custom">
          <fieldset className="card-style-field">
            <legend className="card-style-field-label">{sourceLabel}</legend>
            <div className="card-style-radio-group">
              <label
                className={`card-style-choice${selectedSource === "local" ? " is-selected" : ""}`}
                htmlFor={`${card.instanceId}-tips-source-local`}
              >
                <input
                  id={`${card.instanceId}-tips-source-local`}
                  className="card-style-choice-input"
                  type="radio"
                  name={`${card.instanceId}-tips-source`}
                  value="local"
                  checked={selectedSource === "local"}
                  onChange={() => {
                    updateTipsSettings((prevTips) => ({
                      ...prevTips,
                      source: "local",
                    }));
                  }}
                />
                <span className="card-style-choice-marker" aria-hidden="true" />
                <span className="card-style-choice-text">
                  {localOptionLabel}
                </span>
              </label>
              <label
                className={`card-style-choice${selectedSource === "health" ? " is-selected" : ""}`}
                htmlFor={`${card.instanceId}-tips-source-health`}
              >
                <input
                  id={`${card.instanceId}-tips-source-health`}
                  className="card-style-choice-input"
                  type="radio"
                  name={`${card.instanceId}-tips-source`}
                  value="health"
                  checked={selectedSource === "health"}
                  onChange={() => {
                    updateTipsSettings((prevTips) => ({
                      ...prevTips,
                      source: "health",
                    }));
                  }}
                />
                <span className="card-style-choice-marker" aria-hidden="true" />
                <span className="card-style-choice-text">
                  {healthOptionLabel}
                </span>
              </label>
              <label
                className={`card-style-choice${selectedSource === "hitokoto" ? " is-selected" : ""}`}
                htmlFor={`${card.instanceId}-tips-source-hitokoto`}
              >
                <input
                  id={`${card.instanceId}-tips-source-hitokoto`}
                  className="card-style-choice-input"
                  type="radio"
                  name={`${card.instanceId}-tips-source`}
                  value="hitokoto"
                  checked={selectedSource === "hitokoto"}
                  onChange={() => {
                    updateTipsSettings((prevTips) => ({
                      ...prevTips,
                      source: "hitokoto",
                    }));
                  }}
                />
                <span className="card-style-choice-marker" aria-hidden="true" />
                <span className="card-style-choice-text">
                  {hitokotoOptionLabel}
                </span>
              </label>
            </div>
          </fieldset>
        </div>
      );
    }

    return (
      <DraggableCard
        key={card.instanceId}
        id={card.instanceId}
        item={card.layout}
        layoutSnapshots={layoutSnapshots}
        minW={config.minW}
        minH={config.minH}
        metrics={metrics}
        onChange={attemptUpdate}
        onRemove={handleRemoveCard}
        removeLabel={removeLabel}
        styleOptions={CARD_STYLE_PRESETS[card.type]}
        selectedStyleId={card.styleId ?? null}
        onSelectStyle={handleSelectStyle}
        noStyleLabel={noStyleLabel}
        resetStyleLabel={resetStyleLabel}
        styleModalTitle={styleModalTitle}
        styleModalCloseLabel={styleModalCloseLabel}
        renderCustomContent={renderCustomContent}
        isInteractive={!isReadOnly}
        isActionable={isActionable}
        isStyleMenuOpen={
          card.type === "countdown"
            ? activeSettingsCardId === card.instanceId
            : undefined
        }
        onStyleMenuOpen={
          card.type === "countdown"
            ? () => setActiveSettingsCardId(card.instanceId)
            : undefined
        }
        onStyleMenuClose={
          card.type === "countdown"
            ? () => setActiveSettingsCardId(null)
            : undefined
        }
      >
        {config.render(card, delay)}
      </DraggableCard>
    );
  });

  return (
    <div className={`dashboard-page${isReadOnly ? " is-readonly" : ""}`}>
      <div className="dashboard-content">
        {!isReadOnly && (
          <div className="dashboard-toolbar">
            {canTogglePause && (
              <button
                type="button"
                className="dashboard-control-button"
                onClick={handleTogglePause}
              >
                {pauseToggleLabel}
              </button>
            )}
            <button
              ref={addButtonRef}
              type="button"
              className="dashboard-add-button"
              onClick={() => setAddMenuOpen((open) => !open)}
              aria-haspopup="true"
              aria-expanded={isAddMenuOpen}
              aria-label={isZh ? "添加卡片" : "Add card"}
            >
              +
            </button>
            {isAddMenuOpen && (
              <div className="dashboard-add-menu" ref={addMenuRef} role="menu">
                {CARD_ORDER.map((type) => (
                  <button
                    key={type}
                    type="button"
                    className="dashboard-add-menu-item"
                    onClick={() => {
                      handleAddCard(type);
                      setAddMenuOpen(false);
                    }}
                    role="menuitem"
                  >
                    {cardLabels[type]}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <div
          className="dashboard-grid"
          ref={gridRef}
          role="list"
          style={gridStyle}
        >
          {renderedCards}
        </div>
      </div>
    </div>
  );
}

interface DraggableCardProps {
  id: string;
  item: LayoutItem;
  layoutSnapshots: DragLayoutSnapshot[];
  minW: number;
  minH: number;
  metrics: GridMetrics;
  children: ReactNode;
  onChange: (id: string, candidate: LayoutItem) => boolean;
  onRemove: (id: string) => void;
  removeLabel: string;
  styleOptions: CardStylePreset[];
  selectedStyleId: string | null;
  onSelectStyle: (id: string, styleId: string | null) => void;
  noStyleLabel: string;
  resetStyleLabel: string;
  styleModalTitle: string;
  styleModalCloseLabel: string;
  renderCustomContent?: (close: () => void) => ReactNode;
  isInteractive?: boolean;
  isActionable?: boolean;
  isStyleMenuOpen?: boolean;
  onStyleMenuOpen?: () => void;
  onStyleMenuClose?: () => void;
}

// 拖拽卡片容器：负责拖动、缩放与样式弹窗
function DraggableCard({
  id,
  item,
  layoutSnapshots,
  metrics,
  children,
  onChange,
  onRemove,
  removeLabel,
  styleOptions,
  selectedStyleId,
  onSelectStyle,
  noStyleLabel,
  resetStyleLabel,
  styleModalTitle,
  styleModalCloseLabel,
  renderCustomContent,
  minW,
  minH,
  isInteractive = true,
  isActionable = false,
  isStyleMenuOpen,
  onStyleMenuOpen,
  onStyleMenuClose,
}: DraggableCardProps) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language.startsWith("zh");
  const [mode, setMode] = useState<"idle" | "dragging" | "resizing">("idle");
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [layoutOffset, setLayoutOffset] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const styleMenuRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const dragIntentRef = useRef(false);
  const isDraggingRef = useRef(false);
  const latestItemRef = useRef(item);
  const latestLayoutSnapshotsRef = useRef(layoutSnapshots);
  const dragOffsetRef = useRef<{ x: number; y: number } | null>(null);
  const dragReorderTimerRef = useRef<number | null>(null);
  const pendingDragLayoutRef = useRef<LayoutItem | null>(null);
  const lastDragLayoutRef = useRef<LayoutItem | null>(null);
  const dragStartRef = useRef<{
    pointerX: number;
    pointerY: number;
    original: LayoutItem;
  } | null>(null);
  const currentPointerRef = useRef<{ x: number; y: number } | null>(null);
  const previousRectRef = useRef<DOMRect | null>(null);
  const layoutAnimationFrameRef = useRef<number | null>(null);
  const dragSettleTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    latestItemRef.current = item;
    if (!isDraggingRef.current) return;

    const dragStart = dragStartRef.current;
    const currentPointer = currentPointerRef.current;
    if (!dragStart || !currentPointer) return;

    const deltaX = currentPointer.x - dragStart.pointerX;
    const deltaY = currentPointer.y - dragStart.pointerY;
    setDragOffset({
      x: deltaX - (item.x - dragStart.original.x) * metrics.columnSpan,
      y: deltaY - (item.y - dragStart.original.y) * metrics.rowSpan,
    });
  }, [item, metrics.columnSpan, metrics.rowSpan]);

  useEffect(() => {
    latestLayoutSnapshotsRef.current = layoutSnapshots;
  }, [layoutSnapshots]);

  const clearDragReorderTimer = useCallback(() => {
    if (dragReorderTimerRef.current === null) return;
    window.clearTimeout(dragReorderTimerRef.current);
    dragReorderTimerRef.current = null;
  }, []);

  useEffect(() => clearDragReorderTimer, [clearDragReorderTimer]);

  const clearLayoutAnimationFrame = useCallback(() => {
    if (layoutAnimationFrameRef.current === null) return;
    window.cancelAnimationFrame(layoutAnimationFrameRef.current);
    layoutAnimationFrameRef.current = null;
  }, []);

  useEffect(() => clearLayoutAnimationFrame, [clearLayoutAnimationFrame]);

  const clearDragSettleTimer = useCallback(() => {
    if (dragSettleTimerRef.current === null) return;
    window.clearTimeout(dragSettleTimerRef.current);
    dragSettleTimerRef.current = null;
  }, []);

  useEffect(() => clearDragSettleTimer, [clearDragSettleTimer]);

  const hasStyleOptions = styleOptions.length > 0;
  const hasCustomContent = typeof renderCustomContent === "function";
  const canOpenStyleMenu = hasStyleOptions || hasCustomContent;

  useLayoutEffect(() => {
    if (!isDraggingRef.current) return;
    const node = cardRef.current;
    if (!node) return;
    previousRectRef.current = node.getBoundingClientRect();
  });

  useLayoutEffect(() => {
    const node = cardRef.current;
    if (!node) return;

    const previousRect = previousRectRef.current;
    const nextRect = node.getBoundingClientRect();
    previousRectRef.current = nextRect;

    if (
      !previousRect ||
      isDraggingRef.current ||
      mode === "resizing" ||
      previousRect.width === 0 ||
      previousRect.height === 0
    ) {
      return;
    }

    const deltaX = previousRect.left - nextRect.left;
    const deltaY = previousRect.top - nextRect.top;
    if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) {
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    clearLayoutAnimationFrame();
    setLayoutOffset({ x: deltaX, y: deltaY });
    layoutAnimationFrameRef.current = window.requestAnimationFrame(() => {
      layoutAnimationFrameRef.current = window.requestAnimationFrame(() => {
        layoutAnimationFrameRef.current = null;
        setLayoutOffset(null);
      });
    });
  }, [
    clearLayoutAnimationFrame,
    item.h,
    item.w,
    item.x,
    item.y,
    mode,
  ]);

  const closeStyleMenu = useCallback(() => {
    setStyleMenuOpen(false);
    onStyleMenuClose?.();
    dragIntentRef.current = false;
  }, [onStyleMenuClose]);

  useEffect(() => {
    if (isStyleMenuOpen !== undefined) {
      setStyleMenuOpen(isStyleMenuOpen);
    }
  }, [isStyleMenuOpen]);

  useEffect(() => {
    if (!styleMenuOpen) return;
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeStyleMenu();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeStyleMenu, styleMenuOpen]);

  const applyWithBounds = useCallback(
    (candidate: LayoutItem) => {
      const normalized = {
        x: candidate.x,
        y: candidate.y,
        w: Math.max(minW, candidate.w),
        h: Math.max(minH, candidate.h),
      };
      if (
        !Number.isFinite(normalized.x) ||
        !Number.isFinite(normalized.y) ||
        !Number.isFinite(normalized.w) ||
        !Number.isFinite(normalized.h)
      ) {
        return;
      }
      onChange(id, normalized);
    },
    [id, minH, minW, onChange],
  );

  const scheduleDragReorder = useCallback(
    (candidate: LayoutItem) => {
      pendingDragLayoutRef.current = candidate;

      if (dragReorderTimerRef.current !== null) {
        return;
      }

      dragReorderTimerRef.current = window.setTimeout(() => {
        dragReorderTimerRef.current = null;
        const pending = pendingDragLayoutRef.current;
        pendingDragLayoutRef.current = null;
        if (!pending || !isDraggingRef.current) return;
        applyWithBounds(pending);
      }, DRAG_REORDER_DELAY_MS);
    },
    [applyWithBounds],
  );

  const handleDragStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (mode !== "idle") return;
      if (metrics.columnSpan <= 0 || metrics.rowSpan <= 0) return;
      if (event.button !== 0) return;
      event.preventDefault();

      dragIntentRef.current = false;
      closeStyleMenu();

      const node = event.currentTarget;
      node.setPointerCapture(event.pointerId);
      setMode("dragging");
      isDraggingRef.current = true;
      dragOffsetRef.current = { x: 0, y: 0 };
      setDragOffset({ x: 0, y: 0 });
      setLayoutOffset(null);
      pendingDragLayoutRef.current = null;
      lastDragLayoutRef.current = null;
      clearDragSettleTimer();

      const start = {
        pointerX: event.clientX,
        pointerY: event.clientY,
        original: { ...item },
      };
      dragStartRef.current = start;
      currentPointerRef.current = { x: event.clientX, y: event.clientY };

      const handleMove = (moveEvent: PointerEvent) => {
        currentPointerRef.current = {
          x: moveEvent.clientX,
          y: moveEvent.clientY,
        };
        const deltaX = moveEvent.clientX - start.pointerX;
        const deltaY = moveEvent.clientY - start.pointerY;

        const next = getDragReorderCandidate({
          activeId: id,
          layouts: latestLayoutSnapshotsRef.current,
          original: start.original,
          deltaX,
          deltaY,
          metrics,
        });

        if (
          !dragIntentRef.current &&
          (Math.abs(deltaX) > DRAG_INTENT_THRESHOLD_PX ||
            Math.abs(deltaY) > DRAG_INTENT_THRESHOLD_PX)
        ) {
          dragIntentRef.current = true;
        }

        const currentItem = latestItemRef.current;
        const nextDragOffset = {
          x: deltaX - (currentItem.x - start.original.x) * metrics.columnSpan,
          y: deltaY - (currentItem.y - start.original.y) * metrics.rowSpan,
        };
        dragOffsetRef.current = nextDragOffset;
        setDragOffset(nextDragOffset);
        lastDragLayoutRef.current = next;
        if (!dragIntentRef.current) return;
        scheduleDragReorder(next);
      };

      let didEnd = false;
      const handleEnd = () => {
        if (didEnd) return;
        didEnd = true;
        node.removeEventListener("pointermove", handleMove);
        node.removeEventListener("pointerup", handleEnd);
        node.removeEventListener("pointercancel", handleEnd);
        node.removeEventListener("lostpointercapture", handleEnd);
        window.removeEventListener("pointerup", handleEnd);
        window.removeEventListener("pointercancel", handleEnd);
        try {
          node.releasePointerCapture(event.pointerId);
        } catch (error) {
          /* ignore */
        }
        clearDragReorderTimer();
        const finalLayout = lastDragLayoutRef.current;
        const finalDragOffset = dragOffsetRef.current;
        pendingDragLayoutRef.current = null;
        lastDragLayoutRef.current = null;
        dragStartRef.current = null;
        currentPointerRef.current = null;
        dragOffsetRef.current = null;
        isDraggingRef.current = false;
        setMode("idle");
        setDragOffset(null);
        if (!dragIntentRef.current) {
          if (canOpenStyleMenu) {
            onStyleMenuOpen?.();
            setStyleMenuOpen(true);
          }
          return;
        }
        if (
          finalDragOffset &&
          (Math.abs(finalDragOffset.x) >= 1 ||
            Math.abs(finalDragOffset.y) >= 1) &&
          !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ) {
          clearLayoutAnimationFrame();
          setLayoutOffset(finalDragOffset);
          layoutAnimationFrameRef.current = window.requestAnimationFrame(() => {
            layoutAnimationFrameRef.current = window.requestAnimationFrame(() => {
              layoutAnimationFrameRef.current = null;
              setLayoutOffset(null);
            });
          });
          dragSettleTimerRef.current = window.setTimeout(() => {
            dragSettleTimerRef.current = null;
            setLayoutOffset(null);
          }, DRAG_SETTLE_ANIMATION_MS + 80);
        }
        if (finalLayout) {
          applyWithBounds(finalLayout);
        }
      };

      node.addEventListener("pointermove", handleMove);
      node.addEventListener("pointerup", handleEnd, { once: true });
      node.addEventListener("pointercancel", handleEnd, { once: true });
      node.addEventListener("lostpointercapture", handleEnd, { once: true });
      window.addEventListener("pointerup", handleEnd, { once: true });
      window.addEventListener("pointercancel", handleEnd, { once: true });
    },
    [
      applyWithBounds,
      clearDragSettleTimer,
      clearLayoutAnimationFrame,
      clearDragReorderTimer,
      closeStyleMenu,
      item,
      metrics,
      mode,
      canOpenStyleMenu,
      onStyleMenuClose,
      scheduleDragReorder,
    ],
  );

  const handleResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (metrics.columnSpan <= 0 || metrics.rowSpan <= 0) return;

      const node = event.currentTarget;
      node.setPointerCapture(event.pointerId);
      setMode("resizing");

      const start = {
        pointerX: event.clientX,
        pointerY: event.clientY,
        original: { ...item },
      };

      const handleMove = (moveEvent: PointerEvent) => {
        const deltaX = moveEvent.clientX - start.pointerX;
        const deltaY = moveEvent.clientY - start.pointerY;

        const next: LayoutItem = {
          x: start.original.x,
          y: start.original.y,
          w: Math.round(start.original.w + deltaX / metrics.columnSpan),
          h: Math.round(start.original.h + deltaY / metrics.rowSpan),
        };

        applyWithBounds(next);
      };

      let didEnd = false;
      const handleEnd = () => {
        if (didEnd) return;
        didEnd = true;
        node.removeEventListener("pointermove", handleMove);
        node.removeEventListener("pointerup", handleEnd);
        node.removeEventListener("pointercancel", handleEnd);
        node.removeEventListener("lostpointercapture", handleEnd);
        window.removeEventListener("pointerup", handleEnd);
        window.removeEventListener("pointercancel", handleEnd);
        try {
          node.releasePointerCapture(event.pointerId);
        } catch (error) {
          /* ignore */
        }
        setMode("idle");
      };

      node.addEventListener("pointermove", handleMove);
      node.addEventListener("pointerup", handleEnd, { once: true });
      node.addEventListener("pointercancel", handleEnd, { once: true });
      node.addEventListener("lostpointercapture", handleEnd, { once: true });
      window.addEventListener("pointerup", handleEnd, { once: true });
      window.addEventListener("pointercancel", handleEnd, { once: true });
    },
    [applyWithBounds, item, metrics],
  );

  const classes = useMemo(() => {
    const base = ["draggable-card"];
    if (mode === "dragging") base.push("is-dragging");
    if (mode === "resizing") base.push("is-resizing");
    if (layoutOffset && mode === "idle") base.push("is-settling");
    if (isActionable) base.push("is-actionable");
    return base.join(" ");
  }, [isActionable, layoutOffset, mode]);

  const activeOffset = dragOffset ?? layoutOffset;
  const styleModal =
    styleMenuOpen ? (
      <div
        className="card-style-modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-style-title`}
        onClick={closeStyleMenu}
        onPointerDown={(event) => {
          event.stopPropagation();
        }}
      >
        <div
          className="card-style-modal"
          ref={styleMenuRef}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="card-style-modal-header">
            <h2 className="card-style-modal-title" id={`${id}-style-title`}>
              {styleModalTitle}
            </h2>
            <button
              type="button"
              className="card-style-modal-close"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                closeStyleMenu();
              }}
              aria-label={styleModalCloseLabel}
            >
              <XIcon size={16} />
            </button>
          </div>
          <div className="card-style-modal-body">
            {hasCustomContent && (
              <div className="card-style-custom-wrapper">
                {renderCustomContent?.(closeStyleMenu)}
              </div>
            )}
            {hasStyleOptions && (
              <div className="card-style-menu-group">
                <button
                  type="button"
                  className={`card-style-menu-item${selectedStyleId ? "" : " is-active"}`}
                  onClick={() => {
                    onSelectStyle(id, null);
                    closeStyleMenu();
                  }}
                >
                  {resetStyleLabel}
                </button>
                {styleOptions.map((style) => (
                  <button
                    key={style.id}
                    type="button"
                    className={`card-style-menu-item${selectedStyleId === style.id ? " is-active" : ""}`}
                    onClick={() => {
                      onSelectStyle(id, style.id);
                      closeStyleMenu();
                    }}
                  >
                    {style.name}
                  </button>
                ))}
              </div>
            )}
            {!hasStyleOptions && !hasCustomContent && (
              <div className="card-style-menu-empty">{noStyleLabel}</div>
            )}
          </div>
          <div className="card-style-modal-footer">
            <button
              type="button"
              className="btn btn-primary card-style-modal-done-btn"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                closeStyleMenu();
              }}
            >
              {t("common.done", { defaultValue: isZh ? "完成" : "Done" })}
            </button>
          </div>
        </div>
      </div>
    ) : null;
  const portaledStyleModal =
    styleModal && typeof document !== "undefined"
      ? createPortal(styleModal, document.body)
      : styleModal;

  return (
    <div
      ref={cardRef}
      className={classes}
      onPointerDown={isInteractive ? handleDragStart : undefined}
      onClick={(event) => {
        const target = event.target as HTMLElement | null;
        if (
          target?.closest(".card-remove-button") ||
          target?.closest(".card-resize-handle") ||
          target?.closest(".card-style-modal")
        ) {
          return;
        }
        if (canOpenStyleMenu && !styleMenuOpen) {
          onStyleMenuOpen?.();
          setStyleMenuOpen(true);
        }
      }}
      style={{
        gridColumnStart: item.x + 1,
        gridColumnEnd: `span ${Math.max(minW, item.w)}`,
        gridRowStart: item.y + 1,
        gridRowEnd: `span ${Math.max(minH, item.h)}`,
        ...(activeOffset
          ? ({
              "--drag-offset-x": `${activeOffset.x}px`,
              "--drag-offset-y": `${activeOffset.y}px`,
            } as CSSProperties)
          : undefined),
        touchAction: isInteractive ? "none" : "auto",
      }}
    >
      {isInteractive && (
        <button
          type="button"
          className="card-remove-button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onRemove(id);
          }}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
          aria-label={removeLabel}
        >
          <XIcon size={14} />
        </button>
      )}
      {portaledStyleModal}
      {children}
      {isInteractive && (
        <div
          className="card-resize-handle"
          aria-hidden="true"
          onPointerDown={handleResizeStart}
        />
      )}
    </div>
  );
}
