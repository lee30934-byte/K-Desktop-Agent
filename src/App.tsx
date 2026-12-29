import { claimDotTimedJob, createDotTimedJob, cancelDotTimedJob, createDotRepeatingJobs, cancelDotRepeatingJobs, dotScheduleGrant, dotTimedJobsDue,
  finishDotTimedJob, listDotTimedJobs, validDotDueTime } from "./dotSchedule";
import { DOT_ROOT_PERMISSION, DOT_QUEUE_PERMISSION, DOT_STRUCTURE_PERMISSION, dotOperationAllowed, dotLabelWritesAllowed } from "./dotBridge";
import { Fragment } from "react";
import { Notice, NoticeStack, Button, SlideOver } from "./ui";
import { Icon } from "./ui/icons";
import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { describeKpersonalUpdate, KpersonalNotice } from "./kpersonalUpdate";
import { register, unregister } from "@tauri-apps/plugin-global-shortcut";
import Sidebar from "./components/Sidebar";
import MainChat from "./components/MainChat";
import AssistantWidget from "./components/AssistantWidget";
import MobileDesktopBridge from "./components/MobileDesktopBridge";
import type { VoiceHandlers } from "./voiceControl";
import { isVoiceCallActive } from "./voiceSession";
import MetricsPanel from "./components/MetricsPanel";
import ContextRing, { ContextNudge } from "./components/ContextRing";
import SessionUsagePanel from "./components/SessionUsagePanel";
import Settings from "./components/Settings";
import type {
  ChatMessage,
  Conversation,
  ConnectionStatus,
  SessionMetrics,
  SidecarEvent,
  MCPState,
  FileAttachment,
  ElicitationRequest,
  ElicitationResponse,
  RateLimitInfo,
  RateLimitWindow,
} from "./types";
import ElicitationDialog from "./components/ElicitationDialog";
import ApprovalRequests from "./components/ApprovalRequests";
import { automaticResponse, type ApprovalRequest } from "./approvalAutomation.mjs";
import { toolResultOutcome } from "./toolResultOutcome";
import { readAutoApproval, useApprovalShortcut } from "./utils/useApprovalMode";
import CommandPalette from "./components/CommandPalette";
import { UpdateChecker } from "./components/UpdateChecker";
import SidebarResizer from "./components/SidebarResizer";
import SidePanel, { type SidePanelItem } from "./components/SidePanel";
import { ConversationControl, buildSteeringMessage, type PendingSend, type SendMode } from "./conversationControl";
import TaskActivityPanel from "./components/TaskActivityPanel";
import ActionConfirmation from "./components/ActionConfirmation";
import { saveWorkspace, restoreWorkspace, startupRecoveryCandidates, recoveryAttachments, ACTIVE_CONVERSATION_KEY } from "./conversationWorkspace";
import { loadConversationWorkspace, saveConversationWorkspace, getLongTask } from "./db";
import { ConversationMessageWriter } from "./messagePersistence";
import { dispatchAvailableWatches } from "./utils/taskWatchDispatch";
import { toolProgressLabel } from "./utils/toolProgress";
import { checkCliUpdatesIfDue } from "./cliUpdates";
import { settleWatchFailure, watchBlockReason, watchBlockLabel, watchRecoveryPrompt, persistWatchResult, visibleWaitingWatches, waitingWatchKey, toWaitingWatch, type WaitingWatch, type ReadyWatch, type WatchDelivery } from "./utils/taskWatchRecovery";
// Phase 107 (v0.6.56) — 폴더 프로젝트 지침 + 첨부 편집 다이얼로그
import FolderInstructionsDialog from "./components/FolderInstructionsDialog";
// Phase 112 (v0.6.63) — 대화 라이브러리 (full-screen panel + card grid)
import LibraryPanel from "./components/LibraryPanel";
import {
  initDB,
  getAllConversations,
  createConversation,
  deleteConversation,
  updateConversationTitle,
  getMessages,
  getMessagesForView,
  getConversationTextMessages,
  getRecentMessagesForHistory,
  saveMessage,
  generateTitleFromMessage,
  generateSummaryPrompt,
  createCompressedConversation,
  updateConversationMetrics,
  getConversationMetrics,
  // Phase 32 — folders + DnD + favorites + color/icon
  getAllFolders,
  createFolder,
  renameFolder,
  renameProjectLabel,
  listDotProjectLabels,
  listDotRootConversations,
  renameDotRootConversation,
  createDotOrganizationTarget,
  moveDotOrganizationTarget,
  setDotConversationPin,
  deleteFolder,
  moveFolder,
  setFolderColor,
  setFolderIcon,
  moveConversationToFolder,
  toggleConversationFavorite,
  setConversationColor,
  setConversationIcon,
  searchConversations,
  // Phase 107 (v0.6.56) — 폴더 프로젝트 지침 + 첨부
  getFolderById,
  updateFolderInstructions,
  // Phase 138 (v0.7.10) — #3 프로젝트 모드 프로필
  updateFolderProjectProfile,
  type ProjectProfile,
  type FolderRecord,
  type FolderAttachment,
  // Phase 109 (v0.6.58) — 폴더 첨부 invalidation
  updateConversationLastAttachedFolder,
  // Phase 110 (v0.6.59) — 폴더 지침 저장 시 그 폴더 conv 들의 attach sentinel reset
  resetFolderConvAttachmentSentinel,
  // Phase 79 (v0.6.22) — Task State Manager
  insertLongTask,
  updateLongTaskEvidence,
  finalizeLongTask,
  listRecoverableLongTasks,
  discardLongTask,
  type DBLongTask,
  // Phase 144 (v0.7.20) — W1 대화별 provider / W2 provider 별 세션 id
  getConversationProvider,
  updateConversationProvider,
  getConversationAgentIdFor,
  updateConversationAgentIdFor,
  // Phase 145 (v0.7.22) — 폴더 지침을 모든 send 경로에 싣기 위한 대화-폴더 상태 조회
  getConversationFolderState,
} from "./db";
import { loadedMessagesSufficeForHistory, prependOlder, type ViewCursor } from "./messageView.mjs";
// Phase 144 (v0.7.20) — provider 결정 순수 로직 (전역/대화별 폴백 단일 지점)
import { resolveProviderSettings, providerLabel } from "./providerResolve";
import { clampEffortForModel, normalizeStoredEffort } from "./reasoningEffort";
import { isCatalogProvider, modelCatalogEntry, useModelCatalogs } from "./modelCatalog";
import { chooseCodexAutoModel, shouldAutoSelectCodexModel } from "./codexAutoModel";
// Phase 145 (v0.7.22) — 폴더 지침/프로필/첨부 결정 순수 로직 (모든 send 경로 공용)
import {
  resolveFolderContext,
  resolveAutomationFolderContext,
  EMPTY_FOLDER_CONTEXT,
  type ResolvedFolderContext,
} from "./folderContext";
import type { Folder } from "./types";
import "./App.css";
// v0.7.86 fidA — o2 메인 화면 목업 충실도 (App.css 다음에 불러와 같은 특이도면 이긴다)
import "./styles/o2-fidelity.css";
import "./styles/o2-slideover.css";
import "./styles/o2-settings.css";
import "./styles/o2-spacing.css"; // spA 여백·글자 다듬기 (o2 전용, 마지막에 불러와 이김)
import "./styles/o2-spacing-settings.css"; // spB 설정 페이지·명령 팔레트·⋯ 메뉴 여백·글자 (o2 전용)
import "./styles/o2-design.css"; // dzA 디자인 토큰·상태·메인 셸 고도화 (o2 전용)
import "./styles/o2-content.css"; // dzB 메시지 콘텐츠 부품 (o2 전용)
import "./styles/o2-polish.css"; // dzC 설정·명령 팔레트·⋯ 메뉴·대화상자 (o2 전용, 마지막에 불러와 이김)
import logger from "./utils/logger";
import {
  TelegramTurnTracker,
  TELEGRAM_TURN_STALE_MS,
  buildTelegramReplyChunks,
  sendWithRetry,
  shouldRetryWithFreshSession,
  stripTrailingUserEcho,
} from "./telegramBridge";
import { TelegramHub, setActiveTelegramHub, type HubSettings } from "./telegramHub";
import { issuePhoneLink } from "./mobileControl";
import { RemoteApprovalDispatcher } from "./remoteApproval";
import { formatRemoteQuestions } from "./telegramAbsence";
import { seedRouteTargets, sanitizeTargets, type RouteTarget } from "./telegramRouter";
import { processTelegramUpdate, TelegramUpdateLedger } from "./telegramUpdateLedger";
import { useStableCallback } from "./utils/useStableCallback";
import { useUiLayout } from "./utils/useUiLayout";
import { exportConversationToFile } from "./utils/conversationBackup";
import { classifyTurnEnding, buildAutoContinuePrompt, AutoContinueChain, isAutoContinueMessage } from "./autoContinue";
import { isCommandCenterDispatch } from "./telegramLedger";
import { decideAutoUpdate, updaterVersionMatches, AUTO_UPDATE_POLL_MS } from "./autoUpdate";
import { decideIncompleteAction, describeInstallIntegrity, type InstallNotice } from "./installIntegrity";
import { check as checkForUpdate } from "@tauri-apps/plugin-updater";
import { relaunch as relaunchApp } from "@tauri-apps/plugin-process";
import { getVersion as getAppVersion } from "@tauri-apps/api/app";
// v0.7.86 UI 목업 충실도(fidA) — 개발용 화면 비교 픽스처 (배포 빌드에서는 항상 null)
import { readMockupFixture, devPanelOverride, devSettingsOverride } from "./dev/mockupFixture";
import TaskWatchNotice from "./components/TaskWatchNotice";
// Phase 91 (v0.6.33) — SafeMode 자동 전환 스케줄
import {
  loadSchedule,
  evaluateScheduleAt,
  isWithinManualOverride,
  getManualOverrideInfo,
} from "./utils/safeModeSchedule";

/** v0.7.86 UI 4단계 — 우측 슬라이드오버 탭 (null = 닫힘). */
type RightPanel = "preview" | "tasks" | "session" | "assistant" | null;
const PALETTE_PANELS_O2: Exclude<RightPanel, null>[] = ["preview", "tasks", "session", "assistant"];
const PALETTE_PANELS_CLASSIC: Exclude<RightPanel, null>[] = ["preview"];

type SystemMemoryStatus = {
  total_physical_bytes: number;
  available_physical_bytes: number;
  used_physical_bytes: number;
  used_percent: number;
};

// ─── Rate Limit Normalization (Phase 15.5) ────────────────────────────────
//
// provider 별 raw payload → 표준 RateLimitInfo 로 변환.
// 첫 빌드 후 sidecar.log 에서 실제 필드명 확인되면 매핑 정밀화 가능 — 지금은
// 가능한 패턴들을 다 시도하는 defensive parser.
function readWindow(obj: any): RateLimitWindow | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  // Claude Code statusLine: used_percentage + resets_at (ISO string)
  // OpenAI Codex backend-api/codex/usage: utilization_percent + reset_at (epoch sec)
  // Anthropic Claude Code SSE rate_limit_event: resetsAt (epoch sec) — used% 없음
  const usedRaw =
    obj.used_percentage ??
    obj.used_pct ??
    obj.used_percent ??              // Phase 33 (v0.5.21) — chatgpt.com /codex/usage 실제 키
    obj.utilization_percent ??
    obj.utilization ??
    obj.percent_used ??
    (typeof obj.remaining === "number" && typeof obj.limit === "number"
      ? ((obj.limit - obj.remaining) / obj.limit) * 100
      : undefined);
  const resetRaw =
    obj.resets_at ??
    obj.reset_at ??
    obj.resetsAt ??
    obj.reset_time ??
    (typeof obj.resets_in_seconds === "number" ? Date.now() + obj.resets_in_seconds * 1000 : undefined) ??
    (typeof obj.next_reset === "number" ? obj.next_reset : undefined);
  const used = typeof usedRaw === "number" ? usedRaw : undefined;
  // resetRaw 가 ISO string 이면 Date.parse, 작은 epoch(sec) 이면 *1000
  let reset: number | undefined;
  if (typeof resetRaw === "number") {
    reset = resetRaw < 1e12 ? resetRaw * 1000 : resetRaw;
  } else if (typeof resetRaw === "string") {
    const parsed = Date.parse(resetRaw);
    if (!Number.isNaN(parsed)) reset = parsed;
  }
  if (used === undefined && reset === undefined && obj.used_tokens === undefined) return undefined;

  // 시간 진행률 (Phase 15.5 🅑) — block_start ~ block_end / weekly 의 week_start ~ +7d 사이 현재 위치.
  // ccusage path 에서 used_pct 못 받을 때 UI 의 진행률 bar 로 사용. "한도 %" 가 아니라 "시간 %".
  let timePct: number | undefined;
  const blockStartRaw = obj.block_start ?? obj.week_start;
  const blockEndRaw = obj.block_end ?? (obj.week_start ? new Date(new Date(obj.week_start).getTime() + 7 * 24 * 3600 * 1000).toISOString() : undefined);
  if (blockStartRaw && blockEndRaw) {
    const startMs = typeof blockStartRaw === "string" ? Date.parse(blockStartRaw) : blockStartRaw;
    const endMs = typeof blockEndRaw === "string" ? Date.parse(blockEndRaw) : blockEndRaw;
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs) {
      const now = Date.now();
      const pct = ((now - startMs) / (endMs - startMs)) * 100;
      timePct = Math.max(0, Math.min(100, pct));
    }
  }

  return {
    used_pct: used !== undefined ? Math.max(0, Math.min(100, used)) : undefined,
    reset_at: reset ?? 0,
    used_tokens: obj.used_tokens ?? obj.used,
    limit_tokens: obj.limit_tokens ?? obj.limit,
    time_pct: timePct,
    burn_rate_per_min: obj.burn_rate,
    projection_remaining_min: obj.projection_remaining_min,
  };
}

function normalizeRateLimit(
  provider: "anthropic" | "codex",
  payload: unknown,
  receivedAt: number
): RateLimitInfo | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as any;
  // Phase 31 (v0.5.19): chatgpt.com endpoint 가 schema 자주 바꿈 — 후보 키 확장.
  // 가능한 컨테이너 필드들 (top-level)
  const primaryRaw =
    p.primary ??
    p.five_hour ??
    p.hourly ??
    p["5h"] ??
    p.short ??
    p.short_term ??
    p.hourly_quota ??
    p.usage_5h;
  const secondaryRaw =
    p.secondary ??
    p.weekly ??
    p.seven_day ??
    p["7d"] ??
    p.long ??
    p.long_term ??
    p.weekly_quota ??
    p.usage_weekly;
  let primary = readWindow(primaryRaw);
  let secondary = readWindow(secondaryRaw);

  // rate_limits 배열인 경우 (Anthropic 형식)
  if (!primary && Array.isArray(p.rate_limits)) {
    primary = readWindow(
      p.rate_limits.find((r: any) => /5|hour|primary|short/i.test(r?.type ?? r?.window ?? "")),
    );
  }
  if (!secondary && Array.isArray(p.rate_limits)) {
    secondary = readWindow(
      p.rate_limits.find((r: any) => /week|7d|secondary|long/i.test(r?.type ?? r?.window ?? "")),
    );
  }

  // Phase 31: usage / quotas / limits 같은 컨테이너 안의 객체도 시도
  // Phase 33 (v0.5.21): Codex 의 실제 schema 는 `rate_limit` 컨테이너 안에 primary_window/secondary_window
  for (const containerKey of [
    "usage",
    "quotas",
    "limits",
    "subscription",
    "plan",
    "rate_limit",       // Phase 33 — chatgpt.com /codex/usage 의 실제 키 (singular)
    "rate_limits",      // 일부 endpoint 가 plural 도 씀
  ]) {
    if (primary && secondary) break;
    const c = p[containerKey];
    if (!c || typeof c !== "object" || Array.isArray(c)) continue;
    // Phase 33 — primary_window / secondary_window 도 후보
    if (!primary) {
      primary = readWindow(
        c.primary ??
          c.primary_window ??
          c.five_hour ??
          c.hourly ??
          c.short,
      );
    }
    if (!secondary) {
      secondary = readWindow(
        c.secondary ??
          c.secondary_window ??
          c.weekly ??
          c.seven_day ??
          c.long,
      );
    }
  }

  // Phase 33 (v0.5.21) — top-level 에 primary_window/secondary_window 가 직접 박힌 케이스도 안전망
  if (!primary && p.primary_window) primary = readWindow(p.primary_window);
  if (!secondary && p.secondary_window) secondary = readWindow(p.secondary_window);

  if (!primary && !secondary) return null;
  return { provider, primary, secondary, receivedAt, rawPayload: payload };
}

const LS_AUTO_RESUME_LONG_TASKS = "kda_auto_resume_long_tasks";
const LS_AUTO_RESUME_UNTIL_MANUAL_STOP = "kda_auto_resume_until_manual_stop";
const LS_AUTO_RESUME_MANUAL_STOPPED = "kda_auto_resume_manual_stopped";

// 2026-08-19 — task-watch busy gate 를 영구히 잠그던 결함의 수정 지점 (3/3).
// task-watch turn 이 이 시간만큼 "sidecar 이벤트가 단 하나도" 안 들어오면 좀비로 간주한다.
// 15분: 정상 Codex 빌드/OCR turn 도 reasoning·tool 이벤트를 훨씬 촘촘히 뱉으므로 오탐이 아니고,
// 반대로 sidecar 가 죽은 경우에는 영원히 무음이라 반드시 걸린다.
const TASK_WATCH_STALE_MS = 15 * 60 * 1000;
const TASK_WATCH_MAX_CONCURRENT = 3;

// spA — o2 는 넉넉한 사이드바 기본 폭(280)을 따로 저장한다. classic 은 예전 키·기본값(260) 그대로.
function readSidebarWidth(key: string, fallback: number): number {
  try {
    const saved = parseInt(localStorage.getItem(key) || "", 10);
    if (!Number.isNaN(saved) && saved >= 200 && saved <= 600) return saved;
  } catch {}
  return fallback;
}
// spA — o2 우측 슬라이드오버 최소·기본 폭 (예전 360~380 → 420). 저장 키는 classic SidePanel 과 같아 값은 건드리지 않는다.
const O2_SLIDEOVER_MIN = 420;

function readLocalBool(key: string, defaultValue: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    if (value === "1" || value === "true") return true;
    if (value === "0" || value === "false") return false;
  } catch {
    // Keep the app usable even when storage is unavailable.
  }
  return defaultValue;
}

// Phase 125 (v0.6.80) — Codex 추론 강도(reasoning effort) 로드.
// Settings 의 kda_reasoning_effort localStorage 키. 화이트리스트 값만 통과시키고,
// "default"/미설정/비허용값 → undefined (sidecar 가 config.toml 기본값 사용).
// codex provider 에서만 sidecar 가 실제로 적용 (다른 provider 는 무시).
function loadReasoningEffort(): string | undefined {
  try {
    // 2026-11-19 — xhigh/max/ultra 허용, 옛 minimal → low (현행 모델 미지원). 모델별 보정은 clampEffortForModel.
    return normalizeStoredEffort(localStorage.getItem("kda_reasoning_effort"));
  } catch {
    // ignore — 실패 시 기본값(undefined)
  }
  return undefined;
}

// Phase 113.4 (v0.6.68) — trim 통계 JSONL 로그.
// 위치: %LOCALAPPDATA%\com.k.desktop-agent\trim.log (Windows, Tauri appLocalDataDir)
// 1MB rolling — 초과 시 옛 절반 버림 (사후 추적 + 디스크 무한 누적 방지)
// best-effort — 실패해도 응답 흐름에 영향 주지 않게 silent.
// 이렇게 디스크에 박아두면 K 가 답변 질 회귀 의심 시 어느 turn 에서 얼마나 trim 됐는지
// 사후 분석 가능 (root cause 선호 부합).
type TrimStat = {
  ts: number;
  mode: string;
  cap: number;
  slice: number;
  threshold: number;
  beforeTotalChars: number;
  afterTotalChars: number;
  trimmedMessages: number;
  totalMessages: number;
  modelMax: number;
  modelMaxSource: string;
};
async function appendTrimLog(stat: TrimStat): Promise<void> {
  try {
    const [{ appLocalDataDir }, fs] = await Promise.all([
      import("@tauri-apps/api/path"),
      import("@tauri-apps/plugin-fs"),
    ]);
    const dir = await appLocalDataDir();
    const logPath = `${dir.replace(/[\\/]+$/, "")}/trim.log`;
    let existing = "";
    try {
      existing = await fs.readTextFile(logPath);
    } catch {
      // 파일 없음 — 처음 호출. 정상.
    }
    const MAX_LOG_BYTES = 1_000_000; // 1MB rolling
    if (existing.length > MAX_LOG_BYTES) {
      const lines = existing.split("\n");
      existing = lines.slice(Math.floor(lines.length / 2)).join("\n");
    }
    const saved = stat.beforeTotalChars - stat.afterTotalChars;
    const line =
      JSON.stringify({
        iso: new Date(stat.ts).toISOString(),
        mode: stat.mode,
        cap: stat.cap,
        slice: stat.slice,
        threshold: stat.threshold,
        before: stat.beforeTotalChars,
        after: stat.afterTotalChars,
        saved,
        savedPct:
          stat.beforeTotalChars > 0
            ? Math.round((saved / stat.beforeTotalChars) * 100)
            : 0,
        trimmedMsgs: stat.trimmedMessages,
        totalMsgs: stat.totalMessages,
        modelMax: stat.modelMax,
        modelMaxSource: stat.modelMaxSource,
      }) + "\n";
    await fs.writeTextFile(logPath, existing + line);
  } catch {
    // silent — 로깅 실패가 응답을 막지 않게
  }
}

export default function App() {
  // ─── 상태 ───────────────────────────────────────────
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // v0.7.50 — 대화 화면 페이지 로딩. 전환 시 최근 페이지만 읽고, 위로 스크롤하면 이전 페이지를 붙인다.
  // convId 로 소유 대화를 기록해 다른 대화의 페이지 상태가 섞이지 않게 한다.
  const [olderPaging, setOlderPaging] = useState<{
    convId: string;
    hasOlder: boolean;
    before: ViewCursor | null;
    loading: boolean;
  } | null>(null);
  const olderPagingRef = useRef<typeof olderPaging>(null);
  useEffect(() => { olderPagingRef.current = olderPaging; }, [olderPaging]);
  // 전환 중인 대화 id (로드 완료 전까지 "불러오는 중" 표시, 이전 대화 내용은 즉시 비움)
  const [loadingConversationId, setLoadingConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  // Phase 32 — folder tree
  const [folders, setFolders] = useState<Folder[]>([]);
  // Phase 38 (v0.5.26) — 사이드바 폭 (resizable, localStorage 저장)
  const [sidebarWidths, setSidebarWidths] = useState(() => {
    const classic = readSidebarWidth("kda_sidebar_width", 260);
    // o2 첫 실행: 예전에 더 넓게 쓰던 폭은 그대로, 좁았으면 280 으로
    return { classic, o2: readSidebarWidth("kda_sidebar_width_o2", Math.max(280, classic)) };
  });
  // Phase 44 (v0.5.32) — 우측 SidePanel: 대화 안 link/file 클릭 → 미리보기
  // v0.7.86 UI 4단계 — 우측 슬라이드오버: 한 번에 한 탭. SidePanel 은 'preview' 탭(sidePanelOpen 과 동기화).
  // classic 배치는 슬라이드오버 없이 예전 SidePanel(가장자리 ⟨)·작업 팝오버·비서 팝오버를 그대로 쓴다.
  const { isO2 } = useUiLayout();
  const sidebarWidth = isO2 ? sidebarWidths.o2 : sidebarWidths.classic;
  const setSidebarWidth = useStableCallback((w: number) => setSidebarWidths((p) => (isO2 ? { ...p, o2: w } : { ...p, classic: w })));
  const [rightPanel, setRightPanel] = useState<RightPanel>(() => {
    const dev = devPanelOverride(); // fidB — DEV 전용 ?panel= (캡처용, 배포 빌드에선 항상 null)
    if (dev) return dev;
    try {
      return localStorage.getItem("kda_side_panel_open") === "1" ? "preview" : null;
    } catch {
      return null;
    }
  });
  const sidePanelOpen = rightPanel === "preview";
  const setSidePanelOpen = useStableCallback((open: boolean) => {
    setRightPanel((p) => (open ? "preview" : p === "preview" ? null : p));
  });
  const toggleRightPanel = useStableCallback((tab: Exclude<RightPanel, null>) => {
    setRightPanel((p) => (p === tab ? null : tab));
  });
  const closeRightPanel = useStableCallback(() => setRightPanel(null));
  const [slideOverWidth, setSlideOverWidth] = useState<number>(() => {
    try {
      const saved = parseInt(localStorage.getItem("kda_side_panel_width") || "", 10);
      if (!Number.isNaN(saved)) return Math.max(360, Math.min(640, saved));
    } catch {}
    return 380;
  });
  const slideOverW = isO2 ? Math.max(O2_SLIDEOVER_MIN, slideOverWidth) : slideOverWidth;
  const [slideOverPinned, setSlideOverPinned] = useState<boolean>(() => {
    try { return localStorage.getItem("kda_slideover_pinned") === "1"; } catch { return false; }
  });
  const [wideWindow, setWideWindow] = useState(() => window.innerWidth >= 1280);
  useEffect(() => {
    const onResize = () => setWideWindow(window.innerWidth >= 1280);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // 비서 패널(AssistantWidget)이 포털로 그려질 슬라이드오버 '비서' 탭 요소. 항상 마운트(통화 유지).
  const [assistantPanelHost, setAssistantPanelHost] = useState<HTMLDivElement | null>(null);
  const [sidePanelItem, setSidePanelItem] = useState<SidePanelItem | null>(() => {
    const fx = devPanelOverride() === "preview" ? readMockupFixture()?.panel.preview : undefined; // fidB — DEV 픽스처 + ?panel=preview 전용 (배포 빌드에선 null)
    return fx ? { pathOrUrl: fx.pathOrUrl, label: fx.label } : null;
  });
  useEffect(() => {
    try {
      localStorage.setItem("kda_side_panel_open", sidePanelOpen ? "1" : "0");
    } catch {}
  }, [sidePanelOpen]);
  useEffect(() => {
    try {
      localStorage.setItem("kda_side_panel_width", String(slideOverWidth));
      localStorage.setItem("kda_slideover_pinned", slideOverPinned ? "1" : "0");
    } catch {}
  }, [slideOverWidth, slideOverPinned]);
  // 고정(📌, 1280px 이상)일 때만 그리드 3번째 열을 차지한다. 오버레이일 때는 본문 폭 그대로.
  // classic 은 SidePanel 이 직접 --side-panel-width 를 관리한다.
  useEffect(() => {
    const root = document.documentElement;
    if (!isO2) { root.style.setProperty("--slideover-offset", "0px"); root.removeAttribute("data-slideover"); return; }
    const open = rightPanel !== null;
    const pinned = open && slideOverPinned && wideWindow;
    // fidR — 패널이 열려 있는 동안 기본 위치 아바타를 숨겨 본문 열·입력창을 가리지 않게 한다 (o2-fidelity.css §8).
    if (open) root.setAttribute("data-slideover", pinned ? "pinned" : "overlay");
    else root.removeAttribute("data-slideover");
    root.style.setProperty("--side-panel-width", pinned ? `${slideOverW}px` : "0px");
    root.style.setProperty("--slideover-offset", open ? `${slideOverW}px` : "0px");
  }, [isO2, rightPanel, slideOverPinned, slideOverW, wideWindow]);
  const handlePreviewRequest = useStableCallback((pathOrUrl: string, label?: string) => {
    setSidePanelItem({ pathOrUrl, label });
    // 사용자가 링크·파일을 직접 눌렀으므로 미리보기 탭으로 전환한다 (R13: 자동 전환 정책은 K 확인 대기).
    setSidePanelOpen(true);
  });
  const handleSidePanelClose = useStableCallback(() => {
    setSidePanelItem(null);
  });
  // v0.7.86 UI 6단계 (o2) — 사이드바 레일(56px). Ctrl+B 또는 심볼 클릭으로 접고 편다.
  // 1100px 미만은 자동 레일이고, 그때 펼치면 본문을 밀지 않고 위에 겹쳐(오버레이) 보인다.
  // classic 은 레일 없음 (예전 사이드바 그대로).
  const [sidebarRailPref, setSidebarRailPref] = useState<boolean>(() => {
    try { return localStorage.getItem("kda_sidebar_rail") === "1"; } catch { return false; }
  });
  const [narrowWindow, setNarrowWindow] = useState(() => window.innerWidth < 1100);
  const [narrowSidebarOpen, setNarrowSidebarOpen] = useState(false);
  useEffect(() => {
    const onResize = () => setNarrowWindow(window.innerWidth < 1100);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useEffect(() => { if (!narrowWindow) setNarrowSidebarOpen(false); }, [narrowWindow]);
  useEffect(() => {
    try { localStorage.setItem("kda_sidebar_rail", sidebarRailPref ? "1" : "0"); } catch {}
  }, [sidebarRailPref]);
  // v0.7.86 UI 8단계 (o2) — 설정은 본문 영역 전체 페이지라 열려 있는 동안 사이드바를 레일로 접는다.
  // (classic 은 예전 모달 오버레이)
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsPage = isO2 && settingsOpen;
  const sidebarRail = isO2 && (settingsPage || (narrowWindow ? !narrowSidebarOpen : sidebarRailPref));
  const sidebarOverlay = isO2 && !settingsPage && narrowWindow && narrowSidebarOpen;
  const toggleSidebarRail = useStableCallback(() => {
    // 설정 페이지에서 레일 심볼을 누르면 설정을 닫고 사이드바를 편다
    if (settingsPage) {
      setSettingsOpen(false);
      if (narrowWindow) setNarrowSidebarOpen(true);
      else setSidebarRailPref(false);
      return;
    }
    if (narrowWindow) setNarrowSidebarOpen((v) => !v);
    else setSidebarRailPref((v) => !v);
  });
  useEffect(() => {
    if (!isO2) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebarRail();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isO2, toggleSidebarRail]);
  // CSS variable 동기화 (레일이면 그리드 열만 56px, 저장된 폭은 그대로 둔다)
  useEffect(() => {
    document.documentElement.style.setProperty("--sidebar-width", `${sidebarRail || sidebarOverlay ? 56 : sidebarWidth}px`);
    document.documentElement.style.setProperty("--sidebar-open-width", `${sidebarWidth}px`);
    try {
      localStorage.setItem("kda_sidebar_width", String(sidebarWidths.classic));
      localStorage.setItem("kda_sidebar_width_o2", String(sidebarWidths.o2));
    } catch {}
  }, [sidebarWidth, sidebarWidths, sidebarRail, sidebarOverlay]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  // 좁은 창 오버레이는 대화를 고르면 다시 레일로 (본문을 가리지 않게)
  useEffect(() => { setNarrowSidebarOpen(false); }, [activeConversationId]);
  // o2 설정 페이지에서 레일로 다른 대화·새 대화를 고르면 대화로 돌아간다 (첫 값 복원은 무시)
  const prevSettingsConvRef = useRef(activeConversationId);
  useEffect(() => {
    if (prevSettingsConvRef.current === activeConversationId) return;
    prevSettingsConvRef.current = activeConversationId;
    if (isO2) setSettingsOpen(false);
  }, [activeConversationId, isO2]);
  const [status, setStatus] = useState<ConnectionStatus>("connected");
  const [isStreaming, setIsStreaming] = useState(false);
  const [currentTurnId, setCurrentTurnId] = useState<string | null>(null);
  // Phase 114 (v0.6.69) — 첫 실행 시 Settings 강제 오픈 대신 환영 모달.
  const [showWelcome, setShowWelcome] = useState(false);
  const [mcpState, setMcpState] = useState<MCPState>({
    connected: false,
    server: "k-personal",
  });
  const [metrics, setMetrics] = useState<SessionMetrics>({
    totalInputTokens: 0,
    totalOutputTokens: 0,
    turnCount: 0,
    toolCallCount: 0,
    startedAt: Date.now(),
  });
  const [dbReady, setDbReady] = useState(false);
  // Phase 79 (v0.6.22) — Task State Manager: startup 시 끊긴 long_task 후보 (running + stale).
  // RecoveryBanner 가 K 에게 표시 + "복구" or "버림" 버튼.
  const [recoverableTasks, setRecoverableTasks] = useState<DBLongTask[]>([]);
  const [codexElicitations, setCodexElicitations] = useState<ApprovalRequest[]>([]);
  useApprovalShortcut();
  const [elicitationRequest, setElicitationRequest] = useState<ElicitationRequest | null>(null);
  const elicitationResolveRef = useRef<((response: ElicitationResponse) => void) | null>(null);
  // Phase 50 — ask_user_question 추적용. 응답 시 어떤 turn 의 질문이었는지 기록 + multi-question
  // 케이스에 큐 박힘. 첫 질문만 dialog 에 띄우고 나머지는 K 답 시 자동 다음 turn 의 prefix 로.
  const askUserQuestionStateRef = useRef<{
    turnId: string;
    conversationId?: string;
    toolUseId: string;
    questions: Array<{
      question: string;
      header: string;
      options: Array<{ label: string; description: string }>;
    }>;
    currentIndex: number;
    collectedAnswers: Array<{ header: string; question: string; answer: string }>;
    // Phase 67.1 (v0.6.3) — cancel ("직접 답 입력") path 보강.
    // K 가 다이얼로그에서 cancel 누르면 askState 를 바로 null 안 하고 awaitingFreeForm=true 로 보존.
    // 다음 user message 가 handleSendMessage 로 들어오면 진입부에서 이 플래그 보고 prefix 자동 박음.
    // 한 번 박힌 후 null 처리.
    awaitingFreeForm?: boolean;
    // Phase 146 — 질문이 발생한 turn 의 대화 id 를 질문 시점에 고정한다.
    // K 가 답할 때쯤엔 그 turn 이 이미 done 이라 turnToConvMap 에서 지워졌고,
    // 그 사이 K 가 다른 대화창으로 옮겼을 수도 있다. 여기 굳혀둬야 답이 원래 대화에 저장된다.
    convId: string | null;
  } | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  // Phase 112 (v0.6.63) — 대화 라이브러리 (Ctrl+L 또는 Sidebar 버튼으로 진입).
  const [libraryPanelOpen, setLibraryPanelOpen] = useState(false);
  const handleOpenLibrary = useStableCallback(() => setLibraryPanelOpen(true));
  const handleCloseLibrary = useStableCallback(() => setLibraryPanelOpen(false));

  // Phase 112 — window 내부 Ctrl+L 단축키 = 라이브러리 토글.
  // 글로벌 (tauri-plugin-global-shortcut) 안 박음 — Excel/Chrome 충돌 위험.
  // webview2 안의 webdefault 동작 (주소창 focus) 은 preventDefault 로 차단.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
        // 입력 필드 안에선 trigger 안 함 (다른 의도 가능성)
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) {
          // 단, library 가 이미 열려있고 그 안 검색 input 이면 닫기 (UX)
          if (libraryPanelOpen && t.tagName === "INPUT") return;
          return;
        }
        e.preventDefault();
        setLibraryPanelOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [libraryPanelOpen]);

  // Phase 107 (v0.6.56) — 폴더 프로젝트 지침 + 첨부 편집 다이얼로그.
  // null = 닫힘. FolderRecord 가 박혀있으면 다이얼로그 열림 (그 폴더 편집 중).
  const [folderInstructionsDialog, setFolderInstructionsDialog] = useState<FolderRecord | null>(null);

  const handleEditFolderInstructions = useStableCallback(async (folderId: string) => {
    try {
      const folder = await getFolderById(folderId);
      if (!folder) {
        console.warn("[App] 폴더 조회 실패 — id 없음:", folderId);
        return;
      }
      setFolderInstructionsDialog(folder);
    } catch (err) {
      // pushSystem 은 함수 선언 위치 (이 callback 아래) 라 TDZ 회피 차 alert 대체.
      // 거의 발생 안 할 path (Sidebar 우클릭 메뉴는 살아있는 folderId 만 push).
      console.error("[App] 폴더 조회 실패:", err);
      alert(`폴더 정보를 불러오지 못했습니다: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  const handleSaveFolderInstructions = useStableCallback(
    async (
      systemPrompt: string | null,
      attachments: FolderAttachment[],
      projectProfile: ProjectProfile | null,
    ) => {
      if (!folderInstructionsDialog) return;
      const folderId = folderInstructionsDialog.id;
      try {
        await updateFolderInstructions(folderId, systemPrompt, attachments);
        // Phase 138 (v0.7.10) — #3 프로젝트 모드 프로필도 함께 저장.
        await updateFolderProjectProfile(folderId, projectProfile);
        // Phase 110 (v0.6.59) — 그 폴더 안 conv 들의 lastAttachedFolderId reset.
        // 다음 send 에서 lastAttachedFolderId (null) !== folderId (X) 으로 mismatch →
        // 새 첨부 자동 박힘. systemPrompt 만 바꿨어도 reset 되지만 토큰 비용 acceptable.
        try {
          const affected = await resetFolderConvAttachmentSentinel(folderId);
          // 같은 in-memory state 도 동기화 — 다음 handleSendMessage 가 oldest 값 안 보게
          setConversations((prev) =>
            prev.map((c) =>
              c.folderId === folderId ? { ...c, lastAttachedFolderId: null } : c,
            ),
          );
          if (affected > 0) {
            console.log(
              `[App] 폴더 지침 변경 — ${affected}개 conv 의 첨부 sentinel reset (다음 send 에 새 첨부 박힘)`,
            );
          }
        } catch (resetErr) {
          // reset 실패해도 save 자체는 성공. 다음 dialog open 시 다시 시도 가능.
          console.warn("[App] 폴더 conv attach sentinel reset 실패:", resetErr);
        }
      } catch (err) {
        console.error("[App] 폴더 지침 저장 실패:", err);
        throw err; // 다이얼로그가 잡아서 표시
      }
    },
  );

  const handleCloseFolderInstructions = useStableCallback(() => {
    setFolderInstructionsDialog(null);
  });

  // ─── Phase 15.5 — Rate Limit Info ────────────────────────
  // Anthropic / Codex 의 5h primary + 7d secondary 한도. provider 별로 별도 state.
  // localStorage 영속 — 앱 재시작 후에도 마지막 본 값 유지.
  const [rateLimitAnthropic, setRateLimitAnthropic] = useState<RateLimitInfo | null>(() => {
    try {
      const raw = localStorage.getItem("kda_rate_limit_anthropic");
      return raw ? (JSON.parse(raw) as RateLimitInfo) : null;
    } catch {
      return null;
    }
  });
  const [rateLimitCodex, setRateLimitCodex] = useState<RateLimitInfo | null>(() => {
    try {
      const raw = localStorage.getItem("kda_rate_limit_codex");
      return raw ? (JSON.parse(raw) as RateLimitInfo) : null;
    } catch {
      return null;
    }
  });
  // Phase 29 (v0.5.17): Codex usage polling 의 fail 사유 — UI 노출용. null 이면 정상 또는 미로그인.
  const [codexUsageError, setCodexUsageError] = useState<string | null>(null);
  // Phase 31 (v0.5.19): normalize fail 시 raw payload 보관 — [Raw 보기] 버튼이 열어 K 가 schema 직접 확인.
  const [codexUsageRawPayload, setCodexUsageRawPayload] = useState<unknown>(null);

  // ─── Auto Session Continuity ────────────────────────────
  // 분모는 모델별 동적 (currentModelMaxTokens — Claude default = 1M, 그 외 = 200K).
  // Phase 113.3 (v0.6.67) — K 요청 B + C 동시. default = 균형 모드 (답변 질 거의 보존)
  // + Settings 토글 ON 시 = 빠른 모드 (현재 v0.6.66 값).
  //   균형 모드 (default): threshold 0.7, slice 16, cap 8000
  //   빠른 모드 (kda_fast_mode="true"): threshold 0.6, slice 12, cap 4000
  // localStorage 변경 시 자동 반응 — storage event + kda-fast-mode-changed CustomEvent.
  const [fastMode, setFastMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem("kda_fast_mode") === "true";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    function refresh() {
      try {
        setFastMode(localStorage.getItem("kda_fast_mode") === "true");
      } catch {}
    }
    window.addEventListener("storage", refresh);
    window.addEventListener("kda-fast-mode-changed", refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("kda-fast-mode-changed", refresh);
    };
  }, []);
  const CONTEXT_THRESHOLD = fastMode ? 0.6 : 0.7;
  const HISTORY_SLICE = fastMode ? 12 : 16;
  const MESSAGE_CAP = fastMode ? 4000 : 8000;
  const [sessionSummary, setSessionSummary] = useState<string | null>(null);
  const [sessionRefreshToast, setSessionRefreshToast] = useState(false);
  // dev rebuild 등으로 앱이 순간 종료됐다 복구된 경우를 감지해 표시
  const [recentRestartInfo, setRecentRestartInfo] = useState<string | null>(null);
  const isRefreshingSessionRef = useRef(false);
  const [isCompressing, setIsCompressing] = useState(false);

  // ─── 중단된 턴 같은 질문 재시도 ────────────────────────────────
  // 마지막 메시지가 user 인데 assistant 응답이 없으면 release rebuild / 강제 종료로
  // 턴이 끊긴 것으로 간주. 사용자가 [같은 질문 재시도] 클릭하면 같은 user 텍스트로 재요청.
  // (API 비용은 1턴 다시 듦 — 대신 K 가 같은 질문 재타이핑할 필요 없음)
  // 단, 현재는 끊긴 턴의 partial 응답/도구 호출 정보가 prior_conversation 에 합류해서
  // 모델이 "어디까지 했는지" 인지하므로 같은 도구 중복 호출은 줄어들지만,
  // SDK 내부의 실제 turn 상태를 이어받는 것은 아니다 (그건 Step 3 영역).
  const [pendingResume, setPendingResume] = useState<{
    convId: string;
    userMessage: ChatMessage;
  } | null>(null);
  const [pendingLongTaskAutoResume, setPendingLongTaskAutoResume] = useState<{
    task: DBLongTask;
    reason: string;
    queuedAt: number;
  } | null>(null);
  const autoResumeQueuedTaskIdsRef = useRef<Set<string>>(new Set());
  const autoResumeManualStoppedRef = useRef<boolean>(readLocalBool(LS_AUTO_RESUME_MANUAL_STOPPED, false));
  autoResumeManualStoppedRef.current = readLocalBool(LS_AUTO_RESUME_MANUAL_STOPPED, false);

  // 메시지 저장 디바운스용 ref
  // Phase 111 (v0.6.60) — convId 별 분리 위해 entry 가 { convId, msg }. 키는 "convId|msgId".
  const pendingSaveRef = useRef<Map<string, { convId: string; msg: ChatMessage }>>(new Map());
  const saveTimerRef = useRef<number | null>(null);
  const messageWriterRef = useRef(new ConversationMessageWriter<ChatMessage>(saveMessage));
  const messageCacheRef = useRef(new Map<string, Map<string, ChatMessage>>());
  const draftSendSettingsRef = useRef(new Map<string, Awaited<ReturnType<typeof buildSendSettings>>>());
  const sessionIdsRef = useRef(new Map<string, string | null>());
  const creatingConversationRef = useRef<Promise<unknown> | null>(null);

  // state를 안정된 콜백 안에서 읽기 위한 latest-ref
  const activeConversationIdRef = useRef<string | null>(null);
  const dbReadyRef = useRef(false);
  const isStreamingRef = useRef(false);
  const currentTurnIdRef = useRef<string | null>(null);
  const currentTurnStartedAtRef = useRef<number>(0);
  const messagesRef = useRef<ChatMessage[]>([]);
  const dotStoppedAtRef = useRef(new Map<string, number>());
  const dotGlobalStopAtRef = useRef(0);
  useEffect(() => { activeConversationIdRef.current = activeConversationId; }, [activeConversationId]);
  useEffect(() => { dbReadyRef.current = dbReady; }, [dbReady]);
  useEffect(() => { isStreamingRef.current = isStreaming; }, [isStreaming]);
  useEffect(() => { currentTurnIdRef.current = currentTurnId; }, [currentTurnId]);

  // Phase 111 (v0.6.60) — 동시 대화창 이동 정공법.
  // turn id → conv id 매핑. send 시점에 set, done/error 시점에 delete.
  // K 가 다른 conv 로 이동해도 emit handler 가 이 map 으로 그 turn 의 원래 conv 를 찾아
  // setMessages 분기 (active conv 면 UI 갱신) + DB save 는 항상 원래 conv 에 박음.
  const turnToConvMap = useRef<Map<string, string>>(new Map());

  // Phase 145 — 대화창 오염 근본 대책 (2026-08-31).
  //
  // 사고: 12분 이상 도구 하나에 머문 긴 턴이 끝나면 그 답변이 K 가 그때 보고 있던
  // *다른* 대화창에 저장됐다. 3,679 턴 실측에서 10건 확인 (61/66/42/41/40/19/12/12분 등).
  // 인과 3단:
  //   ① 라우팅 진실이 프론트 휘발성 메모리(turnToConvMap)에만 있었다.
  //   ② 12분 무이벤트 워치독이 turnToConvMap 을 통째로 clear 했다 — 살아 있는 턴까지.
  //   ③ 맵 miss 시 7곳이 activeConversationIdRef 로 폴백해 queueMessageSave 가
  //      "지금 보고 있는 대화"에 영구 저장했다.
  //
  // 대책: ①은 sidecar 가 이벤트마다 conversation_id 를 찍어 해결(진실이 이벤트에 실려 옴),
  //       ②는 워치독이 죽은 턴만 선별 제거, ③은 폴백 제거 — 모르면 저장하지 않고 경고.
  //
  // 반환값이 null 이면 "이 이벤트가 어느 대화 것인지 알 수 없음" 이라는 뜻이다.
  // 그 경우 절대 활성 대화로 추측해 쓰지 말 것 (그게 오염의 원인이었다).
  const resolveEventConv = useStableCallback((ev: SidecarEvent): string | null => {
    const stamped = (ev as { conversation_id?: string }).conversation_id;
    if (stamped) return stamped;                       // sidecar 스탬프 = 1순위 진실
    const id = (ev as { id?: string }).id;
    if (id) {
      const mapped = turnToConvMap.current.get(id);    // 구버전 sidecar 폴백
      if (mapped) return mapped;
      const hash = id.indexOf("#");                    // 오케스트레이션 sub-turn
      if (hash > 0) {
        const main = turnToConvMap.current.get(id.slice(0, hash));
        if (main) return main;
      }
    }
    return null;
  });

  // Phase 145 — 워치독의 일괄 clear 를 없앤 대신, 매핑이 무한히 쌓이지 않도록 상한만 둔다.
  // (done/error 가 영영 안 오는 고아 턴이 있어도 오래된 것부터 밀려난다. Map 은 삽입 순서 보존.)
  const TURN_CONV_MAP_MAX = 500;
  const rememberTurnConv = useStableCallback((turnId: string, convId: string) => {
    turnToConvMap.current.set(turnId, convId);
    while (turnToConvMap.current.size > TURN_CONV_MAP_MAX) {
      const oldest = turnToConvMap.current.keys().next();
      if (oldest.done) break;
      turnToConvMap.current.delete(oldest.value);
    }
  });

  // 목적지를 모르는 이벤트를 만났을 때의 기록 (조용히 버리면 회귀를 못 잡는다).
  const warnUnroutableRef = useRef<Map<string, number>>(new Map());
  const warnUnroutable = useStableCallback((ev: SidecarEvent) => {
    const id = (ev as { id?: string }).id ?? "(no-id)";
    const key = `${ev.type}:${id}`;
    const last = warnUnroutableRef.current.get(key) ?? 0;
    if (Date.now() - last < 30_000) return;            // 델타 폭주 억제
    warnUnroutableRef.current.set(key, Date.now());
    console.warn(
      `[Phase145] 대화 귀속 불명 이벤트 drop: type=${ev.type} id=${id} ` +
        `(활성 대화로 폴백하지 않음 — 오염 방지)`,
    );
  });

  // Phase 144 (v0.7.20) — W2: turn id → 그 turn 을 실행한 provider.
  // done 이벤트가 돌려주는 agentId 는 "어느 엔진의 세션 id 인지" 정보가 없다(sidecar 프로토콜에
  // provider 필드가 없음). 이걸 모른 채 단일 agent_id 컬럼에 덮어쓰면, 다음 turn 에서 다른
  // 엔진에 남의 세션 id 를 넘겨 `codex exec resume` 가 exit 1 로 죽는다
  // (pitfall codex_resume_orphan_thread_crash). send 시점에 박고 done/error 에서 소비·정리.
  const turnProviderMap = useRef<Map<string, string>>(new Map());
  // Phase 127 (v0.6.82) — 텔레그램 봇 브리지.
  // turnId → { chatId, text } 매핑. 텔레그램발 turn 만 등록. assistant_delta 가 text 누적,
  // done/error 가 그 text 를 chatId 로 회신 + 엔트리 정리. 일반 turn 은 미등록이라 무영향.
  // v0.7.53 — Map 대신 TelegramTurnTracker: lastActivityAt(멈춘 turn 자동 해제) + 대기열 + 재시도 플래그.
  const telegramTurnsRef = useRef<TelegramTurnTracker>(new TelegramTurnTracker());
  const telegramUpdateLedgerRef = useRef<TelegramUpdateLedger | null>(null);
  if (!telegramUpdateLedgerRef.current) {
    telegramUpdateLedgerRef.current = TelegramUpdateLedger.fromStorage(
      () => localStorage.getItem("kda_telegram_update_ledger_v1"));
  }
  // v0.7.54 — 텔레그램 허브(분배·요약·버튼·진행·승인·inbox). 생성은 아래 useEffect 에서(의존 함수 정의 후).
  const telegramHubRef = useRef<TelegramHub | null>(null);
  const remoteApprovalRef = useRef(new RemoteApprovalDispatcher());
  // v0.7.54 — 텔레그램발 대화의 후속 턴(task-watch 등) 응답 누적: turnId → { convId, text }
  const telegramFollowTextRef = useRef<Map<string, { convId: string; text: string }>>(new Map());
  // v0.7.57 — 자동 이어가기: 턴별 마지막 답변 텍스트 + 대화별 연속 주입 카운터.
  // 실행 함수는 handleSendMessage(하단 정의) 를 쓰므로 ref 로 디커플 (telegram 회신 ref 와 같은 방식).
  const autoContinueTextRef = useRef<Map<string, string>>(new Map());
  const autoContinueChainRef = useRef(new AutoContinueChain());
  const autoContinueRunRef = useRef<(convId: string, turnId: string, text: string) => void>(() => {});
  // X-4 (v0.7.x) — KDA 자체 스케줄러 하트비트.
  // ScheduleWakeup(harness 소유, KDA 가 못 깨움) 대체. personal.db 의 schedules 테이블을
  // 60s 마다 직접 폴링해 도래분을 ⏰ 예약 conv 로 turn 주입. turnId → {scheduleId,title} 매핑.
  // done 시 정리 + 로그. 동시 1턴(busy gate) + scheduleId 쿨다운으로 폭주 방지.
  const scheduleTurnsRef = useRef<Map<string, { scheduleId: number; title: string }>>(new Map());
  // scheduleId → 마지막 발화 epoch(ms). db_schedule_done 누락 시 매 틱 재발화 폭주 방지(쿨다운).
  const scheduleFiredAtRef = useRef<Map<number, number>>(new Map());
  // v0.7.17 — task-watch: 장기 분리작업 완료 자동 이어가기. ~/.kda/task-watch/*.json 마커를
  // 20s 폴링(Rust task_watch_scan)해 발화분을 대상 conv 로 turn 주입. turnId → {watchId,title} 매핑.
  // 주입 전 durable claim, done ACK 뒤 삭제, error/backoff 재시도로 완료 전달을 보장한다.
  // lastActivityAt: 2026-08-19 좀비 busy gate 대책. 이 turn 으로 마지막 sidecar 이벤트가 들어온
  // 시각. 하트비트가 이 값만 보고 "sidecar 가 통째로 사라져 done/error 가 영영 안 오는" 항목을
  // 판별한다 (경과시간이 아니라 무음 지속시간 기준 — 정상적인 장기 turn 을 죽이지 않는다).
  const taskWatchTurnsRef = useRef<
    Map<string, { watchId: string; watchFile: string; title: string; lastText?: string; startedAt: number; lastActivityAt: number }>
  >(new Map());
  // 텔레그램 회신 함수 ref — handleSidecarEvent(상단 정의)가 하단 정의된 deliverTelegramReply 를
  // 호출하기 위한 우회 (source 순서 디커플). 브리지 섹션에서 .current 할당.
  const deliverTelegramReplyRef = useRef<(chatId: string, text: string) => void>(() => {});
  // v0.7.53 — 세션 유실 재시도 / 대기열 drain 을 handleSidecarEvent 에서 부르기 위한 ref.
  const telegramTurnSenderRef = useRef<(text: string, chatId: string, opts?: { retryOf?: string; freshSession?: boolean }) => Promise<void>>(async () => {});
  const drainTelegramQueueRef = useRef<() => void>(() => {});
  const telegramLogRef = useRef<(line: string) => void>(() => {});
  // Phase 111 — 어느 conv 들이 streaming 중인지. Sidebar spinner 배지 + 같은 conv 의
  // 중복 send 방지에 사용. send 시점에 add, done 시점에 delete.
  const [streamingConvIds, setStreamingConvIds] = useState<Set<string>>(() => new Set());
  // UI state(Set)는 React 배치 갱신 때문에 같은 tick의 중복 send를 막지 못한다.
  // ref 기반 owner gate가 conversationId → turnId를 즉시 점유하고, 정확한 owner만 해제한다.
  const conversationTurnGateRef = useRef(new ConversationControl());
  const dotMovesInFlight = useRef(new Set<string>());
  const lastControlPaintRef = useRef(0);
  const [controlVersion, setControlVersion] = useState(0);
  const stopWaitersRef = useRef(new Map<string, { resolve: () => void; reject: (e: Error) => void; timer: number }[]>());
  const steeringBusyRef = useRef(new Set<string>());
  // 엔진은 끝났지만 화면 쪽 마무리가 남은 턴. 사이드카에는 더 이상 없으므로 정지 재요청 대신 마무리만 다시 한다.
  const endedTurnsRef = useRef(new Map<string, string | null>());
  const stopGenerationRef = useRef(new Map<string, number>());
  const allStopGenerationRef = useRef(0);
  const dispatchedTurnIdsRef = useRef(new Set<string>());
  const workspaceReadyRef = useRef(false);
  const startupLoadStartedRef = useRef(false);
  const workspaceWritesRef = useRef<Promise<void>>(Promise.resolve());
  const [workspaceSaveError, setWorkspaceSaveError] = useState(false);
  const startupActiveIdRef = useRef<string | null>(null);
  const autoResumeTaskQueueRef = useRef<Array<{ task: DBLongTask; reason: string; queuedAt: number }>>([]);
  const [recoveringExecution, setRecoveringExecution] = useState(false);
  const [controlConfirmation, setControlConfirmation] = useState<{ kind: "recover" } | null>(null);
  const recoveringExecutionRef = useRef(false);
  const syncControl = useCallback(() => {
    const control = conversationTurnGateRef.current;
    setStreamingConvIds(control.activeConversationIds());
    setControlVersion((v) => v + 1);
    const visible = activeConversationIdRef.current;
    if (visible) {
      const owner = control.owner(visible);
      setIsStreaming(!!owner);
      setCurrentTurnId(owner ?? null);
      currentTurnIdRef.current = owner ?? null;
    }
    try {
      localStorage.setItem("kda_paused_conversations_v1", JSON.stringify([...control.paused]));
      localStorage.setItem("kda_pause_reasons_v2", JSON.stringify(control.pauseSnapshot()));
    } catch {}
    if (workspaceReadyRef.current) saveWorkspace(control, {
      getItem: key => localStorage.getItem(key),
      setItem: (_key, snapshot) => {
        workspaceWritesRef.current = workspaceWritesRef.current.catch(() => {}).then(() => saveConversationWorkspace(snapshot));
        void workspaceWritesRef.current.then(() => setWorkspaceSaveError(false), error => {
          logger.error("[Workspace] 작업 목록·예약 저장 실패", error); setWorkspaceSaveError(true);
        });
      },
    });
  }, []);
  useEffect(() => {
    try {
      const paused = JSON.parse(localStorage.getItem("kda_paused_conversations_v1") || "[]");
      let reasons: unknown = null;
      try { reasons = JSON.parse(localStorage.getItem("kda_pause_reasons_v2") || "null"); } catch { /* retain legacy stops */ }
      conversationTurnGateRef.current.restorePauses(reasons, paused);
      conversationTurnGateRef.current.allPaused = localStorage.getItem(LS_AUTO_RESUME_MANUAL_STOPPED) === "1";
    } catch {}
    syncControl();
  }, [syncControl]);
  const claimConversationTurn = useCallback((conversationId: string, turnId: string) => {
    if (dotMovesInFlight.current.has(conversationId) || !conversationTurnGateRef.current.claim(conversationId, turnId)) return false;
    syncControl();
    return true;
  }, []);
  const releaseConversationTurn = useCallback((conversationId: string, turnId: string) => {
    if (!conversationTurnGateRef.current.release(conversationId, turnId)) return false;
    syncControl();
    return true;
  }, []);
  // Phase 121 (v0.6.76) — 프론트 dead-stream 워치독.
  // sidecar 가 죽거나 IPC 가 끊겨 done/error 이벤트 자체가 안 오면(= sidecar idle 워치독으로도
  // 못 잡는 케이스) UI 가 무한 "진행중" 으로 남는다. 모든 sidecar 이벤트 수신 시각을 기록하고,
  // 활성 conv 가 streaming 중인데 STREAM_STALL_MS 동안 무이벤트면 streamStalled=true 로 전환해
  // 비파괴적 "멈춘 것 같아요 — 중단" 배너를 노출(자동 kill 아님 — K 가 직접 중단 선택).
  const lastSidecarEventAtRef = useRef<number>(Date.now());
  const [streamStalled, setStreamStalled] = useState(false);
  const [memoryPressure, setMemoryPressure] = useState<SystemMemoryStatus | null>(null);
  const memoryAlertLevelRef = useRef<"normal" | "warn" | "block" | "critical">("normal");
  useEffect(() => { messagesRef.current = messages; }, [messages]);

  const buildLongTaskAutoResumePrompt = useCallback((task: DBLongTask, reason: string) => {
    let manifestPretty = task.manifest_json ?? "(no manifest_json)";
    try {
      if (task.manifest_json) {
        const manifest = JSON.parse(task.manifest_json);
        if (Array.isArray(manifest?.attachments)) manifest.attachments = manifest.attachments.map(({ base64, ...metadata }: Record<string, unknown>) => ({ ...metadata, data: "reattached from saved bytes" }));
        manifestPretty = JSON.stringify(manifest, null, 2);
      }
    } catch {
      // Old builds may have persisted non-JSON metadata. Keep the raw text.
    }

    const ageSec = Math.max(0, Math.round((Date.now() - task.updated_at) / 1000));
    return [
      "[KDA AUTO-RESUME]",
      "",
      "The previous execution was interrupted before its durable completion record.",
      "Do not try to continue the broken websocket stream. Start from durable state.",
      "",
      "Recovery target:",
      `- reason: ${reason}`,
      `- task_id: ${task.id}`,
      `- kind: ${task.kind}`,
      `- title: ${task.title ?? "(none)"}`,
      `- conversation_id: ${task.conversation_id ?? "(none)"}`,
      `- last_evidence_age_sec: ${ageSec}`,
      "",
      "Stored manifest:",
      "```json",
      manifestPretty,
      "```",
      "",
      "Required recovery behavior:",
      "1. First read the latest local status, manifest, handoff, and output folders relevant to the task.",
      "2. Continue from the recorded next_action or the first missing checkpoint.",
      "3. Do not repeat completed outputs unless the latest status explicitly says retry or failed.",
      "4. After each small unit, write output paths, QA/status, and next_action to a durable runtime file.",
      "5. If the task is SIGILFALL or visual production, keep the existing continuity and provider rules.",
      "6. If recovery is blocked, report the blocker and the exact file/status checked.",
    ].join("\n");
  }, []);

  const queueLongTaskAutoResume = useStableCallback((task: DBLongTask, reason: string) => {
    if (task.status === "completed" || task.status === "abandoned") return;
    const control = conversationTurnGateRef.current;
    if (task.conversation_id && control.paused.has(task.conversation_id) && control.pauseReasons.get(task.conversation_id) !== "failure") return;
    if (!readLocalBool(LS_AUTO_RESUME_LONG_TASKS, true)) {
      logger.log(`[AutoResume] disabled by localStorage; task=${task.id}`);
      return;
    }
    if (autoResumeManualStoppedRef.current || readLocalBool(LS_AUTO_RESUME_MANUAL_STOPPED, false)) {
      logger.log(`[AutoResume] suppressed after manual Stop; task=${task.id}`);
      return;
    }
    if (autoResumeQueuedTaskIdsRef.current.has(task.id)) return;

    const attemptsKey = `kda_auto_resume_attempts_${task.id}`;
    const attempts = Number(localStorage.getItem(attemptsKey) || "0");
    const untilManualStop = readLocalBool(LS_AUTO_RESUME_UNTIL_MANUAL_STOP, true);
    if (!untilManualStop && Number.isFinite(attempts) && attempts >= 3) {
      logger.warn(`[AutoResume] max attempts reached; task=${task.id}`);
      return;
    }
    localStorage.setItem(attemptsKey, String((Number.isFinite(attempts) ? attempts : 0) + 1));

    autoResumeQueuedTaskIdsRef.current.add(task.id);
    if (task.conversation_id && control.pauseReasons.get(task.conversation_id) === "failure") { control.resume(task.conversation_id); syncControl(); }
    autoResumeTaskQueueRef.current.push({ task, reason, queuedAt: Date.now() });
    setControlVersion(v => v + 1);
    logger.warn(`[AutoResume] queued task=${task.id} reason=${reason}`);
  });

  // 자동 갱신 임계치용 baseline — 마지막 갱신 시점의 추정 컨텍스트 크기.
  // 이 값을 빼면 "갱신 이후 새로 누적된 대화" 만 임계치 비교에 쓰인다.
  // 신규 대화 / 대화 전환 / 압축 시에는 0 으로 리셋.
  const refreshBaselineRef = useRef(0);

  // 대화 컨텍스트 크기 추정 — 자동 갱신 임계치 + Context % 표시 공통 지표.
  //
  // 스코프는 sidecar 가 실제로 받는 양과 일치해야 한다:
  //   handleSendMessage / handleResumeInterrupted 모두
  //   `messages.filter(role in [user, assistant]).slice(-20)` 만 history 로 보낸다.
  // 즉 tool 메시지(base64 스크린샷 19MB 누적 등) 와 21번째 이전 메시지는
  // Claude 의 컨텍스트 윈도우에 들어가지 않으므로 추정에서도 빠져야 한다.
  //
  // 과거 버그: 모든 메시지의 toolOutput 까지 합산 → 1705-turn 대화에서 toolOutput 19MB
  // 누적이 5M 토큰으로 잡혀 화면 % 가 2527% 까지 부풀었음. 이번 수정으로 해결.
  //
  // baseline 20K = 시스템 프롬프트 + MCP 42개 도구 JSON 스키마 (실측 15-25K 중앙값).
  // 4자 ≈ 1 토큰 휴리스틱 — 영어 ±10%, 한글 ±20% 오차이지만 윈도우 점유율 추적용으로 충분.
  // Phase 35 (v0.5.23): base64 image / huge data 자동 short-circuit + 진단 로그.
  // - data:image/...;base64,... 같은 inline base64 가 content 안에 있으면 placeholder 길이로 치환
  // - PER_MESSAGE_CAP 을 200K → 50K 로 낮춤 (정상 user 메시지가 50K 토큰 = 200KB 텍스트는 거의 없음)
  // - 50K 넘는 메시지는 logger 로 기록 → K 가 reproduce 시 어떤 메시지가 폭발하는지 식별 가능
  function estimateConvTokens(msgs: ChatMessage[]): number {
    const baseline = 20_000;
    const recent = msgs
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-20);
    const PER_MESSAGE_CAP = 50_000;
    let total = baseline;
    for (let i = 0; i < recent.length; i++) {
      const m = recent[i];
      const raw = m.content ?? "";
      // base64 inline image (data:image/...) 자동 단축 — 모델한테 안 가는 UI-only 미리보기일 수 있음
      const sanitized = raw.replace(
        /data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g,
        "[IMG]",
      );
      const tokens = Math.ceil(sanitized.length / 4);
      const capped = Math.min(tokens, PER_MESSAGE_CAP);
      total += capped;
      if (tokens > 50_000) {
        // 한 메시지가 50K (~200KB) 넘으면 진단 로그 — DevTools console + sidecar.log 양쪽
        logger.warn(
          `[estimate] huge message #${i} role=${m.role} rawLen=${raw.length} sanitizedLen=${sanitized.length} tokens=${tokens} → capped=${capped}`,
        );
      }
    }
    return total;
  }

  // 메시지 변경 시에만 재계산 — 현재 대화의 컨텍스트 윈도우 추정 점유량.
  // MetricsPanel 의 Context % 표시에도 같은 지표를 사용해 자동 갱신 트리거와 일치시킨다.
  // (raw cache_read 는 sub-agent / iterative tool 호출이 누적 합산되어 한 턴에 1M~4M 까지
  // 부풀어 윈도우 점유율로 부적절. estimateConvTokens 는 실제 메시지 길이 기반이라 안정적.)
  const estimatedContextTokens = useMemo(
    () => estimateConvTokens(messages),
    [messages]
  );

  // ─── 활성 provider/model 추적 (MetricsPanel 표시 + Settings 변경 즉시 반영) ───
  // localStorage 의 kda_active_provider / kda_active_model 가 진실 소스. Settings 가 저장하면
  // 같은 탭에서는 storage 이벤트가 안 오므로, App 안에서도 'kda-active-changed' custom 이벤트로
  // 알려주는 패턴 + 'storage' 이벤트(다른 탭/창 변경) 양쪽 모두 듣는다.
  const [activeProvider, setActiveProvider] = useState<string>(
    () => localStorage.getItem("kda_active_provider") || "claude"
  );
  const [activeModelId, setActiveModelId] = useState<string>(() => {
    // Phase 133 (v0.7.5): Claude Fable 5 출시 대응. 기존 Opus 4.8 기본값을 Fable 5로 1회 승격.
    // 이전 마이그레이션으로 저장된 "claude-opus-4-8" 까지는 새 기본값으로 옮긴다.
    // sentinel (kda_default_model_migrated_v1) 박아서 한 번만 실행. K 가 이후 default 로
    // 다시 바꾸면 그 선택 유지 (sentinel 박혀있어 또 덮어쓰지 않음).
    try {
      const stored = localStorage.getItem("kda_active_model");
      const sentinel = localStorage.getItem("kda_default_model_migrated_v2_fable5");
      const provider = localStorage.getItem("kda_active_provider") || "claude";
      if (!sentinel && provider === "claude" && (!stored || stored === "default" || stored === "claude-opus-4-8")) {
        localStorage.setItem("kda_active_model", "claude-fable-5");
        localStorage.setItem("kda_default_model_migrated_v2_fable5", "true");
        return "claude-fable-5";
      }
      return stored || "claude-fable-5";
    } catch {
      return "claude-fable-5";
    }
  });
  useEffect(() => {
    function refreshActive() {
      setActiveProvider(localStorage.getItem("kda_active_provider") || "claude");
      setActiveModelId(localStorage.getItem("kda_active_model") || "claude-fable-5");
    }
    window.addEventListener("storage", refreshActive);
    window.addEventListener("kda-active-changed", refreshActive);
    return () => {
      window.removeEventListener("storage", refreshActive);
      window.removeEventListener("kda-active-changed", refreshActive);
    };
  }, []);

  // ─── Phase 18/20/114 — First-run 자동 감지 → 환영 모달 ────────
  // ~/.kda/first-run-completed.flag 가 없으면 첫 실행으로 간주.
  //
  // Phase 114 (v0.6.69) — K 요청: 첫 실행 시 Settings 를 강제로 자동 오픈하지 말고
  //   "환영합니다" 표시를 띄울 것. 옛 동작은 system 탭을 강제로 열어 K 가 당황 (왜 설정?).
  //   새 동작: 가벼운 환영 모달 (시작 안내 + [시작하기] / [설정 열기] 선택).
  //   설정 셋업은 K 가 원할 때 [설정 열기] 로 진입 — 강제 X.
  //
  // Phase 20 (v0.5.6) 의 sessionStorage 가드 유지:
  //   KDA 프로세스가 살아있는 동안 한 번만, 재시작하면 다시 시도. localStorage 였을 땐
  //   K 가 한 번 닫고 KDA 재시작해도 영구 봉인되어 다시 못 보는 함정 있었음.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      (async () => {
        try {
          console.info("[first-run] is_first_run 호출 시작");
          const firstRun = await invoke<boolean>("is_first_run");
          console.info("[first-run] is_first_run 결과:", firstRun);
          if (cancelled) return;
          if (firstRun) {
            const seenKey = "kda_firstrun_wizard_seen_v2";
            if (!sessionStorage.getItem(seenKey)) {
              sessionStorage.setItem(seenKey, "1");
              console.info("[first-run] 환영 모달 표시");
              setShowWelcome(true);
            } else {
              console.info("[first-run] sessionStorage 가드 — 이번 세션 이미 표시함, skip");
            }
          } else {
            console.info("[first-run] sentinel 박혀있음, skip");
          }
        } catch (e) {
          console.warn("[first-run] 감지 실패:", e);
        }
      })();
    }, 1000);  // 1초 지연 — sidecar 부팅 + db init 충돌 회피
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  // Phase 114 (v0.6.69) — 환영 모달 닫기 = first-run sentinel 마킹 (다음 실행부터 안 뜸).
  // [설정 열기] 면 추가로 Settings 도 오픈.
  const dismissWelcome = useCallback(async (openSettings: boolean) => {
    setShowWelcome(false);
    try {
      await invoke("mark_first_run_complete");
    } catch (e) {
      console.warn("[first-run] mark_first_run_complete 실패:", e);
    }
    if (openSettings) {
      try {
        // v0.7.86 UI 8단계 — 설치·진단은 ⑨ 고급·문제 해결 그룹
        localStorage.setItem("kda_active_settings_tab", "advanced");
      } catch {}
      setSettingsOpen(true);
    }
  }, []);

  // provider/model → MetricsPanel 에 표시할 짧은 라벨.
  // Phase 111.2 (v0.6.62) — K 정정: "Opus 5.7 같은건 없어". 기본 모델 = Opus 4.8.
  // claude(Max) 의 model="default" 는 Claude CLI 가 자동 선택 (CLI 가 알아서 최신).
  // claude-opus-4-8 명시 선택은 그대로 4.8 표시.
  const catalogs = useModelCatalogs();
  const activeCatalogModel = isCatalogProvider(activeProvider) && catalogs[activeProvider]
    ? modelCatalogEntry(activeProvider, activeModelId) : undefined;
  const currentModelLabel = useMemo(() => {
    if (activeCatalogModel) return activeCatalogModel.label;
    if (activeProvider === "claude") {
      // 주의: 아래는 === 비교라 "claude-opus-5" 가 "claude-opus-5-5" 를 가리지 않는다.
      // startsWith 로 바꾸면 5.5 가 5 로 오표시되므로 바꾸지 말 것.
      if (activeModelId === "claude-opus-5-5") return "Opus 5.5";
      if (activeModelId === "claude-opus-5") return "Opus 5";
      if (activeModelId === "claude-fable-5") return "Fable 5";
      if (activeModelId === "claude-opus-4-8") return "Opus 4.8";
      if (!activeModelId || activeModelId === "default") return "Claude CLI auto";
    }
    return activeModelId || "default";
  }, [activeProvider, activeModelId, activeCatalogModel]);

  // 모델별 컨텍스트 윈도우 분모 — Context % 표시용.
  // - Claude Max default (Claude CLI 자동) : 1M (CLI 가 알아서 선택, 보수적으로 1M 가정)
  // - Claude Max claude-opus-4-8 : 1M (Opus 4.8 = K 정정 기본. 보통 1M ctx)
  // - Anthropic claude-* : 200K (Sonnet 4.5 등) — sonnet-4-5 도 1M 베타가 있으나 일반은 200K
  // - 기타 (OpenAI / Gemini / OpenRouter) : 200K 기본 (모델별 정확값은 Phase 13 이후)
  // Phase 52 (v0.5.40) — Codex 런타임이 token_count event 에 model_context_window 같이 보고함.
  // K 의 다른 PC 진단: gpt-5.5 의 실제 model_context_window=258400 인데 KDA hardcode 는 400K →
  // UI 가 76.6% 표시할 때 실제 model 은 이미 118% (overflow). 런타임 보고를 받으면 hardcode 보다
  // 우선해서 분모로 씀. activeConversationId / activeModelId 바뀌면 reset (다른 모델일 수 있음).
  const [runtimeModelMaxTokens, setRuntimeModelMaxTokens] = useState<
    { tokens: number; source: string; provider: string } | null
  >(null);
  useEffect(() => {
    // 대화 또는 모델 바뀌면 런타임 보고치 무효 — 새 turn 시작 후 sidecar 가 다시 보고하면 갱신됨
    setRuntimeModelMaxTokens(null);
  }, [activeConversationId, activeModelId, activeProvider]);

  // Phase 35 (v0.5.23) — 모델별 정확한 context window lookup.
  // 종전 default 200K 가 GPT-5 family (실제 400K) 까지 200K 로 잡아 K 가 한 번 메시지 보내면
  // 100% 표시되는 가짜 만수 발생. 모델 ID 별로 정확한 spec 으로 분모 잡음.
  // Phase 46 (v0.5.34): 모델 ID 매칭 결과를 fallback 여부와 함께 노출 (tooltip 진단용).
  // K 보고: 다른 PC 에서 2개 질문만에 100%+ → 모델 ID 매칭 실패해서 200K fallback 가능성
  // 또는 큰 history/cache 누적의 정상 측정. tooltip 에 "fallback" 여부 표시해서 식별 가능하게.
  // Phase 52 (v0.5.40): runtimeModelMaxTokens 있으면 hardcode 보다 우선.
  const currentModelMaxTokensInfo = useMemo(() => {
    // Phase 52 — 런타임 보고 우선 (Codex 의 token_count 등). hardcode 와 unmatch 시 진단용으로
    // source 에 두 값 같이 노출.
    if (runtimeModelMaxTokens && runtimeModelMaxTokens.tokens > 0) {
      return {
        tokens: runtimeModelMaxTokens.tokens,
        source: `${runtimeModelMaxTokens.source} → ${(runtimeModelMaxTokens.tokens / 1000).toFixed(1)}K`,
      };
    }
    const id = (activeModelId || "").toLowerCase();
    if (activeCatalogModel?.contextWindow) {
      return { tokens: activeCatalogModel.contextWindow, source: `${activeCatalogModel.label} (CLI 카탈로그)` };
    }

    // Codex 0.165 model catalog: both GPT-6.1 models default to 500K.
    // Runtime-reported limits above remain authoritative (including overrides).
    if (activeProvider === "codex" && (id === "gpt-6.1-sol" || id === "gpt-6.1-terra")) {
      return { tokens: 500_000, source: "GPT-6.1 Codex 기본 500K (카탈로그)" };
    }
    // Codex 0.170 model catalog (2026-11-19): gpt-6.2-sol 500K, gpt-6.2-astra 272K.
    if (activeProvider === "codex" && id === "gpt-6.2-sol") {
      return { tokens: 500_000, source: "GPT-6.2 Sol Codex 기본 500K (카탈로그)" };
    }
    if (activeProvider === "codex" && id === "gpt-6.2-astra") {
      return { tokens: 272_000, source: "GPT-6.2 Astra Codex 기본 272K (카탈로그)" };
    }

    // 1M 모델 — 명시 시그널
    if (id.includes("1m")) return { tokens: 1_000_000, source: "1m 시그널" };
    if (id.includes("nano") && id.includes("gpt-5")) return { tokens: 1_000_000, source: "gpt-5-nano" };

    // Phase 111.2 (v0.6.62) — K 정정: "Opus 5.7 같은건 없어". 기본 모델 = Opus 4.8.
    // Claude (Max OAuth) — default, Fable 5, Opus 4.8 모두 1M ctx.
    // Opus 5.5 의 1M 은 **측정값이 아니라 같은 Max 계열 관례를 따른 값**이다.
    // 런타임이 model_context_window 를 보고하면(runtimeModelMaxTokens) 그쪽이 우선하므로
    // 실제 분모가 다르면 자동으로 교정된다.
    if (activeProvider === "claude" && (!activeModelId || id === "default" || id === "claude-opus-5-5" || id === "claude-opus-5" || id === "claude-fable-5" || id === "claude-opus-4-8")) {
      return {
        tokens: 1_000_000,
        source: id === "claude-opus-5-5"
          ? "Opus 5.5 (1M 가정)"
          : id === "claude-opus-5"
            ? "Opus 5 (1M)"
            : id === "claude-fable-5"
              ? "Fable 5 (1M)"
              : id === "claude-opus-4-8"
                ? "Opus 4.8 (1M)"
                : "Claude Max default (1M)",
      };
    }

    if (id === "claude-opus-5-5") return { tokens: 1_000_000, source: "Opus 5.5 (1M 가정)" };
    if (id === "claude-opus-5") return { tokens: 1_000_000, source: "Opus 5 (1M)" };
    if (id === "claude-fable-5") return { tokens: 1_000_000, source: "Fable 5 (1M)" };

    if (id === "gpt-5.6" || id.startsWith("gpt-5.6-")) {
      return { tokens: 1_050_000, source: "GPT-5.6 1.05M" };
    }

    // OpenAI GPT-5 family / Codex — 공식 400K input window (2025 spec)
    if (
      id.startsWith("gpt-5") ||
      id.includes("gpt-5") ||
      id.startsWith("codex") ||
      id.includes("codex-1")
    ) {
      return { tokens: 400_000, source: "GPT-5/codex 400K" };
    }

    // OpenAI O1 / O3 series — 200K
    if (id.startsWith("o1") || id.startsWith("o3")) return { tokens: 200_000, source: "O1/O3 200K" };

    // Claude 모델 (3.5, 3.7, 4 등) — 200K (1M 베타는 위에서 catch)
    if (id.includes("claude")) return { tokens: 200_000, source: "Claude 200K" };

    // Gemini — 1M+ 지만 모델별 다름. 기본 1M
    if (id.includes("gemini")) return { tokens: 1_000_000, source: "Gemini 1M" };

    // Gemini CLI 의 default 모델 (Phase 134) — 모델 ID 가 "default" 라 위 gemini 매칭을 못 탐
    if (activeProvider === "gemini-cli") return { tokens: 1_000_000, source: "Gemini CLI default (1M)" };

    // ChatGPT 브라우저 provider — 창에서 어떤 모델이 선택돼 있는지 KDA 가 읽지 않으므로
    // 실제 문맥 한도를 알 수 없다. 숫자를 지어내 "측정값"처럼 보이게 하지 말 것.
    if (activeProvider === "chatgpt-web") {
      return { tokens: 200_000, source: "ChatGPT 브라우저 — 문맥 한도 미확인 (표시는 200K 가정)" };
    }

    // 안전 fallback ⚠ — K 의 다른 PC 가 여기 떨어지면 비정상 부풀음
    return { tokens: 200_000, source: `⚠ 매칭 실패 (model="${activeModelId || "unset"}") → 200K fallback` };
  }, [activeProvider, activeModelId, activeCatalogModel, runtimeModelMaxTokens]);
  const currentModelMaxTokens = currentModelMaxTokensInfo.tokens;

  // ─── Phase 15.5 — Codex usage polling ────────────────────
  // Phase 29 (v0.5.17): provider 무관 polling + fail 사유 UI 노출.
  //   - 옛 design: provider="codex" 일 때만 polling → Claude 메인이면 Codex 카드 영원히 빈 상태
  //   - 옛 design: catch 가 logger.warn 만 → K 가 다른 PC 에서 표시 안 되는 이유 디버깅 불가
  //   - 새 design: 매 5분 polling. auth.json 없음 (정상 — 미로그인) 만 silent skip,
  //     그 외 (401 만료 / 네트워크 / API 변경) 는 codexUsageError state 에 박아 UI 에 표시.
  // Anthropic 은 sidecar 가 매 turn rate_limit_event 로 자동 emit 하므로 polling 불필요.
  const pollCodexUsage = useStableCallback(async () => {
    try {
      const json = await invoke<unknown>("codex_fetch_usage");
      const info = normalizeRateLimit("codex", json, Date.now());
      if (info) {
        setRateLimitCodex(info);
        setCodexUsageError(null);
        setCodexUsageRawPayload(null);
        try { localStorage.setItem("kda_rate_limit_codex", JSON.stringify(info)); } catch {}
        logger.log(
          `[codex_usage] OK primary=${info.primary?.used_pct?.toFixed(1)}% secondary=${info.secondary?.used_pct?.toFixed(1)}%`
        );
      } else {
        // Phase 31 (v0.5.19): top-level keys 를 사유에 포함 + raw payload state 에 저장
        const topKeys =
          json && typeof json === "object" ? Object.keys(json as object).slice(0, 8).join(", ") : "(non-object)";
        const reason = `응답 schema 인식 못 함 — top-level keys: [${topKeys}]. [Raw 보기] 클릭`;
        setCodexUsageError(reason);
        setCodexUsageRawPayload(json);
        logger.warn("[codex_usage] normalize 실패 — raw:", json);
      }
    } catch (e) {
      const errStr = String(e);
      // auth.json 없음 = 정상 (Codex 미로그인) → silent
      if (errStr.includes("auth.json 없음") || errStr.includes("auth.json 안 access_token 없음")) {
        setCodexUsageError(null);
        logger.log("[codex_usage] codex 미로그인 — skip");
        return;
      }
      // 그 외 (HTTP 401 / 네트워크 / parsing) 는 UI 에 표시
      let userMsg = errStr;
      if (errStr.includes("HTTP 401")) {
        userMsg = "로그인 만료 — [Codex 로그인] 다시 필요";
      } else if (errStr.includes("HTTP 403")) {
        userMsg = "접근 거부 — Codex 정액제 가입 상태 확인 필요";
      } else if (errStr.includes("HTTP 429")) {
        userMsg = "rate limit — 잠시 후 자동 재시도";
      } else if (errStr.includes("HTTP 5") || errStr.includes("HTTP 응답") || errStr.includes("HTTP 요청 실패")) {
        userMsg = `Codex API 일시 오류: ${errStr.split(" — ")[0]}`;
      } else if (errStr.includes("응답 JSON 파싱 실패")) {
        userMsg = "Codex API 응답 형식 변경 (KDA 업데이트 필요할 수 있음)";
      }
      setCodexUsageError(userMsg);
      logger.warn("[codex_usage] fetch 실패:", errStr);
    }
  });
  useEffect(() => {
    pollCodexUsage();
    const handle = window.setInterval(pollCodexUsage, 300_000);
    return () => window.clearInterval(handle);
  }, [pollCodexUsage]);

  // ─── 재기동 감지 (dev rebuild 등) ────────────────────
  // 주기적으로 localStorage 에 heartbeat 를 찍고, 기동 시 마지막 heartbeat 와의 갭을 본다.
  // 갭이 2~120초면 "방금 꺼졌다 복구" 로 해석 (HMR 이 아닌 Rust rebuild 가 대표 원인).
  useEffect(() => {
    const KEY = "kda_last_alive";
    const SHOWN_KEY = "kda_restart_shown";
    const now = Date.now();
    const raw = localStorage.getItem(KEY);
    const lastAlive = raw ? parseInt(raw, 10) : 0;
    const gap = now - lastAlive;
    const alreadyShown = localStorage.getItem(SHOWN_KEY);

    // 이미 표시했으면 다시 표시하지 않음 (HMR 중복 방지)
    if (lastAlive > 0 && gap >= 2000 && gap <= 120000 && alreadyShown !== String(lastAlive)) {
      const secs = Math.round(gap / 1000);
      setRecentRestartInfo(`재빌드로 ${secs}초간 재기동 — 복구됨`);
      localStorage.setItem(SHOWN_KEY, String(lastAlive));
    }

    localStorage.setItem(KEY, String(now));
    const hb = window.setInterval(() => {
      localStorage.setItem(KEY, String(Date.now()));
    }, 5000);

    return () => {
      window.clearInterval(hb);
    };
  }, []);

  // ─── 재기동 토스트 자동 닫힘 ─────────────────────────────
  useEffect(() => {
    if (!recentRestartInfo) return;
    const timer = window.setTimeout(() => setRecentRestartInfo(null), 5000);
    return () => window.clearTimeout(timer);
  }, [recentRestartInfo]);

  // ─── Phase 91 (v0.6.33) — SafeMode 자동 전환 스케줄 tick ──────────────
  // 매 60초마다 현재 시각이 매칭되는 규칙이 있는지 검사 → localStorage "kda_safe_mode" 직접 갱신
  // App.tsx 다른 부분과 충돌 없음 (send_message 가 매 turn localStorage 읽기). UI 즉시 반영은
  // Settings 가 storage event 또는 다음 진입 시 읽음. 1분 tick 으로 분 단위 정확도.
  //
  // Phase 92 (v0.6.34) — K manual override 5분 보존.
  // K 가 Settings 에서 SafeMode 토글을 직접 누르면 markManualOverride() 가 호출되어
  // localStorage 에 timestamp 박힘. tick 이 그 윈도우 안 (5분) 에 있으면 자동 전환 skip —
  // K 가 "잠깐 풀었는데 1분 만에 다시 잠겼다" 같은 답답함 회피.
  useEffect(() => {
    const evaluate = () => {
      try {
        const rules = loadSchedule();
        if (rules.length === 0) return;
        const result = evaluateScheduleAt(new Date(), rules);
        if (!result) return;
        const current = (localStorage.getItem("kda_safe_mode") ?? "off") as
          | "off"
          | "balanced"
          | "strict";
        if (current === result.mode) return;
        // K manual override 보호 윈도우 (5분) 안이면 skip
        if (isWithinManualOverride()) {
          const info = getManualOverrideInfo();
          const remainSec = info ? Math.ceil(info.remainingMs / 1000) : 0;
          logger.log(
            `[SafeMode][schedule] K manual override 활성 — 자동 전환 skip (${remainSec}s 남음, 규칙 "${result.rule.label || result.rule.id}" → ${result.mode})`,
          );
          return;
        }
        localStorage.setItem("kda_safe_mode", result.mode);
        logger.log(
          `[SafeMode][schedule] ${current} → ${result.mode} (rule "${result.rule.label || result.rule.id}")`,
        );
      } catch (e) {
        logger.warn(`[SafeMode][schedule] tick 실패: ${e}`);
      }
    };
    // 즉시 1회 + 60초 interval
    evaluate();
    const t = window.setInterval(evaluate, 60_000);
    return () => window.clearInterval(t);
  }, []);

  // ─── 앱 내 단축키 (Ctrl+K / Ctrl+P: 명령 팔레트) ─────────────────
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl+K (v0.7.86 UI 9단계 별칭) · Ctrl+P: 명령 팔레트 열기/닫기
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (k === "k" || k === "p")) {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
      // Ctrl+, (v0.7.86 UI 최종 점검): 설정 열기 — 두 배치 공통
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === ",") {
        e.preventDefault();
        setSettingsOpen(true);
      }
      // Escape: 닫기
      if (e.key === "Escape" && commandPaletteOpen) {
        setCommandPaletteOpen(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [commandPaletteOpen]);

  // ─── DB 초기화 및 대화 목록 로드 ─────────────────────
  useEffect(() => {
    // StrictMode must not restore a second stale snapshot over a newly claimed owner.
    if (startupLoadStartedRef.current) return;
    startupLoadStartedRef.current = true;
    (async () => {
      try {
        await initDB();
        const [convs, fols] = await Promise.all([
          getAllConversations(),
          getAllFolders(),
        ]);
        setConversations(convs);
        const validIds = new Set(convs.map(c => c.id));
        const snapshot = await loadConversationWorkspace();
        restoreWorkspace(conversationTurnGateRef.current, { getItem: key => snapshot ?? localStorage.getItem(key), setItem: () => {} }, validIds);
        workspaceReadyRef.current = true;
        const savedActive = localStorage.getItem(ACTIVE_CONVERSATION_KEY);
        if (savedActive && validIds.has(savedActive)) startupActiveIdRef.current = savedActive;
        syncControl();
        setFolders(fols.map((f) => ({
          id: f.id,
          name: f.name,
          parentId: f.parentId,
          color: f.color,
          icon: f.icon,
          position: f.position,
          createdAt: f.createdAt,
        })));
        setDbReady(true);
        logger.log("[App] DB 초기화 완료, 대화 수:", convs.length, ", 폴더 수:", fols.length);

        // Phase 79 (v0.6.22) — Task State Manager: startup 시 끊긴 작업 스캔.
        // status='running' 인데 updated_at 이 30초+ 지난 row = sidecar normal completion 안 박힘
        // = KDA 강제 종료 / OS reboot / sidecar crash 로 끊긴 작업. K 에게 RecoveryBanner 로 알림.
        try {
          const recoverable = await listRecoverableLongTasks(-1);
          if (recoverable.length > 0) {
            logger.log(`[App] 복구 가능한 long_tasks ${recoverable.length}개 발견 — 배너 표시`);
            setRecoverableTasks(recoverable);
            for (const task of startupRecoveryCandidates(recoverable, conversationTurnGateRef.current, validIds)) {
              queueLongTaskAutoResume(task, "application_restart");
            }
            // Startup stale rows are ambiguous: a previous turn may have
            // completed successfully but failed to finalize the long_task row.
            // Keep these as a recovery banner only. Live disconnect events
            // still auto-resume through session_recovery_triggered.
          }
        } catch (e) {
          logger.warn(`[App] listRecoverableLongTasks 실패: ${e}`);
        }
      } catch (err) {
        console.error("[App] DB 초기화 실패:", err);
        setDbReady(true); // 실패해도 앱은 동작하게
      }
    })();
  }, []);

  // 리스너는 한 번만 등록되지만, 핸들러는 매 렌더 갱신된 최신 것을 호출해야 함
  // (특히 HMR 시 useCallback([]) 인스턴스가 재사용돼 stale 되는 문제 방지)
  const handleSidecarEventRef = useRef<(ev: SidecarEvent) => void>(() => {});

  // ─── Sidecar 이벤트 리스너 ────────────────────────────
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;

    (async () => {
      unlisten = await listen<SidecarEvent>("sidecar-event", (ev) => {
        // dead-stream 워치독: 어떤 이벤트든 오면 파이프가 살아있다는 신호 → stall 해제.
        // setStreamStalled(false) 는 이미 false 면 React 가 re-render 를 스킵하므로 매 이벤트 호출 무해.
        lastSidecarEventAtRef.current = Date.now();
        setStreamStalled(false);
        handleSidecarEventRef.current(ev.payload as SidecarEvent);
      });
    })();

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Phase 121 (v0.6.76) — dead-stream 워치독 타이머.
  // streaming 중일 때만 가동. 마지막 이벤트로부터 STREAM_STALL_MS 경과 시 stalled 배너 노출.
  // 비파괴적: 자동 중단 안 함 — K 가 "중단" 버튼을 직접 눌러야 함(긴 작업 오인 방지).
  useEffect(() => {
    if (!isStreaming) {
      setStreamStalled(false);
      return;
    }
    lastSidecarEventAtRef.current = Date.now(); // streaming 시작 시 리셋
    const STREAM_STALL_MS = 90_000;
    const STREAM_FORCE_UNLOCK_MS = 12 * 60_000;
    const t = setInterval(() => {
      const idleMs = Date.now() - lastSidecarEventAtRef.current;
      if (idleMs > STREAM_STALL_MS) {
        setStreamStalled(true);
      }
      if (idleMs > STREAM_FORCE_UNLOCK_MS) setStreamStalled(true);
    }, 5_000);
    return () => clearInterval(t);
  }, [isStreaming]);

  useEffect(() => {
    let cancelled = false;
    let lastCriticalUnlockAt = 0;

    const poll = async () => {
      try {
        const status = await invoke<SystemMemoryStatus>("get_system_memory_status");
        if (cancelled) return;
        setMemoryPressure(status);

        const level: "normal" | "warn" | "block" | "critical" =
          status.used_percent >= 95 ? "critical" :
          status.used_percent >= 92 ? "block" :
          status.used_percent >= 85 ? "warn" :
          "normal";

        if (level !== memoryAlertLevelRef.current) {
          memoryAlertLevelRef.current = level;
          if (level === "warn") {
            pushSystem(`시스템 메모리 사용률이 ${status.used_percent.toFixed(1)}%입니다. 새 장기 작업 시작은 피하는 것이 좋습니다.`, "warn");
          } else if (level === "block") {
            pushSystem(`시스템 메모리 사용률이 ${status.used_percent.toFixed(1)}%입니다. KDA가 새 turn 전송을 차단합니다. 불필요한 앱을 먼저 종료하세요.`, "warn");
          } else if (level === "critical") {
            pushSystem(`시스템 메모리 사용률이 ${status.used_percent.toFixed(1)}%입니다. 작업 상태를 확인한 뒤 필요하면 정지 버튼을 사용하세요.`, "error");
          }
        }

        if (level === "critical" && isStreamingRef.current && Date.now() - lastCriticalUnlockAt > 60_000) {
          lastCriticalUnlockAt = Date.now();
          // 메모리 압력만으로 실행 소유권을 해제하면 살아 있는 작업과 새 작업이 겹친다.
          setStreamStalled(true);
        }
      } catch (err) {
        logger.warn(`[MemoryWatchdog] get_system_memory_status failed: ${err}`);
      }
    };

    void poll();
    const t = window.setInterval(() => { void poll(); }, 15_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, []);

  // ─── v0.7.82: k-personal 자동 업그레이드 결과 알림 ──────────────────
  const [kpmNotice, setKpmNotice] = useState<KpersonalNotice>(null);
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let cancelled = false;
    const show = (status: unknown) => {
      try {
        const n = describeKpersonalUpdate(status, Math.floor(Date.now() / 1000));
        if (!cancelled && n) setKpmNotice(n);
      } catch (e) {
        console.error("[kpersonal-update] notice failed", e);
      }
    };
    (async () => {
      try {
        unlisten = await listen("kpersonal-update", (ev) => show(ev.payload));
        // 이벤트가 리스너 등록 전에 끝났을 수 있으므로 저장된 결과도 한 번 읽는다.
        show(await invoke("get_kpersonal_update_status"));
      } catch (e) {
        console.error("[kpersonal-update] listen failed", e);
      }
    })();
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);
  useEffect(() => {
    if (kpmNotice?.kind !== "ok") return;
    const t = setTimeout(() => setKpmNotice(null), 8000);
    return () => clearTimeout(t);
  }, [kpmNotice]);

  // ─── v0.7.84: 불완전 설치 알림 + [다시 설치] ──────────────────
  const [installNotice, setInstallNotice] = useState<InstallNotice>(null);
  const [installRepairState, setInstallRepairState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let cancelled = false;
    const show = (v: unknown) => {
      try { if (!cancelled) setInstallNotice(describeInstallIntegrity(v)); }
      catch (e) { console.error("[install-integrity] notice failed", e); }
    };
    (async () => {
      try {
        unlisten = await listen("install-integrity", (ev) => show(ev.payload));
        show(await invoke("get_install_integrity"));
      } catch (e) {
        console.error("[install-integrity] listen failed", e);
      }
    })();
    return () => { cancelled = true; if (unlisten) unlisten(); };
  }, []);
  const repairInstallNow = useStableCallback(async () => {
    if (installRepairState.busy) return;
    if (conversationTurnGateRef.current.activeConversationIds().size > 0 &&
        !window.confirm("진행 중인 대화가 있습니다. 재설치하면 앱이 재시작되어 진행 중인 작업이 끊깁니다. 계속할까요?")) return;
    setInstallRepairState({ busy: true });
    try {
      await invoke("repair_install", { reason: "manual", auto: false });
      // 성공하면 설치 프로그램이 실행되고 앱이 곧 종료된다.
    } catch (e) {
      setInstallRepairState({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  });

  // ─── 트레이에서 Settings 열기 이벤트 ──────────────────
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;

    (async () => {
      unlisten = await listen("open-settings", () => {
        setSettingsOpen(true);
      });
    })();

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handleSidecarEvent = (ev: SidecarEvent) => {
    const event = ev as any;
    if (["done", "error", "turn_stopping", "turn_stopped"].includes(ev.type)) {
      if (typeof event.id === "string") remoteApprovalRef.current.resolvedTurn(event.id);
      setCodexElicitations(prev => prev.filter(r => r.id !== event.id));
    }
    // v0.7.57 — 실패·정지 턴은 자동 이어가기 대상이 아니다 (텍스트만 정리).
    if (["error", "turn_stopped"].includes(ev.type)) autoContinueTextRef.current.delete(event.turn_id ?? event.id);
    const routedTypes = new Set(["assistant_delta", "tool_use", "tool_result", "done", "error", "orchestrate_delta", "orchestrate_status", "turn_heartbeat", "turn_started", "turn_waiting", "turn_stopping", "turn_stopped", "interrupt_warning", "interrupt_rejected", "safety_alert", "ask_user_question", "elicitation_request", "codex_elicitation_request", "codex_elicitation_resolved", "codex_approval_request", "long_task_started", "long_task_done", "long_task_heartbeat", "session_recovery_triggered", "model_context_window", "desktop_stall", "desktop_bypass"]);
    const eventTurnId = event.turn_id ?? event.taskId ?? event.id;
    const taskWatchActivity = taskWatchTurnsRef.current.get(eventTurnId);
    if (taskWatchActivity) taskWatchActivity.lastActivityAt = Date.now();
    // v0.7.53 — 텔레그램 turn 도 무음 지속시간으로 멈춤 판정 (heartbeat 포함 모든 이벤트가 갱신).
    telegramTurnsRef.current.touch(eventTurnId, Date.now());
    const eventConversationId = typeof eventTurnId === "string" ? turnToConvMap.current.get(eventTurnId) : undefined;
    if (routedTypes.has(ev.type) && eventTurnId) {
      if (!eventConversationId || !conversationTurnGateRef.current.accepts(eventConversationId, eventTurnId) ||
          ((event.conversation_id ?? event.conversationId) && (event.conversation_id ?? event.conversationId) !== eventConversationId)) {
        logger.warn("[Routing] rejected event type=" + ev.type + " turn=" + eventTurnId);
        return;
      }
      if (ev.type === "tool_use" || ev.type === "assistant_delta" || ev.type === "turn_heartbeat") {
        conversationTurnGateRef.current.touch(eventConversationId, eventTurnId,
          ev.type === "tool_use" ? toolProgressLabel(event.name) : ev.type === "turn_heartbeat" ? "작업 진행 확인" : "응답 작성 중");
        if (Date.now() - lastControlPaintRef.current > 1000) { lastControlPaintRef.current = Date.now(); setControlVersion((v) => v + 1); }
      }
    }
    if (["turn_stopped", "turn_stopping", "turn_started", "turn_waiting", "interrupt_warning", "interrupt_rejected"].includes(ev.type)) {
      if (!eventConversationId) return;
      if (ev.type === "turn_stopped") {
        void finishStoppedTurn(eventConversationId, eventTurnId, event.agentId)
          .catch((err) => holdStoppedTurn(eventConversationId, eventTurnId, err));
      } else if (ev.type === "turn_waiting") {
        conversationTurnGateRef.current.touch(eventConversationId, eventTurnId, event.detail);
        syncControl();
      } else if (ev.type === "turn_stopping") {
        conversationTurnGateRef.current.stopping(eventConversationId);
        syncControl();
      } else if (ev.type === "interrupt_warning" || ev.type === "interrupt_rejected") {
        conversationTurnGateRef.current.stopFailed(eventConversationId, eventTurnId, event.message);
        syncControl();
        if (eventConversationId === activeConversationIdRef.current) pushSystem(event.message, "warn");
        if (ev.type === "interrupt_rejected") rejectStopWaiters(eventTurnId, new Error(event.message));
      }
      return;
    }
    if (ev.type === "desktop_bypass") {
      if (eventConversationId && eventConversationId === activeConversationIdRef.current && typeof event.message === "string") pushSystem(event.message, "warn");
      return;
    }
    if (ev.type === "desktop_stall") {
      // 화면 작업 멈춤 감시: 상태가 바뀔 때만 오며, 자동 중단은 하지 않는다.
      if (eventConversationId && eventConversationId === activeConversationIdRef.current && typeof event.message === "string" && event.message) {
        pushSystem(event.message, event.state === "waiting_user" ? "info" : "warn");
      }
      return;
    }
    if ((ev.type === "done" || ev.type === "error") && eventConversationId) {
      void finalizeLongTask(eventTurnId, ev.type === "done" ? "completed" : "failed").catch(err => logger.warn(`[turn journal] ${err}`));
      if (typeof event.agentId === "string" && event.agentId) sessionIdsRef.current.set(eventConversationId, event.agentId);
      for (const message of messageCacheRef.current.get(eventConversationId)?.values() ?? []) {
        if (message.role === "assistant" && message.streaming) queueMessageSave({ ...message, streaming: false }, eventConversationId);
      }
      if (ev.type === "error") saveControlNotice(eventConversationId, "작업 실패: " + event.message);
    }
    // A stopped run may finish naturally while cancellation is in transit.
    if ((ev.type === "done" || ev.type === "error") && eventConversationId &&
        conversationTurnGateRef.current.runs.get(eventConversationId)?.state === "stopping") {
      void finishStoppedTurn(eventConversationId, eventTurnId, event.agentId)
        .catch((err) => holdStoppedTurn(eventConversationId, eventTurnId, err));
      return;
    }
    // Remote prompts must be handled before the background-dialog guard.
    if (eventConversationId && ["ask_user_question", "elicitation_request"].includes(ev.type)) {
      const hub = telegramHubRef.current;
      const chatId = hub?.chatFor(eventConversationId, Date.now()) ?? telegramTurnsRef.current.get(eventTurnId)?.chatId;
      if (hub && chatId) {
        if (ev.type === "ask_user_question") {
          const text = formatRemoteQuestions((ev as any).questions);
          void hub.deliverResult({ convId: eventConversationId, chatId, forceSend: true, noChoices: true,
            text: text ?? "⚠ 작업의 질문 형식을 해석하지 못했습니다. 해당 대화의 확인이 필요합니다." });
          saveControlNotice(eventConversationId, "질문을 텔레그램으로 전달했습니다. 사용자 답변을 기다립니다.");
        } else {
          const e = ev as any;
          remoteApprovalRef.current.startConfirmation({ id: eventTurnId, token: e.id,
            convId: eventConversationId, detail: `${e.title}\n${e.message}` }, chatId, hub,
            () => conversationTurnGateRef.current.accepts(eventConversationId, eventTurnId) &&
              conversationTurnGateRef.current.runs.get(eventConversationId)?.state !== "stopping",
            async confirmed => {
              await invoke("elicitation_response", { id: e.id, confirmed });
              if (!confirmed) void hub.deliverResult({ convId: eventConversationId, chatId, forceSend: true,
                text: "⚠ 도구 확인 거절 또는 시간 초과 — 자동 실행하지 않고 보류했습니다." });
            }, () => {
              saveControlNotice(eventConversationId, "원격 도구 확인 전달 실패 — 실행 보류");
              void hub.deliverResult({ convId: eventConversationId, chatId, forceSend: true,
                text: "⚠ 원격 도구 확인 전달 실패 — 실행 보류" });
            });
        }
        return;
      }
    }
    if (eventConversationId && eventConversationId !== activeConversationIdRef.current &&
        ["model_context_window", "ask_user_question", "elicitation_request"].includes(ev.type)) {
      // Never show another conversation's interactive prompt over the visible chat.
      saveControlNotice(eventConversationId, "작업에서 확인을 요청했습니다. 해당 대화에서 추가 지시를 보내주세요.");
      return;
    }
    switch (ev.type) {
      case "ready": {
        setStatus("connected");
        logger.log(`[sidecar] ready v${ev.version}`);
        // MCP 상태 재확인 요청 (시작 시 mcp_status 이벤트 놓칠 수 있음)
        invoke("ping_sidecar").catch((e) =>
          logger.warn("[sidecar] ping failed:", e)
        );
        break;
      }

      case "mcp_status": {
        setMcpState({
          connected: ev.connected,
          server: ev.server,
          error: ev.error,
        });
        if (ev.error) {
          pushSystem(`MCP 설정 문제: ${ev.error}`, "warn");
        }
        break;
      }

      case "rate_limit": {
        // Phase 15.5 — provider 의 5h primary + 7d secondary 한도.
        // payload 구조가 provider 마다 달라 normalize 필요. raw 도 보관 (디버깅).
        const info = normalizeRateLimit(ev.provider, ev.payload, ev.receivedAt);
        if (info) {
          if (ev.provider === "anthropic") {
            setRateLimitAnthropic(info);
            try { localStorage.setItem("kda_rate_limit_anthropic", JSON.stringify(info)); } catch {}
          } else if (ev.provider === "codex") {
            setRateLimitCodex(info);
            try { localStorage.setItem("kda_rate_limit_codex", JSON.stringify(info)); } catch {}
          }
          logger.log(`[rate_limit] ${ev.provider} primary=${info.primary?.used_pct?.toFixed(1)}% secondary=${info.secondary?.used_pct?.toFixed(1)}%`);
        } else {
          logger.warn(`[rate_limit] ${ev.provider} normalize 실패 — raw:`, ev.payload);
        }
        break;
      }

      case "assistant_delta": {
        // Phase 127 (v0.6.82) — 텔레그램 turn 이면 누적 텍스트 캡처 (ev.text 는 누적 전체).
        {
          const tg = telegramTurnsRef.current.get(ev.id);
          if (tg) tg.text = ev.text;
          else {
            // v0.7.54 — 텔레그램에서 시작된 대화의 후속 턴(task-watch 완료 등)도 회신하려고 누적
            const fc = resolveEventConv(ev);
            if (fc && telegramHubRef.current?.chatFor(fc, Date.now())) {
              telegramFollowTextRef.current.set(ev.id, { convId: fc, text: ev.text });
            }
          }
        }
        {
          const tw = taskWatchTurnsRef.current.get(ev.id);
          if (tw) tw.lastText = ev.text;
        }
        autoContinueTextRef.current.set(ev.id, ev.text);
        // partial assistant 텍스트를 DB 에 incrementally 저장 — 강제 종료/재기동 시
        // 끊긴 시점까지의 응답이 휘발하지 않도록. queueMessageSave 가 300ms 디바운스라
        // 매 chunk 마다 DB write 부담은 없음 (같은 id 로 upsert).
        // Phase 111 (v0.6.60) — turn 의 원래 conv 로 routing. K 가 다른 conv 로 이동하면
        // setMessages skip (UI 갱신 X) + DB save 는 원래 conv 에 박음.
        // Phase 145 — 귀속 불명이면 활성 대화로 폴백하지 않고 drop (오염 방지).
        const convForTurn = resolveEventConv(ev);
        if (!convForTurn) { warnUnroutable(ev); break; }
        const isActiveConv = convForTurn === activeConversationIdRef.current;
        const savedMsg: ChatMessage = { id: ev.id, role: "assistant", content: ev.text, timestamp: Date.now(), streaming: true };
        if (isActiveConv) setMessages((prev) => {
          const index = prev.findIndex((m) => m.id === ev.id);
          return index < 0 ? [...prev, savedMsg] : prev.map((m) => m.id === ev.id ? { ...savedMsg, timestamp: m.timestamp } : m);
        });
        queueMessageSave(savedMsg, convForTurn);
        break;
      }

      // Phase 137 (v0.7.9) — 멀티 에이전트 오케스트레이션: 엔진별 카드 스트리밍.
      // sub-turn 의 누적 텍스트를 별도 assistant 버블 (`{turnId}-orch-{engine}`) 로 표시.
      // 종합 답변은 메인 turn id 의 일반 assistant_delta/done 으로 따로 흐름.
      case "orchestrate_delta": {
        const convForTurn = resolveEventConv(ev); // Phase 145 — 폴백 없음
        if (!convForTurn) { warnUnroutable(ev); break; }
        const isActiveConv = convForTurn === activeConversationIdRef.current;
        const cardId = `${ev.id}-orch-${ev.engine}`;
        const label =
          ev.engine === "claude" ? "Claude" :
          ev.engine === "codex" ? "GPT (Codex)" :
          ev.engine === "gemini-cli" ? "Gemini" : ev.engine;
        const content = `**🤝 [${label} 의견]**\n\n${ev.text}`;
        let savedOrch: ChatMessage | null = null;
        if (isActiveConv) {
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === cardId && m.role === "assistant");
            if (idx >= 0) {
              const next = [...prev];
              const msg = next[idx];
              if (msg.role === "assistant") {
                const updated = { ...msg, content, streaming: true };
                next[idx] = updated;
                savedOrch = updated;
              }
              return next;
            }
            const created: ChatMessage = {
              id: cardId,
              role: "assistant",
              content,
              timestamp: Date.now(),
              streaming: true,
            };
            savedOrch = created;
            return [...prev, created];
          });
        } else {
          savedOrch = { id: cardId, role: "assistant", content, timestamp: Date.now(), streaming: true };
        }
        if (savedOrch) queueMessageSave(savedOrch, convForTurn);
        break;
      }

      case "orchestrate_status": {
        const convForTurn = resolveEventConv(ev); // Phase 145 — 폴백 없음
        if (!convForTurn) { warnUnroutable(ev); break; }
        const isActiveConv = convForTurn === activeConversationIdRef.current;
        if (ev.phase === "fanout") {
          if (isActiveConv) {
            pushSystem(`🤝 멀티 엔진 오케스트레이션 시작 — ${(ev.engines ?? []).join(" / ")} 병렬 질의 중…`, "info");
          }
          break;
        }
        if (ev.phase === "synthesis") {
          if (isActiveConv) {
            pushSystem(`🤝 ${ev.engine} 가 엔진별 답변을 종합하는 중…`, "info");
          }
          break;
        }
        if (ev.phase === "done" || ev.phase === "error") {
          // 해당 엔진 카드 streaming 종료 (+실패 사유 표기)
          const cardId = `${ev.id}-orch-${ev.engine}`;
          if (isActiveConv) {
            setMessages((prev) => {
              const idx = prev.findIndex((m) => m.id === cardId && m.role === "assistant");
              if (idx < 0) {
                // 카드 없이 실패한 엔진 (한 글자도 못 받음) — 실패 카드 생성
                if (ev.phase === "error") {
                  const failed: ChatMessage = {
                    id: cardId,
                    role: "assistant",
                    content: `**🤝 [${ev.engine} 의견]**\n\n⚠ 실패: ${ev.error ?? "알 수 없는 오류"}`,
                    timestamp: Date.now(),
                    streaming: false,
                  };
                  queueMessageSave(failed, convForTurn);
                  return [...prev, failed];
                }
                return prev;
              }
              const next = [...prev];
              const msg = next[idx];
              if (msg.role === "assistant") {
                const updated = {
                  ...msg,
                  streaming: false,
                  content: ev.phase === "error"
                    ? `${msg.content}\n\n⚠ 중단됨: ${ev.error ?? "알 수 없는 오류"}`
                    : msg.content,
                };
                next[idx] = updated;
                queueMessageSave(updated, convForTurn);
              }
              return next;
            });
          }
        }
        break;
      }

      case "tool_use": {
        // 도구 호출 시점에도 즉시 DB 저장 — 도중에 끊겨도 "어떤 도구를 호출했는지" 가
        // history 에 남도록 (Resume 시 재호출 방지).
        // Phase 85 (v0.6.28) — sidecar 가 박은 risk 메타를 ToolMessage 에 저장 (UI 배지용).
        // Phase 111 (v0.6.60) — turn 의 원래 conv routing.
        // Phase 145 — 폴백 없음. 귀속 불명이면 저장하지 않는다.
        const convForTurn = resolveEventConv(ev);
        if (!convForTurn) { warnUnroutable(ev); break; }
        const isActiveConv = convForTurn === activeConversationIdRef.current;
        const toolMsg: ChatMessage = {
          id: `${ev.id}-tool-${ev.tool_id}`,
          role: "tool",
          toolId: ev.tool_id,
          toolName: ev.name,
          toolInput: ev.input,
          content: "",
          status: "pending",
          timestamp: Date.now(),
          ...(ev.risk ? { risk: ev.risk } : {}),
        };
        if (isActiveConv) {
          setMessages((prev) => [...prev, toolMsg]);
        }
        queueMessageSave(toolMsg, convForTurn);
        // 메트릭은 active conv 일 때만 갱신 (background turn 은 그 conv 의 메트릭만 영향 — 추후 phase 에서 분리)
        if (isActiveConv) {
          setMetrics((m) => {
            const updated = { ...m, toolCallCount: m.toolCallCount + 1 };
            // DB에도 이벤트의 원래 대화로 저장
            const convId = convForTurn;
            if (convId && dbReadyRef.current) {
              updateConversationMetrics(convId, {
                totalInputTokens: updated.totalInputTokens,
                totalOutputTokens: updated.totalOutputTokens,
                turnCount: updated.turnCount,
                toolCallCount: updated.toolCallCount,
              }).catch(() => {});
            }
            return updated;
          });
        }
        break;
      }

      case "tool_result": {
        // 도구 결과를 즉시 DB 저장 — 끊겨도 "이미 받은 결과" 가 history 에 실려
        // Resume 시 모델이 같은 도구 다시 호출 안 하고 이어서 답변 생성.
        // Phase 98 — sidecar 가 image content part 를 분리해 images 로 emit 하면
        // ToolMessage 에 그대로 박음. Message.tsx 가 썸네일 그리드로 렌더링.
        // Phase 111 (v0.6.60) — turn 의 원래 conv routing.
        // Phase 145 — 폴백 없음.
        const convForTurn = resolveEventConv(ev);
        if (!convForTurn) { warnUnroutable(ev); break; }
        const isActiveConv = convForTurn === activeConversationIdRef.current;
        const toolMessageId = ev.id + "-tool-" + ev.tool_id;
        const previous = convForTurn ? messageCacheRef.current.get(convForTurn)?.get(toolMessageId) : undefined;
        const resultToolName = previous?.role === "tool" && previous.toolName ? previous.toolName : ev.name ?? "";
        const updatedToolMsg: ChatMessage = {
          ...(previous?.role === "tool" ? previous : { id: toolMessageId, role: "tool", toolId: ev.tool_id, toolName: "", content: "", timestamp: Date.now() }),
          role: "tool", toolOutput: ev.output,
          images: ev.images?.length ? ev.images : undefined,
          toolName: resultToolName,
          status: toolResultOutcome(resultToolName, ev.output, ev.status).status,
        };
        queueMessageSave(updatedToolMsg, convForTurn);
        if (isActiveConv) setMessages((prev) => prev.some((m) => m.id === toolMessageId)
          ? prev.map((m) => m.id === toolMessageId ? updatedToolMsg : m) : [...prev, updatedToolMsg]);
        break;
      }

      case "done": {
        // Phase 127 (v0.6.82) — 텔레그램 turn 이면 누적 응답을 폰으로 회신 (early-return 전에 먼저).
        // 텔레그램 turn 은 전용 background conv 라 아래 non-active early-return 을 타므로 여기서 처리.
        {
          const tg = telegramTurnsRef.current.get(ev.id);
          if (tg) {
            telegramTurnsRef.current.delete(ev.id);
            telegramLogRef.current(`DONE turn=${ev.id} replyLen=${tg.text.length}`);
            const hub = telegramHubRef.current;
            if (hub) void hub.deliverResult({ convId: tg.convId, chatId: tg.chatId, text: tg.text, turnId: ev.id,
              decisionRequired: !!hub.activeAbsenceChatFor(tg.convId, Date.now()) && classifyTurnEnding(tg.text).kind === "allowed" });
            else void deliverTelegramReplyRef.current(tg.chatId, tg.text);
            drainTelegramQueueRef.current();
          } else {
            const fu = telegramFollowTextRef.current.get(ev.id);
            if (fu) {
              telegramFollowTextRef.current.delete(ev.id);
              const hub = telegramHubRef.current;
              const chat = hub?.chatFor(fu.convId, Date.now());
              if (hub && chat && fu.text.trim()) {
                telegramLogRef.current(`FOLLOWUP turn=${ev.id} conv=${fu.convId} len=${fu.text.length}`);
                void hub.deliverResult({ convId: fu.convId, chatId: chat, text: fu.text,
                  decisionRequired: !!hub.activeAbsenceChatFor(fu.convId, Date.now()) && classifyTurnEnding(fu.text).kind === "allowed" });
              }
            }
          }
        }
        // X-4 — 스케줄 turn 이면 busy gate 해제 + 완료 로그.
        {
          const sch = scheduleTurnsRef.current.get(ev.id);
          if (sch) {
            scheduleTurnsRef.current.delete(ev.id);
            const line = `[${new Date().toLocaleString("sv-SE")}] DONE schedule#${sch.scheduleId} "${sch.title}" turn=${ev.id}`;
            void invoke("append_schedule_log", { line }).catch(() => {});
          }
        }
        // Phase 145 — 귀속 불명이면 활성 대화로 폴백하지 않는다 (여기가 오염의 핵심 지점이었다:
        // 12분 넘게 도구 하나에 머문 턴의 최종 답변이 K 가 보고 있던 대화에 영구 저장됐다).
        // null 이면 아래 저장 경로는 전부 skip 되고, UI 잠금 해제만 안전하게 수행한다.
        const convForTurn = resolveEventConv(ev);
        if (!convForTurn) warnUnroutable(ev);
        // task-watch turn: persist the final assistant message first, then ACK.
        // If persistence or ACK fails, release the durable marker for retry.
        {
          const tw = taskWatchTurnsRef.current.get(ev.id);
          if (tw) {
            const line = `[${new Date().toLocaleString("sv-SE")}] DONE task-watch "${tw.watchId}" (${tw.title}) turn=${ev.id}`;
            void (async () => {
              try {
                if (!convForTurn || !tw.lastText?.trim()) {
                  throw new Error("done without a durable assistant response");
                }
                await invoke("task_watch_record_result", { file: tw.watchFile, turnId: ev.id, text: tw.lastText });
                await saveMessage(convForTurn, {
                  id: ev.id,
                  role: "assistant",
                  content: tw.lastText,
                  timestamp: Date.now(),
                  streaming: false,
                });
                await invoke("task_watch_ack", { file: tw.watchFile, turnId: ev.id });
                await invoke("task_watch_log", { line });
              } catch (err) {
                await invoke("task_watch_release", {
                  file: tw.watchFile,
                  turnId: ev.id,
                  error: String(err),
                }).catch(() => {});
                await invoke("task_watch_log", {
                  line: `${line} ACK-ERROR=${String(err)} inspect durable delivery state`,
                }).catch(() => {});
              } finally { taskWatchTurnsRef.current.delete(ev.id); }
            })();
          }
        }
        // Phase 111 (v0.6.60) — turn 의 원래 conv routing.
        // Background turn (다른 conv) 면 early return + agentId/DB 만 갱신.
        // Active conv 면 기존 로직 그대로 (isStreaming reset, setMessages, setMetrics, 세션 임계치 등).
        // v1 엔 background turn 의 메트릭 갱신은 skip — 다음 phase 에서 정밀화.
        // Phase 145 — convForTurn 이 null 일 때 activeConversationIdRef 도 null 이면
        // `null === null` 로 우연히 active 취급되는 것을 막는다.
        const isActiveConv = !!convForTurn && convForTurn === activeConversationIdRef.current;
        // turnToConvMap / streamingConvIds 정리 — 항상.
        turnToConvMap.current.delete(ev.id);
        let staleCompletion = false;
        if (convForTurn) {
          const hadOwner = conversationTurnGateRef.current.isActive(convForTurn);
          const released = releaseConversationTurn(convForTurn, ev.id);
          staleCompletion = hadOwner && !released;
        }
       if (staleCompletion) {
          turnProviderMap.current.delete(ev.id);
         logger.warn(`[SingleFlight] stale done 무시 conv=${convForTurn?.slice(0, 8)} turn=${ev.id}`);
         break;
        }
        // v0.7.57 — 자동 이어가기: 답변이 확인 사유 없는 질문으로 끝났으면 같은 대화에 "추천안으로 진행" 턴 주입.
        {
          const finalText = autoContinueTextRef.current.get(ev.id) ?? "";
          autoContinueTextRef.current.delete(ev.id);
          if (convForTurn && finalText) autoContinueRunRef.current(convForTurn, ev.id, finalText);
        }
        if (!isActiveConv) {
          // Background turn 완료 — DB 의 agentId 만 갱신 + 사이드바 메타 refresh.
          if (ev.agentId && convForTurn && dbReadyRef.current) {
            const aid = ev.agentId;
            // Phase 144 (v0.7.20) — W2: 그 turn 을 실행한 provider 의 컬럼에만 저장.
            const prov = turnProviderMap.current.get(ev.id) ?? "claude";
            updateConversationAgentIdFor(convForTurn, prov, aid)
              .then(() => {
                setConversations((prev) =>
                  prev.map((c) => (c.id === convForTurn ? { ...c, agentId: aid } : c)),
                );
              })
              .catch((err) =>
                console.error("[App] background done — agentId 저장 실패:", err),
              );
          }
          turnProviderMap.current.delete(ev.id);
          // Phase 145 — 귀속 불명 turn 이 하필 지금 보고 있는 창의 turn 이었다면 입력이
          // 영구히 잠긴다. 저장은 안 하되(오염 방지) UI 잠금만 푼다 — 안전한 방향의 실패.
          if (!convForTurn && ev.id && ev.id === currentTurnIdRef.current) {
            setIsStreaming(false);
            setCurrentTurnId(null);
          }
          // 사이드바 메타 (메시지 카운트, lastActive) refresh — turn 완료 반영.
          setTimeout(() => refreshConversations(), 100);
          break;
        }
        setIsStreaming(false);
        setCurrentTurnId(null);

        // agentId를 DB에 저장 (resume 지원)
        const convIdForDone = activeConversationIdRef.current;
        if (ev.agentId && convIdForDone && dbReadyRef.current) {
          const aid = ev.agentId;
          // Phase 144 (v0.7.20) — W2: provider 별 컬럼에 저장 (엔진 섞임 방지).
          const provForDone = turnProviderMap.current.get(ev.id) ?? "claude";
          updateConversationAgentIdFor(convIdForDone, provForDone, aid)
            .then(() => {
              setConversations((prev) =>
                prev.map((c) =>
                  c.id === convIdForDone ? { ...c, agentId: aid } : c
                )
              );
            })
            .catch((err) => console.error("[App] agentId 저장 실패:", err));
        }
        turnProviderMap.current.delete(ev.id);

        setMessages((prev) => {
          // 스트리밍 완료 표시 및 DB 저장
          const updated = prev.map((m) =>
            m.role === "assistant" && (m as any).streaming
              ? { ...m, streaming: false }
              : m
          );

          // Phase 146 — 이번 turn 의 메시지만 저장한다.
          //
          //   결함(2026-08-31 실측): 종전 필터는 `prev` 전체, 즉 **지금 보고 있는 대화의
          //   스크롤백 전부**를 대상으로 했고 queueMessageSave 를 convId 없이 불러
          //   activeConversationIdRef 로 폴백했다. saveMessage 는
          //   `INSERT OR REPLACE INTO messages (id, conversation_id, ...)` 라 매 turn 끝마다
          //   화면에 떠 있던 모든 옛 행의 conversation_id 가 현재 대화로 통째로 덮어쓰였다.
          //   → 다른 대화에 속한 행을 이 대화가 강탈. (오염 복구 214행 중 27행이 이 경로로
          //     되돌아간 것으로 확인됨.)
          //
          //   turn 소유 id 규칙: assistant=`{turnId}`, tool=`{turnId}-tool-{id}`,
          //   orch 카드=`{turnId}-orch-{engine}`, 오케스트레이션 sub-turn=`{turnId}#...`.
          //   여기서 빠지는 메시지가 있어도 손실은 없다 — 스트리밍 경로(1548/1592/1628/
          //   1644/1676/1738)가 이미 convForTurn 을 명시해 저장했고, 이 블록은 재저장 안전망이다.
          const ownsTurn = (id: string) =>
            id === ev.id || id.startsWith(`${ev.id}-`) || id.startsWith(`${ev.id}#`);
          const toSave = updated.filter(
            (m) => (m.role === "assistant" || m.role === "tool") && ownsTurn(m.id)
          );
          // 비동기로 저장 (상태 업데이트 콜백 내에서 직접 호출 불가하므로 setTimeout 사용)
          setTimeout(() => {
            // convForTurn 명시 — 폴백 금지(Phase 145 원칙). 이 분기는 isActiveConv 라
            // convForTurn 은 non-null 이지만, 값의 출처를 turn 으로 못박는 게 요점이다.
            toSave.forEach((m) => queueMessageSave(m, convForTurn));
            refreshConversations();
          }, 0);

          return updated;
        });

        // 토큰 사용량 업데이트 및 임계치 체크
        // computed_usage 우선 사용 (sidecar에서 modelUsage 기반으로 계산)
        const usage = ev.computed_usage ?? ev.usage ?? null;
        const newInputTokens = usage?.input_tokens ?? 0;
        const newOutputTokens = usage?.output_tokens ?? 0;
        // 컨텍스트 점유량 = 이번 턴 모델이 본 전체 토큰 (input + cache_creation + cache_read).
        // input_tokens 만 보면 cache hit 시 매우 작게 잡혀서 실제 윈도우 점유율과 동떨어짐.
        const cacheCreation = usage?.cache_creation_input_tokens ?? 0;
        const cacheRead = usage?.cache_read_input_tokens ?? 0;
        const turnContextTokens = newInputTokens + cacheCreation + cacheRead;

        // Phase 12 — Context Meter v2: turn 내 message_start 들의 최댓값.
        // sidecar 가 별도 필드로 전달. result.usage 의 누적 부풀음 회피한 정확한 윈도우 점유율.
        const maxTurn = ev.maxTurnUsage ?? null;
        const maxTurnCtxTokens = maxTurn?.total_context_tokens ?? 0;

        logger.log(
          `[Metrics] Turn IN: ${newInputTokens} (+cc:${cacheCreation} +cr:${cacheRead} = ctx:${turnContextTokens}), OUT: ${newOutputTokens}, displayCtx: ${maxTurnCtxTokens || "(none)"}`
        );

        setMetrics((m) => {
          const updatedMetrics = {
            ...m,
            turnCount: m.turnCount + 1,
            totalInputTokens: m.totalInputTokens + newInputTokens,
            totalOutputTokens: m.totalOutputTokens + newOutputTokens,
            // 마지막 턴 컨텍스트 점유량 (누적 아님, 그 턴 한 번)
            currentContextTokens: turnContextTokens > 0 ? turnContextTokens : m.currentContextTokens,
            // Phase 12 — turn 내 max(input + cc + cr). 이 값이 있으면 표시 % 의 우선 소스.
            // 0 인 turn (REST 경로 / sub-agent 없음 등) 에는 그대로 둬서 직전 값 유지.
            maxTurnContextTokens: maxTurnCtxTokens > 0 ? maxTurnCtxTokens : m.maxTurnContextTokens,
          };

          // DB에 메트릭 저장 (비동기)
          const convIdForMetrics = activeConversationIdRef.current;
          if (convIdForMetrics && dbReadyRef.current) {
            updateConversationMetrics(convIdForMetrics, {
              totalInputTokens: updatedMetrics.totalInputTokens,
              totalOutputTokens: updatedMetrics.totalOutputTokens,
              turnCount: updatedMetrics.turnCount,
              toolCallCount: updatedMetrics.toolCallCount,
            }).catch((err) => console.error("[App] 메트릭 저장 실패:", err));
          }

          // 2026-05-06: 대화 재진입 시 첫 query 전에 컨텍스트 % 를 정확히 표시하기 위해
          // 마지막 maxTurnUsage 를 conversation 별로 localStorage 에 영속.
          // (DB 스키마 변경 회피 — Phase 4 의 conversation 메트릭과 별도로 가벼운 cache)
          if (convIdForMetrics && maxTurnCtxTokens > 0 && maxTurn) {
            try {
              localStorage.setItem(
                `kda_max_ctx_${convIdForMetrics}`,
                JSON.stringify({
                  total: maxTurnCtxTokens,
                  input: maxTurn.input_tokens ?? 0,
                  cc: maxTurn.cache_creation_input_tokens ?? 0,
                  cr: maxTurn.cache_read_input_tokens ?? 0,
                  ts: Date.now(),
                }),
              );
            } catch {
              // localStorage 실패 — quota 등. 무시 (다음 turn 에 다시 시도)
            }
          }

          // 임계치 체크 — Phase 12 부터는 maxTurnContextTokens (sidecar message_start max)
          // 가 있으면 정확한 측정치라 그걸 우선 사용. 없으면 estimateConvTokens fallback.
          // 분모는 모델별 (Claude default = 1M, 그 외 = 200K) 동적 적용.
          // Phase 47 (v0.5.35): measured 가 max 의 1.3배 넘으면 비정상 (sub-agent 누적 등) → estimate 우선.
          const estimated = estimateConvTokens(messagesRef.current);
          const measured = maxTurnCtxTokens || updatedMetrics.maxTurnContextTokens || 0;
          const ctxDenominator = currentModelMaxTokens;
          const measuredOverflow = measured > ctxDenominator * 1.3;
          const effectiveTokens = measured > 0 && !measuredOverflow
            ? measured
            : Math.max(0, estimated - refreshBaselineRef.current);
          const usageSource = measured > 0 && !measuredOverflow
            ? "maxTurn"
            : measuredOverflow ? "estimate(measured-overflow)" : "estimate";
          const contextUsage = effectiveTokens / ctxDenominator;
          if (contextUsage >= CONTEXT_THRESHOLD && !isRefreshingSessionRef.current) {
            logger.log(`[Session] 컨텍스트 ${(contextUsage * 100).toFixed(1)}% (${effectiveTokens}/${ctxDenominator}, source=${usageSource}${measuredOverflow ? `, measured=${measured} OVERFLOW` : ""}) 도달 - 세션 자동 갱신 시작`);
            isRefreshingSessionRef.current = true;
            // 비동기로 세션 갱신 실행
            setTimeout(() => triggerSessionRefresh(), 100);
          }

          return updatedMetrics;
        });
        break;
      }

      case "error": {
        const remoteConv = resolveEventConv(ev);
        const remoteHub = telegramHubRef.current;
        const remoteChat = remoteHub?.chatFor(remoteConv ?? undefined, Date.now());
        if (remoteHub && remoteConv && remoteChat && !telegramTurnsRef.current.get(ev.id)) {
          if (ev.id) telegramFollowTextRef.current.delete(ev.id);
          void remoteHub.deliverResult({ convId: remoteConv, chatId: remoteChat, forceSend: true,
            text: `⚠ 처리 실패: ${(ev as any).message ?? "알 수 없는 오류"}` });
        }
        const failedWatch = ev.id ? taskWatchTurnsRef.current.get(ev.id) : undefined;
        // Phase 127 (v0.6.82) — 텔레그램 turn 이 실패하면 폰으로 에러 회신 + 엔트리 정리.
        {
          const tgId = ev.id;
          const tg = tgId ? telegramTurnsRef.current.get(tgId) : undefined;
          if (tg && tgId) {
            telegramTurnsRef.current.delete(tgId);
            const errCode = (ev as any).code;
            telegramLogRef.current(`ERROR turn=${tgId} code=${errCode ?? "-"} msg=${String((ev as any).message ?? "").slice(0, 200)}`);
            if (shouldRetryWithFreshSession(tg, errCode)) {
              // v0.7.53 — 2026-10-27 유실 대책: 세션 유실이면 원 메시지를 새 세션으로 1회 재실행.
              // 이 error 핸들러 아래에서 대화 잠금(finish)·세션 id 클리어가 끝난 뒤 돌도록 지연.
              void deliverTelegramReplyRef.current(tg.chatId, "↻ 이전 세션을 찾지 못해 새 세션으로 한 번 더 시도합니다.");
              const retryText = tg.userText;
              const retryChat = tg.chatId;
              window.setTimeout(() => {
                void telegramTurnSenderRef.current(retryText, retryChat, { retryOf: tgId, freshSession: true });
              }, 1500);
            } else {
              void deliverTelegramReplyRef.current(
                tg.chatId,
                `⚠ 처리 실패: ${(ev as any).message ?? "알 수 없는 오류"}`,
              );
              drainTelegramQueueRef.current();
            }
          }
        }
        // X-4 — 스케줄 turn 실패면 busy gate 해제 + 실패 로그 (쿨다운 유지 → 즉시 재폭주 방지).
        {
          const schId = ev.id;
          const sch = schId ? scheduleTurnsRef.current.get(schId) : undefined;
          if (sch && schId) {
            scheduleTurnsRef.current.delete(schId);
            const line = `[${new Date().toLocaleString("sv-SE")}] ERROR schedule#${sch.scheduleId} "${sch.title}" turn=${schId} msg=${(ev as any).message ?? "?"}`;
            void invoke("append_schedule_log", { line }).catch(() => {});
          }
        }
        // Keep ownership until the durable retry/hold decision is recorded.
        {
          const twId = ev.id;
          const tw = twId ? taskWatchTurnsRef.current.get(twId) : undefined;
          if (tw && twId) {
            const failedConv = resolveEventConv(ev);
            const line = `[${new Date().toLocaleString("sv-SE")}] ERROR task-watch "${tw.watchId}" turn=${twId}`;
            const release = () => invoke<WatchDelivery>("task_watch_release", { file: tw.watchFile, turnId: twId, error: String((ev as any).message ?? "unknown error") });
            void (failedConv ? settleWatchFailure(conversationTurnGateRef.current, failedConv, twId, release) : release())
              .then((decision) => invoke("task_watch_log", { line: `${line} delivery=${decision.state} reason=${decision.reason ?? ""}` }))
              .catch((err) => invoke("task_watch_log", { line: `${line} RELEASE-ERROR=${String(err)}` }).catch(() => {}))
              .finally(() => { taskWatchTurnsRef.current.delete(twId); syncControl(); });
          }
        }
        // Phase 111 (v0.6.60) — background turn 의 error 도 routing.
        // Phase 145 — turn id 가 있는 error 는 폴백 금지 (남의 대화에 남의 에러를 박지 않는다).
        // id 없는 전역 error(sidecar 자체 오류 등)는 turn 귀속 개념이 없으므로 지금 보는 창에 표시.
        const convForErr = ev.id ? resolveEventConv(ev) : activeConversationIdRef.current;
        if (ev.id && !convForErr) warnUnroutable(ev);
        const isActiveConvErr = ev.id
          ? !!convForErr && convForErr === activeConversationIdRef.current
          : true;
       if (ev.id) {
         turnToConvMap.current.delete(ev.id);
       }
        if (convForErr && ev.id && !failedWatch) {
          conversationTurnGateRef.current.finish(convForErr, ev.id, "failed", autoResumeQueuedTaskIdsRef.current.has(ev.id));
          syncControl();
        }
        // Phase 17 / Phase 144 (v0.7.20) — --resume target 이 없어진 경우 자동 회복:
        // 그 대화·그 provider 의 세션 id 만 클리어해 다음 메시지부터 신규 session 으로 시작.
        //
        // W2: 종전엔 (a) 단일 agent_id 컬럼을 비웠고 (b) active conv 일 때만 회복했다.
        // 대화별 provider 가 켜지면 background turn(텔레그램/예약/task-watch)이 Codex 로
        // 도는 게 일상이라, 그 경로에서 고아 세션이 영구히 남아 매 turn 죽는다.
        // → 회복을 active/background 분기보다 **먼저**, provider 별 컬럼에 수행한다.
        const errAny = ev as any;
        const errProvider = (ev.id && turnProviderMap.current.get(ev.id)) || "claude";
        const isResumeMissing = errAny.code === "resume_session_missing";
        if (isResumeMissing && convForErr && dbReadyRef.current) {
          updateConversationAgentIdFor(convForErr, errProvider, null)
            .then(() => {
              setConversations((prev) =>
                prev.map((c) =>
                  c.id === convForErr && errProvider === "claude"
                    ? { ...c, agentId: null }
                    : c
                )
              );
            })
            .catch((e) =>
              console.error("[App] resume_session_missing 회복 — agentId 클리어 실패:", e),
            );
        }
        if (ev.id) turnProviderMap.current.delete(ev.id);
        if (!isActiveConvErr) {
          // Background turn error — 사이드바 메타 refresh 만. UI 상단 알림 X (K 가 그 conv 보고 있지 않음).
          // 다음 phase 에서 conv 별 토스트 알림 박을 수 있음.
          console.warn(`[App] background turn error (conv=${convForErr}): ${ev.message}`);
          // Phase 145 — 귀속 불명 error 가 지금 보는 창의 turn 이었다면 입력 잠금만 해제.
          if (!convForErr && ev.id && ev.id === currentTurnIdRef.current) {
            setIsStreaming(false);
            setCurrentTurnId(null);
          }
          break;
        }
        setIsStreaming(false);
        setCurrentTurnId(null);
        setStatus("error");
        if (isResumeMissing) {
          pushSystem(`⚠️ ${ev.message}`, "warn");
        } else {
          pushSystem(`Error: ${ev.message}`, "error");
        }
        break;
      }

      // provider 가 "이 경로에서는 못 하는 것"을 알린다. 턴은 계속된다 — 실패로 표시하지 않는다.
      // 예: chatgpt-web 은 텍스트 전용이라 열린 도구 권한이 있어도 도구 호출이 0회임을 고지한다.
      case "provider_notice": {
        const e = ev as { id: string; provider: string; message: string };
        const txt = `ℹ️ ${e.provider} — ${e.message}`;
        if (eventConversationId) saveControlNotice(eventConversationId, txt);
        logger.warn(`[ProviderNotice] ${e.provider}: ${e.message}`);
        break;
      }

      case "log": {
        if (ev.level !== "info") {
          console[ev.level === "warn" ? "warn" : "error"](
            `[sidecar] ${ev.message}`
          );
        } else {
          logger.log(`[sidecar] ${ev.message}`);
        }
        break;
      }

      case "turn_heartbeat": {
        logger.log(
          `[sidecar] turn heartbeat provider=${ev.provider} activeWorkMs=${ev.activeWorkMs ?? 0}`,
        );
        break;
      }

      case "pong":
        break;

      case "elicitation_request": {
        // Sidecar에서 위험한 도구 실행 전 확인 요청
        setElicitationRequest({
          id: ev.id,
          type: "confirm",
          title: ev.title,
          message: ev.message,
          severity: ev.severity,
          confirmLabel: ev.confirm_label,
          cancelLabel: ev.cancel_label,
        });
        // 응답은 handleElicitationResponse에서 처리됨
        break;
      }

      case "model_context_window": {
        // Phase 52 (v0.5.40) — Codex 런타임의 model_context_window 실제 보고치.
        // hardcode lookup 보다 우선. K 의 다른 PC: gpt-5.5 → 실제 258400 vs hardcode 400000.
        const evAny = ev as any;
        if (typeof evAny.contextWindow === "number" && evAny.contextWindow > 1000) {
          setRuntimeModelMaxTokens({
            tokens: evAny.contextWindow,
            source: evAny.source || `runtime ${evAny.provider}`,
            provider: evAny.provider || "unknown",
          });
          logger.log(
            `[Context] 런타임 보고 model_context_window=${evAny.contextWindow} (${evAny.source}) — hardcode override`,
          );
        }
        break;
      }

      // Phase 79 (v0.6.22) — Task State Manager: sidecar 가 emit 한 long task lifecycle 을
      // long_tasks 테이블에 atomic 기록. KDA 재시작 / OS reboot 시 'running' 상태 row 만
      // 남아 RecoveryBanner 가 K 에게 알림 — 작업 중단이 끊김으로 이어지지 않게.
      case "long_task_started": {
        const e = ev as any;
        if (!e.taskId || !e.kind) break;
        // The dispatch journal owns root-turn recovery; provider subtasks keep their own rows.
        if (dispatchedTurnIdsRef.current.has(String(e.taskId))) break;
        insertLongTask({
          id: String(e.taskId),
          kind: String(e.kind),
          conversationId: turnToConvMap.current.get(String(e.taskId)) ?? null,
          title: e.title ? String(e.title) : null,
          manifest: e.manifest ?? null,
        }).catch((err) => logger.warn(`[long_task_started] insert 실패: ${err}`));
        break;
      }

      case "long_task_evidence": {
        const e = ev as any;
        if (!e.taskId) break;
        updateLongTaskEvidence(String(e.taskId), dispatchedTurnIdsRef.current.has(String(e.taskId)) ? null : e.manifest ?? null).catch((err) =>
          logger.warn(`[long_task_evidence] update 실패: ${err}`),
        );
        break;
      }

      case "long_task_done": {
        const e = ev as any;
        if (!e.taskId) break;
        if (dispatchedTurnIdsRef.current.has(String(e.taskId))) break;
        const status = (e.status === "failed" || e.status === "abandoned" ? e.status : "completed") as
          | "completed"
          | "failed"
          | "abandoned";
        finalizeLongTask(String(e.taskId), status, e.handoffMd ?? null).catch((err) =>
          logger.warn(`[long_task_done] finalize 실패: ${err}`),
        );
        break;
      }

      // Phase 87 (v0.6.30) — Git Memory Sync 알림. ok 는 silent (Settings UI 에서만 표시),
      // error / conflict 는 채팅 system 메시지로 박아 K 가 즉시 인식.
      // Settings.tsx 가 자체적으로 같은 event 를 listen 해서 sync 카드 갱신함 (별도 effect).
      case "git_sync_event": {
        const e = ev as {
          kind: "ok" | "error" | "conflict";
          message: string;
          reason: "startup" | "interval" | "manual";
          action?: string;
          conflicted_files?: string[];
        };
        if (e.kind === "ok") {
          // 성공은 너무 잦아서 채팅에 박지 않음 — Settings 카드에서만 보임
          logger.log(`[GitSync][${e.reason}] ${e.action ?? ""}: ${e.message}`);
        } else if (e.kind === "conflict") {
          const files = e.conflicted_files ?? [];
          pushSystem(
            `🔀 Memory Sync 충돌 — ${files.length}개 파일\n` +
              `${files.slice(0, 5).join(", ")}${files.length > 5 ? " ..." : ""}\n` +
              `환경설정 → 안전장치 → Memory Sync 에서 "충돌 해결" 클릭`,
            "warn",
          );
        } else {
          pushSystem(`⚠ Memory Sync 실패 (${e.reason}): ${e.message}`, "error");
        }
        break;
      }

      // git_sync_status 는 Settings.tsx 의 자체 effect 가 listen — App.tsx 는 skip
      case "git_sync_status":
        break;

      // Phase 85 (v0.6.28) — Tool Safety Layer 가시성. SafeMode 가 balanced/strict 일 때
      // high/critical 도구 호출 시 sidecar 가 자발적 emit. 채팅에 visible system 메시지로 박음.
      // K 가 sidecar.log 안 봐도 "어떤 위험 도구가 돌았다" 즉시 인식 가능.
      case "safety_alert": {
        const e = ev as {
          tool_name: string;
          source: string;
          level: "high" | "critical";
          category_id: string | null;
          summary: string;
          safe_mode: "balanced" | "strict";
        };
        const emoji = e.level === "critical" ? "🔴" : "🟠";
        const txt = `${emoji} ${e.level.toUpperCase()} 도구 호출 — ${e.tool_name}\n` +
          `· source=${e.source} · category=${e.category_id ?? "?"} · SafeMode=${e.safe_mode}\n` +
          `· ${e.summary}`;
        if (eventConversationId) saveControlNotice(eventConversationId, txt);
        logger.warn(`[ToolSafety] ${e.level.toUpperCase()} alert — ${e.tool_name} (${e.source})`);
        break;
      }

      // Execution and MCP confirmations share a nonblocking, per-request queue.
      case "codex_elicitation_request":
      case "codex_approval_request": {
        const convId = resolveEventConv(ev);
        if (!convId || convId !== ev.conversation_id) break;
        const hub = telegramHubRef.current;
        const tgTurn = telegramTurnsRef.current.get(ev.id);
        const remoteChat = tgTurn?.chatId ?? hub?.chatFor(convId, Date.now());
        if ((!readAutoApproval() || !automaticResponse({ ...ev, conversation_id: convId })) && remoteChat && hub) {
          const request = { ...ev, conversation_id: convId };
          const routed = remoteApprovalRef.current.start(request, remoteChat, hub,
            () => conversationTurnGateRef.current.accepts(convId, request.id) &&
              conversationTurnGateRef.current.runs.get(convId)?.state !== "stopping",
            async reply => {
              if (request.type === "codex_elicitation_request") {
                await invoke("codex_elicitation_response", { id: request.id, token: request.token,
                  threadId: request.threadId, turnId: request.turnId, action: reply.action, content: reply.content });
              } else {
                await invoke("codex_approval_response", { id: request.id, token: request.token,
                  threadId: request.threadId, turnId: request.turnId, itemId: request.itemId,
                  decision: reply.action === "accept" ? "accept" : "decline" });
              }
            }, () => {
              setCodexElicitations(prev => prev.some(r => r.token === request.token) ? prev : [...prev, request]);
              saveControlNotice(convId, "원격 응답 전달 실패. 해당 대화에서 확인해 주세요.");
              void hub.deliverResult({ convId, chatId: remoteChat, forceSend: true, text: "⚠ 원격 응답 전달 실패 — 작업을 보류하고 데스크톱 확인이 필요합니다." });
            });
          if (routed) break;
          void hub.deliverResult({ convId, chatId: remoteChat, forceSend: true,
            text: "⚠ 이 입력 요청은 원격 처리가 지원되지 않습니다. 자동 승인하지 않고 데스크톱 확인을 기다립니다." });
        }
        setCodexElicitations(prev => prev.some(r => r.token === ev.token) ? prev : [...prev, { ...ev, conversation_id: convId }]);
        if (!readAutoApproval() && convId !== activeConversationIdRef.current) saveControlNotice(convId, "추가 승인을 기다립니다. 해당 대화를 열어 검토해 주세요.");
        break;
      }
      case "codex_elicitation_resolved": {
        remoteApprovalRef.current.resolved(ev.id, ev.token);
        setCodexElicitations(prev => prev.filter(r => r.token !== ev.token || r.id !== ev.id));
        break;
      }

      // Phase 83 (v0.6.26) — Session Recovery Hook: sidecar 가 Codex reconnect timeout 감지
      // 시 emit. 즉시 long_tasks 재스캔 + 결과 있으면 상단 RecoveryBanner 갱신.
      // K 의 다른 PC root cause (Reconnecting 2/5 timeout) 가 작업 중단으로 이어지지 않게.
      case "session_recovery_triggered": {
        const e = ev as any;
        logger.warn(`[Recovery] sidecar 가 session_recovery_triggered emit — reason=${e.reason} taskId=${e.taskId ?? "(없음)"}`);
        // Recovery event can arrive while the task is still fresh; fetch every running task and prefer taskId.
        listRecoverableLongTasks(-1)
          .then(async (tasks) => {
            if (tasks.length > 0) {
              logger.log(`[Recovery] ${tasks.length}개 복구 후보 — 배너 표시`);
              setRecoverableTasks(tasks);
              const exactId = typeof e.taskId === "string" ? e.taskId : typeof eventTurnId === "string" ? eventTurnId : null;
              const target = exactId ? tasks.find(t => t.id === exactId) ?? await getLongTask(exactId) : null;
              if (target) {
                queueLongTaskAutoResume(target, String(e.reason ?? "session_recovery_triggered"));
              }
            }
            else if (typeof e.taskId === "string") {
              const exact = await getLongTask(e.taskId);
              if (exact) queueLongTaskAutoResume(exact, String(e.reason ?? "session_recovery_triggered"));
            }
          })
          .catch((err) => logger.warn(`[Recovery] listRecoverableLongTasks 실패: ${err}`));
        break;
      }

      case "ask_user_question": {
        // Phase 50 — 모델이 AskUserQuestion tool 호출. sidecar 가 questions[] 를 그대로 전달.
        // 첫 질문을 ElicitationDialog 로 띄우고, K 가 선택하면 다음 질문 또는 다음 turn 의
        // user message prefix 로 박음. 답 미선택 시 (cancel) 첫 옵션 자동 선택 + 다음 메시지에
        // prefix 박힘 — 작업이 멈추지 않게.
        //
        // Phase 95 (v0.6.37) — ToolMessage 즉시 박기 (race window 0).
        //   종전엔 별도 tool_use event 가 박는 ToolMessage 를 기다렸지만 7회 모두 fail
        //   (sidecar.log: "ToolMessage 못 찾음 — text-prefix 만 작동"). 이제 ask_user_question
        //   event 받자마자 placeholder ToolMessage 를 박아둠 → K 답 시점에 patchAskToolMessageOutput
        //   이 그 ToolMessage 의 toolOutput 자리를 채움 → 진짜 tool_result 가 history 에 합성됨
        //   → model 이 K 답을 명시적 tool 응답으로 인식 (text-prefix 무시 위험 0).
        const evAny = ev as any;
        if (!evAny.questions || evAny.questions.length === 0) break;

        // Phase 146 — 이 turn 의 대화 id. 폴백 없음(Phase 145 원칙).
        const convForAsk = resolveEventConv(ev);

        askUserQuestionStateRef.current = {
          turnId: evAny.id,
          conversationId: eventConversationId,
          toolUseId: evAny.tool_use_id,
          questions: evAny.questions,
          currentIndex: 0,
          collectedAnswers: [],
          convId: convForAsk,
        };

        // Phase 95 — placeholder ToolMessage 즉시 박음. id 는 sidecar 가 tool_msg_id 로 명시
        // 했으면 그대로, 없으면 fallback 으로 `${id}-tool-${tool_use_id}` 합성.
        try {
          const tmId =
            typeof evAny.tool_msg_id === "string" && evAny.tool_msg_id
              ? (evAny.tool_msg_id as string)
              : `${evAny.id}-tool-${evAny.tool_use_id}`;
          const askToolMsg: ChatMessage = {
            id: tmId,
            role: "tool",
            toolId: evAny.tool_use_id,
            toolName: "AskUserQuestion",
            toolInput: { questions: evAny.questions },
            content: "",
            status: "pending",
            timestamp: Date.now(),
          };
          setMessages((prev) => {
            // 중복 박힘 방지 — 같은 id 의 ToolMessage 가 이미 있으면 skip
            if (prev.some((m) => m.id === tmId)) return prev;
            return [...prev, askToolMsg];
          });
          queueMessageSave(askToolMsg, convForAsk);
          logger.log(
            `[ask_user_question] placeholder ToolMessage 박음 (id=${tmId}, tool_use_id=${evAny.tool_use_id})`,
          );
        } catch (err) {
          logger.warn(
            `[ask_user_question] placeholder ToolMessage 박기 실패 — fallback patch 만 작동: ${err}`,
          );
        }

        const firstQ = evAny.questions[0];
        setElicitationRequest({
          id: `ask-${evAny.id}-0`,
          type: "choice",
          title: firstQ.header || "선택",
          message: firstQ.question,
          severity: "info",
          confirmLabel: evAny.questions.length > 1 ? "다음 (1/" + evAny.questions.length + ")" : "선택",
          cancelLabel: "직접 답 입력",
          options: (firstQ.options || []).map((opt: any, idx: number) => ({
            id: String(idx),
            label: `${idx + 1}. ${opt.label}`,
            description: opt.description,
          })),
        });
        break;
      }

      default: {
        // "reloading" 같은 신호 이벤트
        const e: any = ev;
        if (e.type === "reloading") {
          setStatus("connecting");
          setMcpState({ connected: false, server: "k-personal" });
          pushSystem(e.message ?? "재기동 중...", "info");
        }
      }
    }
  };
  // 매 렌더 최신 핸들러를 ref에 반영 — 리스너는 이 ref를 통해 호출
  handleSidecarEventRef.current = handleSidecarEvent;

  function pushSystem(
    content: string,
    level: "info" | "warn" | "error" = "info"
  ) {
    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "system",
      content,
      level,
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev, msg]);
    // 시스템 메시지는 DB에 저장하지 않음 (세션별 임시 알림)
  }

  // ─── DB 저장 헬퍼 (디바운스) ────────────────────────────
  // Phase 111 (v0.6.60) — convIdOverride 추가. emit handler 가 turn 의 원래 conv 를 명시.
  // 미지정이면 activeConversationIdRef (옛 동작 — 사용자가 직접 send 한 경우).
  // pendingSaveRef 의 키를 "convId|msgId" 로 박아 다른 conv 의 save 가 섞이지 않음.
  const flushMessageSaves = useStableCallback(async (conversationId?: string) => {
    const writes: Promise<void>[] = [];
    for (const [key, value] of pendingSaveRef.current) {
      const entry = value as { convId: string; msg: ChatMessage };
      if (conversationId && entry.convId !== conversationId) continue;
      pendingSaveRef.current.delete(key);
      writes.push(messageWriterRef.current.write(entry.convId, entry.msg).catch((err) => {
        if (!pendingSaveRef.current.has(key)) pendingSaveRef.current.set(key, entry);
        throw err;
      }));
    }
    const results = await Promise.allSettled(writes);
    const failed = results.find((r) => r.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    if (conversationId) await messageWriterRef.current.drain(conversationId);
  });
  const queueMessageSave = useCallback((msg: ChatMessage, convId: string | null | undefined) => {
    if (!convId || !dbReadyRef.current) return;
    const cache = messageCacheRef.current.get(convId) ?? new Map<string, ChatMessage>();
    cache.set(msg.id, msg);
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
    messageCacheRef.current.set(convId, cache);
    pendingSaveRef.current.set(convId + "|" + msg.id, { convId, msg });
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void flushMessageSaves().catch((err) => logger.error("[DB] 대화 저장 실패 · 재시도할 내용을 보존했습니다", err));
    }, 300);
  }, [flushMessageSaves]);

  // 대화 목록 새로고침
  const refreshConversations = useCallback(async () => {
    try {
      const convs = await getAllConversations();
      setConversations(convs);
    } catch (err) {
      console.error("[App] 대화 목록 새로고침 실패:", err);
    }
  }, []);

  // ─── 액션 ───────────────────────────────────────────

  // Phase 30 (v0.5.18): 메시지 큐 — streaming 중 K 가 Enter 치면 한 슬롯 보관.
  // streaming false 로 전환되면 useEffect 가 자동 비움. 두 번째 Enter 치면 마지막 입력으로 덮어씀.
  // Phase 34 (v0.5.22): UI 노출 + ref 동기화 + 진단 로그.
  const queuedSend = activeConversationId ? conversationTurnGateRef.current.peek(activeConversationId) : undefined;
  const saveControlNotice = useStableCallback((conversationId: string, text: string) => {
    const message: ChatMessage = { id: crypto.randomUUID(), role: "system", content: text, level: "info", timestamp: Date.now() };
    if (activeConversationIdRef.current === conversationId) setMessages((prev) => [...prev, message]);
    queueMessageSave(message, conversationId);
  });
  const rejectStopWaiters = useStableCallback((turnId: string, error: Error) => {
    const waiters = stopWaitersRef.current.get(turnId) ?? [];
    stopWaitersRef.current.delete(turnId);
    for (const waiter of waiters) { window.clearTimeout(waiter.timer); waiter.reject(error); }
  });
  /** 정지된 턴의 마무리가 실패하면 이유를 남기고, 보관된 지시를 다시 반영할 수 있게 한다. */
  const holdStoppedTurn = useStableCallback((conversationId: string, turnId: string, err: unknown) => {
    const reason = err instanceof Error ? err.message : String(err);
    logger.error("[Stop] 정지 마무리 실패", err);
    conversationTurnGateRef.current.stopFailed(conversationId, turnId, reason);
    syncControl();
    rejectStopWaiters(turnId, new Error(`작업은 멈췄지만 대화 기록을 저장하지 못했습니다 (${reason}). 추가 지시는 보관했습니다. ‘지금 반영’을 누르면 다시 시도합니다.`));
  });
  const finishStoppedTurn = useStableCallback(async (conversationId: string, turnId: string, agentId?: string | null) => {
    if (!conversationTurnGateRef.current.accepts(conversationId, turnId)) return;
    endedTurnsRef.current.set(turnId, agentId ?? endedTurnsRef.current.get(turnId) ?? null);
    // 대화 기록 저장만 잠금 해제의 조건이다. 나머지 정리가 실패해도 대화를 잠근 채 두지 않는다.
    const bestEffort = async (label: string, work: () => Promise<unknown>) => {
      try { await work(); } catch (err) { logger.warn(`[Stop] ${label} 실패 turn=${turnId}: ${String(err)}`); }
    };
    const cached = messageCacheRef.current.get(conversationId);
    for (const message of cached?.values() ?? []) {
      if (message.role === "assistant" && message.streaming) queueMessageSave({ ...message, streaming: false }, conversationId);
    }
    await flushMessageSaves(conversationId);
    if (typeof agentId === "string" && agentId) {
      sessionIdsRef.current.set(conversationId, agentId);
      await bestEffort("세션 저장", () => updateConversationAgentIdFor(conversationId, turnProviderMap.current.get(turnId) ?? "claude", agentId));
    }
    const tw = taskWatchTurnsRef.current.get(turnId);
    if (tw) {
      taskWatchTurnsRef.current.delete(turnId);
      await bestEffort("작업 감시 해제", () => invoke("task_watch_release", { file: tw.watchFile, turnId, error: "사용자가 정지함 — 대화 자동 실행 보류" }));
    }
    await bestEffort("작업 기록 마감", () => finalizeLongTask(turnId, "abandoned", "사용자가 정지했습니다. 자동 재개하지 않습니다."));
    if (telegramTurnsRef.current.delete(turnId)) {
      telegramLogRef.current(`STOPPED turn=${turnId}`);
      drainTelegramQueueRef.current();
    }
    scheduleTurnsRef.current.delete(turnId);
    endedTurnsRef.current.delete(turnId);
    if (!conversationTurnGateRef.current.finish(conversationId, turnId, "stopped")) return;
    turnToConvMap.current.delete(turnId);
    turnProviderMap.current.delete(turnId);
    if (activeConversationIdRef.current === conversationId) {
      setMessages((prev) => prev.map((m) => m.role === "assistant" && m.streaming ? { ...m, streaming: false } : m));
      setPendingResume(null);
    }
    syncControl();
    const waiters = stopWaitersRef.current.get(turnId) ?? [];
    stopWaitersRef.current.delete(turnId);
    for (const waiter of waiters) { window.clearTimeout(waiter.timer); waiter.resolve(); }
  });
  const requestConversationStop = useStableCallback(async (conversationId: string, expectedTurnId?: string) => {
    const control = conversationTurnGateRef.current;
    if (expectedTurnId && (!control.isActive(conversationId) || control.runs.get(conversationId)?.turnId !== expectedTurnId)) {
      throw new Error("project turn changed; no stop performed");
    }
    if (expectedTurnId) {
      dotStoppedAtRef.current.set(conversationId, Date.now());
      stopGenerationRef.current.set(conversationId, (stopGenerationRef.current.get(conversationId) ?? 0) + 1);
      autoResumeTaskQueueRef.current = autoResumeTaskQueueRef.current.filter(entry => entry.task.conversation_id !== conversationId);
      setPendingLongTaskAutoResume(prev => prev?.task.conversation_id === conversationId ? null : prev);
    }
    control.pause(conversationId);
    const turnId = control.stopping(conversationId);
    syncControl();
    if (!turnId) return;
    if (endedTurnsRef.current.has(turnId)) {
      const waiting = new Promise<void>((resolve, reject) => {
        const waiter = { resolve, reject, timer: 0 };
        stopWaitersRef.current.set(turnId, [...(stopWaitersRef.current.get(turnId) ?? []), waiter]);
      });
      void finishStoppedTurn(conversationId, turnId, endedTurnsRef.current.get(turnId)).catch((err) => holdStoppedTurn(conversationId, turnId, err));
      return waiting;
    }
    await new Promise<void>((resolve, reject) => {
      const waiter = { resolve, reject, timer: 0 };
      waiter.timer = window.setTimeout(() => {
        const remaining = stopWaitersRef.current.get(turnId)?.filter((w) => w !== waiter) ?? [];
        if (remaining.length) stopWaitersRef.current.set(turnId, remaining); else stopWaitersRef.current.delete(turnId);
        control.stopFailed(conversationId, turnId, "30초 이내 종료 확인 없음");
        syncControl();
        reject(new Error("종료 확인이 지연됩니다. 작업 현황의 ‘실행 엔진 복구’를 사용할 수 있습니다. 작업 잠금과 예약은 유지됩니다."));
      }, 30_000);
      stopWaitersRef.current.set(turnId, [...(stopWaitersRef.current.get(turnId) ?? []), waiter]);
      // A locally preparing request has not reached the sidecar yet. Its final
      // owner check will acknowledge cancellation without ever spawning a process.
      if (dispatchedTurnIdsRef.current.has(turnId)) {
        void invoke("interrupt", { id: turnId }).catch((err) => {
          control.stopFailed(conversationId, turnId, String(err)); syncControl();
          rejectStopWaiters(turnId, new Error(String(err)));
        });
      }
    });
  });
  const handleCancelQueuedSend = useStableCallback(() => {
    const id = activeConversationIdRef.current;
    const next = id ? conversationTurnGateRef.current.peek(id) : undefined;
    if (id && next) { conversationTurnGateRef.current.remove(id, next.id); syncControl(); }
  });
  const applySteering = useStableCallback(async (pending: PendingSend) => {
    const id = pending.conversationId;
    const generation = stopGenerationRef.current.get(id) ?? 0;
    if (steeringBusyRef.current.has(id)) return;
    steeringBusyRef.current.add(id);
    saveControlNotice(id, "추가 지시 접수 · 기존 실행의 종료를 확인한 뒤 이어서 전달합니다.");
    try {
      await requestConversationStop(id);
      if ((stopGenerationRef.current.get(id) ?? 0) !== generation) return;
      // A subsequent manual Stop cancels the pending replacement.
      if (!conversationTurnGateRef.current.queues.get(id)?.some((q) => q.id === pending.id)) return;
      await handleSendMessage(pending.text, pending.files, { conversationId: id, fromQueue: pending.id, mode: "steer" });
    } catch (err) { saveControlNotice(id, String(err)); }
    finally { steeringBusyRef.current.delete(id); syncControl(); }
  });
  const handleFlushQueueNow = useStableCallback(() => {
    const id = activeConversationIdRef.current;
    const pending = id ? conversationTurnGateRef.current.peek(id) : undefined;
    if (pending) void applySteering(pending);
  });

  const sendOwnedMessage = useStableCallback(async (payload: Record<string, any>) => {
    if (recoveringExecutionRef.current) throw new Error("실행 엔진 복구 중입니다.");
    const id = payload.id as string;
    const conversationId = turnToConvMap.current.get(id);
    if (!conversationId || payload.conversationId !== conversationId) throw new Error("대화 소유권이 일치하지 않아 전송을 차단했습니다.");
    const conversation = conversations.find((c) => c.id === conversationId);
    const folder = conversation?.folderId ? await getFolderById(conversation.folderId) : null;
    const control = conversationTurnGateRef.current;
    if (!control.accepts(conversationId, id)) throw new Error("이미 종료된 실행의 전송을 차단했습니다.");
    if (control.runs.get(conversationId)?.state === "stopping") { await finishStoppedTurn(conversationId, id); return; }
    await flushMessageSaves(conversationId);
    if (control.runs.get(conversationId)?.state === "stopping") { await finishStoppedTurn(conversationId, id); return; }
    await insertLongTask({ id, kind: "conversation_turn", conversationId, title: conversation?.title,
      manifest: { recoveryVersion: 1, request: payload.message, provider: payload.provider, model: payload.model, attachments: payload.attachments } });
    if (!control.accepts(conversationId, id) || recoveringExecutionRef.current) throw new Error("복구 또는 종료된 실행의 전송을 차단했습니다.");
    if (control.runs.get(conversationId)?.state === "stopping") { await finishStoppedTurn(conversationId, id); return; }
    dispatchedTurnIdsRef.current.add(id);
    await invoke("send_message", {
      ...payload,
      folderSystemPrompt: [payload.folderSystemPrompt ?? folder?.systemPrompt,
        telegramHubRef.current?.instructionFor(conversationId, Date.now())].filter(Boolean).join("\n\n") || undefined,
      projectProfile: payload.projectProfile ?? folder?.projectProfile,
    });
  });

  const handleSendMessage = useStableCallback(async (text: string, files?: FileAttachment[], options?: { conversationId?: string; fromQueue?: string; mode?: SendMode;
      scoped?: { projectId: string | null; session: string; createdAt: number; expiresAt: number; stillAllowed?(): boolean; submitted(turnId: string): void } }) => {
    if (recoveringExecutionRef.current) throw new Error("실행 엔진 복구 중입니다. 잠시 후 다시 시도하세요.");
    const targetId = options?.conversationId ?? activeConversationIdRef.current;
    if (targetId && dotMovesInFlight.current.has(targetId)) throw Error("Conversation folder is changing");
    const scoped = options?.scoped;
    const verifyScoped = async (id: string) => {
      if (!scoped) return;
      const scope = await invoke<{ enabled: boolean; session: string; conversationId: string }>("dot_bridge_info");
      const c = await getConversationFolderState(id);
      if (!scope.enabled || scope.session !== scoped.session || scope.conversationId !== "*"
        || c?.folderId !== scoped.projectId || Date.now() >= scoped.expiresAt || scoped.stillAllowed?.() === false
        || scoped.createdAt <= Math.max(dotGlobalStopAtRef.current, dotStoppedAtRef.current.get(id) ?? 0)) {
        throw Error("project binding changed, expired, or was superseded by a stop");
      }
    };
    if (scoped && (!options?.conversationId || !targetId)) throw Error("exact conversation required");
    // v0.7.57 — K 의 실제 메시지가 오면 그 대화의 자동 이어가기 연속 카운터 reset.
    if (targetId && !isAutoContinueMessage(text)) autoContinueChainRef.current.reset(targetId);
    const sendGeneration = targetId ? stopGenerationRef.current.get(targetId) ?? 0 : 0;
    const allStopGeneration = allStopGenerationRef.current;
    const canRunScoped = () => !scoped || (Date.now() < scoped.expiresAt && allStopGenerationRef.current === allStopGeneration &&
      (stopGenerationRef.current.get(targetId!) ?? 0) === sendGeneration);
    if (scoped) await verifyScoped(targetId!);
    const mode = options?.mode ?? "queue";
    const sourceMessages = !options?.fromQueue && targetId === activeConversationIdRef.current ? [...messagesRef.current] : null;
    const settingsSnapshot = options?.fromQueue ? draftSendSettingsRef.current.get(options.fromQueue) ?? await buildSendSettings(targetId ?? undefined, text) : await buildSendSettings(targetId ?? undefined, text);
    if (!text && (!files || files.length === 0)) return;

    // 메모리 92%+ 차단 — streaming 여부와 무관하게 입구에서 차단.
    // (종전 !isStreamingRef.current 조건은 streaming 중 메시지를 큐에 넣었다가
    //  flush 시점에 드롭시켜 K 입력이 증발하는 구멍이었음)
    if (memoryPressure && memoryPressure.used_percent >= 92) {
      pushSystem(
        `시스템 메모리 사용률이 ${memoryPressure.used_percent.toFixed(1)}%라 새 turn을 시작하지 않았습니다. HyperX/브라우저 등 메모리 점유 앱을 먼저 종료하세요.`,
        "warn",
      );
      throw new Error("시스템 메모리 사용률 때문에 전송을 보류했습니다.");
    }

    // Phase 67.1 (v0.6.3) + Phase 68 (v0.6.4) — AskUserQuestion cancel path.
    //
    // Phase 68 의 진짜 fix: 직전 turn 의 AskUserQuestion ToolMessage 의 toolOutput 자리에
    // K 의 답을 박는다. 그러면 buildPromptWithHistory 가 다음 turn 의 prior_conversation 에
    // [Tool] AskUserQuestion(...) → "K 답: ..." 로 묶어 박음 → 모델이 자기 tool 호출이
    // K 답을 받았다는 걸 명확히 인식. text-prefix 보강 (v0.6.3) 은 이중 안전망으로 유지.
    // 단일 frontend fix 로 CLI / Codex / REST 모든 path 영향 — sidecar 의 summarizeToolItem
    // 이 세 path 공통 함수라.
    const askPending = askUserQuestionStateRef.current;
    if (scoped && askPending?.conversationId === targetId) throw Error("pending O2 question must be answered separately");
    if (askPending?.awaitingFreeForm && targetId === activeConversationIdRef.current && askPending.conversationId === targetId) {
      const currentQ = askPending.questions[askPending.currentIndex];
      // Phase 68: ToolMessage.toolOutput 박기 (history 합성의 진짜 path)
      patchAskToolMessageOutput(
        askPending.turnId,
        askPending.toolUseId,
        [
          `K 가 "직접 답 입력" 으로 자유 작성한 답변:`,
          currentQ ? `질문 (${currentQ.header}): ${currentQ.question}` : "",
          `답:`,
          text,
        ].filter(Boolean).join("\n"),
        askPending.convId ?? null,
      );

      // v0.6.3 prefix 보강 — 이중 안전망 유지
      text = [
        `[K-DESKTOP-AGENT 시스템 알림]`,
        `이 메시지는 직전 turn 에서 당신(AI)이 호출한 AskUserQuestion 도구에 대한 K 의 자유 작성 답변입니다.`,
        `tool_use_id: ${askPending.toolUseId}`,
        currentQ ? `질문: ${currentQ.header || currentQ.question}` : "",
        `별개의 새 요청이 아니라, 이 답을 기반으로 작업을 이어서 진행해 주세요.`,
        `(같은 답이 history 의 [Tool] AskUserQuestion 의 결과 자리에도 박혀 있습니다)`,
        ``,
        text,
      ].filter(Boolean).join("\n");
      askUserQuestionStateRef.current = null;
      logger.log(`[ask_user_question] free-form answer synthesized into tool_use_id=${askPending.toolUseId}`);
    }

    const control = conversationTurnGateRef.current;
    if (targetId && control.isActive(targetId)) {
      if (scoped) throw Error("conversation already has an active task");
      if (options?.fromQueue) return;
      const item: PendingSend = { id: crypto.randomUUID(), conversationId: targetId, text, files, queuedAt: Date.now(), mode };
      control.enqueue(item);
      draftSendSettingsRef.current.set(item.id, settingsSnapshot);
      syncControl();
      if (mode === "steer") void applySteering(item);
      return;
    }
    let convId = targetId;
    if (!convId && dbReady) {
      convId = crypto.randomUUID();
      // Pin before awaiting DB creation so a second send cannot create another chat.
      activeConversationIdRef.current = convId;
      setActiveConversationId(convId);
      try {
        const creation = createConversation(convId, generateTitleFromMessage(text));
        creatingConversationRef.current = creation;
        const newConv = await creation;
        creatingConversationRef.current = null;
        setConversations((prev) => [newConv, ...prev]);
      } catch (err) { creatingConversationRef.current = null; pushSystem("대화 생성 실패: " + String(err), "error"); throw err; }
    }
    if (!convId || !dbReady) { pushSystem("대화 저장소 준비 후 다시 전송해주세요.", "warn"); throw new Error("대화 저장소 준비 중"); }
    const visibleAtSend = convId === activeConversationIdRef.current;
    if (visibleAtSend) setPendingResume(null);
    if (creatingConversationRef.current) await creatingConversationRef.current;
    await flushMessageSaves(convId);
    // v0.7.50 — 대화 전체(SELECT *) 대신 최근 페이지. 화면 목록이 이력에 모자라면(이전 페이지 미로딩) DB 에서 보충.
    const pagingForSend = olderPagingRef.current;
    const loadedHasOlder = !!pagingForSend && pagingForSend.convId === convId && pagingForSend.hasOlder;
    const sendHistory = sourceMessages && loadedMessagesSufficeForHistory(sourceMessages, loadedHasOlder)
      ? sourceMessages
      : await getRecentMessagesForHistory(convId);

    const turnId = crypto.randomUUID();

    // Phase 107 (v0.6.56) / Phase 109 (v0.6.58) — 폴더 첨부 invalidation 판정.
    // 옛 로직: messages.length === 0 (새 대화 첫 message 만 박음) → 폴더 이동 후 첫 send 누락.
    // 새 로직: conv 의 lastAttachedFolderId (DB 박힘) !== 현재 folderId 면 attach 박음.
    //   - 새 대화 (last=null, current=X)            → 박음
    //   - 같은 conv 재 send (last=X, current=X)     → skip (모델 history)
    //   - 폴더 이동 후 첫 send (last=A, current=B)  → 박음 (K 명시 요청)
    //   - 폴더 빼기 (last=A, current=null)          → skip (current 없으니 무관)
    // 박힌 후 updateConversationLastAttachedFolder + setConversations 동기화.

    // 첨부 파일 정보를 포함한 메시지 내용 구성
    let displayContent = text;
    if (files && files.length > 0) {
      const fileNames = files.map((f) => f.name).join(", ");
      displayContent = text
        ? `${text}\n\n📎 첨부: ${fileNames}`
        : `📎 첨부: ${fileNames}`;
    }

    // 첨부 파일을 메시지 bubble 에 보존 — Message.tsx 가 미리보기 렌더링.
    // base64 는 화면 표시 (data URL) 용. preview (URL.createObjectURL) 는 Composer 가
    // unmount 되면서 revoke 될 수 있어 fallback 으로 base64 를 동시 보유.
    const messageAttachments = files?.map((f) => ({
      name: f.name,
      type: f.type,
      size: f.size,
      base64: f.base64,
      preview: f.preview,
    }));

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: displayContent,
      timestamp: Date.now(),
      attachments: messageAttachments,
    };

    if (allStopGenerationRef.current !== allStopGeneration || (stopGenerationRef.current.get(convId) ?? 0) !== sendGeneration) return;
    if (scoped) {
      await verifyScoped(convId);
      if (control.allPaused || (control.queues.get(convId)?.length ?? 0) > 0
        || !canRunScoped()) throw Error("conversation paused, busy, or request superseded");
    }
    if (dotMovesInFlight.current.has(convId)) throw Error("Conversation folder is changing");
    if (options?.fromQueue && !control.queues.get(convId)?.some(q => q.id === options.fromQueue)) {
      throw Error("Queue item changed before it could start");
    }
    if (!claimConversationTurn(convId, turnId)) {
      if (scoped) throw Error("conversation already has an active task");
      if (!options?.fromQueue) control.enqueue({ id: crypto.randomUUID(), conversationId: convId, text, files, queuedAt: Date.now(), mode });
      syncControl();
      return;
    }
    if (!control.allPaused) control.resume(convId);
    if (options?.fromQueue) control.remove(convId, options.fromQueue);
    if (convId === activeConversationIdRef.current) {
      setMessages((prev) => [...prev, userMsg]);
      setCurrentTurnId(turnId);
      currentTurnIdRef.current = turnId;
      currentTurnStartedAtRef.current = Date.now();
      setIsStreaming(true);
    }
    syncControl();

    // Phase 111 (v0.6.60) — turn → conv 매핑 박음. emit handler 들이 이 map 으로 routing.
    // K 가 다른 conv 로 이동해도 이 turn 의 chunks 는 원래 conv 에만 박힘.
    if (convId) {
      rememberTurnConv(turnId, convId);
    }

    // DB에 사용자 메시지 저장
    if (convId && dbReady) {
      queueMessageSave(userMsg, convId);

      // 첫 메시지면 제목 업데이트
      const conv = conversations.find((c) => c.id === convId);
      if (conv && conv.title === "New Conversation") {
        const msgForTitle = text || (files ? files[0]?.name : "");
        const newTitle = generateTitleFromMessage(msgForTitle);
        updateConversationTitle(convId, newTitle).then(() => {
          setConversations((prev) =>
            prev.map((c) => (c.id === convId ? { ...c, title: newTitle } : c))
          );
        });
      }
    }

    try {
      // 활성 provider / model / API 키.
      // Phase 144 (v0.7.20) — W1: 종전엔 아래쪽에서 localStorage 전역값을 직접 읽어
      // 대화별 provider 가 불가능했다. 이제 대화 고정값 우선 → 미지정이면 전역 폴백.
      // agent_id 조회보다 먼저 확정해야 한다 (W2: provider 별 세션 id 를 골라야 하므로).
      const convSettings = settingsSnapshot;
      if (convSettings.autoChoice) {
        pushSystem(`🤖 자동 선택: ${convSettings.autoChoice.model} (${convSettings.reasoningEffort}) — ${convSettings.autoChoice.reason}`, "info");
      }
      // W2: 이 turn 이 어느 엔진으로 나갔는지 기록 → done/error 가 그 provider 컬럼에만 저장.
      turnProviderMap.current.set(turnId, convSettings.provider);

      // 기존 대화면 agent_id를 가져와서 resume 지원.
      // Phase 144 (v0.7.20) — W2: provider 별 세션 id. Claude 세션 id 를 Codex 에 넘기면
      // `codex exec resume` 가 exit 1 로 죽는다(codex_resume_orphan_thread_crash).
      let agentId: string | undefined;
      if (convId && dbReady) {
        const existingAgentId = await getConversationAgentIdFor(convId, convSettings.provider);
        if (existingAgentId) {
          agentId = existingAgentId;
        }
      }

      // 이전 대화 컨텍스트 — user/assistant 메시지 최근 20개만 (tool 은 용량 문제로 제외)
      // 방금 추가한 userMsg 는 제외 (prompt 안 current_message 로 따로 감)
      // Phase 51 (v0.5.39): 세션 갱신 직후엔 기존 20 messages 를 박지 않고 짧은 handoff (summary)
      // 만 박는다. 종전엔 summary + 최근 20 메시지를 함께 박아서 갱신해도 context 가 거의 안 줄어
      // 두 turn 만에 또 90%+ 도달 → 갱신 loop. K 의 다른 PC 진단 ("새 thread + 짧은 handoff 만")
      // 을 정확히 반영. tool history 는 어차피 sidecar 측에서 별도 path 라 영향 없음.
      let history: Array<Record<string, unknown>>;
      if (sessionSummary && convId === activeConversationIdRef.current && !options?.fromQueue) {
        // 갱신 직후 — handoff 만. 기존 20 messages 전부 버림.
        history = [
          { role: "user" as const, content: sessionSummary },
          {
            role: "assistant" as const,
            content: "이전 대화 맥락을 확인했습니다. 이어서 도와드리겠습니다.",
          },
        ];
        setSessionSummary(null);
        logger.log(
          "[Session] 갱신 직후 — handoff(summary)만 박음, 기존 20 messages 버림"
        );
      } else {
        // Phase 113.3 (v0.6.67) — fastMode 토글에 따라 trim 강도 동적.
        //   default (balanced): cap 8000, slice 16 — 답변 질 거의 보존
        //   빠른 모드 (kda_fast_mode="true"): cap 4000, slice 12 — 응답속도 우선
        // trim 함수: cap 초과 시 head + tail 각 cap/2 + 중간 생략 마커.
        // 결정론적 (같은 message → 같은 결과) 이라 Claude prefix cache hit 유지.
        // Phase 113.4 (v0.6.68) — 통계 수집 + JSONL 로그 + 모델 한도 가시화.
        //   1. trimContent 가 lexical scope 의 trimStat 누적 (before/after 글자수, 영향 msg 수)
        //   2. history build 끝나면 localStorage "kda_last_trim_stat" 박고 CustomEvent dispatch
        //      → Settings 의 TrimStatCard 가 listen 해서 실시간 표시 (가시성)
        //   3. trim.log 에 JSONL append (Tauri fs, best-effort, 1MB rolling) — 사후 추적용
        //   4. modelMax / modelMaxSource 도 같이 박음 → adaptive threshold 가시화
        //      (Phase 52 에서 codex token_count event 로 동적 override 이미 박힘.
        //       이 release 부터 그 결과가 UI 에 노출됨)
        const halfCap = Math.floor(MESSAGE_CAP / 2);
        const trimStat = {
          ts: Date.now(),
          mode: fastMode ? "fast" : "balanced",
          cap: MESSAGE_CAP,
          slice: HISTORY_SLICE,
          threshold: CONTEXT_THRESHOLD,
          beforeTotalChars: 0,
          afterTotalChars: 0,
          trimmedMessages: 0,
          totalMessages: 0,
          modelMax: currentModelMaxTokens,
          modelMaxSource: currentModelMaxTokensInfo.source,
        };
        function trimContent(s: string): string {
          if (!s) return s;
          trimStat.beforeTotalChars += s.length;
          if (s.length <= MESSAGE_CAP) {
            trimStat.afterTotalChars += s.length;
            return s;
          }
          const head = s.slice(0, halfCap - 100);
          const tail = s.slice(-(halfCap - 100));
          const omitted = s.length - 2 * (halfCap - 100);
          const out = `${head}\n\n[... 중간 ${omitted.toLocaleString()}자 생략 (응답속도 위해 자동 압축) ...]\n\n${tail}`;
          trimStat.afterTotalChars += out.length;
          trimStat.trimmedMessages++;
          return out;
        }
        history = sendHistory
          .filter((m) => m.role === "user" || m.role === "assistant")
          .slice(-HISTORY_SLICE)
          .map((m) => ({ role: m.role, content: trimContent(m.content) }));
        trimStat.totalMessages = history.length;
        // 가시성: localStorage + CustomEvent → Settings 가 즉시 표시
        try {
          localStorage.setItem("kda_last_trim_stat", JSON.stringify(trimStat));
          window.dispatchEvent(new CustomEvent("kda-trim-stat-changed"));
        } catch {}
        // 사후 추적: trim.log JSONL append (best-effort, 실패해도 응답 흐름 무관)
        void appendTrimLog(trimStat);
      }

      if (mode === "steer") {
        history = sendHistory.filter((m) => m.role === "user" || m.role === "assistant" || m.role === "tool").slice(-30).map((m) => m.role === "tool"
          ? { role: "tool", toolName: m.toolName, toolInput: m.toolInput, toolOutput: m.toolOutput }
          : { role: m.role, content: m.content });
      }
      // 파일 첨부가 있으면 base64 데이터 포함
      const attachments = files?.map((f) => ({
        name: f.name,
        type: f.type,
        size: f.size,
        base64: f.base64,
      }));

      // Phase 107 (v0.6.56) / Phase 109 (v0.6.58) — 폴더 프로젝트 지침 + 첨부 자동 inject.
      // - systemPrompt: 매 turn 박음 (Claude CLI 가 --resume 시 system prompt 새로 박음)
      // - attachments: lastAttachedFolderId !== folderId 일 때만 박음 → 박은 직후 DB + state 갱신.
      //   결과: 새 대화 첫 send + 폴더 이동 후 첫 send 둘 다 cover. 같은 폴더 재 send 는 skip (토큰 절약).
      // Phase 145 (v0.7.22) — 결정 로직은 buildFolderContext 한 곳에만 있다.
      // 여기(사람 입력)만 지침을 받고 자동 주입 경로는 못 받던 배선 누락을 구조로 막는다.
      const folderCtx = await buildFolderContext(convId, scoped
        ? { allowAttachments: false, automated: true, expectedFolderId: scoped.projectId }
        : { allowAttachments: true });
      const folderSystemPrompt = folderCtx.folderSystemPrompt;
      const folderAttachmentPaths = folderCtx.folderAttachmentPaths;
      const projectProfile = folderCtx.projectProfile;

      // Phase 137 (v0.7.9) — 멀티 에이전트 오케스트레이션 opt-in.
      // Settings 의 "멀티 엔진" 토글 ON + 엔진 2개 이상 선택 시에만 orchestrateEngines 전달
      // → Rust 가 orchestrate_message 로 전환 → sidecar fan-out/fan-in.
      let orchestrateEngines: string[] | undefined;
      let engineApiKeys: Record<string, string> | undefined;
      try {
        if (localStorage.getItem("kda_orch_enabled") === "1") {
          const arr = JSON.parse(localStorage.getItem("kda_orch_engines") || "null");
          if (Array.isArray(arr)) {
            const valid = arr.filter(
              (e): e is string => e === "claude" || e === "codex" || e === "gemini-cli",
            );
            if (valid.length >= 2) {
              orchestrateEngines = valid;
              // gemini-cli sub-turn 용 API 키 (없으면 sidecar 가 구독 OAuth creds 폴백)
              const storedKeys = localStorage.getItem("kda_api_keys");
              if (storedKeys && valid.includes("gemini-cli")) {
                const keys = JSON.parse(storedKeys);
                const gk = keys["gemini-cli"] || keys["gemini"];
                if (typeof gk === "string" && gk.trim()) {
                  engineApiKeys = { "gemini-cli": gk };
                }
              }
            }
          }
        }
      } catch (e) {
        console.warn("[App] 오케스트레이션 설정 로드 실패:", e);
      }

      if (!control.accepts(convId, turnId) || control.runs.get(convId)?.state === "stopping") {
        await finishStoppedTurn(convId, turnId);
        return;
      }
      if (scoped) {
        await verifyScoped(convId);
        if (control.allPaused || !canRunScoped() || !control.accepts(convId, turnId) || control.runs.get(convId)?.state === "stopping") {
          throw Error("project request superseded");
        }
      }
      await sendOwnedMessage({
        message: (mode === "steer" ? buildSteeringMessage(text) : text) || `[파일 첨부: ${files?.map((f) => f.name).join(", ")}]`,
        id: turnId,
        agentId,
        conversationId: convId, // v0.7.18 — task-watch 원래 창 라우팅용
        history: history.length > 0 ? history : undefined,
        attachments,
        folderSystemPrompt,
        folderAttachmentPaths,
        projectProfile,
        orchestrateEngines,
        engineApiKeys,
        ...settingsSnapshot,
      });

      scoped?.submitted(turnId);
      if (mode === "steer") saveControlNotice(convId, "추가 지시 전달됨 · 기존 작업 맥락을 이어서 검토합니다.");

      // Phase 109 (v0.6.58) — 폴더 첨부 박은 직후 DB + in-memory state 갱신.
      // 이렇게 해야 같은 conv 의 다음 send 가 last === current 로 인식해서 skip.
      // 폴더 이동 시엔 conv.folderId 가 새 폴더로 update 된 상태이므로 다음 send 에서 다시 mismatch → 박음.
      // DB update 실패해도 sidecar 는 이미 받았으므로 모델은 정상 응답.
      // 다음 send 에 첨부가 다시 박히는 (중복) 정도가 부작용.
     if (convId) await commitFolderAttachment(convId, folderCtx);
    } catch (err) {
      if (convId) {
        turnToConvMap.current.delete(turnId);
        releaseConversationTurn(convId, turnId);
      }
      if (convId === activeConversationIdRef.current) { setIsStreaming(false); setCurrentTurnId(null); }
      control.pause(convId);
      if (options?.fromQueue) control.enqueue({ id: options.fromQueue, conversationId: convId, text, files, mode, queuedAt: Date.now() });
      syncControl();
      saveControlNotice(convId, "전송 실패: " + String(err));
      if (!options?.fromQueue) throw err;
    }
  });

  // ─── Phase 127 (v0.6.82) — 텔레그램 봇 브리지 ──────────────────────
  // 폰 텔레그램 → Rust reqwest 폴링 → 화이트리스트 검증 → 전용 background conv 로 turn 주입
  // → 기존 send_message 파이프라인 그대로 처리 → done/error 시 [PC이름] 붙여 폰으로 회신.
  // 동시 1턴만 처리(telegramTurnsRef.size 게이트) — resume agentId 충돌 회피.

  // send_message 공통 설정(provider/model/key/perm…) 구성.
  //
  // Phase 144 (v0.7.20) — W1: convId 를 받는다.
  //   convId 가 주어지면 conversations.provider/model (대화별 고정값) 을 먼저 보고,
  //   NULL 이면 전역 localStorage 로 폴백한다 → 기존 대화 동작 무변화.
  //   convId 를 안 주면 종전과 동일하게 전역값만 쓴다.
  //   결정 로직 자체는 providerResolve.ts (순수 함수) 한 곳에만 있다.
  // 주의: DB 조회가 들어가므로 async 다. 호출부는 반드시 await 할 것.
  const buildSendSettings = useStableCallback(async (convId?: string, prompt = "") => {
    let pin: { provider: string | null; model: string | null } = { provider: null, model: null };
    if (convId && dbReadyRef.current) {
      try {
        pin = await getConversationProvider(convId);
      } catch (e) {
        // DB 조회 실패 시엔 전역 폴백 — turn 을 죽이지 않는다.
        console.warn("[App] 대화별 provider 조회 실패, 전역값 사용:", e);
      }
    }
    const resolved = resolveProviderSettings(pin, localStorage);
    const provider = resolved.provider;
    // 자동 모드는 대화에 저장된 모델도 무시하고 요청마다 다시 선택한다.
    // v0.7.54 — 📱 텔레그램 대화는 고정 모델(gpt-6-luna)이 자동 모드보다 우선, 추론 강도 low.
    const isTelegramConv = !!convId && convId === localStorage.getItem("kda_telegram_conv_id") && !!pin.model;
    const autoChoice = provider === "codex" && !isTelegramConv
      && shouldAutoSelectCodexModel(localStorage.getItem("kda_codex_model_mode"), localStorage.getItem("kda_active_model"))
      ? chooseCodexAutoModel(prompt)
      : undefined;
    const model = autoChoice?.model ?? (resolved.model === "auto" ? undefined : resolved.model);
    const apiKey = resolved.apiKey;
    let permissions: Record<string, string> | undefined;
    try {
      const arr = JSON.parse(localStorage.getItem("kda_permissions") || "null");
      if (Array.isArray(arr)) {
        permissions = {};
        for (const p of arr) {
          if (p && typeof p.id === "string" && (p.level === "auto" || p.level === "ask" || p.level === "manual")) {
            permissions[p.id] = p.level;
          }
        }
      }
    } catch { /* ignore */ }
    let lockedTools: string[] | undefined;
    try {
      const arr = JSON.parse(localStorage.getItem("kda_locked_tools") || "null");
      if (Array.isArray(arr)) {
        lockedTools = arr.filter((t): t is string => typeof t === "string" && t.trim().length > 0);
        if (lockedTools.length === 0) lockedTools = undefined;
      }
    } catch { /* ignore */ }
    let safeMode: "off" | "balanced" | "strict" = "off";
    const sm = localStorage.getItem("kda_safe_mode");
    if (sm === "balanced" || sm === "strict") safeMode = sm;
    return {
      provider, model, apiKey, permissions, lockedTools, safeMode, autoChoice,
      // 실제로 쓰는 모델(자동 선택·대화 고정·전역)에 맞춰 지원 단계로 보정한다.
      reasoningEffort: clampEffortForModel(autoChoice?.reasoningEffort ?? (isTelegramConv ? "low" : loadReasoningEffort()), model),
      // Phase 144 — "conversation" 이면 대화 고정값이 이겼다는 뜻. 로그/디버깅용.
      providerSource: resolved.source,
    };
  });

  /**
   * Phase 145 (v0.7.22) — 폴더 프로젝트 지침을 **모든 send 경로**에 싣는 단일 배선.
   *
   * 종전엔 handleSendMessage 안에만 인라인으로 있어, 자동 주입 turn(task-watch / 텔레그램 /
   * 예약 / resume)은 폴더 지침을 전혀 못 받았다 — 에러 없이 조용히. 폴더 지침에 권한 경계가
   * 들어 있는 프로젝트에선 그 turn 이 무권한 상태로 실행된다(2026-08-18 cae-automation 사고).
   *
   * allowAttachments=false 인 경로(자동 주입)는 지침/프로필만 싣는다. 첨부는 파일 읽기라
   * 실패 가능성이 있고 sentinel 갱신까지 필요해서, 사람이 시작한 turn 에서만 박는다.
   */
  const buildFolderContext = useStableCallback(
    async (
      convId?: string | null,
      options?: { allowAttachments?: boolean; automated?: boolean; expectedFolderId?: string | null },
    ): Promise<ResolvedFolderContext> => {
      const id = (convId || "").trim();
      if (!id || !dbReadyRef.current) {
        if (options?.automated) throw new Error("project_context_unavailable");
        return { ...EMPTY_FOLDER_CONTEXT };
      }
      try {
        const convState = await getConversationFolderState(id);
        const folder = convState?.folderId ? await getFolderById(convState.folderId) : null;
        if (options?.automated) return resolveAutomationFolderContext(convState, folder, options);
        return resolveFolderContext(convState, folder, options);
      } catch (err) {
        if (options?.automated) throw err;
        // pitfall_js_arg_type_silent_throw — 지침 로드 실패로 turn 을 죽이지 않는다.
        console.warn("[App] 폴더 지침 로드 실패:", err);
        return { ...EMPTY_FOLDER_CONTEXT };
      }
    },
  );

  /** 폴더 첨부를 박은 직후 sentinel 갱신 (같은 폴더 재send 는 skip 되도록). */
  const commitFolderAttachment = useStableCallback(
    async (convId: string, ctx: ResolvedFolderContext) => {
      if (!convId || !ctx.didAttachFolderId) return;
      try {
        await updateConversationLastAttachedFolder(convId, ctx.didAttachFolderId);
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId ? { ...c, lastAttachedFolderId: ctx.didAttachFolderId } : c,
          ),
        );
      } catch (err) {
        console.warn("[App] lastAttachedFolderId 갱신 실패:", err);
      }
    },
  );

  // 텔레그램 응답 회신 — [PC이름] 라벨 + 4096자 분할. done/error 핸들러가 ref 로 호출.
  // v0.7.53 — 브리지 이벤트를 ~/.kda/telegram-bridge.log 에 남긴다 (종전엔 콘솔에만 남아 사후 확인 불가).
  // 토큰은 혹시 오류 문자열에 섞여도 기록 전에 가린다.
  const telegramLog = useStableCallback((line: string) => {
    const token = (localStorage.getItem("kda_telegram_token") || "").trim();
    const safe = token ? line.split(token).join("<TOKEN>") : line;
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    void invoke("telegram_log", { line: `[${ts}] ${safe.replace(/\r?\n/g, " / ")}` }).catch(() => {});
  });
  telegramLogRef.current = telegramLog;

  // 텔레그램 응답 회신 — [PC이름] 라벨 + 4000자 분할 + 청크별 1회 재시도. done/error 핸들러가 ref 로 호출.
  const deliverTelegramReply = useStableCallback(async (chatId: string, text: string) => {
    const token = (localStorage.getItem("kda_telegram_token") || "").trim();
    if (!token) {
      telegramLog(`REPLY skipped (no token) chat=${chatId}`);
      return;
    }
    const pcName = (localStorage.getItem("kda_telegram_pc_name") || "").trim();
    const parts = buildTelegramReplyChunks(text, pcName);
    for (let i = 0; i < parts.length; i++) {
      const r = await sendWithRetry(() => invoke("telegram_send_message", { token, chatId, text: parts[i] }), { attempts: 2, delayMs: 3000 });
      if (r.ok) {
        telegramLog(`REPLY ok chat=${chatId} part=${i + 1}/${parts.length} len=${parts[i].length} attempts=${r.attempts}`);
      } else {
        telegramLog(`REPLY FAILED chat=${chatId} part=${i + 1}/${parts.length} attempts=${r.attempts} err=${r.error}`);
        console.error("[Telegram] 회신 전송 실패:", r.error);
        return; // 뒤 청크만 도착하면 앞뒤가 끊겨 오해 소지 — 중단.
      }
    }
  });
  // handleSidecarEvent(상단)가 호출할 수 있도록 ref 동기화 (stable identity 라 1회로 충분하지만 매 렌더 안전).
  deliverTelegramReplyRef.current = deliverTelegramReply;

  // 텔레그램발 메시지를 전용 background conv 로 주입해 turn 실행.
  // v0.7.53 — 처리 중 도착 메시지는 버리지 않고 대기열에 넣는다(상한 초과 시에만 거절).
  // Explicit absence subscriptions also enable bounded continuation of existing work.
  // 판정·주입 내역은 콘솔 로그와 ~/.kda/auto-continue.log 에 남긴다 (사후 검증용).
  autoContinueRunRef.current = (convId: string, turnId: string, text: string) => {
    const verdict = classifyTurnEnding(text);
    if (verdict.kind === "none") return;
    const eligible = () => {
      const control = conversationTurnGateRef.current;
      const run = control.runs.get(convId);
      return !control.allPaused && !control.paused.has(convId) && !control.isActive(convId) &&
        run?.turnId === turnId && run.state === "completed";
    };
    void (async () => {
      const stamp = new Date().toLocaleString("sv-SE");
      const log = (line: string) => {
        logger.log("[AutoContinue] " + line);
        void invoke("append_auto_continue_log", { line: `[${stamp}] ${line}` }).catch(() => {});
      };
      let flags: Record<string, boolean> = {};
      try { flags = await invoke<Record<string, boolean>>("get_agent_flags"); } catch { flags = {}; }
      if (!eligible()) return;
      const hub = telegramHubRef.current;
      const absenceChat = hub?.activeAbsenceChatFor(convId, Date.now());
      // Absence mode has its own code policy: the global self-nudge switch is irrelevant
      // for the explicitly subscribed work set. Ordinary conversations keep the old toggle.
      if (!flags?.nudge && !absenceChat) return;
      if (verdict.kind === "allowed") {
        log(`WAIT conv=${convId.slice(0, 8)} turn=${turnId} reason="${verdict.category}" evidence="${verdict.evidence}" ask="${verdict.ask}"`);
        // The done handler already delivers this decision once, outside the digest.
        return;
      }
      if (!autoContinueChainRef.current.tryTake(convId)) {
        log(`LIMIT conv=${convId.slice(0, 8)} turn=${turnId} ask="${verdict.ask}" (연속 ${autoContinueChainRef.current.count(convId)}회 — K 대기)`);
        if (absenceChat && hub) void hub.deliverResult({ convId, chatId: absenceChat,
          decisionRequired: true, noChoices: true,
          text: "자동 이어가기를 연속 시도했지만 다시 확인 요청으로 끝났습니다. 반복 실행을 멈췄습니다. 대화의 작업 상태를 확인해 주세요." });
        return;
      }
      log(`CONTINUE conv=${convId.slice(0, 8)} turn=${turnId} n=${autoContinueChainRef.current.count(convId)} ask="${verdict.ask}"${verdict.standing ? ` standing="${verdict.standing}"` : ""}`);
      setTimeout(() => {
        if (!eligible() || (!flags?.nudge && !telegramHubRef.current?.activeAbsenceChatFor(convId, Date.now()))) return;
        void handleSendMessage(buildAutoContinuePrompt(verdict), undefined, { conversationId: convId })
          .catch((err) => log(`SEND-ERROR conv=${convId.slice(0, 8)} ${String(err)}`));
      }, 1500);
    })();
  };

  // v0.7.57 — 릴리즈 후 자동 설치. ~/.kda/auto-update-request.json 이 있고 진행 중 턴이 90초 이상 없으면
  // 인앱 업데이터(서명 검증)로 요청 버전만 설치·재기동. 재기동 후 버전 확인 → auto-update.done.json.
  const autoUpdateIdleSinceRef = useRef<number | null>(null);
  const autoUpdateInstallingRef = useRef(false);
  const autoUpdateTickRef = useRef<() => Promise<void>>(async () => {});
  autoUpdateTickRef.current = async () => {
    if (autoUpdateInstallingRef.current) return;
    let raw: string | null = null;
    try { raw = await invoke<string | null>("auto_update_request_read"); } catch { return; }
    if (raw == null) { autoUpdateIdleSinceRef.current = null; return; }
    const now = Date.now();
    const busy = isVoiceCallActive() || conversationTurnGateRef.current.activeConversationIds().size > 0 ||
      taskWatchTurnsRef.current.size > 0 || telegramTurnsRef.current.size > 0;
    if (busy) autoUpdateIdleSinceRef.current = null;
    else if (autoUpdateIdleSinceRef.current == null) autoUpdateIdleSinceRef.current = now;
    let current = "";
    try { current = await getAppVersion(); } catch { return; }
    const d = decideAutoUpdate({ raw, current, now, busy, idleSince: autoUpdateIdleSinceRef.current });
    const stamp = new Date(now).toLocaleString("sv-SE");
    const finish = (status: string, extra: Record<string, unknown> = {}) => {
      let requested: unknown = null;
      try { requested = JSON.parse(raw!.replace(/^\uFEFF/, "")).version ?? null; } catch { requested = null; }
      const result = { status, requested, current, at: new Date(now).toISOString(), ...extra };
      logger.log("[AutoUpdate] " + status, result);
      return invoke("auto_update_finish", {
        resultJson: JSON.stringify(result, null, 2),
        logLine: `[${stamp}] ${status.toUpperCase()} requested=${String(requested)} current=${current}` + (extra.detail ? ` detail=${String(extra.detail)}` : ""),
      }).catch((e) => logger.warn("[AutoUpdate] finish 기록 실패", e));
    };
    switch (d.action) {
      case "none":
      case "wait":
        return;
      case "invalid":
        await finish("invalid", { detail: d.why });
        return;
      case "installed": {
        // v0.7.84 — 실행 파일 버전만으로 "설치 완료" 라고 하지 않는다. 설치 완료 표시까지 확인.
        let integrity: unknown = null;
        try { integrity = await invoke("get_install_integrity"); } catch (e) { logger.warn("[AutoUpdate] integrity 확인 실패", e); }
        const next = decideIncompleteAction(integrity);
        if (next === "complete") { await finish("installed", { integrity }); return; }
        if (next === "give-up") {
          await finish("incomplete", { integrity, detail: "설치가 불완전하고 자동 재설치 한도를 넘음 — 화면의 [다시 설치] 필요" });
          return;
        }
        if (busy) return; // 진행 중 턴이 있으면 다음 tick 에 다시 판단
        autoUpdateInstallingRef.current = true;
        try {
          void invoke("auto_update_log", { line: `[${stamp}] INCOMPLETE-REPAIR current=${current}` }).catch(() => {});
          await invoke("repair_install", { version: current, reason: "auto-update-incomplete", auto: true });
        } catch (e) {
          await finish("incomplete", { integrity, detail: `자동 재설치 실패: ${e instanceof Error ? e.message : String(e)}` });
        } finally {
          autoUpdateInstallingRef.current = false;
        }
        return;
      }
      case "expired":
        await finish("expired", { detail: "요청 후 3시간 경과 — 설치하지 않음" });
        return;
      case "install": {
        autoUpdateInstallingRef.current = true;
        try {
          void invoke("auto_update_log", { line: `[${stamp}] INSTALL-START requested=${d.version} current=${current}` }).catch(() => {});
          const update = await checkForUpdate();
          if (!update || !updaterVersionMatches(update.version, d.version)) {
            await finish("mismatch", { detail: `업데이터가 찾은 버전=${update?.version ?? "없음"} — 설치하지 않음` });
            return;
          }
          if (isVoiceCallActive()) { autoUpdateIdleSinceRef.current = null; return; }
          await update.downloadAndInstall();
          void invoke("auto_update_log", { line: `[${new Date().toLocaleString("sv-SE")}] INSTALLED-RELAUNCH requested=${d.version}` }).catch(() => {});
          await relaunchApp();
        } catch (e) {
          // v0.7.84 — 업데이터 다운로드/설치 실패(예: GitHub 다운로드 서버 504) 시 대체 경로:
          // 직접 주소 → GitHub API 경로로 설치 파일을 받아 같은 공개키로 서명 검증 후 실행.
          const first = e instanceof Error ? e.message : String(e);
          void invoke("auto_update_log", { line: `[${new Date().toLocaleString("sv-SE")}] UPDATER-FAILED requested=${d.version} error=${first} → fallback` }).catch(() => {});
          try {
            await invoke("repair_install", { version: d.version, reason: "updater-failed", auto: true });
          } catch (e2) {
            await finish("error", { detail: `업데이터 실패: ${first} / 대체 경로 실패: ${e2 instanceof Error ? e2.message : String(e2)}` });
          }
        } finally {
          autoUpdateInstallingRef.current = false;
        }
        return;
      }
    }
  };
  useEffect(() => {
    const first = setTimeout(() => { void autoUpdateTickRef.current(); }, 15_000);
    const timer = setInterval(() => { void autoUpdateTickRef.current(); }, AUTO_UPDATE_POLL_MS);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, []);

  const enqueueTelegramMessage = useStableCallback((text: string, chatId: string, reason: string, convId?: string) => {
    const r = telegramTurnsRef.current.enqueue({ text, chatId, receivedAt: Date.now(), convId });
    telegramLog(`QUEUE ${r.accepted ? "add" : "FULL"} pos=${r.position} reason=${reason} len=${text.length}`);
    void deliverTelegramReply(
      chatId,
      r.accepted
        ? `⏳ 이전 작업을 처리 중이에요. 대기열 ${r.position}번째로 받아뒀고, 끝나면 이어서 처리합니다.`
        : "⚠ 대기열이 가득 찼어요. 이 메시지는 처리하지 못했으니 조금 뒤 다시 보내주세요.",
    );
  });

  // 텔레그램발 메시지를 전용 background conv 로 주입해 turn 실행.
  // opts.freshSession: 세션 유실 재시도 — resume 없이 새 세션, 원 메시지는 이미 저장돼 있으니 재저장 안 함.
  // opts.fromQueue: 대기열에서 꺼낸 메시지 — 다시 막히면 대기열 맨 앞으로 되돌린다.
  const sendTelegramTurn = useStableCallback(async (
    text: string,
    chatId: string,
    opts: { retryOf?: string; freshSession?: boolean; fromQueue?: boolean; convId?: string } = {},
  ) => {
    if (!dbReadyRef.current) {
      void deliverTelegramReply(chatId, "⚠ KDA 가 아직 준비 중이에요. 잠시 후 다시 보내주세요.");
      telegramLog(`REJECT not-ready len=${text.length}`);
      return;
    }
    // v0.7.54 — 동시성은 대화별 1턴. 분배 대상 대화(opts.convId)가 있으면 그 대화, 없으면 📱 텔레그램 대화.
    const targetConv = opts.convId || localStorage.getItem("kda_telegram_conv_id") || "";
    if (targetConv) autoContinueChainRef.current.reset(targetConv); // v0.7.57 — 폰에서 온 실제 메시지
    if (targetConv && telegramTurnsRef.current.hasConv(targetConv)) {
      if (opts.fromQueue || opts.freshSession) telegramTurnsRef.current.requeueFront({ text, chatId, receivedAt: Date.now(), convId: opts.convId });
      else enqueueTelegramMessage(text, chatId, "telegram-busy", opts.convId);
      return;
    }
    let convId = "";
    let turnId = "";
    try {
      // v0.7.54 — 분배 대상 대화가 지정됐고 실제로 있으면 그 대화로.
      const routed = opts.convId && conversations.some((c) => c.id === opts.convId) ? opts.convId : "";
      // 전용 텔레그램 conv 확보 (없으면 생성). id 는 localStorage 에 영속.
      convId = routed || localStorage.getItem("kda_telegram_conv_id") || "";
      const exists = convId && conversations.some((c) => c.id === convId);
      if (!routed && (!convId || !exists)) {
        // DB 에 실제 존재하는지 확인 (state 미반영 케이스). 없으면 새로 생성.
        let inDb = false;
        if (convId) {
          // v0.7.50 — 존재 확인만 (종전 getMessages 는 없는 대화도 [] 로 성공해 항상 true + 대화 전체를 읽었다)
          try { inDb = (await getConversationMetrics(convId)) !== null; } catch { inDb = false; }
        }
        if (!convId || !inDb) {
          convId = crypto.randomUUID();
          const newConv = await createConversation(convId, "📱 텔레그램");
          setConversations((prev) => [newConv, ...prev]);
          localStorage.setItem("kda_telegram_conv_id", convId);
        }
      }

      // v0.7.54 — 📱 텔레그램 대화를 빠른 경량 모델(Codex gpt-6-luna)로 고정 (미지정일 때 1회만, K 수동 지정은 존중).
      if (!routed && localStorage.getItem("kda_tg_pin_luna") !== "false") {
        try {
          const pin = await getConversationProvider(convId);
          if (!pin.provider) {
            await updateConversationProvider(convId, "codex", localStorage.getItem("kda_tg_luna_model") || "gpt-6-luna");
            telegramLog(`PIN conv=${convId} provider=codex model=gpt-6-luna`);
          }
        } catch (e) { telegramLog(`PIN failed ${String(e).slice(0, 120)}`); }
      }

      // 이전 대화 맥락 (prior 메시지만 — 방금 메시지는 send_message 의 message 로 따로 감).
      let history: Array<{ role: "user" | "assistant"; content: string }> = [];
      try {
        const prior = await getRecentMessagesForHistory(convId); // v0.7.50 — 전체 대신 최근 페이지
        history = prior
          .filter((m) => m.role === "user" || m.role === "assistant")
          .slice(-21)
          .map((m) => ({
            role: m.role as "user" | "assistant",
            content: m.content.length > 8000 ? m.content.slice(0, 8000) + "\n[...생략...]" : m.content,
          }));
        // 재시도면 원 메시지가 이미 저장돼 history 끝에 있다 — message 로 다시 보내므로 중복 제거.
        if (opts.freshSession) history = stripTrailingUserEcho(history, text);
        history = history.slice(-20);
      } catch { /* 맥락 없이 진행 */ }

      // Phase 144 (v0.7.20) — W1: 텔레그램 conv 에 고정된 provider 로 실행 (전역 토글 무관).
      const s = await buildSendSettings(convId, text);
      // Phase 145 (v0.7.22) — 폴더 지침(권한 경계 포함)을 이 경로에도 싣는다.
      const folderCtx = await buildFolderContext(convId);

      // resume 용 agentId — W2: 확정된 provider 의 세션 id 만 넘긴다.
      let agentId: string | undefined;
      if (!opts.freshSession) {
        try {
          const aid = await getConversationAgentIdFor(convId, s.provider);
          if (aid) agentId = aid;
        } catch { /* ignore */ }
      }

      // 유저 메시지 DB 저장 (history 빌드 후 — debounce 라 위 getMessages 엔 안 잡힘).
      const userMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: text,
        timestamp: Date.now(),
      };
      turnId = crypto.randomUUID();
      if (conversationTurnGateRef.current.allPaused || conversationTurnGateRef.current.paused.has(convId)) {
        // 일시정지는 K 의 명시적 정지 — 대기열에 쌓지 않고 안내만 (정지 해제 후 다시 보내도록).
        telegramLog(`REJECT paused conv=${convId} len=${text.length}`);
        void deliverTelegramReply(chatId, "⏸ 이 대화는 일시정지 상태예요. KDA 에서 정지를 풀고 다시 보내주세요.");
        return;
      }
      if (!claimConversationTurn(convId, turnId)) {
        // 같은 대화를 데스크톱에서 쓰는 중 — 대기열로 보내고 30초 주기 점검이 다시 시도한다.
        if (opts.fromQueue || opts.freshSession) telegramTurnsRef.current.requeueFront({ text, chatId, receivedAt: Date.now(), convId: opts.convId });
        else enqueueTelegramMessage(text, chatId, "conversation-busy", opts.convId);
        return;
      }
      if (!opts.freshSession) queueMessageSave(userMsg, convId);

      rememberTurnConv(turnId, convId);
      turnProviderMap.current.set(turnId, s.provider);
      const nowMs = Date.now();
      telegramTurnsRef.current.set(turnId, {
        chatId,
        text: "",
        userText: text,
        convId,
        startedAt: nowMs,
        lastActivityAt: nowMs,
        retried: !!opts.freshSession,
      });
      telegramLog(
        `TURN start turn=${turnId} conv=${convId} provider=${s.provider} resume=${agentId ? "yes" : "no"}` +
          `${opts.retryOf ? ` retryOf=${opts.retryOf}` : ""}${opts.fromQueue ? " fromQueue" : ""} len=${text.length}`,
      );

      await sendOwnedMessage({
        message: text,
        id: turnId,
        agentId,
        conversationId: convId, // v0.7.18 — task-watch 원래 창 라우팅용
        history: history.length > 0 ? history : undefined,
        apiKey: s.apiKey,
        provider: s.provider,
        model: s.model,
        reasoningEffort: s.reasoningEffort,
        permissions: s.permissions,
        lockedTools: s.lockedTools,
        safeMode: s.safeMode,
        folderSystemPrompt: folderCtx.folderSystemPrompt,
        projectProfile: folderCtx.projectProfile,
      });
    } catch (err) {
      if (turnId && convId) {
        turnToConvMap.current.delete(turnId);
        telegramTurnsRef.current.delete(turnId);
        releaseConversationTurn(convId, turnId);
      }
      console.error("[Telegram] turn 주입 실패:", err);
      telegramLog(`TURN start FAILED turn=${turnId || "-"} err=${String(err)}`);
      void deliverTelegramReply(chatId, `⚠ 처리 시작 실패: ${String(err)}`);
    }
  });
  telegramTurnSenderRef.current = sendTelegramTurn;

  // v0.7.53 — 대기열 1건 처리. 진행 중 turn 이 있으면 아무것도 안 한다(주기 점검이 다시 부른다).
  const drainTelegramQueue = useStableCallback(() => {
    window.setTimeout(() => {
      // v0.7.54 — 대화별 동시성: 비어 있는 대화의 메시지부터 꺼낸다(같은 대화 순서는 보존).
      const tgConv = localStorage.getItem("kda_telegram_conv_id") || "";
      // v0.7.70 — 데스크톱·후속 턴이 잡고 있는 대화도 바쁜 것으로 본다(11-01 실사용 #2·#4 정체).
      const next = telegramTurnsRef.current.dequeueStartable((conv) => conversationTurnGateRef.current.isActive(conv), tgConv);
      if (!next) return;
      telegramLog(`QUEUE drain left=${telegramTurnsRef.current.queueLength} waitedMs=${Date.now() - next.receivedAt} conv=${next.convId ?? "tg"}`);
      void sendTelegramTurn(next.text, next.chatId, { fromQueue: true, convId: next.convId });
    }, 1500);
  });
  drainTelegramQueueRef.current = drainTelegramQueue;

  // ─── v0.7.54 텔레그램 허브 ─────────────────────────────────────────────
  // 기능별 토글: localStorage "kda_tg_feat_<name>" === "false" 면 끔 (기본 켜짐 — 2026-10-29 K 승인 범위).
  // 전부 끄면 v0.7.53 과 같은 동작(원문 회신 · 📱 텔레그램 대화 고정).
  const readTelegramHubSettings = useStableCallback((): HubSettings => {
    const on = (k: string) => localStorage.getItem(`kda_tg_feat_${k}`) !== "false";
    const num = (k: string, d: number) => {
      const v = parseInt(localStorage.getItem(k) || "", 10);
      return Number.isFinite(v) && v >= 0 && v <= 23 ? v : d;
    };
    return {
      routing: on("routing"), digest: on("digest"), buttons: on("buttons"), progress: on("progress"),
      inbox: on("inbox"), approvals: on("approvals"),
      quiet: { enabled: on("quiet"), startHour: num("kda_tg_quiet_start", 23), endHour: num("kda_tg_quiet_end", 7) },
      pcName: (localStorage.getItem("kda_telegram_pc_name") || "").trim(),
    };
  });
  const readTelegramRouteTargets = useStableCallback((): RouteTarget[] => {
    const tgConv = localStorage.getItem("kda_telegram_conv_id") || "";
    const existing = new Set(conversations.map((c) => c.id));
    try {
      const custom = JSON.parse(localStorage.getItem("kda_tg_route_targets") || "null");
      if (Array.isArray(custom) && custom.length > 0) return sanitizeTargets(custom, existing, tgConv);
    } catch { /* 깨진 설정 → 기본값 */ }
    return seedRouteTargets(folders, conversations, tgConv);
  });
  const readTelegramActiveConversations = useStableCallback(() => {
    const control = conversationTurnGateRef.current;
    const ids = new Set([...control.tracked, ...control.activeConversationIds(), ...control.queues.keys()]);
    return [...ids].filter(id => conversations.some(c => c.id === id) && !control.allPaused &&
      !control.paused.has(id) && !["stopping", "stopped"].includes(control.runs.get(id)?.state ?? ""))
      .map(convId => ({ convId, label: conversations.find(c => c.id === convId)?.title ?? convId.slice(0, 8) }));
  });
  useEffect(() => {
    const tokenNow = () => (localStorage.getItem("kda_telegram_token") || "").trim();
    telegramHubRef.current = new TelegramHub({
      api: {
        call: (method, payload) => invoke("telegram_call", { token: tokenNow(), method, payload }),
        sendFile: (chatId, path, caption) => invoke("telegram_send_file", { token: tokenNow(), chatId, path, caption }),
        download: (fileId, fileName, day) => invoke<string>("telegram_download_file", { token: tokenNow(), fileId, fileName, day }),
        oneshot: (prompt) => invoke<string>("codex_oneshot", { prompt, model: localStorage.getItem("kda_tg_luna_model") || "gpt-6-luna", timeoutSecs: 20 }),
      },
      startTurn: (convId, text, chatId) => {
        const tgConv = localStorage.getItem("kda_telegram_conv_id") || "";
        return sendTelegramTurn(text, chatId, convId && convId !== tgConv ? { convId } : {});
      },
      targets: () => readTelegramRouteTargets(),
      defaultTarget: () => ({ convId: localStorage.getItem("kda_telegram_conv_id") || "", label: "텔레그램" }),
      settings: () => readTelegramHubSettings(),
      now: () => Date.now(),
      log: (line) => telegramLog(line),
      store: { get: (k) => localStorage.getItem(k), set: (k, v) => localStorage.setItem(k, v) },
      activeConversations: () => readTelegramActiveConversations(),
      allowedChat: chatId => (localStorage.getItem("kda_telegram_allowed_chats") || "").split(",").map(s => s.trim()).includes(chatId),
      phoneLink: () => issuePhoneLink(),
      statusLines: () => [
        `전체 실행 중 ${conversationTurnGateRef.current.activeConversationIds().size}개 · 전체 예약 ${[...conversationTurnGateRef.current.queues.values()].reduce((n, q) => n + q.length, 0)}개`,
        `텔레그램 진행 중 턴 ${telegramTurnsRef.current.size}개 · 대기열 ${telegramTurnsRef.current.queueLength}개`,
        `수신 원장 ${telegramUpdateLedgerRef.current?.blocked ? "복구 필요 · 자동 실행 보류" : `처리 ${telegramUpdateLedgerRef.current?.processingCount ?? 0}개 · 확인 필요 ${telegramUpdateLedgerRef.current?.uncertainCount ?? 0}개`}`,
        `분배 대상 ${readTelegramRouteTargets().map((t) => t.label).join(", ") || "(없음)"}`,
      ],
    });
    setActiveTelegramHub(telegramHubRef.current);
    telegramLog("HUB ready");
    // v0.7.92 — 입력창 "/" 명령 목록 등록. 토큰이 없으면 조용히 실패(동작 영향 없음).
    if ((localStorage.getItem("kda_telegram_token") || "").trim()) {
      const hub = telegramHubRef.current;
      void hub.registerCommands().then(() => hub.ensureMenuKeyboard(
        (localStorage.getItem("kda_telegram_allowed_chats") || "").split(",").map(s => s.trim()).filter(Boolean)));
    }
    return () => { telegramHubRef.current = null; setActiveTelegramHub(null); };
  }, []);

  // v0.7.54 — 1분 주기: 진행 메시지 갱신(5분 넘은 턴) + 조용한 시간 종료 후 보류 결과 일괄 전송.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const hub = telegramHubRef.current;
      if (!hub || localStorage.getItem("kda_telegram_enabled") !== "true") return;
      for (const [turnId, t] of telegramTurnsRef.current.entries()) {
        void hub.tickProgress(turnId, t.convId, t.chatId, t.startedAt);
      }
      const chat = (localStorage.getItem("kda_telegram_allowed_chats") || "").split(",").map((x) => x.trim()).filter(Boolean)[0];
      if (chat) void hub.tickDigest(chat);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // v0.7.53 — 멈춘 텔레그램 turn 자동 해제 + 대기열 재시도 (30초 주기).
  // 판정은 경과시간이 아니라 "무이벤트 지속시간" — sidecar 는 살아있는 turn 에 30초마다 heartbeat 를
  // 보내므로 정상 장기 작업은 해제되지 않는다. done/error 가 영영 안 오는 경우만 잡는다.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const stale = telegramTurnsRef.current.reapStale(Date.now());
      for (const t of stale) {
        const silentMin = Math.round((Date.now() - t.lastActivityAt) / 60000);
        telegramLog(`STALE released turn=${t.turnId} conv=${t.convId} silentMin=${silentMin}`);
        void invoke("interrupt", { id: t.turnId }).catch(() => {});
        turnToConvMap.current.delete(t.turnId);
        turnProviderMap.current.delete(t.turnId);
        releaseConversationTurn(t.convId, t.turnId);
        void telegramHubRef.current?.finishProgress(t.turnId, false);
        void deliverTelegramReply(
          t.chatId,
          `⚠ 이전 작업이 ${silentMin}분 동안 응답이 없어 정리했어요. 결과가 필요하면 다시 보내주세요.`,
        );
      }
      if (telegramTurnsRef.current.queueLength > 0) drainTelegramQueue();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // 텔레그램 폴링 루프 — enabled 일 때만. 설정 변경 시 'kda-telegram-changed' 로 재시작.
  const [telegramConfigVersion, setTelegramConfigVersion] = useState(0);
  useEffect(() => {
    const bump = () => setTelegramConfigVersion((v) => v + 1);
    window.addEventListener("kda-telegram-changed", bump);
    return () => window.removeEventListener("kda-telegram-changed", bump);
  }, []);
  useEffect(() => {
    const enabled = localStorage.getItem("kda_telegram_enabled") === "true";
    const token = (localStorage.getItem("kda_telegram_token") || "").trim();
    if (!enabled || !token) return;

    let cancelled = false;
    const allowed = new Set(
      (localStorage.getItem("kda_telegram_allowed_chats") || "")
        .split(",").map((s) => s.trim()).filter(Boolean),
    );
    // offset 영속 — 재시작 시 옛 메시지 재처리 방지.
    let offset = parseInt(localStorage.getItem("kda_telegram_offset") || "0", 10) || 0;

    logger.log("[Telegram] 폴링 시작");
    telegramLog(`POLL start offset=${offset} allowed=${allowed.size} staleMin=${TELEGRAM_TURN_STALE_MS / 60000}`);
    let lastPollError = "";
    (async () => {
      while (!cancelled) {
        try {
          const res: any = await invoke("telegram_get_updates", { token, offset });
          if (cancelled) break;
          const updates: any[] = Array.isArray(res?.result) ? res.result : [];
          if (lastPollError) {
            telegramLog("POLL recovered");
            lastPollError = "";
          }
          for (const u of updates) {
            const updateId = Number(u.update_id);
            if (!Number.isSafeInteger(updateId) || updateId < 0) {
              telegramLog(`SKIP update with invalid id=${String(u.update_id).slice(0, 40)}`);
              continue;
            }
            if (updateId < offset) continue;
            // v0.7.54 — 버튼(callback_query)·사진·파일도 받는다. 허용 chat 검증은 동일.
            const msg = u.message ?? u.callback_query?.message;
            const textMsg: string | undefined = u.callback_query ? `[button] ${u.callback_query.data ?? ""}` : (msg?.text ?? msg?.caption ?? (msg?.photo || msg?.document ? "[file]" : undefined));
            const fromChat = msg?.chat?.id != null ? String(msg.chat.id) : "";
            if (!textMsg || !fromChat) {
              offset = updateId + 1;
              localStorage.setItem("kda_telegram_offset", String(offset));
              continue;
            }
            // 화이트리스트 검증 — 미허용이면 무시 (보안). 화이트리스트 비어있으면 전부 차단.
            if (allowed.size === 0 || !allowed.has(fromChat)) {
              logger.log(`[Telegram] 미허용 chat_id 무시: ${fromChat}`);
              telegramLog(`IGNORE chat=${fromChat} (not allowed)`);
              offset = updateId + 1;
              localStorage.setItem("kda_telegram_offset", String(offset));
              continue;
            }
            telegramLog(`RECV update=${u.update_id} chat=${fromChat} len=${textMsg.length}${u.callback_query ? " button" : ""}${msg?.photo || msg?.document ? " file" : ""}`);
            const ledger = telegramUpdateLedgerRef.current!;
            const disposition = await processTelegramUpdate({
              ledger,
              updateId,
              chatId: fromChat,
              text: textMsg,
              now: Date.now(),
              persist: () => localStorage.setItem("kda_telegram_update_ledger_v1", JSON.stringify(ledger.toJSON())),
              dispatch: async () => {
                const hub = telegramHubRef.current;
                if (hub) await hub.handleUpdate(u);
                else throw new Error("telegram_hub_unavailable");
              },
              notifyUncertain: async () => {
                const hub = telegramHubRef.current;
                return hub ? hub.notifyUncertainUpdate(fromChat, updateId) : false;
              },
              onDispatchError: (e) => telegramLog(`HOLD uncertain update=${updateId} reason=${e instanceof Error ? e.name : typeof e}`),
              acknowledge: () => {
                offset = updateId + 1;
                localStorage.setItem("kda_telegram_offset", String(offset));
              },
            });
            if (disposition === "inflight") {
              telegramLog(`DEFER duplicate in-flight update=${updateId}`);
              break;
            }
            if (disposition === "completed") telegramLog(`SKIP duplicate completed update=${updateId}`);
            else if (disposition === "uncertain") telegramLog(`HOLD uncertain update=${updateId}`);
          }
        } catch (e) {
          if (cancelled) break;
          console.warn("[Telegram] 폴링 오류 — 5초 후 재시도:", e);
          // 같은 오류가 5초마다 반복되므로 내용이 바뀔 때만 기록 (로그 폭주 방지).
          const errText = String(e);
          if (errText !== lastPollError) {
            telegramLog(`POLL error: ${errText.slice(0, 300)}`);
            lastPollError = errText;
          }
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
      logger.log("[Telegram] 폴링 종료");
      telegramLog("POLL stop");
    })();

    return () => { cancelled = true; };
  }, [telegramConfigVersion]);

  // ─────────────────────────────────────────────────────────────
  // X-4 — KDA 자체 스케줄러 하트비트 (ScheduleWakeup 대체).
  // harness 의 ScheduleWakeup 은 KDA 가 못 깨움(앱닫힘/절전/재시작/드리프트) → personal.db 의
  // schedules 테이블을 60s 마다 직접 폴링해 도래분을 ⏰ 예약 conv 로 turn 주입한다.
  // 영속화=personal.db, catch-up=시작 직후 첫 틱이 과거분 포착, 로깅=schedule-heartbeat.log,
  // 못깨움 알림=텔레그램. db_schedule_done 은 깨어난 에이전트가 호출.
  // ─────────────────────────────────────────────────────────────
  const SCHED_OVERDUE_ALERT_MS = 10 * 60 * 1000; // 정시 대비 10분 넘게 지나 잡히면 "못 깨움" 알림
  const SCHED_FIRE_COOLDOWN_MS = 5 * 60 * 1000;  // 같은 schedule 재발화 최소 간격(done 누락 폭주 방지)

  const fmtSqlLocal = useCallback((d: Date) => {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }, []);

  const schedLog = useCallback((line: string) => {
    void invoke("append_schedule_log", { line: `[${new Date().toLocaleString("sv-SE")}] ${line}` }).catch(() => {});
  }, []);

  const sendScheduleTurn = useStableCallback(
    async (row: { id: number; title: string; action: string; next_run: string; recur: string }, overdueMin: number) => {
      if (!dbReadyRef.current) return;
      // busy gate — 동시 1 스케줄 turn (resume agentId 충돌·자원 폭주 회피).
      if (scheduleTurnsRef.current.size > 0) return;
      let convId = "";
      let turnId = "";
      try {
        // 전용 ⏰ 예약 conv 확보 (없으면 생성). id 는 localStorage 영속.
        convId = localStorage.getItem("kda_schedule_conv_id") || "";
        const exists = convId && conversations.some((c) => c.id === convId);
        if (!convId || !exists) {
          let inDb = false;
          // v0.7.50 — 존재 확인만 (종전 getMessages 는 없는 대화도 [] 로 성공해 항상 true + 대화 전체를 읽었다)
          if (convId) { try { inDb = (await getConversationMetrics(convId)) !== null; } catch { inDb = false; } }
          if (!convId || !inDb) {
            convId = crypto.randomUUID();
            const newConv = await createConversation(convId, "⏰ 예약");
            setConversations((prev) => [newConv, ...prev]);
            localStorage.setItem("kda_schedule_conv_id", convId);
          }
        }

        // 이전 맥락 (최근 20턴).
        let history: Array<{ role: "user" | "assistant"; content: string }> = [];
        try {
          const prior = await getRecentMessagesForHistory(convId); // v0.7.50 — 전체 대신 최근 페이지
          history = prior
            .filter((m) => m.role === "user" || m.role === "assistant")
            .slice(-20)
            .map((m) => ({
              role: m.role as "user" | "assistant",
              content: m.content.length > 8000 ? m.content.slice(0, 8000) + "\n[...생략...]" : m.content,
            }));
        } catch { /* 맥락 없이 진행 */ }

        // Phase 144 (v0.7.20) — W1: 예약이 지정한 대화의 provider 로 실행 (전역 토글 무관).
        const s = await buildSendSettings(convId, `${row.title}\n${row.action ?? ""}`);
        // Phase 145 (v0.7.22) — 폴더 지침(권한 경계 포함)을 이 경로에도 싣는다.
        const folderCtx = await buildFolderContext(convId);

        // W2: 확정된 provider 의 세션 id 만 넘긴다.
        let agentId: string | undefined;
        try { const aid = await getConversationAgentIdFor(convId, s.provider); if (aid) agentId = aid; } catch { /* ignore */ }

        const delayNote = overdueMin >= 1 ? ` (예정 ${row.next_run}, ${overdueMin}분 지연)` : ` (예정 ${row.next_run})`;
        const actionNote = row.action ? `\n할 일: ${row.action}` : "";
        const text =
          `⏰ 예약 #${row.id} "${row.title}" 도래${delayNote}.${actionNote}\n` +
          `이 예약 작업을 지금 수행하세요. 완료하면 반드시 db_schedule_done(id=${row.id}) 를 호출해 ` +
          `처리 완료로 표시하세요(미호출 시 다음 틱에 재발화됩니다).`;

        const userMsg: ChatMessage = {
          id: crypto.randomUUID(), role: "user", content: text, timestamp: Date.now(),
        };
        turnId = crypto.randomUUID();
        if (conversationTurnGateRef.current.allPaused || conversationTurnGateRef.current.paused.has(convId) || !claimConversationTurn(convId, turnId)) {
          schedLog(`DEFER schedule#${row.id} conv=${convId.slice(0, 8)} reason=conversation-busy`);
          return;
        }
        queueMessageSave(userMsg, convId);

        rememberTurnConv(turnId, convId);
      turnProviderMap.current.set(turnId, s.provider);
        scheduleTurnsRef.current.set(turnId, { scheduleId: row.id, title: row.title });
        scheduleFiredAtRef.current.set(row.id, Date.now());

          await sendOwnedMessage({
          message: text, id: turnId, agentId,
          conversationId: convId, // v0.7.18 — task-watch 원래 창 라우팅용
          history: history.length > 0 ? history : undefined,
          apiKey: s.apiKey, provider: s.provider, model: s.model,
          reasoningEffort: s.reasoningEffort, permissions: s.permissions,
          lockedTools: s.lockedTools, safeMode: s.safeMode,
          folderSystemPrompt: folderCtx.folderSystemPrompt,
          projectProfile: folderCtx.projectProfile,
        });
        schedLog(`FIRE schedule#${row.id} "${row.title}" overdue=${overdueMin}m turn=${turnId}`);

        // 못 깨움 알림 — 정시 대비 임계 초과로 뒤늦게 잡힌 경우(앱닫힘/절전).
        if (overdueMin * 60 * 1000 >= SCHED_OVERDUE_ALERT_MS) {
          const token = (localStorage.getItem("kda_telegram_token") || "").trim();
          const chats = (localStorage.getItem("kda_telegram_allowed_chats") || "")
            .split(",").map((x) => x.trim()).filter(Boolean);
          if (token && chats.length > 0) {
            const alert = `⏰ 예약 #${row.id} "${row.title}" 를 정시에 못 깨웠어요 (${overdueMin}분 지연). 지금 실행합니다.`;
            for (const chatId of chats) {
              void invoke("telegram_send_message", { token, chatId, text: alert }).catch(() => {});
            }
          }
          schedLog(`OVERDUE-ALERT schedule#${row.id} delay=${overdueMin}m`);
        }
      } catch (err) {
       if (turnId && convId) {
         turnToConvMap.current.delete(turnId);
          turnProviderMap.current.delete(turnId);
         scheduleTurnsRef.current.delete(turnId);
         releaseConversationTurn(convId, turnId);
        }
        schedLog(`FIRE-FAIL schedule#${row.id} err=${String(err)}`);
        console.error("[Schedule] turn 주입 실패:", err);
      }
    },
  );

  // 하트비트 루프 — personal.db 폴링.
  useEffect(() => {
    let cancelled = false;
    let db: any = null;
    schedLog("HEARTBEAT 시작");

    const tick = async () => {
      if (cancelled || !dbReadyRef.current) return;
      try {
        if (!db) {
          const dbPath = await invoke<string>("get_personal_db_path");
          const { default: Database } = await import("@tauri-apps/plugin-sql");
          db = await Database.load(`sqlite:${dbPath}`);
          schedLog(`DB open ${dbPath}`);
        }
        const nowStr = fmtSqlLocal(new Date());
        const rows: Array<{ id: number; title: string; action: string; next_run: string; recur: string }> =
          await db.select(
            "SELECT id, title, action, next_run, recur FROM schedules WHERE enabled=1 AND next_run<=? ORDER BY next_run",
            [nowStr],
          );
        if (!Array.isArray(rows) || rows.length === 0) return;
        // 동시 1턴 — 가장 오래 밀린 것 1건만 처리. 나머지는 다음 틱(또는 done 후).
        for (const row of rows) {
          // 쿨다운 — done 누락 시 매 틱 재발화 폭주 방지.
          const last = scheduleFiredAtRef.current.get(row.id) ?? 0;
          if (Date.now() - last < SCHED_FIRE_COOLDOWN_MS) continue;
          if (scheduleTurnsRef.current.size > 0) break; // busy
          const overdueMs = Date.now() - new Date(row.next_run).getTime();
          const overdueMin = Math.max(0, Math.round(overdueMs / 60000));
          await sendScheduleTurn(row, overdueMin);
          break; // 한 틱에 1건
        }
      } catch (e) {
        // SQLITE_BUSY 등 일시 오류 — 다음 틱 재시도. DB 핸들이 깨졌으면 재오픈.
        schedLog(`TICK-ERR ${String(e)}`);
        db = null;
      }
    };

    // catch-up — 시작 직후 첫 틱(약간 지연: dbReady·conv 로딩 대기).
    const startTimer = setTimeout(() => { void tick(); }, 8000);
    const interval = setInterval(() => { void tick(); }, 60_000);
    return () => {
      cancelled = true;
      clearTimeout(startTimer);
      clearInterval(interval);
      if (db) { try { db.close(); } catch { /* ignore */ } }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─────────────────────────────────────────────────────────────
  // v0.7.17 — task-watch 하트비트. 장기 분리작업(빌드·OCR 등) 완료 자동 이어가기.
  // ~/.kda/task-watch/*.json 마커를 Rust task_watch_scan 으로 20s 폴링 → 발화(fired/timeout)분을
  // 대상 conv 로 turn 주입 → done ACK 뒤 마커 삭제. 실패·재시작 시 durable marker 로 복구한다.
  // 무관하게 상주 프론트가 감시하므로 세션 경계에서 안 죽는다(background_killed_on_session_boundary).
  // 스케줄러 하트비트(X-4)와 동형 — time 기반 대신 조건 기반이라는 점만 다르다.
  // ─────────────────────────────────────────────────────────────
  const taskWatchTickBusyRef = useRef(false);
  const [taskWatchWaiting, setTaskWatchWaiting] = useState<WaitingWatch[]>([]);
  const [dismissedTaskWatchKeys, setDismissedTaskWatchKeys] = useState<Set<string>>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("kda_dismissed_task_watch_waiting_v1") || "[]");
      return new Set(Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string").slice(-100) : []);
    } catch { return new Set(); }
  });
  const visibleTaskWatchWaiting = visibleWaitingWatches(taskWatchWaiting, activeConversationId, dismissedTaskWatchKeys);
  const dismissTaskWatchWaiting = () => {
    const next = new Set([...dismissedTaskWatchKeys, ...visibleTaskWatchWaiting.map(waitingWatchKey)]);
    const bounded = [...next].slice(-100);
    try { localStorage.setItem("kda_dismissed_task_watch_waiting_v1", JSON.stringify(bounded)); } catch { /* in-memory dismissal still works */ }
    setDismissedTaskWatchKeys(new Set(bounded));
  };
  const [taskWatchResolveError, setTaskWatchResolveError] = useState<string | null>(null);
  const resolveTaskWatchWaiting = async (w: WaitingWatch) => {
    try {
      await invoke("task_watch_resolve", { file: w.file || w.id, reason: "user-confirmed" });
      setTaskWatchResolveError(null);
      setTaskWatchWaiting((prev) => prev.filter((x) => x.id !== w.id));
    } catch (e) {
      setTaskWatchResolveError(`${w.title}: ${String(e)}`);
    }
  };
  const taskWatchLog = useCallback((line: string) => {
    void invoke("task_watch_log", { line: `[${new Date().toLocaleString("sv-SE")}] ${line}` }).catch(() => {});
  }, []);

  const sendTaskWatchTurn = useStableCallback(
    async (w: ReadyWatch) => {
      if (!dbReadyRef.current) return false;
      if (taskWatchTurnsRef.current.size >= TASK_WATCH_MAX_CONCURRENT) return false;
      let turnId: string | undefined;
      let convId = "";
      let reserved = false;
      try {
        if (w.delivery?.state === "result_ready") {
          if ([...taskWatchTurnsRef.current.values()].some((tw) => tw.watchFile === (w.file || w.id))) return false;
          await persistWatchResult(w,
            (conversationId, id, content, timestamp) => saveMessage(conversationId, { id, role: "assistant", content, timestamp, streaming: false }),
            (file, turnId) => invoke("task_watch_ack", { file, turnId }));
          taskWatchLog(`RECOVERED task-watch "${w.id}" saved result; no model invocation`);
          return false;
        }
        // 대상 conv 확보: 마커의 conversationId 가 실제 존재하면 그 conv(맥락 보존),
        // 아니면 전용 ⏳ 작업감시 conv (localStorage 영속).
        convId = (w.conversationId || "").trim();
        let convValid = false;
        if (convId) {
          try { convValid = (await getConversationMetrics(convId)) !== null; } catch { convValid = false; }
        }
        if (!convValid && w.conversationId?.trim()) {
          taskWatchLog("DEFER task-watch " + w.id + " reason=missing-original-conversation");
          return false;
        }
        if (!convValid) {
          convId = localStorage.getItem("kda_taskwatch_conv_id") || "";
          const exists = convId && conversations.some((c) => c.id === convId);
          if (!convId || !exists) {
            let inDb = false;
            if (convId) { try { inDb = (await getConversationMetrics(convId)) !== null; } catch { inDb = false; } }
            if (!convId || !inDb) {
              convId = crypto.randomUUID();
              const newConv = await createConversation(convId, "⏳ 작업감시");
              setConversations((prev) => [newConv, ...prev]);
              localStorage.setItem("kda_taskwatch_conv_id", convId);
            }
          }
        }

        // 이전 맥락 (최근 20턴).
        let history: Array<{ role: "user" | "assistant"; content: string }> = [];
        try {
          const prior = await getRecentMessagesForHistory(convId); // v0.7.50 — 전체 대신 최근 페이지
          history = prior
            .filter((m) => m.role === "user" || m.role === "assistant")
            .slice(-20)
            .map((m) => ({
              role: m.role as "user" | "assistant",
              content: m.content.length > 8000 ? m.content.slice(0, 8000) + "\n[...생략...]" : m.content,
            }));
        } catch { /* 맥락 없이 진행 */ }

        // Phase 144 (v0.7.20) — W3: 마커가 지정한 대화(convId)의 provider 로 실행한다.
        // 종전엔 buildSendSettings() 가 전역 provider 를 읽어, 마커가 A 대화를 지정해도
        // "그 순간 전역에 켜져 있던" provider 로 turn 이 나갔다 (오배송).
        // 라우팅(conversationId)은 이미 대화별인데 provider 만 전역이던 불일치를 여기서 닫는다.
        const s = await buildSendSettings(convId, `${w.title}\n${w.prompt ?? ""}`);

        // Phase 145 (v0.7.22) — 이 경로가 폴더 지침을 통째로 빠뜨리던 결함의 수정 지점.
        // 마커가 지정한 대화가 프로젝트 폴더에 속하면 그 지침(권한 경계 포함)을 반드시 싣는다.
        // 종전엔 지침 없이 나가서, 주입된 turn 만 무권한으로 굴러갔다(에러/경고 없음).
        const folderCtx = await buildFolderContext(convId);

        // W2: 확정된 provider 의 세션 id 만 넘긴다 (Claude session id → Codex resume 크래시 차단).
        let agentId: string | undefined;
        try { const aid = await getConversationAgentIdFor(convId, s.provider); if (aid) agentId = aid; } catch { /* ignore */ }

        const statusNote =
          w.status === "timeout"
            ? `\n⚠ 감시 조건이 확인되지 않은 채 타임아웃으로 깨어났습니다 (${w.note}). 작업이 실제로 끝났는지 먼저 확인하세요.`
            : `\n(감시 발화: ${w.note})`;
        // v0.7.69 — 커맨드센터 전달: cc-dispatch-* 마커는 "완료 신호"가 아니라 텔레그램 방이 넘긴 지시다.
        // 허브에 등록해 결과가 텔레그램으로 돌아오게 하고(#번호), 대상 방에는 지시로 보낸다.
        const isDispatch = isCommandCenterDispatch(w.id);
        let dispatchNo: number | null = null;
        if (isDispatch) {
          try { dispatchNo = (await telegramHubRef.current?.noteDispatch(convId, w.prompt ?? "", w.file || w.id)) ?? null; }
          catch (e) { taskWatchLog(`DISPATCH hub-note failed ${String(e).slice(0, 120)}`); }
        }
        const text = isDispatch
          ? `📨 텔레그램 방(커맨드센터)에서 이 대화로 넘긴 지시입니다${dispatchNo != null ? ` (#${dispatchNo})` : ""}. 이 대화의 프로젝트 원장·규칙대로 진행하고 결과를 보고하세요.\n\n${w.prompt ?? ""}`
          :
          `⏳ 감시하던 장기 작업 "${w.title}" 이(가) 완료 신호를 보냈습니다.${statusNote}\n\n` +
          (w.prompt ? `${w.prompt}\n\n` : "") + watchRecoveryPrompt(w) +
          `이어서 진행하세요. 추가로 또 다른 장기 작업을 기다려야 하면 ~/.kda/task-watch/ 에 새 마커를 등록하세요.`;

        const userMsg: ChatMessage = {
          id: crypto.randomUUID(), role: "user", content: text, timestamp: Date.now(),
        };

        turnId = crypto.randomUUID();
        const blocked = watchBlockReason(w, conversationTurnGateRef.current, convId);
        if (blocked || !claimConversationTurn(convId, turnId)) {
          taskWatchLog(`DEFER task-watch "${w.id}" conv=${convId.slice(0, 8)} reason=${blocked ?? "conversation-running"}`);
          return false;
        }
        reserved = true;
        const watchFile = w.file || w.id;
        await invoke("task_watch_claim", {
          file: watchFile,
          turnId,
          conversationId: convId,
        });
        rememberTurnConv(turnId, convId);
        turnProviderMap.current.set(turnId, s.provider); // W2
        taskWatchTurnsRef.current.set(turnId, {
          watchId: w.id,
          watchFile,
          title: w.title,
          startedAt: Date.now(),
          lastActivityAt: Date.now(),
       });
       await saveMessage(convId, userMsg);

       await sendOwnedMessage({
          message: text, id: turnId, agentId,
          conversationId: convId, // v0.7.18 — 이어가는 turn 도 같은 창 유지
          history: history.length > 0 ? history : undefined,
          apiKey: s.apiKey, provider: s.provider, model: s.model,
          reasoningEffort: s.reasoningEffort, permissions: s.permissions,
          lockedTools: s.lockedTools, safeMode: s.safeMode,
          folderSystemPrompt: folderCtx.folderSystemPrompt,
          projectProfile: folderCtx.projectProfile,
        });
        taskWatchLog(`FIRE task-watch "${w.id}" (${w.title}) status=${w.status} conv=${convId.slice(0, 8)} turn=${turnId} provider=${s.provider}(${s.providerSource}) folderInstructions=${folderCtx.folderSystemPrompt ? "yes" : "no"}`);
        return true;
      } catch (err) {
        // turn 이 시작 안 됐으면 done/error 이벤트가 안 오므로 busy gate 를 여기서 직접 원복.
        if (turnId) {
          const tw = taskWatchTurnsRef.current.get(turnId);
          if (tw) {
            await settleWatchFailure(conversationTurnGateRef.current, convId, turnId,
              () => invoke<WatchDelivery>("task_watch_release", { file: tw.watchFile, turnId, error: String(err) })).catch(() => {});
            syncControl();
          }
         taskWatchTurnsRef.current.delete(turnId);
         turnToConvMap.current.delete(turnId);
          turnProviderMap.current.delete(turnId);
         if (convId) releaseConversationTurn(convId, turnId);
        }
        taskWatchLog(`FIRE-FAIL task-watch "${w.id}" err=${String(err)}`);
        console.error("[task-watch] turn 주입 실패:", err);
        return reserved;
      }
    },
  );

  // 하트비트 루프 — Rust task_watch_scan 폴링. tickBusyRef 로 틱 중첩 방지.
  useEffect(() => {
    let cancelled = false;
    taskWatchLog("HEARTBEAT 시작");
    const tick = async () => {
      if (cancelled || !dbReadyRef.current) return;
      if (taskWatchTickBusyRef.current) return;
      // 2026-08-19 — task-watch busy gate 를 영구히 잠그던 결함의 수정 지점 (2/3).
      // 실제 사고: sidecar node 가 turn 도중 재시작 → done/error 이벤트 소실 → 아래 busy gate 가
      // 앱을 재시작할 때까지 모든 후속 마커를 조용히 막았다 (로그조차 안 남음).
      // 대책: "완전 무음" 이 TASK_WATCH_STALE_MS 이상 지속된 항목만 좀비로 보고 해제한다.
      // 정상적인 장기 turn 은 reasoning/tool/delta 이벤트가 계속 들어와 lastActivityAt 이 갱신되므로
      // 여기 걸리지 않는다. 해제 시 durable marker 는 release 되어 다음 틱에 재시도된다.
      if (taskWatchTurnsRef.current.size > 0) {
        const now = Date.now();
        for (const [turnId, tw] of Array.from(taskWatchTurnsRef.current.entries())) {
          const ownerConv = turnToConvMap.current.get(turnId);
          if (ownerConv && conversationTurnGateRef.current.accepts(ownerConv, turnId)) continue;
          if (now - tw.lastActivityAt < TASK_WATCH_STALE_MS) continue;
          const silentMin = Math.round((now - tw.lastActivityAt) / 60000);
          taskWatchTurnsRef.current.delete(turnId);
          turnToConvMap.current.delete(turnId);
          void invoke("task_watch_release", {
            file: tw.watchFile,
            turnId,
            error: `stale turn reclaimed after ${silentMin}m of sidecar silence`,
          }).catch(() => {});
          taskWatchLog(
            `STALE task-watch "${tw.watchId}" (${tw.title}) turn=${turnId} silent=${silentMin}m — busy gate 해제, 마커 재시도`,
          );
        }
      }
      taskWatchTickBusyRef.current = true;
      try {
        let fired: ReadyWatch[] = [];
        try {
          fired = (await invoke("task_watch_scan")) as any[];
        } catch (e) {
          taskWatchLog(`SCAN-ERR ${String(e)}`);
          return;
        }
        if (!Array.isArray(fired)) return;
        setTaskWatchWaiting(fired.flatMap((w) => {
          const reason = watchBlockReason(w, conversationTurnGateRef.current, w.conversationId || "");
          return reason ? [toWaitingWatch(w, reason)] : [];
        }));
        if (fired.length === 0) return;
        // 대화별 owner gate는 같은 대화의 중복 turn을 막는다. 다른 대화는 빈 슬롯만큼 시작한다.
        // 주입 전 claim, done ACK 및 실패 release는 각 마커별로 독립 유지한다.
        await dispatchAvailableWatches(
          fired,
          Math.max(0, TASK_WATCH_MAX_CONCURRENT - taskWatchTurnsRef.current.size),
          sendTaskWatchTurn,
        );
      } finally {
        taskWatchTickBusyRef.current = false;
      }
    };
    const startTimer = setTimeout(() => { void tick(); }, 10000);
    const interval = setInterval(() => { void tick(); }, 20_000);
    return () => {
      cancelled = true;
      clearTimeout(startTimer);
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopConversation = useStableCallback(async (id: string) => {
    dotStoppedAtRef.current.set(id, Date.now());
    stopGenerationRef.current.set(id, (stopGenerationRef.current.get(id) ?? 0) + 1);
    autoResumeTaskQueueRef.current = autoResumeTaskQueueRef.current.filter(entry => entry.task.conversation_id !== id);
    setPendingLongTaskAutoResume(prev => prev?.task.conversation_id === id ? null : prev);
    const control = conversationTurnGateRef.current;
    // Preserve ordinary reservations for explicit resume; cancel replacement instructions.
    for (const item of control.queues.get(id) ?? []) if (item.mode === "steer") control.remove(id, item.id);
    try { await requestConversationStop(id); saveControlNotice(id, "현재 대화 정지 확인 · 예약과 자동 이어가기는 보류합니다. 분리된 백그라운드 작업은 별도 확인이 필요합니다."); }
    catch (err) { saveControlNotice(id, String(err)); }
  });
  const handleInterrupt = useStableCallback(() => {
    const id = activeConversationIdRef.current;
    if (id) void stopConversation(id);
  });
  const handleHardStop = useStableCallback(async () => {
    dotGlobalStopAtRef.current = Date.now();
    allStopGenerationRef.current++;
    const control = conversationTurnGateRef.current;
    control.allPaused = true;
    autoResumeManualStoppedRef.current = true;
    autoResumeQueuedTaskIdsRef.current.clear();
    autoResumeTaskQueueRef.current = [];
    setPendingLongTaskAutoResume(null);
    setPendingResume(null);
    try { localStorage.setItem(LS_AUTO_RESUME_MANUAL_STOPPED, "1"); } catch {}
    const ids = new Set([...control.activeConversationIds(), ...control.queues.keys()]);
    for (const id of ids) control.pause(id);
    syncControl();
    await Promise.allSettled([...ids].map((id) => stopConversation(id)));
  });
  const recoverExecution = useStableCallback(async () => {
    if (recoveringExecutionRef.current) return;
    recoveringExecutionRef.current = true;
    setRecoveringExecution(true);
    const control = conversationTurnGateRef.current;
    allStopGenerationRef.current++;
    control.allPaused = true;
    autoResumeManualStoppedRef.current = true;
    autoResumeTaskQueueRef.current = [];
    setPendingLongTaskAutoResume(null);
    setPendingResume(null);
    localStorage.setItem(LS_AUTO_RESUME_MANUAL_STOPPED, "1");
    const runs = [...control.runs.values()].filter(r => control.isActive(r.conversationId));
    for (const run of runs) {
      stopGenerationRef.current.set(run.conversationId, (stopGenerationRef.current.get(run.conversationId) ?? 0) + 1);
      control.pause(run.conversationId);
      control.stopping(run.conversationId);
    }
    syncControl();
    try {
      await flushMessageSaves();
      await workspaceWritesRef.current;
      await invoke("recover_execution");
      const results = await Promise.allSettled(runs.map(r => finishStoppedTurn(r.conversationId, r.turnId)));
      const failure = results.find(r => r.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
      pushSystem("실행 엔진 복구 완료 · 대화와 예약을 보존했습니다. 자동 실행은 보류 중입니다.", "info");
    } catch (error) {
      for (const run of runs) control.stopFailed(run.conversationId, run.turnId, String(error));
      pushSystem(`실행 엔진 복구 확인 실패: ${String(error)}. 잠금과 자동 실행 보류를 유지합니다.`, "error");
    } finally {
      recoveringExecutionRef.current = false; setRecoveringExecution(false); syncControl();
    }
  });
  // 새 CLI 버전 안내: 앱을 켤 때와 그 뒤 매시간 살피되, 실제 조회는 하루 한 번이다. 설치하지 않는다.
  useEffect(() => {
    if (!dbReady) return;
    const check = () => { void checkCliUpdatesIfDue((provider) => invoke<{ current?: string | null; latest: string }>("check_cli_update", { provider })); };
    const start = window.setTimeout(check, 20_000);
    const timer = window.setInterval(check, 60 * 60_000);
    return () => { window.clearTimeout(start); window.clearInterval(timer); };
  }, [dbReady]);
  const resumeConversationQueue = useStableCallback((id: string) => {
    const control = conversationTurnGateRef.current;
    const next = control.peek(id);
    control.resume(id);
    syncControl();
    if (next && !control.isActive(id)) void handleSendMessage(next.text, next.files, { conversationId: id, fromQueue: next.id, mode: next.mode }).catch((err) => saveControlNotice(id, String(err)));
  });
  const handleComposerSend = useStableCallback((text: string, files?: FileAttachment[], mode?: SendMode) => handleSendMessage(text, files, { mode }));

  const handleNewConversation = useStableCallback(async (folderId?: string | null) => {
    // Phase 111 (v0.6.60) — 작업 중에도 새 대화 생성 가능. K 명시 요청.
    // 옛 차단 `if (isStreaming) return` 제거.
    // Phase 113 (v0.6.64) — folderId 인자 추가. K 가 폴더 안에서 [+ 새 대화] 누르면
    // 그 폴더에 자동 박힘 → 폴더 지침 + 첨부 자동 적용. K 의 #1 + #2 root cause fix.

    const id = crypto.randomUUID();
    try {
      const newConv = await createConversation(id, "New Conversation");
      // Phase 113 — 폴더 지정되어 있으면 즉시 그 폴더로 이동 + in-memory 갱신.
      if (folderId) {
        try {
          await moveConversationToFolder(id, folderId, 0);
          newConv.folderId = folderId; // returned object 도 직접 갱신
        } catch (mvErr) {
          console.warn("[App] 신규 conv 폴더 이동 실패 (root 에 남음):", mvErr);
        }
      }
      setConversations((prev) => [newConv, ...prev]);
      conversationTurnGateRef.current.tracked.add(id);
      syncControl();
      setActiveConversationId(id);
      activeConversationIdRef.current = id;
      setMessages([]);
      // Phase 111 (v0.6.60) — 새 대화는 streaming 중 X. 옛 conv 가 background 진행 중이어도
      // 새 conv 의 UI 상태는 false 로 시작 (그 conv 에서 send 가능).
      setIsStreaming(false);
      setCurrentTurnId(null);
      // 메트릭 초기화
      setMetrics({
        totalInputTokens: 0,
        totalOutputTokens: 0,
        turnCount: 0,
        toolCallCount: 0,
        startedAt: Date.now(),
        currentContextTokens: 0,
      });
      // 자동 갱신 baseline 도 리셋 — 새 대화는 0 부터 카운트
      refreshBaselineRef.current = 0;
      // 새 대화 만들면 이전 대화의 이어받기 배너는 숨김
      setPendingResume(null);
      // Phase 113 — 진단 로그 (#1 helper): 폴더에 박혔는지 명시.
      if (folderId) {
        console.log(`[App] 새 대화 생성 + 폴더 이동 — convId=${id} folderId=${folderId}. 첫 send 시 폴더 지침 자동 inject 됨.`);
      }
    } catch (err) {
      console.error("[App] 대화 생성 실패:", err);
      pushSystem("대화 생성에 실패했습니다.", "error");
    }
  });

  const handleSelectConversation = useStableCallback(async (id: string) => {
    // Phase 111 (v0.6.60) — 작업 중에도 다른 대화창 이동 가능. K 명시 요청.
    // 옛 차단 `if (isStreaming) return` 제거. 옛 turn 은 turnToConvMap 으로 그 conv 에만
    // 라우팅 + emit handler 의 isActiveConv 분기로 새 conv UI 안 오염. setIsStreaming 은
    // background turn 이 끝나도 (다른 conv 의 done) reset 안 됨 — 활성 conv 의 streaming
    // 상태만 반영. 활성 conv 가 streaming 중인지는 streamingConvIds.has(activeConvId).
    if (id === activeConversationId) return;

    // Phase 111 — 새 conv 로 이동 시 isStreaming/currentTurnId 를 그 conv 의 실제 상태로 동기화.
    const newConvStreaming = streamingConvIds.has(id);
    setIsStreaming(newConvStreaming);
    setCurrentTurnId(conversationTurnGateRef.current.owner(id) ?? null);

    setActiveConversationId(id);
    activeConversationIdRef.current = id;
    setSessionSummary(null);
    setElicitationRequest(null);
    // 대화 전환 시 baseline 리셋 — 다른 대화는 별개의 누적 컨텍스트
    refreshBaselineRef.current = 0;
    // 다른 대화로 넘어가면 이전 대화의 이어받기 배너는 숨김
    setPendingResume(null);

    // v0.7.50 — 이전 대화 내용을 즉시 비우고 로딩 표시 (종전: 로드 끝날 때까지 이전 대화가 남아 보임).
    setMessages([]);
    setOlderPaging(null);
    setLoadingConversationId(id);

    // DB에서 메시지와 메트릭 로드
    try {
      // v0.7.50 — 전체(SELECT *) 대신 최근 페이지 + 도구 원문 앞부분만 (최대 대화 410MB → 약 2MB).
      const [page, savedMetrics] = await Promise.all([
        getMessagesForView(id),
        getConversationMetrics(id),
      ]);
      if (activeConversationIdRef.current !== id) return;
      const msgs = page.messages;
      setOlderPaging({ convId: id, hasOlder: page.hasOlder, before: page.before, loading: false });
      const merged = new Map(msgs.map((m) => [m.id, m]));
      for (const [key, message] of messageCacheRef.current.get(id) ?? []) merged.set(key, message);
      setMessages([...merged.values()].sort((a, b) => a.timestamp - b.timestamp));

      // 마지막 메시지가 user 면 → 이전 턴이 미완 (assistant 응답이 저장된 적 없음)
      // = release rebuild / 프로세스 강제 종료로 끊긴 턴. 배너로 이어받기 제안.
      const last = msgs[msgs.length - 1];
      if (last && last.role === "user") {
        setPendingResume({ convId: id, userMessage: last });
        logger.log(`[Resume] 미완 턴 감지: ${last.content.slice(0, 40)}...`);
      }

      // 2026-05-06: 마지막 maxTurnUsage 복원 — 대화 재진입 시 첫 query 전부터 정확한 % 표시.
      // localStorage 에서 conversation 별로 읽음 (done 이벤트에서 저장).
      let restoredMaxCtx = 0;
      try {
        const stored = localStorage.getItem(`kda_max_ctx_${id}`);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (typeof parsed?.total === "number" && parsed.total > 0) {
            restoredMaxCtx = parsed.total;
            logger.log(`[App] maxTurnContext 복원: ${restoredMaxCtx} (대화 ${id.slice(0, 8)})`);
          }
        }
      } catch {
        // 파싱 실패 — 무시
      }

      // 저장된 메트릭이 있으면 복원, 없으면 메시지 기반으로 추정
      if (savedMetrics && savedMetrics.totalInputTokens > 0) {
        setMetrics({
          totalInputTokens: savedMetrics.totalInputTokens,
          totalOutputTokens: savedMetrics.totalOutputTokens,
          turnCount: savedMetrics.turnCount,
          toolCallCount: savedMetrics.toolCallCount,
          startedAt: Date.now(),
          // currentContextTokens 는 다음 턴에서 자연스럽게 갱신됨 (영속 불필요)
          currentContextTokens: 0,
          // Phase 12 — 마지막 turn 의 maxTurnContextTokens 복원 → 첫 표시부터 정확한 %.
          maxTurnContextTokens: restoredMaxCtx,
        });
        logger.log(`[App] 메트릭 복원: IN ${savedMetrics.totalInputTokens}, OUT ${savedMetrics.totalOutputTokens}`);
      } else {
        // 저장된 메트릭이 없으면 메시지 기반으로 추정 (4자당 1토큰)
        const estimatedTokens = msgs.reduce((sum, m) => sum + Math.ceil(m.content.length / 4), 0);
        const userMessages = msgs.filter(m => m.role === "user").length;
        const toolMessages = msgs.filter(m => m.role === "tool").length;

        setMetrics({
          totalInputTokens: estimatedTokens,
          totalOutputTokens: Math.ceil(estimatedTokens * 0.6), // 대략 출력은 입력의 60%
          turnCount: userMessages,
          toolCallCount: toolMessages,
          startedAt: Date.now(),
          currentContextTokens: 0,
          maxTurnContextTokens: restoredMaxCtx,
        });
        logger.log(`[App] 메트릭 추정: ${estimatedTokens} tokens (${msgs.length} messages)`);
      }
    } catch (err) {
      console.error("[App] 메시지 로드 실패:", err);
      if (activeConversationIdRef.current !== id) return;
      setMessages([]);
      setMetrics({
        totalInputTokens: 0,
        totalOutputTokens: 0,
        turnCount: 0,
        toolCallCount: 0,
        startedAt: Date.now(),
        currentContextTokens: 0,
      });
      pushSystem("메시지를 불러오지 못했습니다.", "error");
    } finally {
      setLoadingConversationId((cur) => (cur === id ? null : cur));
    }
  });

  // v0.7.50 — 위로 스크롤해 목록 맨 위에 닿으면 이전 페이지를 붙인다. 활성 대화가 바뀌었으면 버린다.
  const handleLoadOlderMessages = useStableCallback(async () => {
    const paging = olderPagingRef.current;
    const convId = activeConversationIdRef.current;
    if (!paging || !convId || paging.convId !== convId || !paging.hasOlder || paging.loading || !paging.before) return;
    const loadingState = { ...paging, loading: true };
    olderPagingRef.current = loadingState;
    setOlderPaging(loadingState);
    try {
      const page = await getMessagesForView(convId, paging.before);
      if (activeConversationIdRef.current !== convId) return;
      setMessages((prev) => prependOlder(prev, page.messages));
      const next = { convId, hasOlder: page.hasOlder, before: page.before ?? paging.before, loading: false };
      olderPagingRef.current = next;
      setOlderPaging(next);
    } catch (err) {
      logger.warn(`[App] 이전 메시지 불러오기 실패: ${err instanceof Error ? err.message : String(err)}`);
      if (activeConversationIdRef.current === convId) {
        const failed = { ...paging, loading: false };
        olderPagingRef.current = failed;
        setOlderPaging(failed);
      }
    }
  });

  // v0.7.50 — 대화 복사: 일부만 불러온 대화도 DB 에서 본문 전체를 읽어 복사한다.
  const handleLoadAllForCopy = useStableCallback(async (): Promise<ChatMessage[]> => {
    const convId = activeConversationIdRef.current;
    if (!convId) return messagesRef.current;
    return getConversationTextMessages(convId);
  });

  const handleDeleteConversation = useStableCallback(async (id: string) => {
    try {
      const control = conversationTurnGateRef.current;
      if (control.isActive(id) || control.queues.has(id)) {
        pushSystem("실행과 예약이 남아 있는 대화는 삭제할 수 없습니다. 먼저 정지하고 예약을 취소해 주세요.", "warn");
        return;
      }
      await flushMessageSaves(id);
      await deleteConversation(id);
      conversationTurnGateRef.current.forget(id);
      syncControl();
      setConversations((prev) => prev.filter((c) => c.id !== id));

      // 삭제된 대화가 현재 활성 대화면 초기화
      if (activeConversationId === id) {
        setActiveConversationId(null);
        localStorage.removeItem(ACTIVE_CONVERSATION_KEY);
        activeConversationIdRef.current = null;
        setMessages([]);
        refreshBaselineRef.current = 0;
        setPendingResume(null);
      }
    } catch (err) {
      console.error("[App] 대화 삭제 실패:", err);
      pushSystem("대화 삭제에 실패했습니다.", "error");
    }
  });

  // Phase 27 (v0.5.15): 대화 제목 직접 변경 (Sidebar 의 더블클릭 / ✎ 버튼)
  const handleRenameConversation = useStableCallback(async (id: string, newTitle: string) => {
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    try {
      await updateConversationTitle(id, trimmed);
      // 메모리상 conversations 즉시 업데이트 (UI 반영 빠르게)
      setConversations((prev) =>
        prev.map((c) =>
          c.id === id ? { ...c, title: trimmed, lastActive: Date.now() } : c,
        ),
      );
    } catch (err) {
      console.error("[App] 대화 제목 변경 실패:", err);
      pushSystem("대화 제목을 변경하지 못했습니다.", "error");
    }
  });

  // ─── Phase 32 (v0.5.20) — Folder Tree + DnD + Favorites + Color/Icon ───
  const refreshFolders = useStableCallback(async () => {
    try {
      const fols = await getAllFolders();
      setFolders(fols.map((f) => ({
        id: f.id,
        name: f.name,
        parentId: f.parentId,
        color: f.color,
        icon: f.icon,
        position: f.position,
        createdAt: f.createdAt,
      })));
    } catch (e) {
      console.error("[App] folders 로드 실패:", e);
    }
  });

  const handleCreateFolder = useStableCallback(
    async (name: string, parentId: string | null = null) => {
      try {
        const f = await createFolder(name, parentId);
        setFolders((prev) => [
          ...prev,
          {
            id: f.id,
            name: f.name,
            parentId: f.parentId,
            color: f.color,
            icon: f.icon,
            position: f.position,
            createdAt: f.createdAt,
          },
        ]);
      } catch (e) {
        console.error("[App] 폴더 생성 실패:", e);
        pushSystem("폴더를 생성하지 못했습니다.", "error");
      }
    },
  );

  const handleRenameFolder = useStableCallback(async (id: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    try {
      await renameFolder(id, trimmed);
      setFolders((prev) => prev.map((f) => (f.id === id ? { ...f, name: trimmed } : f)));
    } catch (e) {
      console.error("[App] 폴더 이름 변경 실패:", e);
      pushSystem("폴더 이름을 변경하지 못했습니다.", "error");
    }
  });

  const handleDeleteFolder = useStableCallback(
    async (id: string, mode: "moveToParent" | "deleteAll" = "moveToParent") => {
      try {
        await deleteFolder(id, mode);
        await refreshFolders();
        // 대화도 부모로 옮겨졌거나 삭제됐으니 다시 불러오기
        const convs = await getAllConversations();
        setConversations(convs);
        // 활성 대화가 삭제됐으면 초기화
        if (
          mode === "deleteAll" &&
          activeConversationId &&
          !convs.find((c) => c.id === activeConversationId)
        ) {
          setActiveConversationId(null);
          setMessages([]);
        }
      } catch (e) {
        console.error("[App] 폴더 삭제 실패:", e);
        pushSystem("폴더를 삭제하지 못했습니다.", "error");
      }
    },
  );

  const handleMoveFolder = useStableCallback(
    async (id: string, newParentId: string | null, newPosition: number) => {
      try {
        await moveFolder(id, newParentId, newPosition);
        setFolders((prev) =>
          prev.map((f) =>
            f.id === id ? { ...f, parentId: newParentId, position: newPosition } : f,
          ),
        );
      } catch (e) {
        console.error("[App] 폴더 이동 실패:", e);
        pushSystem(
          (e as Error)?.message ?? "폴더를 이동하지 못했습니다.",
          "error",
        );
      }
    },
  );

  const handleSetFolderColor = useStableCallback(async (id: string, color: string | null) => {
    try {
      await setFolderColor(id, color);
      setFolders((prev) => prev.map((f) => (f.id === id ? { ...f, color } : f)));
    } catch (e) {
      console.error("[App] 폴더 색상 변경 실패:", e);
    }
  });

  const handleSetFolderIcon = useStableCallback(async (id: string, icon: string | null) => {
    try {
      await setFolderIcon(id, icon);
      setFolders((prev) => prev.map((f) => (f.id === id ? { ...f, icon } : f)));
    } catch (e) {
      console.error("[App] 폴더 아이콘 변경 실패:", e);
    }
  });

  const handleMoveConversationToFolder = useStableCallback(
    async (convId: string, folderId: string | null, position: number = 0) => {
      try {
        if (conversationTurnGateRef.current.isActive(convId) || conversationTurnGateRef.current.queues.has(convId)) {
          pushSystem("실행 또는 예약이 남아 있어 프로젝트 폴더 변경을 보류했습니다.", "warn");
          return;
        }
        await moveConversationToFolder(convId, folderId, position);
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, folderId, position } : c)),
        );
      } catch (e) {
        console.error("[App] 대화 이동 실패:", e);
        pushSystem("대화를 이동하지 못했습니다.", "error");
      }
    },
  );

  const handleToggleFavorite = useStableCallback(async (id: string) => {
    try {
      const next = await toggleConversationFavorite(id);
      setConversations((prev) =>
        prev.map((c) => (c.id === id ? { ...c, isFavorite: next } : c)),
      );
    } catch (e) {
      console.error("[App] 즐겨찾기 토글 실패:", e);
    }
  });

  const handleSetConversationColor = useStableCallback(
    async (id: string, color: string | null) => {
      try {
        await setConversationColor(id, color);
        setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, color } : c)));
      } catch (e) {
        console.error("[App] 대화 색상 변경 실패:", e);
      }
    },
  );

  const handleSetConversationIcon = useStableCallback(
    async (id: string, icon: string | null) => {
      try {
        await setConversationIcon(id, icon);
        setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, icon } : c)));
      } catch (e) {
        console.error("[App] 대화 아이콘 변경 실패:", e);
      }
    },
  );

  // Phase 144 (v0.7.20) — W1: 대화별 엔진(provider) 고정 / 해제.
  // provider = null 이면 "전역 따름" 으로 되돌린다 (기존 동작).
  // model 은 여기서 지정하지 않는다(null) — 엔진만 바꾸고 모델은 그 엔진 기본값을 쓴다.
  //   전역 model 은 대부분 Claude 모델명이라, 그걸 Codex 대화에 물려주면 안 된다.
  // 스트리밍 중 변경은 막지 않는다 — 진행 중 turn 은 이미 확정된 provider 로 끝나고,
  // 다음 turn 부터 새 값이 적용된다 (picker 에 그 문구를 띄운다).
  const handleSetConversationProvider = useStableCallback(
    async (id: string, provider: string | null) => {
      try {
        await updateConversationProvider(id, provider, null);
        setConversations((prev) =>
          prev.map((c) => (c.id === id ? { ...c, provider, model: null } : c)),
        );
        pushSystem(
          provider
            ? `이 대화의 엔진을 ${providerLabel(provider)} 로 고정했습니다 (전역 설정과 무관하게 적용).`
            : `이 대화의 엔진 고정을 해제했습니다 (전역 설정을 따릅니다).`,
          "info",
        );
      } catch (e) {
        console.error("[App] 대화별 provider 변경 실패:", e);
        pushSystem(`대화 엔진 변경 실패: ${String(e)}`, "error");
      }
    },
  );

  // v0.7.90 — 대화별 모델 지정. 엔진(provider)은 그대로 두고 model 만 바꾼다.
  // model = null 이면 그 엔진의 기본 모델(Settings 엔진별 기본 모델 → 없으면 CLI 기본값)을 따른다.
  const handleSetConversationModel = useStableCallback(
    async (id: string, model: string | null) => {
      const conv = conversations.find((c) => c.id === id);
      const provider = conv?.provider ?? null;
      if (!provider) {
        pushSystem("엔진이 고정된 대화에서만 모델을 지정할 수 있습니다.", "info");
        return;
      }
      try {
        await updateConversationProvider(id, provider, model);
        setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, model } : c)));
        pushSystem(
          model
            ? `이 대화의 모델을 ${model} 로 지정했습니다 (${providerLabel(provider)}).`
            : `이 대화의 모델 지정을 해제했습니다 — ${providerLabel(provider)} 기본 모델을 따릅니다.`,
          "info",
        );
      } catch (e) {
        console.error("[App] 대화별 model 변경 실패:", e);
        pushSystem(`대화 모델 변경 실패: ${String(e)}`, "error");
      }
    },
  );

  const handleSearchConversations = useStableCallback(
    async (query: string): Promise<Set<string>> => {
      try {
        return await searchConversations(query);
      } catch (e) {
        console.error("[App] 대화 검색 실패:", e);
        return new Set<string>();
      }
    },
  );

  useEffect(() => {
    const control = conversationTurnGateRef.current;
    for (const [id] of control.queues) {
      if (control.runs.get(id)?.state === "interrupted") continue;
      if (!control.canAutoRun(id) || steeringBusyRef.current.has(id)) continue;
      const next = control.peek(id);
      if (next) void handleSendMessage(next.text, next.files, { conversationId: id, fromQueue: next.id, mode: next.mode }).catch((err) => { control.pause(id); syncControl(); saveControlNotice(id, String(err)); });
    }
  }, [controlVersion, handleSendMessage]);

  useEffect(() => {
    if (!dbReady || !startupActiveIdRef.current) return;
    const id = startupActiveIdRef.current;
    startupActiveIdRef.current = null;
    void handleSelectConversation(id);
  }, [dbReady, handleSelectConversation]);

  // v0.7.86 fidA — 개발용 목업 픽스처(?fixture=mockup, DEV 전용): 메모리 상태만 채운다. DB·파일·localStorage 쓰기 없음.
  const mockupFixture = useMemo(() => readMockupFixture(), []);
  useEffect(() => {
    if (!mockupFixture || !dbReady) return;
    const fx = mockupFixture;
    setConversations(fx.conversations);
    setFolders(fx.folders);
    setActiveConversationId(fx.activeConversationId);
    setMcpState((s) => ({ ...s, connected: true }));
    setTaskWatchWaiting(fx.waiting);
    const control = conversationTurnGateRef.current;
    // fidB — 목업 '작업' 탭처럼 실행 중 2개 + 예약 1개 (+ ?panel=tasks 일 때만 복구 가능한 작업 1개)
    for (const r of fx.panel.runs) {
      control.runs.set(r.conversationId, { conversationId: r.conversationId, turnId: `fx-${r.conversationId}`, state: "running", startedAt: Date.now() - 252_000, updatedAt: Date.now(), detail: r.detail });
    }
    for (const q of fx.panel.queue) control.queues.set(q.conversationId, [q]);
    if (devPanelOverride() === "tasks") setRecoverableTasks(fx.panel.recoverable);
    const timer = window.setTimeout(() => {
      setMessages(fx.messages);
      setMetrics(fx.panel.metrics);
      setStreamingConvIds(new Set(fx.streamingIds));
      setControlVersion((v) => v + 1);
    }, 300);
    return () => window.clearTimeout(timer);
    // 픽스처는 시작 시 한 번만 채운다 (분모만 읽음)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mockupFixture, dbReady]);

  // fidC — DEV 전용 ?settings=<그룹>: 픽스처가 대화를 고른 뒤 설정 페이지를 연다 (캡처용, 배포 빌드에선 항상 null)
  useEffect(() => {
    if (!dbReady || !devSettingsOverride()) return;
    const t = window.setTimeout(() => setSettingsOpen(true), 600);
    return () => window.clearTimeout(t);
  }, [dbReady]);

  useEffect(() => {
    if (dbReady && activeConversationId && !mockupFixture) {
      try { localStorage.setItem(ACTIVE_CONVERSATION_KEY, activeConversationId); } catch {}
    }
  }, [dbReady, activeConversationId, mockupFixture]);

  useEffect(() => {
    if (pendingLongTaskAutoResume || !dbReady || status !== "connected") return;
    const index = autoResumeTaskQueueRef.current.findIndex(entry => {
      const id = entry.task.conversation_id;
      return !!id && conversationTurnGateRef.current.canAutoRun(id);
    });
    if (index >= 0) setPendingLongTaskAutoResume(autoResumeTaskQueueRef.current.splice(index, 1)[0]);
  }, [controlVersion, dbReady, status, pendingLongTaskAutoResume]);

  const pendingRecoveryCanRun = !!pendingLongTaskAutoResume?.task.conversation_id &&
    conversationTurnGateRef.current.canAutoRun(pendingLongTaskAutoResume.task.conversation_id);
  useEffect(() => {
    if (!pendingLongTaskAutoResume || !dbReady || recoveringExecution || !pendingRecoveryCanRun) return;

    const { task, reason } = pendingLongTaskAutoResume;
    const targetConvId = task.conversation_id;
    if (!targetConvId || conversationTurnGateRef.current.paused.has(targetConvId)) return;
    const stopGeneration = stopGenerationRef.current.get(targetConvId) ?? 0;
    const globalGeneration = allStopGenerationRef.current;

    const timer = window.setTimeout(async () => {
      if (!conversationTurnGateRef.current.canAutoRun(targetConvId)) return;
      const current = pendingLongTaskAutoResume;
      if (!current || current.task.id !== task.id) return;
      if (!readLocalBool(LS_AUTO_RESUME_LONG_TASKS, true) || readLocalBool(LS_AUTO_RESUME_MANUAL_STOPPED, false)) {
        setPendingLongTaskAutoResume(null);
        logger.log(`[AutoResume] pending resume cancelled by settings/manual Stop; task=${task.id}`);
        return;
      }

      setPendingLongTaskAutoResume(null);
      try {
        if ((stopGenerationRef.current.get(targetConvId) ?? 0) !== stopGeneration || allStopGenerationRef.current !== globalGeneration) return;
        const prompt = buildLongTaskAutoResumePrompt(task, reason);
        saveControlNotice(targetConvId, `중단된 ${task.kind} 작업을 저장된 요청과 진행 기록에서 이어갑니다.`);
        await handleSendMessage(prompt, recoveryAttachments(task), { conversationId: targetConvId });
        // The resumed turn replaces an interrupted task-watch delivery; its review-held marker
        // would otherwise stay in the waiting banner forever.
        void invoke("task_watch_resolve_turn", { turnId: task.id, reason: "auto-resume-dispatched" })
          .catch((e) => logger.warn(`[AutoResume] task-watch resolve failed id=${task.id}: ${e}`));
        await finalizeLongTask(
          task.id,
          "failed",
          `KDA recovery dispatched after ${reason}; replacement continues from durable status.`,
        );
        setRecoverableTasks((prev) => prev.filter((t) => t.id !== task.id));
      } catch (err) {
        logger.warn(`[AutoResume] recovery dispatch failed id=${task.id}: ${err}`);
        saveControlNotice(targetConvId, `자동 복구 보류: ${String(err)}`);
      }
    }, 1500);

    return () => window.clearTimeout(timer);
  }, [
    activeConversationId,
    buildLongTaskAutoResumePrompt,
    dbReady,
    handleSelectConversation,
    handleSendMessage,
    isStreaming,
    recoveringExecution,
    pendingRecoveryCanRun,
    pendingLongTaskAutoResume,
  ]);

  // ─── 중단된 턴 같은 질문 재시도 ─────────────────────────────────
  // pendingResume.userMessage 텍스트를 그대로 재전송. user 메시지는 이미 DB/UI 에 있으니
  // 새로 추가하지 않고, history 에서도 마지막 user 만 제외하고 보낸다 (sidecar 가 current_message
  // 로 따로 받기 때문). agentId 는 마지막 완료된 턴의 것 (--resume) 또는 null (신규).
  // 끊겼던 턴의 partial assistant text + tool 호출은 streaming 중 incrementally DB 에 저장돼 있어
  // history 에 같이 실리므로 모델이 "이미 한 일" 을 인지한다 (Step 2).
  const handleResumeInterrupted = useStableCallback(async () => {
    if (!pendingResume) return;
    if (isStreaming) return;
    const { convId, userMessage } = pendingResume;
    if (convId !== activeConversationIdRef.current) {
      // 사용자가 다른 대화로 옮겨갔으면 무시
      setPendingResume(null);
      return;
    }

    // 배너 닫기 (재시도 클릭은 한 번만)
    setPendingResume(null);

    const turnId = crypto.randomUUID();
    if (!claimConversationTurn(convId, turnId)) {
      logger.warn(`[SingleFlight] resume 차단 conv=${convId.slice(0, 8)} turn=${turnId}`);
      return;
    }
    rememberTurnConv(turnId, convId);
    setCurrentTurnId(turnId);
    currentTurnIdRef.current = turnId;
    currentTurnStartedAtRef.current = Date.now();
    setIsStreaming(true);

    try {
      // Phase 144 (v0.7.20) — W1: 끊긴 턴 재시도도 그 대화의 provider 로 (전역 토글 무관).
     const resumeSettings = await buildSendSettings(convId, userMessage.content);
     turnProviderMap.current.set(turnId, resumeSettings.provider); // W2

     // resume agentId — 마지막 완료된 턴의 것 (DB 에 저장됨). 없으면 신규 세션.
      // W2: 확정된 provider 의 세션 id 만 (다른 엔진의 id 를 넘기면 resume 이 죽는다).
      let agentId: string | undefined;
      if (dbReady) {
        const existingAgentId = await getConversationAgentIdFor(convId, resumeSettings.provider);
        if (existingAgentId) agentId = existingAgentId;
      }

      // history — 마지막 user 메시지(=재전송 대상) 빼고 직전 30개. tool 메시지도 포함.
      // 마지막이 userMessage 와 일치하지 않을 수도 있으니 id 로도 확인.
      // tool 메시지를 같이 보내야 모델이 "끊기 전에 이미 호출한 도구와 결과" 를 인지하고
      // 같은 도구 중복 호출을 회피한다 (Step 2 핵심).
      // 단, base64 출력 / 거대 파일 결과로 컨텍스트 폭발하는 걸 막기 위해 sidecar 의
      // summarizeToolItem 이 toolInput 800자 / toolOutput 1500자로 절단.
      const allMessages = messagesRef.current;
      const trimmed = allMessages[allMessages.length - 1]?.id === userMessage.id
        ? allMessages.slice(0, -1)
        : allMessages;
      const history = trimmed
        .filter((m) => m.role === "user" || m.role === "assistant" || m.role === "tool")
        .slice(-30)
        .map((m) => {
          if (m.role === "tool") {
            return {
              role: "tool" as const,
              toolName: m.toolName,
              toolInput: m.toolInput,
              toolOutput: m.toolOutput,
            };
          }
          return { role: m.role, content: m.content };
        });

      // provider / model / API key — handleSendMessage 와 동일 로직.
      // Phase 144 (v0.7.20) — W1: 위에서 대화별로 확정한 값을 그대로 쓴다.
      // (종전엔 여기서 전역 localStorage 를 다시 읽어, Codex 대화의 재시도가
      //  전역이 Claude 면 Claude 로 나가는 오배송이 있었다.)
      const provider: string | undefined = resumeSettings.provider;
      const model: string | undefined = resumeSettings.model;
      const apiKey: string | undefined = resumeSettings.apiKey;

      // Phase 125 (v0.6.80) — Resume path 도 Codex 추론 강도 동일 적용.
      const reasoningEffort = resumeSettings.reasoningEffort;

      // permissions / lockedTools — handleSendMessage 와 동일
      let permissions: Record<string, string> | undefined;
      try {
        const storedPerms = localStorage.getItem("kda_permissions");
        if (storedPerms) {
          const arr = JSON.parse(storedPerms);
          if (Array.isArray(arr)) {
            permissions = {};
            for (const p of arr) {
              if (
                p &&
                typeof p.id === "string" &&
                (p.level === "auto" || p.level === "ask" || p.level === "manual")
              ) {
                permissions[p.id] = p.level;
              }
            }
          }
        }
      } catch (e) {
        console.warn("[Resume] permissions 로드 실패:", e);
      }

      let lockedTools: string[] | undefined;
      try {
        const storedLocked = localStorage.getItem("kda_locked_tools");
        if (storedLocked) {
          const arr = JSON.parse(storedLocked);
          if (Array.isArray(arr)) {
            lockedTools = arr.filter(
              (t): t is string => typeof t === "string" && t.trim().length > 0
            );
            if (lockedTools.length === 0) lockedTools = undefined;
          }
        }
      } catch (e) {
        console.warn("[Resume] lockedTools 로드 실패:", e);
      }

      // Phase 84 — Resume path 도 SafeMode 동일 적용
      let safeMode: "off" | "balanced" | "strict" = "off";
      try {
        const s = localStorage.getItem("kda_safe_mode");
        if (s === "balanced" || s === "strict") safeMode = s;
      } catch {
        /* ignore */
      }

      // Phase 145 (v0.7.22) — 재시도 turn 도 폴더 지침을 그대로 싣는다.
      // (같은 질문인데 재시도만 무권한으로 나가면 결과가 달라진다.)
      const folderCtx = await buildFolderContext(convId);

      pushSystem("↻ 같은 질문 재시도 중... (이전 도구 결과를 컨텍스트에 포함)", "info");
      logger.log(`[Resume] 재전송: turnId=${turnId}, agentId=${agentId ?? "(신규)"}`);

      await sendOwnedMessage({
        message: userMessage.content,
        id: turnId,
        agentId,
        conversationId: convId, // 실행 시작 시 고정한 대화
        history: history.length > 0 ? history : undefined,
        // 첨부파일은 DB 에 base64 저장 안 함 → 재기동 후 복원 불가 (텍스트만 재전송)
        attachments: undefined,
        apiKey,
        provider,
        model,
        reasoningEffort,
        permissions,
        lockedTools,
        safeMode,
        folderSystemPrompt: folderCtx.folderSystemPrompt,
        projectProfile: folderCtx.projectProfile,
      });
    } catch (err) {
      turnToConvMap.current.delete(turnId);
      releaseConversationTurn(convId, turnId);
      setIsStreaming(false);
      setCurrentTurnId(null);
      pushSystem(`재시도 실패: ${String(err)}`, "error");
    }
  });

  const handleDismissResume = useStableCallback(() => {
    setPendingResume(null);
  });

  // ─── Auto Session Continuity ─────────────────────────────
  // 대화 요약 생성 (최근 메시지 기반)
  function generateConversationSummary(msgs: ChatMessage[]): string {
    // user/assistant 메시지만 추출 (tool 결과 등 제외)
    const relevantMsgs = msgs.filter(
      (m) => m.role === "user" || m.role === "assistant"
    );

    // 최근 4개 메시지만 (2턴) - 컨텍스트 최소화
    const recentMsgs = relevantMsgs.slice(-4);

    if (recentMsgs.length === 0) {
      return "";
    }

    // 간단한 요약: 각 메시지 100자 제한, 핵심만
    const summaryLines = recentMsgs.map((m) => {
      const role = m.role === "user" ? "U" : "A";
      // 코드 블록, 긴 출력 등 제거하고 핵심만 추출
      let content = m.content
        .replace(/```[\s\S]*?```/g, "[code]") // 코드 블록 압축
        .replace(/\n+/g, " ")                  // 줄바꿈 → 공백
        .trim();

      // 100자로 엄격히 제한
      if (content.length > 100) {
        content = content.slice(0, 100) + "…";
      }
      return `${role}: ${content}`;
    });

    // 전체 요약 1500자 엄격 제한 (토큰 절약)
    let summary = summaryLines.join(" | ");
    if (summary.length > 1500) {
      summary = summary.slice(0, 1500) + "…";
    }

    return `<prior_conversation>${summary}</prior_conversation>`;
  }

  // 세션 자동 갱신 트리거
  // Phase 44 (v0.5.32): toast 메시지 동적 % + source — hardcode "80% 도달" 이 K 에게 오해 부름.
  // 실제 트리거는 CONTEXT_THRESHOLD (현재 90%) 이지만 메시지는 80% 라 적혀있었음.
  const triggerSessionRefresh = useStableCallback(async () => {
    logger.log("[Session] 세션 갱신 시작...");

    const convId = activeConversationIdRef.current;
    if (!convId) {
      isRefreshingSessionRef.current = false;
      return;
    }

    // 갱신 시점의 실제 컨텍스트 % + source 캡처 — toast 에 정확히 표시.
    // Phase 47 (v0.5.35): measured 가 모델 max 의 1.3배 넘으면 비정상 측정 → estimate 로 fallback.
    // (sidecar 의 message_start usage 가 sub-agent 누적 등으로 부풀음. K 가 본 "102%" 같은 케이스.)
    const refreshContextSnapshot = (() => {
      const measuredRaw = metrics.maxTurnContextTokens ?? 0;
      const estimated = estimateConvTokens(messagesRef.current);
      const cap = currentModelMaxTokens * 1.3;
      let effective: number;
      let source: string;
      if (measuredRaw > 0 && measuredRaw <= cap) {
        effective = measuredRaw;
        source = "실측";
      } else if (measuredRaw > cap) {
        // 비정상 측정 — estimate 로 fallback + warn
        effective = Math.max(0, estimated - refreshBaselineRef.current);
        source = `⚠ 실측 ${(measuredRaw / 1000).toFixed(0)}K > max 130% → 추정`;
        logger.warn(`[Session] measured ${measuredRaw} > ${cap} (max 1.3x) — estimate fallback. estimated=${estimated}`);
      } else {
        effective = Math.max(0, estimated - refreshBaselineRef.current);
        source = "추정";
      }
      const rawPct = currentModelMaxTokens > 0 ? (effective / currentModelMaxTokens) * 100 : 0;
      // toast 메시지 % 는 100 cap (UI 의 contextOverflowed 와 동일 정책)
      const displayPct = Math.min(Math.round(rawPct), 100);
      const overflowed = rawPct > 100;
      return {
        pct: displayPct,
        rawPct: Math.round(rawPct),
        overflowed,
        source,
        tokens: effective,
        max: currentModelMaxTokens,
      };
    })();

    try {
      // 1. 현재 대화 요약 생성
      const summary = generateConversationSummary(messages);
      if (activeConversationIdRef.current === convId) setSessionSummary(summary);
      logger.log("[Session] 대화 요약 생성 완료");

      // 2. agentId 리셋 (새 세션 시작)
      sessionIdsRef.current.set(convId, null);
      const resetSettings = await buildSendSettings(convId);
      await updateConversationAgentIdFor(convId, resetSettings.provider, null);
      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId ? { ...c, agentId: null } : c
        )
      );
      logger.log("[Session] agentId 리셋 완료");

      if (activeConversationIdRef.current !== convId) return;
      // 3. 메트릭 초기화 (새 세션)
      setMetrics({
        totalInputTokens: 0,
        totalOutputTokens: 0,
        turnCount: 0,
        toolCallCount: 0,
        startedAt: Date.now(),
        currentContextTokens: 0,
      });

      // 3.5 임계치 baseline 갱신 — 현재 messages 추정값을 기준으로 잡아서
      // 다음 갱신은 "여기서부터 80% 더 누적" 했을 때 발생.
      refreshBaselineRef.current = estimateConvTokens(messagesRef.current);

      // 4. 세션 갱신 완료 토스트 표시
      setSessionRefreshToast(true);
      setTimeout(() => setSessionRefreshToast(false), 4000);

      // 5. 시스템 메시지로 알림 — Phase 47: overflow 케이스 명확히 표기 + cap 100%
      const pctMsg = refreshContextSnapshot.overflowed
        ? `100%+ ⚠ (실측 ${refreshContextSnapshot.rawPct}%, ${refreshContextSnapshot.source})`
        : `${refreshContextSnapshot.pct}% (${refreshContextSnapshot.source})`;
      pushSystem(
        `↻ 새 세션으로 이어감 (컨텍스트 ${pctMsg} 시점) · 요약으로 맥락 유지`,
        refreshContextSnapshot.overflowed ? "warn" : "info"
      );

      logger.log("[Session] 세션 갱신 완료");
    } catch (err) {
      console.error("[Session] 세션 갱신 실패:", err);
      pushSystem("새 세션으로 이어가지 못했습니다.", "error");
    } finally {
      isRefreshingSessionRef.current = false;
    }
  });

  // ─── 대화 압축 & 이어하기 ─────────────────────────────
  const handleCompressContext = useStableCallback(async () => {
    if (!activeConversationId || isCompressing || isStreaming) {
      return;
    }

    const currentConv = conversations.find((c) => c.id === activeConversationId);
    if (!currentConv) return;

    // 확인 메시지
    const confirmed = window.confirm(
      "대화를 요약하고 새 세션으로 이어서 진행합니다.\n\n" +
      "• 현재 대화는 그대로 보존됩니다\n" +
      "• 새 대화가 생성되고 요약이 포함됩니다\n" +
      "• Claude가 요약을 참고해 대화를 이어갑니다\n\n" +
      "계속하시겠습니까?"
    );
    if (!confirmed) return;

    setIsCompressing(true);
    pushSystem("📦 대화를 요약하는 중... 잠시만 기다려주세요.", "info");

    let summaryTurnId = "";
    try {
      // 1. 요약 프롬프트 생성
      const summaryPrompt = generateSummaryPrompt(messages);

      // 2. Claude에게 요약 요청 (특별한 턴으로 처리)
      summaryTurnId = crypto.randomUUID();
      if (!claimConversationTurn(activeConversationId, summaryTurnId)) {
        pushSystem("현재 대화의 작업이 끝난 뒤 다시 압축해 주세요.", "info");
        return;
      }
      rememberTurnConv(summaryTurnId, activeConversationId); // Phase 145 — 6번째 send 경로

      // 요약 요청을 보내고 응답 받기
      await sendOwnedMessage({
        message: summaryPrompt,
        id: summaryTurnId,
        agentId: null, // 새 세션으로 요약 요청
        conversationId: activeConversationIdRef.current ?? undefined, // v0.7.18
        history: null,
      });

      // 응답을 기다림 (done 이벤트가 올 때까지)
      // 실제로는 sidecar 이벤트에서 처리하므로, 여기서는 타이머로 대기
      await new Promise((resolve) => setTimeout(resolve, 5000));

      // 마지막 assistant 메시지가 요약이라고 가정
      const lastAssistantMsg = messages
        .filter((m) => m.role === "assistant")
        .pop();

      const summary = lastAssistantMsg?.content || "이전 대화 내용 요약";

      // 3. 압축된 새 대화 생성
      const newConvId = await createCompressedConversation(
        activeConversationId,
        summary,
        currentConv.title
      );

      // 4. 대화 목록 새로고침
      const updatedConvs = await getAllConversations();
      setConversations(updatedConvs);

      // 5. 새 대화로 전환
      setActiveConversationId(newConvId);
      const newMessages = await getMessages(newConvId);
      setMessages(newMessages);

      // 6. 메트릭 초기화
      setMetrics({
        totalInputTokens: 0,
        totalOutputTokens: 0,
        turnCount: 0,
        toolCallCount: 0,
        startedAt: Date.now(),
        currentContextTokens: 0,
      });
      // 압축으로 새 대화로 옮겨갔으니 baseline 리셋
      refreshBaselineRef.current = 0;

      pushSystem(
        `✅ 요약 완료! 새 대화 "${currentConv.title} (continued)"에서 이어갑니다. 현재 대화는 보존됩니다.`,
        "info"
      );

      logger.log(`[Compress] 대화 압축 완료: ${activeConversationId} → ${newConvId}`);
    } catch (err) {
      if (summaryTurnId) {
        turnToConvMap.current.delete(summaryTurnId);
        releaseConversationTurn(activeConversationId, summaryTurnId);
      }
      console.error("[Compress] 대화 압축 실패:", err);
      pushSystem("요약해서 새 대화로 이어가지 못했습니다: " + (err as Error).message, "error");
    } finally {
      setIsCompressing(false);
    }
  });

  // ─── Elicitation (확인 다이얼로그) ─────────────────────
  // 사용자 확인이 필요한 작업에서 호출
  const showElicitation = useStableCallback((request: Omit<ElicitationRequest, "id">): Promise<ElicitationResponse> => {
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      setElicitationRequest({ ...request, id });
      elicitationResolveRef.current = resolve;
    });
  });

  // Phase 68 (v0.6.4) — AskUserQuestion 응답 → 직전 turn 의 ToolMessage 의 toolOutput 자리에
  // K 답을 박는다. 이게 박히면 다음 turn 의 history 에 [Tool] AskUserQuestion(...) → "K 답: ..."
  // 가 짝으로 들어가 (sidecar 의 summarizeToolItem 통해), 모델이 자기 tool 호출 + K 답을
  // 명확히 매칭. CLI / Codex / REST 세 path 모두 동일 함수 거치므로 한 곳 fix 로 다 적용됨.
  // 안전:
  //   - 대상 ToolMessage 못 찾으면 silent skip (회귀 위험 0) — text-prefix 보강이 fallback
  //   - DB 영속화로 다음 turn / resume 에도 보존
  // Phase 146 — convId 를 인자로 받는다. 종전엔 queueMessageSave 가 인자 없이 불려
  //   activeConversationIdRef 로 폴백했고, K 가 답하기 전에 다른 대화창으로 옮겨 있으면
  //   그 ToolMessage 행이 엉뚱한 대화로 재기록됐다(= conversation_id 덮어쓰기).
  const patchAskToolMessageOutput = useStableCallback(
    (turnId: string, toolUseId: string, kAnswer: string, convId: string | null) => {
      // Phase 68 (v0.6.4) — primary 매칭: `${turnId}-tool-${toolUseId}` 정확 일치.
      // Phase 95 (v0.6.37) — fallback: primary 매칭 fail 시 `toolId === toolUseId` 인 가장 최근
      //   ToolMessage 매칭. sidecar 의 tool_msg_id 가 다른 포맷으로 박혔거나 id 일부 mismatch 시도
      //   K 의 답이 진짜 tool_result 로 박힘 (text-prefix fallback 안 거침). 7회 모두 fail 의
      //   root-cause cleanup.
      const targetId = `${turnId}-tool-${toolUseId}`;
      let updated: ChatMessage | null = null;
      let matchedBy: "primary" | "fallback" | null = null;
      setMessages((prev) => {
        // 1) Primary 매칭 — 정확 id
        let primaryHit = false;
        const afterPrimary = prev.map((m) => {
          if (!primaryHit && m.role === "tool" && m.id === targetId) {
            primaryHit = true;
            const next: ChatMessage = {
              ...m,
              toolOutput: kAnswer,
              status: "success" as const,
            };
            updated = next;
            matchedBy = "primary";
            return next;
          }
          return m;
        });
        if (primaryHit) return afterPrimary;

        // 2) Fallback — toolId === toolUseId 인 가장 최근 (배열 끝쪽) ToolMessage
        for (let i = prev.length - 1; i >= 0; i--) {
          const m = prev[i];
          if (m.role === "tool" && m.toolId === toolUseId) {
            const next: ChatMessage = {
              ...m,
              toolOutput: kAnswer,
              status: "success" as const,
            };
            updated = next;
            matchedBy = "fallback";
            const copy = [...prev];
            copy[i] = next;
            return copy;
          }
        }
        return prev; // 둘 다 실패
      });
      if (updated) {
        queueMessageSave(updated, convId);
        logger.log(
          `[ask_user_question] ToolMessage.toolOutput patched (tool_use_id=${toolUseId}, via=${matchedBy})`,
        );
      } else {
        logger.warn(
          `[ask_user_question] ToolMessage 못 찾음 — primary+fallback 둘 다 실패 (turnId=${turnId}, toolUseId=${toolUseId}) — text-prefix 만 작동`,
        );
      }
    },
  );

  const handleElicitationResponse = useStableCallback(async (response: ElicitationResponse) => {
    // Phase 50 — ask_user_question 답 흐름 분기. dialog id 가 "ask-..." prefix 면 모델 질문.
    const askState = askUserQuestionStateRef.current;
    const isAskUserQ =
      askState !== null && typeof response.id === "string" && response.id.startsWith(`ask-${askState.turnId}-`);

    setElicitationRequest(null);

    if (isAskUserQ && askState) {
      const currentQ = askState.questions[askState.currentIndex];
      let answerLabel: string;

      if (response.confirmed && response.selectedOption !== undefined) {
        // 옵션 id 는 "0", "1", ... — currentQ.options 의 index
        const idx = parseInt(response.selectedOption, 10);
        const opt = currentQ.options[idx];
        answerLabel = opt ? opt.label : `(옵션 ${response.selectedOption})`;
      } else {
        // cancel = K 가 자유 입력으로 직접 답함.
        //
        // Phase 67.1 (v0.6.3) — 회귀 fix:
        //   기존엔 즉시 askState=null 박아서 K 의 자유 답이 prefix 없이 그대로 새 turn 으로 갔고,
        //   모델이 자기 이전 tool 호출과 연결 못 함 ("AI 가 답을 인식 못 한다" 보고).
        //   이제 askState 를 awaitingFreeForm=true 로 보존 → 다음 handleSendMessage 진입부에서
        //   자동으로 tool_use_id 명시 prefix 박음.
        askUserQuestionStateRef.current = {
          ...askState,
          awaitingFreeForm: true,
        };
        pushSystem(
          `💬 모델 질문 "${currentQ.header}" — 직접 답을 작성해 보내세요 (다음 메시지에 자동으로 답 표시가 붙습니다)`,
          "info",
        );
        if (elicitationResolveRef.current) {
          elicitationResolveRef.current(response);
          elicitationResolveRef.current = null;
        }
        return;
      }

      askState.collectedAnswers.push({
        header: currentQ.header,
        question: currentQ.question,
        answer: answerLabel,
      });

      // 다음 질문 있으면 dialog 다시 띄움
      const nextIdx = askState.currentIndex + 1;
      if (nextIdx < askState.questions.length) {
        askState.currentIndex = nextIdx;
        const nextQ = askState.questions[nextIdx];
        // 다음 dialog 띄우는 건 mount cycle 한 번 돌고 — 50ms 후
        setTimeout(() => {
          setElicitationRequest({
            id: `ask-${askState.turnId}-${nextIdx}`,
            type: "choice",
            title: nextQ.header || "선택",
            message: nextQ.question,
            severity: "info",
            confirmLabel:
              nextIdx + 1 < askState.questions.length
                ? `다음 (${nextIdx + 1}/${askState.questions.length})`
                : "완료",
            cancelLabel: "직접 답 입력",
            options: nextQ.options.map((opt, optIdx) => ({
              id: String(optIdx),
              label: `${optIdx + 1}. ${opt.label}`,
              description: opt.description,
            })),
          });
        }, 50);
        return;
      }

      // 모든 질문 답함 — 다음 user message 로 박아 전송.
      //
      // Phase 67.1 (v0.6.3) + Phase 68 (v0.6.4) 통합 fix:
      //   - v0.6.3: replyText 자체에 강한 prefix + tool_use_id 명시 (이중 안전망)
      //   - v0.6.4: ToolMessage.toolOutput 자리에 K 의 답을 박아서 history 의 진짜 tool_result
      //     합성. buildPromptWithHistory 의 summarizeToolItem 이 [Tool] AskUserQuestion(...) →
      //     "K 답: ..." 로 묶어 prior_conversation 에 박음 → CLI / Codex / REST 모든 path 에서
      //     모델이 자기 tool 호출 + K 답을 한 쌍으로 인식.
      const summary = askState.collectedAnswers
        .map((a) => `• ${a.header}: ${a.answer}`)
        .join("\n");

      // Phase 68: ToolMessage.toolOutput 박기 (진짜 history 합성)
      patchAskToolMessageOutput(
        askState.turnId,
        askState.toolUseId,
        [
          `K 가 옵션에서 선택한 답변:`,
          summary,
        ].join("\n"),
        askState.convId ?? null,
      );

      const replyText = [
        `[K-DESKTOP-AGENT 시스템 알림]`,
        `이 메시지는 직전 turn 에서 당신(AI)이 호출한 AskUserQuestion 도구의 응답입니다.`,
        `tool_use_id: ${askState.toolUseId}`,
        `K 님이 다음 선택지를 골랐습니다 — 이 답을 기반으로 작업을 이어서 진행해 주세요. 별개의 새 요청이 아닙니다.`,
        `(같은 답이 history 의 [Tool] AskUserQuestion 의 결과 자리에도 박혀 있습니다)`,
        ``,
        summary,
      ].join("\n");
      askUserQuestionStateRef.current = null;
      pushSystem(`📨 답변 ${askState.collectedAnswers.length}개 전송: ${askState.collectedAnswers.map((a) => a.answer).join(" / ")}`, "info");
      // 즉시 새 turn 으로 보냄 — Claude 가 답 받고 continuation
      if (askState.conversationId) void handleSendMessage(replyText, [], { conversationId: askState.conversationId, mode: "steer" }).catch((err) => saveControlNotice(askState.conversationId!, String(err)));

      if (elicitationResolveRef.current) {
        elicitationResolveRef.current(response);
        elicitationResolveRef.current = null;
      }
      return;
    }

    // 기존 path — sidecar MCP 도구 확인
    try {
      await invoke("elicitation_response", {
        id: response.id,
        confirmed: response.confirmed,
      });
    } catch (err) {
      console.error("[Elicitation] 응답 전송 실패:", err);
    }

    // 로컬 Promise resolve (window.__showElicitation용)
    if (elicitationResolveRef.current) {
      elicitationResolveRef.current(response);
      elicitationResolveRef.current = null;
    }
  });

  // 전역에서 접근 가능하게 (MCP 도구에서 호출용) - window에 노출
  // 핸들러가 useStableCallback 으로 평생 동일 ref 라 deps 비워도 안전 (mount 시 1회만)
  useEffect(() => {
    (window as any).__showElicitation = showElicitation;
    (window as any).__kdaSendMessage = handleSendMessage;
    (window as any).__kdaOpenCommandPalette = () => setCommandPaletteOpen(true);
    return () => {
      delete (window as any).__showElicitation;
      delete (window as any).__kdaSendMessage;
      delete (window as any).__kdaOpenCommandPalette;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─── 전역 단축키 등록 (Phase 6) ────────────────────────
  useEffect(() => {
    let registeredK = false;
    let registeredS = false;
    let registeredP = false;

    const setupShortcuts = async () => {
      try {
        // Ctrl+Shift+Space: 창 토글 (K는 브라우저 DevTools와 충돌)
        await register("Ctrl+Shift+Space", async () => {
          logger.log("[Shortcut] Ctrl+Shift+Space triggered");
          try {
            await invoke("show_main_window");
          } catch (err) {
            console.error("[Shortcut] 창 토글 실패:", err);
          }
        });
        logger.log("[Shortcut] Ctrl+Shift+Space 등록 완료");
        registeredK = true;

        // Ctrl+Shift+S: 스크린샷 캡처 후 분석
        await register("Ctrl+Shift+S", async () => {
          logger.log("[Shortcut] Ctrl+Shift+S triggered");
          try {
            // 창 표시
            await invoke("show_main_window");
            // 전역 함수로 메시지 전송 (App 컴포넌트에서 노출)
            if ((window as any).__kdaSendMessage) {
              (window as any).__kdaSendMessage("현재 화면을 스크린샷으로 캡처해서 분석해줘");
            }
          } catch (err) {
            console.error("[Shortcut] 스크린샷 분석 실패:", err);
          }
        });
        logger.log("[Shortcut] Ctrl+Shift+S 등록 완료");
        registeredS = true;

        // Ctrl+Shift+P: 명령 팔레트 열기
        await register("Ctrl+Shift+P", async () => {
          logger.log("[Shortcut] Ctrl+Shift+P triggered");
          try {
            await invoke("show_main_window");
            if ((window as any).__kdaOpenCommandPalette) {
              (window as any).__kdaOpenCommandPalette();
            }
          } catch (err) {
            console.error("[Shortcut] 명령 팔레트 실패:", err);
          }
        });
        logger.log("[Shortcut] Ctrl+Shift+P 등록 완료");
        registeredP = true;
      } catch (err) {
        console.error("[Shortcut] 전역 단축키 등록 실패:", err);
      }
    };

    setupShortcuts();

    return () => {
      if (registeredK) unregister("Ctrl+Shift+Space").catch(console.error);
      if (registeredS) unregister("Ctrl+Shift+S").catch(console.error);
      if (registeredP) unregister("Ctrl+Shift+P").catch(console.error);
    };
  }, []);

  // 자식 memo 가 깨지지 않도록 inline arrow 대신 안정 ref 사용.
  // setSettingsOpen / setCommandPaletteOpen 자체는 React가 안정 ref 보장하지만,
  // (() => setSettingsOpen(true)) 같이 한 번 감싸면 매 렌더 새 함수가 됨.
  const openSettings = useStableCallback(() => setSettingsOpen(true));
  // v0.7.86 UI 6단계 (o2) — 사이드바 하단 [다시 연결]: 설정 › 런타임의 재기동과 같은 reload_sidecar.
  // 진행 중인 응답이 있으면 끊기므로 한 번 묻는다.
  const handleReconnectTools = useStableCallback(async () => {
    if (streamingConvIds.size > 0 && !window.confirm("진행 중인 응답이 있어요. 실행 엔진을 다시 시작하면 끊깁니다. 다시 연결할까요?")) return;
    try {
      await invoke("reload_sidecar");
    } catch (err) {
      console.error("reload_sidecar failed:", err);
      alert("다시 연결하지 못했어요. 설정 › 런타임에서 확인해 주세요.");
    }
  });
  const handleExportActiveConversation = useStableCallback(() => { void exportConversationToFile(activeConversationId); });
  // v0.7.86 UI 3단계 — 헤더 칩에서 특정 설정 탭으로 바로 이동
  const openSettingsAi = useStableCallback(() => { try { localStorage.setItem("kda_active_settings_tab", "ai"); } catch { /* ignore */ } setSettingsOpen(true); });
  const openSettingsSafety = useStableCallback(() => { try { localStorage.setItem("kda_active_settings_tab", "safety"); } catch { /* ignore */ } setSettingsOpen(true); });
  const closeSettings = useStableCallback(() => { setSettingsOpen(false); setSettingsFocus(null); });
  const closeCommandPalette = useStableCallback(() => setCommandPaletteOpen(false));
  // v0.7.86 UI 9단계 — 명령 팔레트: 설정 섹션 앵커로 이동 · 새 폴더 · 패널 열기 (두 배치 공통, 패널은 배치별)
  const [settingsFocus, setSettingsFocus] = useState<{ id: string; nonce: number } | null>(null);
  const openSettingsSection = useStableCallback((id: string) => {
    setSettingsFocus({ id, nonce: Date.now() });
    setSettingsOpen(true);
  });
  const handlePaletteNewFolder = useStableCallback(() => {
    const name = window.prompt("새 폴더 이름", "")?.trim();
    if (name) void handleCreateFolder(name, null);
  });
  const handlePaletteOpenPanel = useStableCallback((panel: Exclude<RightPanel, null>) => {
    if (panel === "preview") setSidePanelOpen(true);
    else if (isO2) setRightPanel(panel);
  });
  const paletteSearchConversations = useStableCallback((q: string) => handleSearchConversations(q));
  const paletteSessionRefresh = useStableCallback(() => { void triggerSessionRefresh(); });
  const paletteCompressContext = useStableCallback(() => { void handleCompressContext(); });
  const paletteHardStop = useStableCallback(() => { void handleHardStop(); });
  const paletteSelectConversation = useStableCallback((id: string) => { void handleSelectConversation(id); });

  const tickDotTimedJobs = useStableCallback(async () => {
    if (!workspaceReadyRef.current || recoveringExecutionRef.current) return;
    const grant = dotScheduleGrant();
    if (!grant) return;
    const scope = await invoke<{ enabled: boolean; session: string; conversationId: string }>("dot_bridge_info");
    if (!scope.enabled || scope.conversationId !== "*" || dotScheduleGrant() !== grant) return;
    const now = Date.now();
    const rows = await dotTimedJobsDue(grant, now);
    const control = conversationTurnGateRef.current;
    for (const row of rows) {
      const id = row.conversationId;
      const allow = () => dotScheduleGrant() === grant && !recoveringExecutionRef.current &&
        !control.allPaused && !control.paused.has(id) && !dotMovesInFlight.current.has(id) &&
        askUserQuestionStateRef.current?.conversationId !== id &&
        !codexElicitations.some(e => e.conversation_id === id && e.expiresAt > Date.now());
      if (!allow() || !control.canAutoRun(id) || control.queues.has(id)) continue;
      if (!await claimDotTimedJob(row, Date.now())) continue;
      if (!allow() || !control.canAutoRun(id) || control.queues.has(id)) {
        await finishDotTimedJob(row.id,"blocked"); break;
      }
      let submitted: string | undefined;
      try {
        await handleSendMessage(row.text, [], { conversationId:id, mode:"queue",
          scoped:{ projectId:row.projectId, session:scope.session, createdAt:row.createdAt,
            expiresAt:Date.now()+15_000, stillAllowed:allow, submitted:turn => {submitted=turn;} } });
      } finally {
        await finishDotTimedJob(row.id,submitted ? "submitted" : "unknown",submitted);
      }
      break;
    }
  });
  useEffect(() => {
    let busy = false;
    const timer = window.setInterval(() => {
      if (busy) return;
      busy = true;
      void tickDotTimedJobs().catch(() => { /* a claimed job is never replayed */ }).finally(() => { busy = false; });
    }, 5000);
    return () => clearInterval(timer);
  }, [tickDotTimedJobs]);

  const assistantHandlers: VoiceHandlers = {
    scoped: async r => {
      const id = r.conversationId;
      const projectId = r.projectId;
      const expiresAt = r.createdAt + 15000;
      if (r.action === "list_projects" || r.action === "list_conversations") {
        const page = r.page ?? 0;
        if (id !== "" || !Number.isSafeInteger(page) || page < 0 || page > 1000 ||
            (r.action === "list_projects" ? projectId !== "" : !projectId)) throw Error("invalid inventory request");
        return { state: "listed", ...(await listDotProjectLabels(projectId ?? "", page)) };
      }
      const checkPermission = async (key: string) => {
        if (!dotOperationAllowed(key)) throw Error("Operation is not enabled in O2");
        const scope = await invoke<{ enabled: boolean; session: string; conversationId: string }>("dot_bridge_info");
        if (!scope.enabled || scope.session !== r.session || scope.conversationId !== "*" ||
            Date.now() >= expiresAt || !dotOperationAllowed(key)) throw Error("Project connection revoked or expired");
      };
      if (["root_list", "root_status", "root_send", "root_stop", "root_rename", "root_move"].includes(r.action)) {
        const rootAllowed = () => dotOperationAllowed(DOT_ROOT_PERMISSION);
        if (projectId !== "" || (r.action === "root_list" ? id !== "" :
            !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)))
          throw Error("Exact folderless conversation required");
        await checkPermission(DOT_ROOT_PERMISSION);
        if (r.action === "root_list") {
          const page = r.page ?? 0;
          if (!Number.isSafeInteger(page) || page < 0 || page > 1000) throw Error("Invalid page");
          return {state:"listed",...(await listDotRootConversations(page))};
        }
        const checkRoot = async () => {
          if ((await getConversationFolderState(id))?.folderId !== null || Date.now() >= expiresAt ||
              !rootAllowed() || dotMovesInFlight.current.has(id))
            throw Error("Conversation no longer belongs to root, or command expired");
        };
        await checkRoot();
        const control = conversationTurnGateRef.current;
        if (r.action === "root_status") {
          const run = control.isActive(id) ? control.runs.get(id) : undefined;
          return {state:run?.state ?? "idle",projectId:null,conversationId:id,turnId:run?.turnId ?? null,
            paused:control.allPaused || control.paused.has(id),queued:control.queues.get(id)?.length ?? 0};
        }
        if (r.action === "root_rename") {
          if (!r.expectedName?.trim() || !r.newName || r.newName.trim() !== r.newName ||
              !dotLabelWritesAllowed()) throw Error("Root label edits are disabled or input is invalid");
          await checkPermission(DOT_ROOT_PERMISSION);
          if (!dotLabelWritesAllowed()) throw Error("Root label edits were disabled");
          await renameDotRootConversation(id,r.expectedName,r.newName);
          setConversations(prev => prev.map(c => c.id === id && (c.folderId ?? null) === null ? {...c,title:r.newName!} : c));
          return {state:"renamed",projectId:null,conversationId:id,name:r.newName};
        }
        if (r.action === "root_move") {
          const dest = r.destination;
          if (!dest || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(dest)) throw Error("Exact destination folder required");
          await checkPermission(DOT_STRUCTURE_PERMISSION);
          await checkPermission(DOT_ROOT_PERMISSION);
          await checkRoot();
          if (!dotOperationAllowed(DOT_STRUCTURE_PERMISSION) || control.isActive(id) || control.queues.has(id))
            throw Error("Move not allowed while the conversation is active or queued");
          dotMovesInFlight.current.add(id);
          try {
            await moveDotOrganizationTarget("conversation",id,"",dest);
            const moved = (await getAllConversations()).find(c => c.id === id);
            if (!moved) throw Error("Moved row could not be reread");
            setConversations(prev => prev.map(c => c.id === id ? {...c,folderId:moved.folderId,
              lastAttachedFolderId:moved.lastAttachedFolderId,position:moved.position} : c));
          } finally { dotMovesInFlight.current.delete(id); }
          return {state:"moved",id,destination:dest};
        }
        if (r.action === "root_stop") {
          if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(r.expectedTurnId ?? ""))
            throw Error("Exact running turn required");
          await checkPermission(DOT_ROOT_PERMISSION);
          await checkRoot();
          await requestConversationStop(id,r.expectedTurnId);
          return {state:"stopped",turnId:r.expectedTurnId};
        }
        if (r.action !== "root_send" || r.mode !== "queue" || !r.text?.trim()) throw Error("Invalid root start");
        let turnId: string | undefined;
        await handleSendMessage(r.text,[],{conversationId:id,mode:"queue",scoped:{
          projectId:null,session:r.session,createdAt:r.createdAt,expiresAt,stillAllowed:rootAllowed,
          submitted:turn => {turnId=turn;},
        }});
        if (!turnId) throw Error("No engine submission confirmed; do not retry automatically");
        return {state:"submitted",turnId};
      }
      if (r.action === "create_folder" || r.action === "create_conversation") {
        const name = r.newName;
        const folder = r.action === "create_folder";
        if (!name || name.trim() !== name || !name.trim() || id !== "" || (!folder && !projectId))
          throw Error("Invalid creation target");
        await checkPermission(DOT_STRUCTURE_PERMISSION);
        await createDotOrganizationTarget(folder ? "folder" : "conversation", r.id, projectId ?? "", name);
        if (folder) await refreshFolders();
        else {
          // Refresh the new row only. Never replace concurrent in-memory work or the selected tab.
          const created = (await getAllConversations()).find(c => c.id === r.id);
          if (!created) throw Error("Created row could not be reread");
          setConversations(prev => prev.some(c => c.id === created.id) ? prev : [created, ...prev]);
          conversationTurnGateRef.current.tracked.add(created.id);
          syncControl();
        }
        return { state: "created", id: r.id };
      }
      if (!projectId) throw Error("exact project required");
      if (r.action === "schedule_list" || r.action === "schedule_once" || r.action === "schedule_repeat" || r.action === "schedule_cancel" || r.action === "schedule_cancel_series") {
        if (!id || (r.action !== "schedule_cancel" && r.action !== "schedule_cancel_series" && (await getConversationFolderState(id))?.folderId !== projectId) ||
            Date.now() >= expiresAt) throw Error("Project binding changed or expired");
        if (r.action === "schedule_list") return { state:"listed", ...(await listDotTimedJobs(projectId,id,r.page ?? 0)) };
        const grant = dotScheduleGrant();
        if (!grant) throw Error("Timed jobs are not enabled in O2");
        const scope = await invoke<{ enabled:boolean; session:string; conversationId:string }>("dot_bridge_info");
        if (!scope.enabled || scope.session !== r.session || scope.conversationId !== "*" ||
            Date.now() >= expiresAt || dotScheduleGrant() !== grant) throw Error("Project connection revoked or expired");
        if (r.action === "schedule_cancel_series") {
          if (!r.scheduleId) throw Error("Exact schedule series ID required");
          const cancelled = await cancelDotRepeatingJobs(r.scheduleId,projectId,id);
          return {state:"series_cancelled",id:r.scheduleId,cancelled};
        }
        if (r.action === "schedule_cancel") {
          if (!r.scheduleId) throw Error("Exact schedule ID required");
          await cancelDotTimedJob(r.scheduleId,projectId,id);
          return { state:"schedule_cancelled", id:r.scheduleId };
        }
        if (r.dueAt === undefined || !validDotDueTime(r.dueAt) || !r.text?.trim()) throw Error("Invalid timed job");
        const row={id:r.id,projectId,conversationId:id,grant,dueAt:r.dueAt,text:r.text,createdAt:r.createdAt};
        if (r.action === "schedule_repeat") {
          if (!r.cadence || r.occurrenceCount === undefined) throw Error("Exact interval and count required");
          await createDotRepeatingJobs(row,r.cadence,r.occurrenceCount);
          return {state:"series_scheduled",id:r.id,firstDueAt:r.dueAt,cadence:r.cadence,count:r.occurrenceCount};
        }
        await createDotTimedJob(row);
        return {state:"scheduled",id:r.id,dueAt:r.dueAt};
      }
      if (r.action === "move_folder" || r.action === "move_conversation") {
        const folder = r.action === "move_folder";
        const expected = folder ? r.expectedParent : projectId;
        const dest = r.destination;
        if (expected === undefined || dest === undefined || expected === dest || (folder ? id !== "" : !id))
          throw Error("Invalid move targets");
        await checkPermission(DOT_STRUCTURE_PERMISSION);
        if (folder) {
          await moveDotOrganizationTarget("folder", projectId, expected, dest);
          await refreshFolders();
        } else {
          const control = conversationTurnGateRef.current;
          if (dotMovesInFlight.current.has(id) || control.isActive(id) || control.queues.has(id))
            throw Error("Conversation has an active or queued task");
          dotMovesInFlight.current.add(id);
          try {
            await moveDotOrganizationTarget("conversation", id, expected, dest);
            const moved = (await getAllConversations()).find(c => c.id === id);
            if (!moved) throw Error("Moved row could not be reread");
            setConversations(prev => prev.map(c => c.id === id ? { ...c, folderId: moved.folderId,
              lastAttachedFolderId: moved.lastAttachedFolderId, position: moved.position } : c));
          } finally { dotMovesInFlight.current.delete(id); }
        }
        return { state: "moved", id: folder ? projectId : id, destination: dest || null };
      }
      if (r.action === "queue_list" || r.action === "queue_pause" || r.action === "queue_resume" || r.action === "queue_cancel") {
        if (!workspaceReadyRef.current) throw Error("O2 queue has not loaded");
        if (r.action !== "queue_list") await checkPermission(DOT_QUEUE_PERMISSION);
        if ((await getConversationFolderState(id))?.folderId !== projectId || Date.now() >= expiresAt)
          throw Error("Project binding changed or expired");
        if (r.action !== "queue_list") {
          await checkPermission(DOT_QUEUE_PERMISSION);
          if ((await getConversationFolderState(id))?.folderId !== projectId || Date.now() >= expiresAt ||
              !dotOperationAllowed(DOT_QUEUE_PERMISSION) || dotMovesInFlight.current.has(id))
            throw Error("Project binding changed or expired");
        }
        const control = conversationTurnGateRef.current;
        const queue = control.queues.get(id) ?? [];
        if (r.action === "queue_list") return { state: "listed", paused: control.paused.has(id), allPaused: control.allPaused,
          queue: queue.map(q => ({ id: q.id, queuedAt: q.queuedAt, mode: q.mode })) };
        if (r.action === "queue_cancel") {
          if (!queue.some(q => q.id === r.expectedQueueId)) throw Error("Queue item no longer exists");
          control.remove(id, r.expectedQueueId!);
          draftSendSettingsRef.current.delete(r.expectedQueueId!);
          syncControl();
          await workspaceWritesRef.current;
          return { state: "queue_item_cancelled", id: r.expectedQueueId };
        }
        if ((queue[0]?.id ?? "") !== r.expectedQueueId) throw Error("Queue head changed");
        if (r.action === "queue_pause") {
          control.pause(id); syncControl(); await workspaceWritesRef.current; return { state: "queue_paused" };
        }
        if (control.allPaused || !control.paused.has(id) || control.isActive(id) ||
            askUserQuestionStateRef.current?.conversationId === id ||
            codexElicitations.some(q => q.conversation_id === id && Date.now() < q.expiresAt))
          throw Error("Queue is not resumable, or an approval is pending");
        resumeConversationQueue(id);
        await workspaceWritesRef.current;
        return { state: "queue_resumed" }; // This is not an engine-start receipt.
      }
      if (r.action === "set_pin") {
        const { expectedPinned, pinned } = r;
        if (!dotLabelWritesAllowed() || typeof expectedPinned !== "boolean" || typeof pinned !== "boolean" || !id)
          throw Error("pin edits are not allowed or the input is invalid");
        const scope = await invoke<{ enabled: boolean; session: string; conversationId: string }>("dot_bridge_info");
        if (!scope.enabled || scope.session !== r.session || scope.conversationId !== "*" ||
            Date.now() >= expiresAt || !dotLabelWritesAllowed()) throw Error("Project connection revoked or expired");
        await setDotConversationPin(projectId, id, expectedPinned, pinned);
        setConversations(prev => prev.map(c => c.id === id && c.folderId === projectId ? { ...c, isFavorite: pinned } : c));
        return { state: "pin_updated", projectId, conversationId: id, pinned };
      }
      if (r.action === "rename_conversation" || r.action === "rename_folder") {
        if (!dotLabelWritesAllowed()) throw Error("O2 label writes are not enabled");
        const folderOnly = r.action === "rename_folder";
        const { expectedName, newName } = r;
        if (!expectedName || !newName || !newName.trim() || newName.trim() !== newName ||
            (folderOnly ? id !== "" : !id)) throw Error("invalid label request");
        const scope = await invoke<{ enabled: boolean; session: string; conversationId: string }>("dot_bridge_info");
        if (!scope.enabled || scope.session !== r.session || scope.conversationId !== "*" || Date.now() >= expiresAt)
          throw Error("Project connection revoked, changed, or expired; no rename performed");
        if (!dotLabelWritesAllowed()) throw Error("O2 label writes were disabled");
        await renameProjectLabel({ projectId, ...(folderOnly ? {} : { conversationId: id }) }, expectedName, newName);
        if (folderOnly) setFolders(prev => prev.map(f => f.id === projectId ? { ...f, name: newName } : f));
        else setConversations(prev => prev.map(c => c.id === id && c.folderId === projectId ? { ...c, title: newName } : c));
        return { state: "renamed", projectId, conversationId: folderOnly ? null : id, name: newName };
      }
      await buildFolderContext(id, { allowAttachments: false, automated: true, expectedFolderId: projectId });
      // Re-read membership after loading the project metadata; never use activeConversationId.
      if ((await getConversationFolderState(id))?.folderId !== projectId || Date.now() >= expiresAt) throw Error("project request expired or changed");
      const control = conversationTurnGateRef.current;
      const run = control.isActive(id) ? control.runs.get(id) : undefined;
      if (r.action === "status") return { projectId, conversationId: id, turnId: run?.turnId ?? null,
        state: run?.state ?? "idle", paused: control.allPaused || control.paused.has(id),
        queued: control.queues.get(id)?.length ?? 0 };
      if (r.action === "stop" && r.expectedTurnId) {
        const scope = await invoke<{ enabled: boolean; session: string; conversationId: string }>("dot_bridge_info");
        if (!scope.enabled || scope.session !== r.session || scope.conversationId !== "*" || Date.now() >= expiresAt) {
          throw Error("project connection revoked, changed, or expired; no stop performed");
        }
        await requestConversationStop(id, r.expectedTurnId);
        return { state: "stopped", turnId: r.expectedTurnId };
      }
      if (r.action !== "send" || r.mode !== "queue" || !r.text?.trim()) throw Error("invalid project operation");
      let turnId: string | undefined;
      await handleSendMessage(r.text, [], { conversationId: id, mode: "queue",
        scoped: { projectId, session: r.session, createdAt: r.createdAt, expiresAt, submitted: turn => { turnId = turn; } } });
      if (!turnId) throw Error("no engine submission confirmed; do not retry automatically");
      return { state: "submitted", turnId };
    },
    stopAll: async () => { await handleHardStop(); },
    canSend: r => r.createdAt > Math.max(dotGlobalStopAtRef.current, dotStoppedAtRef.current.get(r.conversationId) ?? 0),
    status: async id => {
      const control = conversationTurnGateRef.current;
      const page = id === activeConversationIdRef.current ? messagesRef.current : (await getMessagesForView(id)).messages;
      const answers = page.filter(m => m.role === "assistant");
      const answer = answers[answers.length - 1];
      return { conversationId: id, run: control.runs.get(id) ?? null,
        approvalPending: codexElicitations.some(r => r.conversation_id === id && Date.now() < r.expiresAt),
        paused: control.paused.has(id) || control.allPaused,
        queued: control.queues.get(id)?.length ?? 0,
        latestAssistant: answer ? { id: answer.id, timestamp: answer.timestamp,
          streaming: !!answer.streaming, text: answer.content.slice(-8000) } : null };
    },
    send: (id, text, mode) => handleSendMessage(text, [], { conversationId: id, mode }),
    stop: async id => {
      await stopConversation(id);
      const control = conversationTurnGateRef.current;
      if (control.isActive(id) || !control.paused.has(id)) throw new Error("작업 정지 확인 실패. 실제 상태를 조회하세요.");
    },
  };

  // v0.7.86 UI 4단계 — 헤더 작업 칩과 슬라이드오버 '작업' 탭이 같은 props 를 쓴다.
  const taskPanelProps = {
    tracked: [...conversationTurnGateRef.current.tracked],
    runs: [...conversationTurnGateRef.current.runs.values()],
    queues: conversationTurnGateRef.current.queues,
    paused: conversationTurnGateRef.current.paused,
    allPaused: conversationTurnGateRef.current.allPaused,
    conversations,
    onSelect: handleSelectConversation,
    onStop: stopConversation,
    onStopAll: handleHardStop,
    onNew: () => { void handleNewConversation(); },
    onAdd: (id: string) => { conversationTurnGateRef.current.tracked.add(id); syncControl(); },
    onClose: (id: string) => { if (conversationTurnGateRef.current.forget(id)) syncControl(); },
    onRecover: () => setControlConfirmation({ kind: "recover" }),
    recovering: recoveringExecution,
    onResume: resumeConversationQueue,
    onResumeAutomation: () => { conversationTurnGateRef.current.allPaused = false; autoResumeManualStoppedRef.current = false; localStorage.removeItem(LS_AUTO_RESUME_MANUAL_STOPPED); syncControl(); },
  };
  const showRecoverableTasksAlert = () => {
    const summary = recoverableTasks
      .map((t) => {
        const age = Math.round((Date.now() - t.updated_at) / 60000);
        return `• [${t.kind}] ${t.title ?? "(제목 없음)"}  — ${age}분 전 마지막 evidence (conv=${t.conversation_id ?? "없음"})`;
      })
      .join("\n");
    alert(`복구 가능한 작업 목록:\n\n${summary}\n\n각 작업의 대화를 선택해서 직접 이어가세요. 자동 resume 은 다음 phase 에서 지원 예정.`);
  };
  const discardRecoverableTasks = async () => {
    if (!confirm(`${recoverableTasks.length}개 작업을 모두 "버림" 으로 mark 합니다 (DB 에서 status='abandoned'). 진행할까요?`)) return;
    for (const t of recoverableTasks) {
      try {
        await discardLongTask(t.id);
      } catch (e) {
        logger.warn(`[RecoveryBanner] discard 실패 id=${t.id}: ${e}`);
      }
    }
    setRecoverableTasks([]);
  };

  // v0.7.86 UI 5단계 — MetricsPanel 해체(o2): 같은 값을 입력창 링 · 세션·사용량 탭 · 헤더 주의 칩이 나눠 쓴다.
  const activeRateLimit = mockupFixture ? mockupFixture.panel.rateLimit :
    activeProvider === "codex" ? rateLimitCodex : activeProvider === "claude" ? rateLimitAnthropic : null;
  const activeCodexUsageError = activeProvider === "codex" ? codexUsageError : null;
  const rateLimitWarnings = ([["5시간", activeRateLimit?.primary], ["주간", activeRateLimit?.secondary]] as const)
    .filter(([, w]) => typeof w?.used_pct === "number" && w.used_pct >= 80)
    .map(([label, w]) => `${label} 한도 ${Math.round(w!.used_pct!)}%`);
  // 링·넛지는 memo 된 Composer 로 들어가므로 스트리밍 델타마다 새 엘리먼트가 생기지 않게 고정한다.
  // fidB — DEV 픽스처는 목업 값(gpt-5 · 200K)으로 분모를 덮는다. 배포 빌드에선 mockupFixture 가 항상 null.
  const ctxMax = mockupFixture?.panel.maxContextTokens ?? currentModelMaxTokens;
  const fixturePreviewResult = useMemo(() => (mockupFixture ? { text: mockupFixture.panel.preview.text } : undefined), [mockupFixture]);
  const composerContext = useMemo(() => !isO2 ? undefined : (
    <ContextRing
      metrics={metrics}
      maxContextTokens={ctxMax}
      estimatedContextTokens={estimatedContextTokens}
      onManualRefresh={triggerSessionRefresh}
      onCompressContext={handleCompressContext}
      isCompressing={isCompressing}
      hasUsageError={!!activeCodexUsageError}
      onOpenSessionPanel={() => setRightPanel("session")}
    />
  ), [isO2, metrics, ctxMax, estimatedContextTokens, triggerSessionRefresh, handleCompressContext, isCompressing, activeCodexUsageError]);
  const composerNudge = useMemo(() => !isO2 ? undefined : (
    <ContextNudge
      metrics={metrics}
      maxContextTokens={ctxMax}
      estimatedContextTokens={estimatedContextTokens}
      onManualRefresh={triggerSessionRefresh}
    />
  ), [isO2, metrics, ctxMax, estimatedContextTokens, triggerSessionRefresh]);
  const usageProps = {
    metrics,
    mcpConnected: mcpState.connected,
    currentModel: mockupFixture?.panel.model ?? currentModelLabel,
    maxContextTokens: ctxMax,
    maxContextSource: mockupFixture?.panel.maxContextSource ?? currentModelMaxTokensInfo.source,
    estimatedContextTokens: mockupFixture ? Math.round(mockupFixture.panel.metrics.maxTurnContextTokens! * 0.97) : estimatedContextTokens,
    onManualRefresh: triggerSessionRefresh,
    onCompressContext: handleCompressContext,
    isCompressing,
    rateLimit: activeRateLimit,
    codexUsageError: activeCodexUsageError,
    codexUsageRawPayload: activeProvider === "codex" ? codexUsageRawPayload : null,
    onRetryCodexUsage: pollCodexUsage,
  };

  return (
    <div className={`app${sidebarRail ? " app--sidebar-rail" : ""}${sidebarOverlay ? " app--sidebar-overlay" : ""}`}>
      <UpdateChecker />
      {/* Phase 38 (v0.5.26) — 사이드바 폭 조절 handle. Sidebar 우측 가장자리, drag 로 200~600px
          v0.7.86 UI 6단계 — o2 레일·오버레이일 땐 숨기고, o2 에선 더블클릭하면 레일로 접는다 */}
      {!sidebarRail && !sidebarOverlay && (
        <SidebarResizer width={sidebarWidth} onChange={setSidebarWidth} onCollapse={isO2 ? toggleSidebarRail : undefined} />
      )}

      {controlConfirmation && <ActionConfirmation
        title="실행 엔진 복구"
        detail="실행 엔진을 강제 종료하고 재시작합니다. 다른 대화의 실행도 모두 중단됩니다. 대화와 예약은 보존하고 자동 실행은 보류합니다. 분리된 외부 작업은 계속될 수 있습니다."
        confirmLabel="모든 대화 실행 중단 후 복구"
        onCancel={() => setControlConfirmation(null)}
        onConfirm={() => {
          setControlConfirmation(null);
          void recoverExecution();
        }} />}
      <Sidebar
        conversations={conversations}
        folders={folders}
        activeConversationId={activeConversationId}
        onSelectConversation={handleSelectConversation}
        onNewConversation={handleNewConversation}
        onDeleteConversation={handleDeleteConversation}
        onRenameConversation={handleRenameConversation}
        onRefreshConversations={refreshConversations}
        // Phase 32 — folder tree
        onCreateFolder={handleCreateFolder}
        onRenameFolder={handleRenameFolder}
        onDeleteFolder={handleDeleteFolder}
        onMoveFolder={handleMoveFolder}
        onSetFolderColor={handleSetFolderColor}
        onSetFolderIcon={handleSetFolderIcon}
        onEditFolderInstructions={handleEditFolderInstructions}
        onMoveConversationToFolder={handleMoveConversationToFolder}
        onToggleFavorite={handleToggleFavorite}
        onSetConversationColor={handleSetConversationColor}
        onSetConversationIcon={handleSetConversationIcon}
        onSearchConversations={handleSearchConversations}
        onRefreshFolders={refreshFolders}
        mcpConnected={mcpState.connected}
        onOpenSettings={openSettings}
        streamingConvIds={streamingConvIds}
        onOpenLibrary={handleOpenLibrary}
        onSetConversationProvider={handleSetConversationProvider}
        onSetConversationModel={handleSetConversationModel}
        rail={sidebarRail}
        onToggleRail={toggleSidebarRail}
        taskCount={[...conversationTurnGateRef.current.runs.values()].filter((r) => r.state === "running" || r.state === "stopping").length}
        taskQueued={[...conversationTurnGateRef.current.queues.values()].reduce((n, q) => n + q.length, 0)}
        tasksPaused={conversationTurnGateRef.current.allPaused}
        onOpenTasks={isO2 ? () => toggleRightPanel("tasks") : undefined}
        onReconnectTools={isO2 ? handleReconnectTools : undefined}
      />

      <MainChat
        // v0.7.86 UI 3단계 — 헤더 정보 (실제 대화 제목 · 엔진 · 폴더 · 주의 칩 · 안전 칩 설정 바로가기)
        title={conversations.find((c) => c.id === activeConversationId)?.title}
        // 대화에 엔진이 고정돼 있으면 그 엔진을 보여 준다(전송도 그 엔진으로 감). 모델은 그 엔진 기본값.
        engineLabel={(() => {
          if (mockupFixture) return mockupFixture.engineLabel;
          const pin = conversations.find((c) => c.id === activeConversationId)?.provider;
          return pin && pin !== activeProvider ? `${providerLabel(pin)} · 이 대화 고정` : `${providerLabel(activeProvider)} · ${currentModelLabel}`;
        })()}
        folderLabel={(() => {
          const fid = conversations.find((c) => c.id === activeConversationId)?.folderId;
          if (!fid) return undefined;
          // fidA (o2) — 목업처럼 상위 폴더까지 '업무 / 디자인' (classic 헤더는 폴더를 그리지 않음)
          const names: string[] = [];
          const seen = new Set<string>();
          for (let cur: string | null | undefined = fid; cur && !seen.has(cur); ) {
            seen.add(cur);
            const f = folders.find((x) => x.id === cur);
            if (!f) break;
            names.unshift(f.name);
            cur = f.parentId;
          }
          return names.length ? names.join(" / ") : undefined;
        })()}
        conversationProvider={activeConversationId ? (conversations.find((c) => c.id === activeConversationId)?.provider ?? null) : undefined}
        onSetConversationProvider={isO2 && activeConversationId ? (p) => { void handleSetConversationProvider(activeConversationId, p); } : undefined}
        onEditFolderInstructions={(() => {
          const fid = conversations.find((c) => c.id === activeConversationId)?.folderId;
          return isO2 && fid ? () => { void handleEditFolderInstructions(fid); } : undefined;
        })()}
        warnings={mockupFixture?.warnings ?? [
          ...(mcpState.connected ? [] : ["도구 연결 끊김"]),
          ...(activeCodexUsageError ? ["Codex 사용량 조회 오류"] : []),
          ...rateLimitWarnings,
        ]}
        onOpenEngineSettings={openSettingsAi}
        onOpenSafetySettings={openSettingsSafety}
        // v0.7.49 — 대기/정체 배너는 채팅창 안(입력창 위)에 그린다. 종전엔 .app 그리드의
        // 직계 자식(grid-area 없음)이라 암묵 행을 만들어 왼쪽 아래에 끼고 채팅창 높이를 줄였다.
        // v0.7.86 UI 2단계 — 알림 띠를 공통 <Notice> 로 통일. 조건식·핸들러·className·role 은 그대로.
        // (복구 가능한 작업 배너는 화면 위 fixed 오버레이였는데 제목을 가려서 이 띠로 옮김)
        notices={<NoticeStack>
        {recoverableTasks.length > 0 && (
          <Notice tone="warn" className="recovery-notice" role="status"
            onClose={() => setRecoverableTasks([])} closeLabel="배너만 숨김 — DB 의 row 는 그대로 유지"
            actions={<Fragment>
              {/* v0.7.86 UI 4단계 — o2: [상세] 는 슬라이드오버 '작업' 탭의 '복구 가능한 작업' 목록을 연다. classic: 예전 alert */}
              <Button size="sm" className="recovery-detail" onClick={() => { if (isO2) setRightPanel("tasks"); else showRecoverableTasksAlert(); }}>상세</Button>
              <Button size="sm" variant="ghost" onClick={() => { void discardRecoverableTasks(); }}>모두 버림</Button>
            </Fragment>}>
            <strong>복구 가능한 작업 {recoverableTasks.length}개</strong>
            <span className="ui-notice__meta"> · 이전 세션에서 끊긴 긴 작업 (정상 종료 신호 없음)</span>
          </Notice>
        )}
        {workspaceSaveError && <Notice tone="danger" role="alert" className="task-automation-paused">작업 목록·예약 저장 실패 · 재시작 전 저장 공간과 로그를 확인해 주세요.</Notice>}
        {([...conversationTurnGateRef.current.runs.values()].some(r => r.state === "stopping" && r.stopError) || recoveringExecution) &&
          <Notice tone="danger" role="alert" className="task-automation-paused"
            actions={<Button size="sm" variant="danger" disabled={recoveringExecution} onClick={() => setControlConfirmation({ kind: "recover" })}>실행 엔진 복구</Button>}>
            {recoveringExecution ? "실행 엔진 복구 중 · 자동 실행 보류" : "정지 확인이 지연됩니다. 앱 안에서 실행 엔진을 복구할 수 있습니다."}
          </Notice>}
        {/* fidA — o2 는 목업의 한 줄 띠(TaskWatchNotice), classic 은 아래 예전 띠 */}
        {isO2 && visibleTaskWatchWaiting.length > 0 && (
          <TaskWatchNotice items={visibleTaskWatchWaiting} labelFor={watchBlockLabel} error={taskWatchResolveError}
            onResolve={(w) => { void resolveTaskWatchWaiting(w); }} onDismiss={dismissTaskWatchWaiting} />
        )}
        {!isO2 && visibleTaskWatchWaiting.length > 0 && (
          <Notice tone="warn" role="status" className="task-watch-waiting"
            onClose={dismissTaskWatchWaiting} closeLabel="이 알림 숨김 · 작업 감시는 계속됨">
            <strong>이 대화의 작업 결과 확인 대기 {visibleTaskWatchWaiting.length}건</strong>
            {visibleTaskWatchWaiting.slice(0, 3).map((w) => (
              <div key={w.id} className="ui-notice__row">
                {w.title} · {watchBlockLabel(w.reason)}
                {w.resolvable && (
                  <Button size="sm" className="task-watch-resolve" style={{ marginLeft: 8 }}
                    onClick={() => { void resolveTaskWatchWaiting(w); }}
                    title="결과를 확인했으면 이 감시 기록을 보관 폴더(task-watch/archive/resolved)로 옮깁니다 · 삭제하지 않음">확인 완료</Button>
                )}
              </div>
            ))}
            {taskWatchResolveError && <div role="alert" className="ui-notice__error">보관 실패: {taskWatchResolveError}</div>}
          </Notice>
        )}
        {/* Phase 121 (v0.6.76) — dead-stream 워치독 배너. 비파괴적: 자동 중단 안 함. */}
        {isStreaming && streamStalled && (
          <Notice tone="warn" className="stream-stall-notice"
            onClose={() => setStreamStalled(false)} closeLabel="배너만 숨김 — 작업은 계속 진행"
            actions={<Button size="sm" variant="danger" onClick={() => { void handleInterrupt(); }}>■ 정지</Button>}>
            응답이 90초 넘게 멈춰 있어요. 아직 긴 작업 중일 수도 있지만, 멈춘 것 같으면 정지하고 다시 시도하세요.
          </Notice>
        )}
        </NoticeStack>}
        activityPanel={<><MobileDesktopBridge handlers={assistantHandlers} conversations={conversations} /><AssistantWidget conversationId={activeConversationId}
          conversations={conversations} messages={messages} runningIds={streamingConvIds}
          computerConnected={mcpState.connected} onSelect={id => { void handleSelectConversation(id); }} onSettings={openSettings}
          handlers={assistantHandlers}
          // v0.7.86 UI 4단계 — 비서 패널은 슬라이드오버 '비서' 탭에 포털(아바타 포털은 그대로)
          // classic 은 panelHost 없이 예전 포털 팝오버(내부 open state)를 그대로 쓴다.
          {...(isO2 ? { panelHost: assistantPanelHost, panelOpen: rightPanel === "assistant",
            onPanelOpenChange: (open: boolean) => setRightPanel(p => (open ? "assistant" : p === "assistant" ? null : p)) } : {})} />
        {/* dzA (B) — o2 는 헤더 작업 칩 대신 사이드바 '작업' 배지(실행 · +예약)가 같은 작업 패널을 연다 */}
        {!isO2 && <TaskActivityPanel {...taskPanelProps} mode="popover" />}</>}
        assistantOpen={rightPanel === "assistant"}
        onOpenAssistant={isO2 ? () => toggleRightPanel("assistant") : undefined}
        previewReady={isO2 && !!sidePanelItem && rightPanel !== "preview"}
        onOpenPreview={isO2 ? () => setSidePanelOpen(true) : undefined}
        composerContext={composerContext}
        composerNudge={composerNudge}
        onOpenSession={isO2 ? () => setRightPanel("session") : undefined}
        onManualRefresh={isO2 ? triggerSessionRefresh : undefined}
        onCompressContext={isO2 ? handleCompressContext : undefined}
        onExportConversation={isO2 && activeConversationId ? handleExportActiveConversation : undefined}
        conversationId={activeConversationId ?? "new"}
        isStopping={!!activeConversationId && conversationTurnGateRef.current.runs.get(activeConversationId)?.state === "stopping"}
        canRetryStop={!!activeConversationId && !!conversationTurnGateRef.current.runs.get(activeConversationId)?.stopError}
        queuedCount={activeConversationId ? conversationTurnGateRef.current.queues.get(activeConversationId)?.length ?? 0 : 0}
        queuePaused={!!activeConversationId && (conversationTurnGateRef.current.paused.has(activeConversationId) || conversationTurnGateRef.current.allPaused)}
        onResumeQueue={() => { if (activeConversationId) resumeConversationQueue(activeConversationId); }}
        messages={messages}
        status={status}
        isStreaming={isStreaming}
        onSendMessage={handleComposerSend}
        onInterrupt={handleInterrupt}
        onHardStop={handleHardStop}
        // Phase 34 (v0.5.22) — 큐 미리보기 + 취소
        queuedSend={
          queuedSend
            ? { text: queuedSend.text, fileCount: queuedSend.files?.length ?? 0, queuedAt: queuedSend.queuedAt }
            : null
        }
        onCancelQueuedSend={handleCancelQueuedSend}
        onFlushQueueNow={handleFlushQueueNow}
        // Phase 44 (v0.5.32) — link/file click → SidePanel
        onPreviewRequest={handlePreviewRequest}
        // v0.7.50 — 페이지 로딩
        loading={!!activeConversationId && loadingConversationId === activeConversationId}
        hasOlder={!!olderPaging && olderPaging.convId === activeConversationId && olderPaging.hasOlder}
        loadingOlder={!!olderPaging && olderPaging.convId === activeConversationId && olderPaging.loading}
        onLoadOlder={handleLoadOlderMessages}
        onLoadAllForCopy={
          olderPaging && olderPaging.convId === activeConversationId && olderPaging.hasOlder
            ? handleLoadAllForCopy
            : undefined
        }
      />

      {/* v0.7.86 UI 5단계 — classic 만 하단 footer. o2 는 입력창 링 + 슬라이드오버 '세션·사용량' 탭으로 나눴다 */}
      {!isO2 && <MetricsPanel {...usageProps} />}

      {/* fidB — o2 오버레이 패널이 열리면 목업처럼 헤더 아래 본문을 살짝 어둡게. 누르면 닫힘 (고정 📌 이면 없음) */}
      {isO2 && rightPanel !== null && !(slideOverPinned && wideWindow) && (
        <div className="right-slideover-scrim" aria-hidden="true" onClick={closeRightPanel} />
      )}

      {/* v0.7.86 UI 4단계 — o2 는 우측 슬라이드오버, classic 은 예전 SidePanel(가장자리 ⟨ 버튼, 그리드 3번째 열) */}
      {isO2 ? (
        // 우측 슬라이드오버 (미리보기 | 작업 | 비서). 한 번에 한 탭, Esc 로 닫힘.
        // 본문은 항상 마운트(keepMounted)하고 탭만 hidden — 비서 통화·미리보기 상태를 잃지 않는다.
        <SlideOver
          open={rightPanel !== null}
          onClose={closeRightPanel}
          keepMounted
          label="우측 패널"
          className={`right-slideover${slideOverPinned && wideWindow ? " is-pinned" : ""}`}
          width={slideOverW}
          onResize={setSlideOverWidth}
          minWidth={O2_SLIDEOVER_MIN}
          defaultWidth={O2_SLIDEOVER_MIN}
          footer={<>
            {/* dzA — 개발자 문구 없이: [Esc] 닫기 · 가장자리를 끌어 폭 조절 */}
            <span className="so-foot-hint"><kbd className="o2-kbd">Esc</kbd>닫기</span>
            {rightPanel !== "tasks" && <span className="so-foot-hint">가장자리를 끌어 폭 조절</span>}
            {/* 목업: '작업' 탭일 때만 아래 줄에 전체 작업 정지 */}
            {rightPanel === "tasks" && (
              <button type="button" className="so-sm so-sm--dan" onClick={handleHardStop}
                disabled={![...conversationTurnGateRef.current.runs.values()].some((r) => r.state === "running" || r.state === "stopping")
                  && ![...conversationTurnGateRef.current.queues.values()].some((q) => q.length > 0)}>
                <Icon name="square" size={14} />전체 작업 정지
              </button>
            )}
          </>}
          tabs={<div className="ui-tabs" role="tablist" aria-label="우측 패널 탭">
            {([["preview", "미리보기"], ["tasks", "작업"], ["session", "세션·사용량"], ["assistant", "비서"]] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" className="ui-tab" aria-selected={rightPanel === id}
                aria-controls={`right-pane-${id}`} onClick={() => setRightPanel(id)}>{label}</button>
            ))}
          </div>}
          headerActions={wideWindow ? (
            <button type="button" className="ui-iconbtn" aria-pressed={slideOverPinned}
              aria-label={slideOverPinned ? "패널 고정 해제" : "패널 고정"}
              title={slideOverPinned ? "고정 해제 (본문 위에 띄우기)" : "고정 (본문 옆에 붙이기)"}
              onClick={() => setSlideOverPinned((p) => !p)}><Icon name="pin" size={14} /></button>
          ) : null}
        >
          <div id="right-pane-preview" role="tabpanel" className="right-pane right-pane--preview" hidden={rightPanel !== "preview"}>
            {/* Phase 44 (v0.5.32) — SidePanel (대화 안 link/file → 미리보기) */}
            <SidePanel
              embedded
              open={sidePanelOpen}
              onOpenChange={setSidePanelOpen}
              item={sidePanelItem}
              onClose={handleSidePanelClose}
              fixturePreview={mockupFixture && sidePanelItem?.pathOrUrl === mockupFixture.panel.preview.pathOrUrl ? fixturePreviewResult : undefined}
            />
          </div>
          <div id="right-pane-tasks" role="tabpanel" className="right-pane right-pane--tasks" hidden={rightPanel !== "tasks"}>
            <TaskActivityPanel {...taskPanelProps} mode="inline" />
            {/* fidB — 목업 순서: 실행 중 · 예약 → 결과 확인 대기 → 복구 가능한 작업 */}
            {visibleTaskWatchWaiting.length > 0 && (
              <section className="so-sect" aria-label="결과 확인 대기">
                <h5 className="so-sect__h">결과 확인 대기<span className="so-sect__c">{visibleTaskWatchWaiting.length}</span></h5>
                {visibleTaskWatchWaiting.map((w) => (
                  <div key={w.id} className="so-task">
                    <div className="so-task__top"><Icon name="file" size={14} className="so-task__ic" /><b>{w.title}</b>{w.resolvable && <span className="so-tag so-tag--warn">확인 필요</span>}</div>
                    <div className="so-task__sub">{watchBlockLabel(w.reason)}</div>
                    <div className="so-task__acts">
                      {w.conversationId && <button type="button" className="so-sm" onClick={() => { void handleSelectConversation(w.conversationId!); }}>대화 열기</button>}
                      {w.resolvable && <button type="button" className="so-sm so-sm--acc task-watch-resolve" onClick={() => { void resolveTaskWatchWaiting(w); }}
                        title="결과를 확인했으면 이 감시 기록을 보관 폴더(task-watch/archive/resolved)로 옮깁니다 · 삭제하지 않음"><Icon name="check" size={14} />확인 완료</button>}
                    </div>
                  </div>
                ))}
                {taskWatchResolveError && <p className="so-explain so-explain--danger" role="alert">{taskWatchResolveError}</p>}
              </section>
            )}
            {recoverableTasks.length > 0 && (
              <section className="so-sect recovery-panel" aria-label="복구 가능한 작업">
                <h5 className="so-sect__h">복구 가능한 작업<span className="so-sect__c">{recoverableTasks.length}</span>
                  <span className="so-sect__tools">
                    <button type="button" className="so-link" onClick={() => { void discardRecoverableTasks(); }}>모두 버림</button>
                    <button type="button" className="so-link" onClick={() => setRecoverableTasks([])} title="목록만 숨김 — DB 의 row 는 그대로 유지">숨김</button>
                  </span>
                </h5>
                {recoverableTasks.map((t) => (
                  <div key={t.id} className="so-task">
                    <div className="so-task__top"><Icon name="pause" size={14} className="so-task__ic" /><b>{t.title ?? "(제목 없음)"}</b><span className="so-tag">{t.kind}</span></div>
                    <div className="so-task__sub">{Math.round((Date.now() - t.updated_at) / 60000)}분 전 마지막 기록 · 정상 종료 신호 없이 끊김</div>
                    <div className="so-task__acts">
                      {t.conversation_id
                        ? <button type="button" className="so-sm so-sm--acc" onClick={() => { void handleSelectConversation(t.conversation_id!); }}>대화 열기</button>
                        : <span className="so-task__sub">대화 없음</span>}
                    </div>
                  </div>
                ))}
                <p className="so-explain">이전 세션에서 끊긴 긴 작업입니다. 대화를 열어 직접 이어가세요.</p>
              </section>
            )}
          </div>
          <div id="right-pane-session" role="tabpanel" className="right-pane right-pane--session" hidden={rightPanel !== "session"}>
            <SessionUsagePanel {...usageProps} active={rightPanel === "session"} />
          </div>
          <div id="right-pane-assistant" role="tabpanel" className="right-pane right-pane--assistant companion-host" hidden={rightPanel !== "assistant"}
            ref={setAssistantPanelHost} />
        </SlideOver>
      ) : (
        <SidePanel
          open={sidePanelOpen}
          onOpenChange={setSidePanelOpen}
          item={sidePanelItem}
          onClose={handleSidePanelClose}
        />
      )}

      <Settings
        open={settingsOpen}
        onClose={closeSettings}
        mcpConnected={mcpState.connected}
        activeConversationId={activeConversationId}
        onConversationsImported={refreshConversations}
        focusSection={settingsFocus}
      />

      {/* Phase 114 (v0.6.69) — 첫 실행 환영 모달 (옛 Settings 강제 오픈 대체) */}
      {showWelcome && (
        <div
          className="welcome-overlay"
          onClick={() => dismissWelcome(false)}
          role="presentation"
        >
          <div
            className="welcome-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="welcome-title"
          >
            <div className="welcome-emoji">🎉</div>
            <h2 id="welcome-title" className="welcome-title">
              K Desktop Agent 에 오신 걸 환영합니다
            </h2>
            <p className="welcome-sub">
              설치가 완료되었습니다. 바로 대화를 시작할 수 있어요.
            </p>
            <ul className="welcome-tips">
              <li>
                <strong>💬 대화 시작</strong> — 아래 입력창에 자연어로 명령하면 됩니다.
              </li>
              <li>
                <strong>📁 폴더 · 라이브러리</strong> — 좌측에서 대화를 폴더로 정리하고
                <kbd>Ctrl</kbd>+<kbd>L</kbd> 로 라이브러리를 엽니다.
              </li>
              <li>
                <strong>⚙️ 설정</strong> — 필수 도구 설치 · 모델 · 권한은 설정에서 관리합니다.
              </li>
            </ul>
            <div className="welcome-actions">
              <button
                type="button"
                className="welcome-btn welcome-btn-primary"
                onClick={() => dismissWelcome(false)}
              >
                시작하기
              </button>
              <button
                type="button"
                className="welcome-btn welcome-btn-secondary"
                onClick={() => dismissWelcome(true)}
              >
                설정 열기
              </button>
            </div>
          </div>
        </div>
      )}

      <ApprovalRequests requests={codexElicitations} activeConversationId={activeConversationId}
        isLive={r => turnToConvMap.current.get(r.id) === r.conversation_id &&
          conversationTurnGateRef.current.accepts(r.conversation_id, r.id) &&
          conversationTurnGateRef.current.runs.get(r.conversation_id)?.state !== "stopping"}
        respond={async (r, reply) => {
          // Recheck the owner at the final dispatch boundary, including background turns.
          if (turnToConvMap.current.get(r.id) !== r.conversation_id ||
              !conversationTurnGateRef.current.accepts(r.conversation_id, r.id) ||
              conversationTurnGateRef.current.runs.get(r.conversation_id)?.state === "stopping" ||
              Date.now() >= r.expiresAt) throw new Error("Approval request is no longer active");
          if (r.type === "codex_elicitation_request") {
            await invoke("codex_elicitation_response", { id: r.id, token: r.token, threadId: r.threadId,
              turnId: r.turnId, action: reply.action, content: reply.content });
          } else {
            await invoke("codex_approval_response", { id: r.id, token: r.token, threadId: r.threadId,
              turnId: r.turnId, itemId: r.itemId, decision: reply.action === "accept" ? "accept" : "decline" });
          }
        }}
        onResolved={r => setCodexElicitations(prev => prev.filter(p => p.token !== r.token || p.id !== r.id))}
        onAudit={(r, result) => {
          // No commands, file diffs, form values or permission tokens in the audit trail.
          logger.log(`[ApprovalMode] ${result} type=${r.type}`);
        }} />
      <ElicitationDialog
        request={elicitationRequest}
        onResponse={handleElicitationResponse}
      />

      <CommandPalette
        open={commandPaletteOpen}
        onClose={closeCommandPalette}
        onSendMessage={handleSendMessage}
        onOpenSettings={openSettings}
        onNewChat={handleNewConversation}
        conversations={conversations}
        activeConversationId={activeConversationId}
        onSelectConversation={paletteSelectConversation}
        onSearchConversations={paletteSearchConversations}
        onOpenSettingsSection={openSettingsSection}
        onSessionRefresh={activeConversationId ? paletteSessionRefresh : undefined}
        onCompressContext={activeConversationId ? paletteCompressContext : undefined}
        onExportConversation={activeConversationId ? handleExportActiveConversation : undefined}
        onHardStop={paletteHardStop}
        onOpenLibrary={handleOpenLibrary}
        onNewFolder={handlePaletteNewFolder}
        onOpenPanel={handlePaletteOpenPanel}
        // o2 는 슬라이드오버 4탭, classic 은 가장자리 미리보기 패널만 (작업 팝오버·하단 미터는 늘 보임)
        panels={isO2 ? PALETTE_PANELS_O2 : PALETTE_PANELS_CLASSIC}
      />

      {/* Phase 107 (v0.6.56) — 폴더 프로젝트 지침 + 첨부 편집 다이얼로그 */}
      {folderInstructionsDialog && (
        <FolderInstructionsDialog
          folder={folderInstructionsDialog}
          onClose={handleCloseFolderInstructions}
          onSave={handleSaveFolderInstructions}
        />
      )}

      {/* Phase 112 (v0.6.63) — 대화 라이브러리 (full-screen panel + card grid) */}
      <LibraryPanel
        open={libraryPanelOpen}
        conversations={conversations}
        folders={folders}
        activeConversationId={activeConversationId}
        streamingConvIds={streamingConvIds}
        onSelect={handleSelectConversation}
        onClose={handleCloseLibrary}
      />

      {/* v0.7.82: k-personal 자동 업데이트 결과 (실패는 닫을 때까지 유지) */}
      {kpmNotice && (
        <div
          className="session-refresh-toast kpm-notice"
          data-kind={kpmNotice.kind}
          role={kpmNotice.kind === "error" ? "alert" : "status"}
          onClick={() => setKpmNotice(null)}
          title="클릭하면 닫힘"
        >
          <span className="toast-icon">{kpmNotice.kind === "error" ? "⚠" : "🧰"}</span>
          <span className="toast-text">{kpmNotice.text}</span>
        </div>
      )}

      {/* v0.7.84: 설치가 중간에 취소/실패한 경우 — 닫을 때까지 유지, [다시 설치] 제공 */}
      {installNotice && (
        <div className="session-refresh-toast kpm-notice install-notice" data-kind="error" role="alert">
          <span className="toast-icon">⚠</span>
          <span className="toast-text">
            {installNotice.text}
            {installNotice.detail && <small className="install-notice-detail">{installNotice.detail}</small>}
            {installRepairState.error && <small className="install-notice-detail">재설치 실패: {installRepairState.error}</small>}
          </span>
          <button type="button" className="install-notice-btn" disabled={installRepairState.busy} onClick={() => { void repairInstallNow(); }}>
            {installRepairState.busy ? "받는 중…" : "다시 설치"}
          </button>
          <button type="button" className="install-notice-close" aria-label="닫기" onClick={() => setInstallNotice(null)}>✕</button>
        </div>
      )}

      {/* 세션 자동 갱신 토스트 */}
      {sessionRefreshToast && (
        <div className="session-refresh-toast">
          <span className="toast-icon">🔄</span>
          <span className="toast-text">새 세션으로 자동으로 이어갔어요 · 대화 맥락 유지</span>
        </div>
      )}

      {/* dev rebuild 재기동 토스트 */}
      {recentRestartInfo && (
        <div className="session-refresh-toast restart-toast">
          <span className="toast-icon">⟳</span>
          <span className="toast-text">{recentRestartInfo}</span>
        </div>
      )}

      {/* 중단된 턴 같은 질문 재시도 배너 — 재기동/강제종료로 assistant 응답 못 받은 user 메시지 감지 시 */}
      {pendingResume && !isStreaming && (
        <div className="resume-banner" role="alert">
          <div className="resume-banner-icon">↻</div>
          <div className="resume-banner-body">
            <div className="resume-banner-title">이전 응답이 중단되었습니다</div>
            <div className="resume-banner-preview">
              {pendingResume.userMessage.content.length > 120
                ? pendingResume.userMessage.content.slice(0, 120) + "…"
                : pendingResume.userMessage.content}
            </div>
          </div>
          <div className="resume-banner-actions">
            <button
              className="resume-btn-primary"
              onClick={handleResumeInterrupted}
              title="같은 질문으로 다시 요청합니다. 끊기 전 partial 응답/도구 결과는 컨텍스트에 포함됩니다 (1턴 토큰 재소모)"
            >
              ↻ 같은 질문 재시도
            </button>
            <button
              className="resume-btn-dismiss"
              onClick={handleDismissResume}
              title="배너 닫기 (대화 자체는 보존됩니다)"
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
