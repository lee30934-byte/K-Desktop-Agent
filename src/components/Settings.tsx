import { clampEffortForModel, defaultLevelForModel, levelsForModel, normalizeStoredEffort, REASONING_LABELS } from "../reasoningEffort";
import { isCatalogProvider, modelOptions, saveModelCatalog, useModelCatalogs, type CatalogProvider } from "../modelCatalog";
import { useCallback, useEffect, useRef, useState } from "react";
import TelegramHubSettings from "./TelegramHubSettings";
import MobileSettings from "./MobileSettings";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import { enable, disable, isEnabled } from "@tauri-apps/plugin-autostart";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { LS_DEFAULT_MODEL_BY_PROVIDER, readDefaultModelMap } from "../providerResolve";
import CornerBrackets from "./CornerBrackets";
import ApprovalToggle from "./ApprovalToggle";
import { Segmented, Icon, type IconName } from "../ui";
import { useApprovalMode } from "../utils/useApprovalMode";
import { EmojiIcon, EmojiLabel } from "../ui/emojiIcon";
import { SETTINGS_GROUP_ICONS, O2SecHead, O2Seg, O2Row, O2Switch, O2SafetySummary, O2LockChips } from "./SettingsO2";
import { useUiLayout, type UiLayout } from "../utils/useUiLayout";
import { devSettingsOverride } from "../dev/mockupFixture";
import { SETTINGS_TABS, LS_ACTIVE_SETTINGS_TAB, readSettingsTab, settingsSectionMatches, type SettingsTabId } from "../utils/settingsTabs";
import { SETTINGS_SECTION_ANCHORS } from "../utils/commandPalette";
import { exportConversationToFile, exportAllConversationsToFile, importConversationsFromFile } from "../utils/conversationBackup";
import {
  readChatWidth, readAssistantStyle, applyChatDisplay,
  CHAT_WIDTH_KEY, ASSISTANT_STYLE_KEY, CHAT_DISPLAY_EVENT,
  type ChatWidth, type AssistantStyle,
} from "../utils/chatDisplay";
import type { WatchedFolder } from "../types";
// Phase 127 (v0.6.85) — WSL/VM 게스트 경로 매핑 (미리보기/외부열기용)
import { getPathMappings, type PathMapping } from "./SidePanel";
// Phase 84 (v0.6.27) — Connector/Tool Safety Layer (Lee #6)
import {
  RISK_BADGES,
  CATEGORY_RISK,
  SAFE_MODE_POLICIES,
  STRICT_BLOCKED_TOOLS,
  riskOfCategory,
  previewSafeModeImpact,
  type SafeMode,
  type RiskLevel,
} from "../utils/toolSafety";
// Phase 91 (v0.6.33) — SafeMode 자동 전환 스케줄
// Phase 92 (v0.6.34) — K manual override 5분 보존 헬퍼
import {
  loadSchedule,
  saveSchedule,
  formatDays,
  formatHourRange,
  newRule,
  DAYS_LIST,
  markManualOverride,
  getManualOverrideInfo,
  clearManualOverride,
  MANUAL_OVERRIDE_WINDOW_MS,
  type SafeModeRule,
  type DayOfWeek,
} from "../utils/safeModeSchedule";

// ─── Phase 92 (v0.6.34) — 통계 CSV export 헬퍼 ────────────────
// safetyStats 의 buckets 를 일자별 long-form CSV 로 평탄화.
// 한 일자에 도구별 분포 (byTool) 가 있으면 각 도구마다 row 추가 — Excel pivot 으로 분석 용이.
// 도구 분포 없는 일자는 summary 한 줄만 박힘.
// quote/comma/줄바꿈/큰따옴표 모두 RFC 4180 quoted form 으로 escape.
interface SafetyStatsForExport {
  total_alerts: number;
  total_blocks: number;
  last7_alerts: number;
  last7_blocks: number;
  by_mode: { off: number; balanced: number; strict: number };
  buckets: Array<{
    date: string;
    alerts: number;
    blocks: number;
    byMode: { off: number; balanced: number; strict: number };
    byTool?: Record<string, number>;
  }>;
  since_at: number;
  last_updated_at: number;
}

function csvCell(v: string | number): string {
  const s = String(v);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function buildSafetyStatsCsv(stats: SafetyStatsForExport): string {
  const lines: string[] = [];
  // 헤더 — long form (한 row = 한 (date, tool) 또는 (date, ALL))
  lines.push(
    ["date", "tool", "alerts", "blocks", "mode_off", "mode_balanced", "mode_strict"]
      .map(csvCell)
      .join(","),
  );
  // 메타 한 줄 (subject= __summary, date= "totals") — 외부 도구가 필터로 쉽게 분리 가능
  lines.push(
    [
      "__totals",
      "ALL",
      stats.total_alerts,
      stats.total_blocks,
      stats.by_mode.off,
      stats.by_mode.balanced,
      stats.by_mode.strict,
    ]
      .map(csvCell)
      .join(","),
  );
  lines.push(
    [
      "__last7",
      "ALL",
      stats.last7_alerts,
      stats.last7_blocks,
      "",
      "",
      "",
    ]
      .map(csvCell)
      .join(","),
  );
  // 일자별 + 도구별
  for (const b of stats.buckets) {
    // 일자 합계 한 줄
    lines.push(
      [
        b.date,
        "ALL",
        b.alerts,
        b.blocks,
        b.byMode.off,
        b.byMode.balanced,
        b.byMode.strict,
      ]
        .map(csvCell)
        .join(","),
    );
    // 도구별 분포 (있으면) — 카운트 내림차순
    const entries = Object.entries(b.byTool ?? {}).sort((a, b2) => b2[1] - a[1]);
    for (const [tool, count] of entries) {
      lines.push(
        [b.date, tool, count, "", "", "", ""].map(csvCell).join(","),
      );
    }
  }
  return lines.join("\r\n") + "\r\n";
}

interface SettingsProps {
  open: boolean;
  onClose: () => void;
  mcpConnected: boolean;
  // v0.7.86 UI 8단계 — ⑧ 데이터·백업 › 대화 백업 (사이드바와 같은 유틸)
  activeConversationId?: string | null;
  onConversationsImported?: () => void;
  // v0.7.86 UI 9단계 — 명령 팔레트 '설정' 항목: 그 그룹을 열고 섹션 앵커(id)까지 스크롤. nonce 로 같은 섹션 재요청도 반영
  focusSection?: { id: string; nonce: number } | null;
}

// API 제공자 타입
interface APIProvider {
  id: string;
  name: string;
  icon: string;
  keyName: string;
  placeholder: string;
  docsUrl: string;
  // 이 provider 는 별도 API 키 없이 동작 (예: Claude Max 구독 OAuth)
  noKeyRequired?: boolean;
  // 모델 ID 후보 — sidecar 의 model 인자로 그대로 전달
  models: { id: string; label: string }[];
  // 비고
  note?: string;
}

// 에이전트 권한 타입
type PermissionLevel = "auto" | "ask" | "manual";

interface AgentPermission {
  id: string;
  name: string;
  description: string;
  icon: string;
  level: PermissionLevel;
  category: "file" | "system" | "network" | "input";
}

// UI 테마 타입
// Phase 96 (v0.6.38) — personality 필드 추가 (옵셔널, 기존 color-only 테마와 호환)
interface Theme {
  id: string;
  name: string;
  preview: string; // 색상 코드 (preview swatch)
  accent: string; // RGB triple — legacy color-only 테마용. personality 테마는 CSS rule 에서 처리
  background: string; // RGB triple — 동일
  /** "color" = 액센트/배경만 바뀌는 기본 6개. "personality" = 폰트/모양/표면/데코까지 바뀜. */
  kind?: "color" | "personality";
  /** theme-card 의 보조 설명 (한 줄) */
  description?: string;
  /** 폰트 패밀리 hint — theme-card 의 글꼴 미리보기에 사용 */
  fontHint?: string;
  /** 카드 우상단 표시 배지 ("HUD", "MONO", "GLASS", "BRUTAL" 등) */
  badge?: string;
}

// 안전장치 — 백업 메타데이터 (Tauri command get_latest_backup / list_backups 의 응답 형식과 동일)
interface BackupFile {
  name: string;
  size: number;
  sha256: string | null;
  src: string;
  missing?: boolean;
}
interface BackupInfo {
  timestamp: string;
  label: string;
  createdBy: string;
  files: BackupFile[];
  total_size?: number;
  dir_path?: string;
}

const API_PROVIDERS: APIProvider[] = [
  {
    id: "claude",
    name: "Claude Code (Max OAuth)",
    icon: "💠",
    keyName: "(none)",
    placeholder: "Max 구독 OAuth — claude auth login",
    docsUrl: "https://docs.claude.com/en/docs/claude-code/quickstart",
    noKeyRequired: true,
    note: "Max 구독을 Claude Code CLI 로 인증해 사용 — K-Personal MCP 도구 (스크린샷·마우스·키보드·앱 실행 등) 풀 사용 가능. API 키 불필요. 아래 [claude auth login] 버튼으로 터미널에서 OAuth 진행.",
    // Phase 111.2 (v0.6.62) — K 정정: "Opus 5.7 같은건 없어".
    // 옛 default label 의 "Opus 5.7 / 1M ctx" 는 잘못된 표기였음 (실재하지 않는 모델).
    // 새 default = Opus 4.8 (첫 옵션이라 신규 K 가 보는 selected = Opus 4.8).
    // K 가 명시적으로 "default" (Claude CLI 자동 선택) 원하면 두 번째 옵션.
    // Opus 5.5 (2026-09-16 추가): 슬러그 `claude-opus-5-5` 는 실제 호출로 확인했다.
    //   claude -p --model claude-opus-5-5  → 400 "Claude Code 2.1.206 does not support this
    //   model; version 2.1.280 or newer is required" (= 서버가 모델을 인식함)
    //   대조군 claude-opus-99-9 → "may not exist or you may not have access" (다른 에러)
    // 별칭 `opus-5-5` 는 인식되지 않으므로 풀네임만 쓴다.
    // ⚠ Claude Code CLI 2.1.280 미만에서는 이 모델 선택 시 위 400 이 그대로 채팅에 뜬다.
    models: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5 (최신 · CLI 2.1.280+)" },
      { id: "claude-opus-5", label: "Claude Opus 5" },
      { id: "claude-fable-5", label: "Claude Fable 5 (최강)" },
      { id: "claude-opus-4-8", label: "Claude Opus 4.8" },
      { id: "default", label: "Claude CLI 자동 선택" },
    ],
  },
  {
    id: "anthropic",
    name: "Claude API (직접)",
    icon: "🤖",
    keyName: "ANTHROPIC_API_KEY",
    placeholder: "sk-ant-api...",
    docsUrl: "https://console.anthropic.com/",
    note: "Anthropic 콘솔에서 발급받은 API 키로 REST 직접 호출. Max 구독과는 별도 결제. 텍스트 전용 — MCP 도구 미지원.",
    // ⚠ 여기(REST 직접 호출)의 Opus 5.5 는 **미검증**이다. 위 CLI 경로만 실제 호출로 확인했고,
    // REST 경로는 API 키가 있어야 확인 가능해 이번에 재보지 않았다(기존 claude-opus-5 항목도 같은 상태).
    // REST 가 다른 표기(날짜 suffix 등)를 요구하면 이 항목만 고치면 된다.
    models: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5 (최신 · REST 미검증)" },
      { id: "claude-opus-5", label: "Claude Opus 5" },
      { id: "claude-fable-5", label: "Claude Fable 5 (최강)" },
      { id: "claude-opus-4-5", label: "Claude Opus 4.5" },
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5 (권장)" },
      { id: "claude-haiku-4-5", label: "Claude Haiku 4.5 (저렴/빠름)" },
    ],
  },
  {
    id: "openai",
    name: "OpenAI (GPT)",
    icon: "🧠",
    keyName: "OPENAI_API_KEY",
    placeholder: "sk-proj-...",
    docsUrl: "https://platform.openai.com/api-keys",
    note: "ChatGPT Plus/Pro 구독으로는 API 사용 불가 — platform.openai.com 에서 별도 API 키 발급 + 결제 필요. 텍스트 전용 (MCP 도구 미지원).",
    models: [
      { id: "gpt-5.6", label: "GPT-5.6 (alias -> Sol)" },
      { id: "gpt-5.6-sol", label: "GPT-5.6 Sol (flagship)" },
      { id: "gpt-5.6-terra", label: "GPT-5.6 Terra (balanced)" },
      { id: "gpt-5.6-luna", label: "GPT-5.6 Luna (efficient)" },
      { id: "gpt-5.5", label: "GPT-5.5" },
      { id: "gpt-5.4", label: "GPT-5.4" },
      { id: "gpt-5.4-mini", label: "GPT-5.4 mini" },
      { id: "gpt-4o", label: "GPT-4o" },
      { id: "gpt-4o-mini", label: "GPT-4o mini (저렴/빠름)" },
      { id: "gpt-4-turbo", label: "GPT-4 Turbo" },
      { id: "o1-mini", label: "o1-mini (추론)" },
      { id: "o3-mini", label: "o3-mini (최신 추론)" },
    ],
  },
  {
    id: "gemini",
    name: "Google Gemini",
    icon: "🔮",
    keyName: "GOOGLE_API_KEY",
    placeholder: "AIza...",
    docsUrl: "https://aistudio.google.com/apikey",
    note: "Gemini Advanced 구독으로는 API 사용 불가 — AI Studio (aistudio.google.com) 에서 별도 API 키 발급 필요 (무료 티어 있음). K-Personal MCP 도구 사용 가능 (function-calling).",
    models: [
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (권장)" },
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite (저렴/빠름)" },
      { id: "gemini-3-pro-preview", label: "Gemini 3 Pro (preview)" },
      { id: "gemini-3-flash-preview", label: "Gemini 3 Flash (preview)" },
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    icon: "🌐",
    keyName: "OPENROUTER_API_KEY",
    placeholder: "sk-or-v1-...",
    docsUrl: "https://openrouter.ai/keys",
    note: "여러 모델을 한 키로 라우팅 (DeepSeek, Llama, Qwen 등).",
    models: [
      { id: "openai/gpt-4o-mini", label: "OpenAI GPT-4o mini" },
      { id: "anthropic/claude-sonnet-4.5", label: "Anthropic Claude Sonnet 4.5" },
      { id: "google/gemini-2.0-flash-exp:free", label: "Gemini 2.0 Flash (free)" },
      { id: "deepseek/deepseek-chat", label: "DeepSeek V3" },
      { id: "meta-llama/llama-3.3-70b-instruct", label: "Llama 3.3 70B" },
      { id: "qwen/qwen-2.5-72b-instruct", label: "Qwen 2.5 72B" },
    ],
  },
  {
    id: "codex",
    name: "Codex (ChatGPT Plus/Pro OAuth)",
    icon: "🟢",
    keyName: "(none)",
    placeholder: "ChatGPT 구독 OAuth — codex login",
    docsUrl: "https://developers.openai.com/codex/cli",
    noKeyRequired: true,
    note: "OpenAI Codex CLI 를 ChatGPT Plus/Pro 구독 OAuth 로 인증해 사용. K-Personal MCP 도구도 그대로 통합 (codex mcp add 한 번 등록 필요). 아래 [codex login] 버튼으로 시스템 브라우저 OAuth 진행 — 외부 PowerShell 안 거침.",
    models: [
      { id: "default", label: "ChatGPT 구독 기본 모델 (자동 최신)" },
      // GPT-6.2 (2026-11-19 추가). Codex CLI 0.170.0 카탈로그에서 확인하고 실제 호출로 확정:
      //   -m gpt-6.2-sol / gpt-6.2-astra → rc=0 MODEL_OK, 음성 대조 gpt-6.2-nonexistent → rc=1 (판별력 있음).
      //   CLI 0.164.0 카탈로그에는 없었다 → 구버전 CLI 에서는 거부될 수 있음.
      { id: "gpt-6.2-astra", label: "GPT-6.2 Astra (CLI 0.170+)" },
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol (코딩·일상 작업 · 500K · CLI 0.170+)" },
      { id: "gpt-6-astra", label: "GPT-6 Astra (이전 세대 · 복합 작업)" },
      { id: "gpt-6.1-sol", label: "GPT-6.1 Sol (코딩·에이전트 · 500K)" },
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra (시각 이해·컴퓨터 사용 · CLI 0.159+)" },
      // GPT-6 Sol / Luna (2026-09-23 추가). 슬러그는 추측이 아니라 실제 호출로 확정했다:
      //   codex exec --skip-git-repo-check -m gpt-6-sol  → rc=0, PROBE_OK, 메타데이터 인식
      //   codex exec --skip-git-repo-check -m gpt-6-luna → rc=0, PROBE_OK, 메타데이터 인식
      //   음성 대조 gpt-6-zzz-nonexistent → rc=1 (400) → 검사에 판별력 있음
      // ⚠ Codex CLI **0.156.0 이상** 필요 (changelog: "Added GPT-6 Sol and Luna to the model
      //   catalog"). 0.154.0 에서는 카탈로그에 없어 서버가 400 으로 거부하며, 그 에러 문구가
      //   존재하지 않는 모델과 **완전히 동일**해 "없는 모델"로 오판하기 쉽다.
      //   K 의 이 PC 는 0.157.1 로 갱신해 실호출 확인 완료. 다른 PC 는 버전 확인 필요.
      { id: "gpt-6-sol", label: "GPT-6 Sol (코딩·에이전트 · CLI 0.156+)" },
      { id: "gpt-6-luna", label: "GPT-6 Luna (경량 · 대량 작업 · CLI 0.156+)" },
      { id: "gpt-5.6", label: "GPT-5.6 (alias -> Sol)" },
      { id: "gpt-5.6-sol", label: "GPT-5.6 Sol (flagship)" },
      { id: "gpt-5.6-terra", label: "GPT-5.6 Terra (balanced)" },
      { id: "gpt-5.6-luna", label: "GPT-5.6 Luna (efficient)" },
      { id: "gpt-5.5", label: "GPT-5.5 (최신 codex)" },
      { id: "gpt-5", label: "GPT-5" },
      { id: "gpt-5-codex", label: "GPT-5 Codex" },
      { id: "gpt-4.1", label: "GPT-4.1" },
      { id: "o3", label: "o3 (추론)" },
    ],
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    icon: "✨",
    keyName: "(none)",
    placeholder: "Gemini REST 키 재사용 또는 gemini OAuth",
    docsUrl: "https://github.com/google-gemini/gemini-cli",
    noKeyRequired: true,
    note: "Google Gemini CLI 를 세 번째 엔진으로 사용 (npm install -g @google/gemini-cli 필요). 인증: ① 아래 [Google 계정으로 로그인] 버튼 — 구독 OAuth, API 키 불필요 (Gemini Advanced 구독 포함 무료 한도), 또는 ② 위 Google Gemini 카드의 API 키 자동 재사용. K-Personal MCP 도구 자동 등록.",
    models: [
      { id: "default", label: "Gemini CLI 기본 모델 (자동 최신)" },
      { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro (preview)" },
      { id: "gemini-3-pro-preview", label: "Gemini 3 Pro (preview)" },
      { id: "gemini-3-flash-preview", label: "Gemini 3 Flash (preview)" },
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (빠름)" },
    ],
  },
  {
    id: "chatgpt-web",
    name: "ChatGPT (브라우저)",
    icon: "🪟",
    keyName: "(none)",
    placeholder: "ChatGPT 웹 로그인 세션 사용 — 키 입력 없음",
    docsUrl: "https://chatgpt.com",
    noKeyRequired: true,
    note: "KDA 가 직접 소유한 창(WebView2)으로 ChatGPT 웹에 묻고 답을 가져옵니다. API 키도 CLI 도 쓰지 않고 ChatGPT 로그인 세션만 사용합니다. 첫 사용 시 로그인 창이 뜨고, 이후 턴부터는 창이 숨겨진 채 동작합니다. 텍스트 전용 — 도구(MCP)·첨부·모델 선택·추론 강도는 아직 지원하지 않으며, 지원하지 않는 요청은 조용히 무시하지 않고 거부합니다. 대화는 매번 임시 대화(temporary chat)로 열려 ChatGPT 기록에 남지 않고 이어붙지도 않습니다.",
    models: [
      { id: "default", label: "ChatGPT 웹 기본 모델 (창에서 선택된 모델)" },
    ],
  },
];

// ─── Phase 15 — 외부 webview 사용량 페이지 ────────────────────────
// K-Desktop-Agent 안에서 새 webview 창으로 열어 인증 cookie 가 영속됨.
interface ExternalUsagePage {
  id: string;
  label: string;          // 창 label — 같은 label 은 새 창 대신 focus
  title: string;          // 창 타이틀
  url: string;            // 진입 URL
  icon: string;
  description: string;
}
const EXTERNAL_USAGE_PAGES: ExternalUsagePage[] = [
  {
    id: "anthropic-usage",
    label: "kda-claude-account",
    title: "Claude.ai 계정",
    url: "https://claude.ai/settings",
    icon: "💠",
    description: "Claude Max 구독 상태 + Plan & Usage. (Max 는 공식 사용량 대시보드가 없어 정보 부분적 — 정확한 토큰은 K-Desktop-Agent 컨텍스트 미터.)",
  },
  {
    id: "chatgpt-account",
    label: "kda-chatgpt-account",
    title: "ChatGPT Account",
    url: "https://chatgpt.com/#settings/Account",
    icon: "🟢",
    description: "ChatGPT Plus/Pro 구독 상태 및 사용량.",
  },
  {
    id: "openai-platform-usage",
    label: "kda-openai-usage",
    title: "OpenAI Platform Usage",
    url: "https://platform.openai.com/usage",
    icon: "🧠",
    description: "OpenAI API (별도 결제) 사용량 — Codex/ChatGPT 구독과 무관.",
  },
];

// localStorage 키 — App.tsx 와 공유
const LS_ACTIVE_PROVIDER = "kda_active_provider";
const LS_ACTIVE_MODEL = "kda_active_model";
const LS_CODEX_MODEL_MODE = "kda_codex_model_mode";
// Phase 125 (v0.6.80) — Codex 추론 강도 (reasoning effort). App.tsx 의 loadReasoningEffort 와 동일 키.
const LS_REASONING_EFFORT = "kda_reasoning_effort";
// Codex `model_reasoning_effort` 선택지. "default" = 안 박음 (config.toml/모델 기본값).
// 2026-11-19 — 선택지는 고른 모델이 지원하는 단계만 보여 준다(src/reasoningEffort.ts, Codex 0.170 카탈로그).
// 옛 minimal 은 현행 모델이 거부하므로 목록에서 뺐고, 저장값이 minimal 이면 low 로 바꾼다.
function reasoningEffortOptions(model: string | null | undefined): { id: string; label: string; desc: string }[] {
  const def = defaultLevelForModel(model);
  return [
    { id: "default", label: def ? `기본 (모델 기본값: ${def})` : "기본 (모델 자동)", desc: "모델 기본 추론 강도를 사용합니다" },
    ...levelsForModel(model).map((l) => ({ id: l, label: REASONING_LABELS[l].label, desc: REASONING_LABELS[l].desc })),
  ];
}
// Phase 127 (v0.6.82) — 텔레그램 봇 브리지. App.tsx 의 브리지 훅과 동일 키.
const LS_TELEGRAM_ENABLED = "kda_telegram_enabled";       // "true"|"false"
const LS_TELEGRAM_TOKEN = "kda_telegram_token";           // @BotFather 봇 토큰
const LS_TELEGRAM_ALLOWED_CHATS = "kda_telegram_allowed_chats"; // 쉼표구분 chat_id 화이트리스트
const LS_TELEGRAM_PC_NAME = "kda_telegram_pc_name";       // 이 PC 이름표 (예: 집PC)
const LS_AUTO_RESUME_LONG_TASKS = "kda_auto_resume_long_tasks";
const LS_AUTO_RESUME_UNTIL_MANUAL_STOP = "kda_auto_resume_until_manual_stop";
const LS_AUTO_RESUME_MANUAL_STOPPED = "kda_auto_resume_manual_stopped";
// 개별 잠금 도구 풀네임 배열 — App.tsx 가 invoke send_message 에 lockedTools 로 전달
const LS_LOCKED_TOOLS = "kda_locked_tools";

// ─── 도구 카탈로그 (정밀 잠금 UI 용) ──────────────────────────────────
// sidecar/src/index.ts 의 PERM_TOOL_MAP 과 동기화 필수.
// 사이드카가 source-of-truth 지만 UI 가 도구 목록을 펼쳐 보여주려면 풀네임이 필요.
// 새 도구를 sidecar 에 추가하면 여기도 같이 추가 (린트/테스트로 자동 감지는 어려우니
// 코드 리뷰 시 양쪽 짝맞추기 체크리스트 유지).
interface ToolCatalogEntry {
  name: string;        // 도구 풀네임 (예: "mcp__k-personal__fm_move_file")
  label: string;       // 사람용 라벨
  desc?: string;       // 짧은 설명
  destructive?: boolean;  // 위험 표시 (적색 강조)
}

interface ToolCategory {
  permId: string;          // 카테고리 토글 ID (PERM_TOOL_MAP 키)
  title: string;           // UI 섹션 제목
  icon: string;
  tools: ToolCatalogEntry[];
}

const TOOL_CATALOG: ToolCategory[] = [
  {
    permId: "file_read",
    title: "파일 읽기",
    icon: "📖",
    tools: [
      { name: "Read", label: "Read", desc: "단일 파일 읽기" },
      { name: "Glob", label: "Glob", desc: "파일 패턴 검색" },
      { name: "Grep", label: "Grep", desc: "내용 grep" },
      { name: "mcp__k-personal__fm_list_directory", label: "fm_list_directory", desc: "폴더 내용 목록" },
      { name: "mcp__k-personal__fm_search_files", label: "fm_search_files", desc: "파일 이름 검색" },
      { name: "mcp__k-personal__fm_recent_files", label: "fm_recent_files", desc: "최근 수정 파일" },
      { name: "mcp__k-personal__fm_file_info", label: "fm_file_info", desc: "파일 정보" },
      { name: "mcp__k-personal__fm_disk_usage", label: "fm_disk_usage", desc: "디스크 사용량" },
      { name: "mcp__k-personal__fm_list_backups", label: "fm_list_backups", desc: "백업 목록" },
      { name: "mcp__k-personal__fm_operation_log", label: "fm_operation_log", desc: "파일 작업 로그" },
    ],
  },
  {
    permId: "file_write",
    title: "파일 쓰기",
    icon: "✏️",
    tools: [
      { name: "Write", label: "Write", desc: "새 파일 작성", destructive: true },
      { name: "Edit", label: "Edit", desc: "단일 치환", destructive: true },
      { name: "MultiEdit", label: "MultiEdit", desc: "다중 치환", destructive: true },
      { name: "mcp__k-personal__fm_copy_file", label: "fm_copy_file", desc: "파일 복사 (비파괴)" },
    ],
  },
  {
    permId: "file_delete",
    title: "파일 삭제 / 이동",
    icon: "🗑️",
    tools: [
      { name: "mcp__k-personal__fm_move_file", label: "fm_move_file", desc: "파일 이동 (사실상 삭제)", destructive: true },
      { name: "mcp__k-personal__fm_organize_folder", label: "fm_organize_folder", desc: "확장자별 자동 정리 (대량 이동)", destructive: true },
      { name: "mcp__k-personal__fm_restore_file", label: "fm_restore_file", desc: "백업 복원 (덮어쓰기)", destructive: true },
    ],
  },
  {
    permId: "app_launch",
    title: "앱 실행",
    icon: "🚀",
    tools: [
      { name: "mcp__k-personal__app_launch", label: "app_launch", desc: "프로그램 실행" },
      { name: "mcp__k-personal__app_kill", label: "app_kill", desc: "프로세스 종료", destructive: true },
      { name: "mcp__k-personal__app_list_running", label: "app_list_running", desc: "실행 중 목록" },
      { name: "mcp__k-personal__app_open_url", label: "app_open_url", desc: "URL 열기" },
      { name: "mcp__k-personal__app_register", label: "app_register", desc: "별명 등록" },
      { name: "mcp__k-personal__app_list_registered", label: "app_list_registered", desc: "별명 목록" },
      { name: "mcp__k-personal__app_launch_preset", label: "app_launch_preset", desc: "프리셋 실행" },
    ],
  },
  {
    permId: "system_control",
    title: "시스템 제어 (마우스/키보드/클립보드)",
    icon: "🖱️",
    tools: [
      { name: "mcp__k-personal__cc_mouse_move", label: "cc_mouse_move", desc: "마우스 이동" },
      { name: "mcp__k-personal__cc_mouse_click", label: "cc_mouse_click", desc: "마우스 클릭" },
      { name: "mcp__k-personal__cc_mouse_drag", label: "cc_mouse_drag", desc: "마우스 끌어 놓기 (파일 이동 가능)", destructive: true },
      { name: "mcp__k-personal__cc_mouse_position", label: "cc_mouse_position", desc: "마우스 위치 조회" },
      { name: "mcp__k-personal__cc_keyboard_type", label: "cc_keyboard_type", desc: "키보드 입력", destructive: true },
      { name: "mcp__k-personal__cc_keyboard_hotkey", label: "cc_keyboard_hotkey", desc: "단축키 (Ctrl+C 등)", destructive: true },
      { name: "mcp__k-personal__cc_focus_window", label: "cc_focus_window", desc: "창 활성화" },
      { name: "mcp__k-personal__clip_get", label: "clip_get", desc: "클립보드 읽기" },
      { name: "mcp__k-personal__clip_set", label: "clip_set", desc: "클립보드 쓰기" },
      { name: "mcp__k-personal__clip_paste_at", label: "clip_paste_at", desc: "위치에 붙여넣기", destructive: true },
      { name: "mcp__k-personal__clip_snippet_add", label: "clip_snippet_add", desc: "스니펫 저장" },
      { name: "mcp__k-personal__clip_snippet_get", label: "clip_snippet_get", desc: "스니펫 조회" },
      { name: "mcp__k-personal__clip_snippet_list", label: "clip_snippet_list", desc: "스니펫 목록" },
    ],
  },
  {
    permId: "screenshot",
    title: "화면 캡처",
    icon: "📸",
    tools: [
      { name: "mcp__k-personal__cc_screenshot", label: "cc_screenshot", desc: "전체 화면" },
      { name: "mcp__k-personal__cc_screenshot_region", label: "cc_screenshot_region", desc: "영역 캡처" },
      { name: "mcp__k-personal__cc_screen_size", label: "cc_screen_size", desc: "해상도 조회" },
      { name: "mcp__k-personal__cc_list_windows", label: "cc_list_windows", desc: "창 목록" },
    ],
  },
  {
    permId: "ui_automation",
    title: "UI 자동화 (백그라운드, 입력 점유 X)",
    icon: "🪟",
    tools: [
      { name: "mcp__k-personal__ui_dump_tree", label: "ui_dump_tree", desc: "창 트리 텍스트 덤프" },
      { name: "mcp__k-personal__ui_find", label: "ui_find", desc: "이름/role/id 로 검색" },
      { name: "mcp__k-personal__ui_click_by_name", label: "ui_click_by_name", desc: "이름으로 클릭", destructive: true },
      { name: "mcp__k-personal__ui_click_by_id", label: "ui_click_by_id", desc: "AutomationId 로 클릭", destructive: true },
      { name: "mcp__k-personal__ui_set_text", label: "ui_set_text", desc: "입력란에 텍스트", destructive: true },
      { name: "mcp__k-personal__ui_get_text", label: "ui_get_text", desc: "컨트롤 값 읽기" },
      { name: "mcp__k-personal__ui_focus_control", label: "ui_focus_control", desc: "컨트롤 포커스" },
      { name: "mcp__k-personal__ui_invoke", label: "ui_invoke", desc: "InvokePattern 호출", destructive: true },
      { name: "mcp__k-personal__ui_list_windows", label: "ui_list_windows", desc: "창 목록 (상세)" },
    ],
  },
  {
    permId: "web_automation",
    title: "웹 자동화 (헤드리스 브라우저)",
    icon: "🌍",
    tools: [
      { name: "mcp__k-personal__web_open", label: "web_open", desc: "URL 열기" },
      { name: "mcp__k-personal__web_snapshot", label: "web_snapshot", desc: "페이지 a11y 트리 텍스트" },
      { name: "mcp__k-personal__web_click", label: "web_click", desc: "selector/role 로 클릭", destructive: true },
      { name: "mcp__k-personal__web_fill", label: "web_fill", desc: "입력란 채우기", destructive: true },
      { name: "mcp__k-personal__web_get_text", label: "web_get_text", desc: "selector 텍스트" },
      { name: "mcp__k-personal__web_screenshot", label: "web_screenshot", desc: "페이지 PNG (디버그)" },
      { name: "mcp__k-personal__web_evaluate", label: "web_evaluate", desc: "JS 실행", destructive: true },
      { name: "mcp__k-personal__web_url", label: "web_url", desc: "현재 URL" },
      { name: "mcp__k-personal__web_close", label: "web_close", desc: "브라우저 종료" },
    ],
  },
  {
    permId: "web_fetch",
    title: "웹 요청",
    icon: "🌐",
    tools: [
      { name: "WebFetch", label: "WebFetch", desc: "URL 가져오기" },
      { name: "WebSearch", label: "WebSearch", desc: "웹 검색" },
    ],
  },
  {
    permId: "db_access",
    title: "개인 DB",
    icon: "📝",
    tools: [
      { name: "mcp__k-personal__db_todo_add", label: "db_todo_add" },
      { name: "mcp__k-personal__db_todo_list", label: "db_todo_list" },
      { name: "mcp__k-personal__db_todo_done", label: "db_todo_done" },
      { name: "mcp__k-personal__db_todo_delete", label: "db_todo_delete", destructive: true },
      { name: "mcp__k-personal__db_note_add", label: "db_note_add" },
      { name: "mcp__k-personal__db_note_list", label: "db_note_list" },
      { name: "mcp__k-personal__db_note_search", label: "db_note_search" },
      { name: "mcp__k-personal__db_note_delete", label: "db_note_delete", destructive: true },
      { name: "mcp__k-personal__db_habit_add", label: "db_habit_add" },
      { name: "mcp__k-personal__db_habit_check", label: "db_habit_check" },
      { name: "mcp__k-personal__db_habit_list", label: "db_habit_list" },
    ],
  },
  {
    permId: "shell",
    title: "셸 / 코드 실행 (고위험)",
    icon: "💻",
    tools: [
      { name: "Bash", label: "Bash", desc: "셸 명령 실행 (rm/del 포함)", destructive: true },
      { name: "BashOutput", label: "BashOutput", desc: "백그라운드 셸 출력 조회" },
      { name: "KillShell", label: "KillShell", desc: "셸 강제 종료" },
    ],
  },
];

// fidC — o2 권한 행의 라인 아이콘 (카테고리별)
const PERM_CATEGORY_ICONS: Record<AgentPermission["category"], IconName> = {
  file: "file", system: "terminal", input: "keyboard", network: "globe",
};

// 기본 에이전트 권한 설정
const DEFAULT_PERMISSIONS: AgentPermission[] = [
  {
    id: "file_read",
    name: "파일 읽기",
    description: "파일 및 폴더 내용 조회",
    icon: "📖",
    level: "auto",
    category: "file",
  },
  {
    id: "file_write",
    name: "파일 쓰기",
    description: "파일 생성, 수정, 이동, 복사",
    icon: "✏️",
    level: "auto",
    category: "file",
  },
  {
    id: "file_delete",
    name: "파일 삭제",
    description: "파일 및 폴더 삭제",
    icon: "🗑️",
    level: "auto",
    category: "file",
  },
  {
    id: "app_launch",
    name: "앱 실행",
    description: "프로그램 실행 및 종료",
    icon: "🚀",
    level: "auto",
    category: "system",
  },
  {
    id: "system_control",
    name: "시스템 제어",
    description: "마우스, 키보드, 클립보드 제어",
    icon: "🖱️",
    level: "auto",
    category: "input",
  },
  {
    id: "screenshot",
    name: "화면 캡처",
    description: "스크린샷 촬영 및 분석",
    icon: "📸",
    level: "auto",
    category: "system",
  },
  {
    id: "web_fetch",
    name: "웹 요청",
    description: "웹페이지 및 API 호출",
    icon: "🌐",
    level: "auto",
    category: "network",
  },
  {
    id: "db_access",
    name: "개인 DB",
    description: "할일, 메모, 습관 관리",
    icon: "📝",
    level: "auto",
    category: "system",
  },
  // Phase 13 — Headless Automation (K님 입력/화면 안 점유)
  {
    id: "ui_automation",
    name: "UI 자동화",
    description: "백그라운드 컨트롤 조작 (마우스 안 움직임)",
    icon: "🪟",
    level: "auto",
    category: "system",
  },
  {
    id: "web_automation",
    name: "웹 자동화",
    description: "헤드리스 브라우저 (화면 안 뜸)",
    icon: "🌍",
    level: "auto",
    category: "network",
  },
];

// 테마 목록
// Phase 96 (v0.6.38) — 기존 color-only 6개 + personality 3개 분리
const THEMES: Theme[] = [
  // ─── Cyber HUD (color-only — P3Torrent 인스파이어드, accent/bg 만 교체) ───
  {
    id: "cyber-teal",
    name: "사이버 틸 (기본)",
    preview: "#4FE8E1",
    accent: "79, 232, 225",
    background: "12, 14, 18",
    kind: "color",
    description: "P3Torrent HUD · 시안 액센트 + 코너 브래킷",
    fontHint: "Space Grotesk",
    badge: "HUD",
  },
  {
    id: "neon-purple",
    name: "네온 퍼플",
    preview: "#A855F7",
    accent: "168, 85, 247",
    background: "15, 10, 25",
    kind: "color",
    description: "사이버 HUD + 보랏빛 액센트",
    fontHint: "Space Grotesk",
    badge: "HUD",
  },
  {
    id: "matrix-green",
    name: "매트릭스 그린",
    preview: "#22C55E",
    accent: "34, 197, 94",
    background: "8, 15, 10",
    kind: "color",
    description: "사이버 HUD + 그린",
    fontHint: "Space Grotesk",
    badge: "HUD",
  },
  {
    id: "sunset-orange",
    name: "선셋 오렌지",
    preview: "#F97316",
    accent: "249, 115, 22",
    background: "20, 12, 8",
    kind: "color",
    description: "사이버 HUD + 오렌지",
    fontHint: "Space Grotesk",
    badge: "HUD",
  },
  {
    id: "arctic-blue",
    name: "아틱 블루",
    preview: "#3B82F6",
    accent: "59, 130, 246",
    background: "8, 12, 20",
    kind: "color",
    description: "사이버 HUD + 푸른 액센트",
    fontHint: "Space Grotesk",
    badge: "HUD",
  },
  {
    id: "rose-pink",
    name: "로즈 핑크",
    preview: "#EC4899",
    accent: "236, 72, 153",
    background: "20, 10, 15",
    kind: "color",
    description: "사이버 HUD + 핑크 액센트",
    fontHint: "Space Grotesk",
    badge: "HUD",
  },

  // ─── Personality (폰트/모양/표면/데코까지 전부 다름) ───
  {
    id: "terminal-phosphor",
    name: "터미널 포스퍼",
    preview: "#39FF7A",
    accent: "57, 255, 122",
    background: "5, 8, 6",
    kind: "personality",
    description: "JetBrains Mono · sharp 0px · CRT 스캔라인 오버레이",
    fontHint: "JetBrains Mono",
    badge: "MONO",
  },
  {
    id: "glass-acrylic",
    name: "글래스 아크릴",
    preview: "#9CC4FF",
    accent: "156, 196, 255",
    background: "14, 18, 28",
    kind: "personality",
    description: "Mica blur · 넉넉한 radius · Inter · 부드러움",
    fontHint: "Inter",
    badge: "GLASS",
  },
  {
    id: "brutalist-bauhaus",
    name: "브루털리스트 바우하우스",
    preview: "#FFD400",
    accent: "255, 212, 0",
    background: "248, 246, 240",
    kind: "personality",
    description: "Sharp · 원색 · 두꺼운 보더 · 그림자 없음 · 라이트 모드",
    fontHint: "Inter Bold",
    badge: "BRUTAL",
  },
];

// Phase 16: Settings 탭 분리 → v0.7.86 UI 8단계 9개 그룹 (목록·이전 규칙은 utils/settingsTabs.ts)

// Phase 67 (v0.6.2) — 커스텀 plugin 빌더의 "새 도구" 기본 템플릿.
// K-Personal-MCP/modules/kda_plugins/kda_example.py 와 같은 패턴 — 익숙해지면 빠른 시작 가능.
const KDA_PLUGIN_TEMPLATE = `"""
KDA 커스텀 plugin
"""
from mcp.types import Tool, TextContent


def get_tools() -> list[Tool]:
    return [
        Tool(
            name="kda_my_tool",
            description="여기에 도구 설명 (모델이 이걸 보고 언제 호출할지 판단).",
            inputSchema={
                "type": "object",
                "properties": {
                    "message": {"type": "string", "description": "예시 인자"},
                },
                "required": ["message"],
            },
        ),
    ]


async def handle_tool(name: str, arguments: dict) -> list:
    if name == "kda_my_tool":
        msg = arguments.get("message", "")
        return [TextContent(type="text", text=f"received: {msg}")]
    raise KeyError(name)
`;

// Phase 67b (v0.6.2) — 외부 MCP 서버 카탈로그 (정적 list — 이번 phase 는 명령 안내만).
// 자동 설치 + sidecar multi-MCP spawn 은 다음 phase 후보 (현재 sidecar 는 K-Personal singleton).
interface ExternalMCPCatalogEntry {
  id: string;
  name: string;
  icon: string;
  description: string;
  installCommand: string;
  docsUrl: string;
  note?: string;
}

const EXTERNAL_MCP_CATALOG: ExternalMCPCatalogEntry[] = [
  {
    id: "filesystem",
    name: "Filesystem",
    icon: "📁",
    description:
      "임의 디렉토리에 대한 read/write/list/search. K-Personal MCP 의 fm_* 와 비슷하지만 표준 MCP 형식이라 다른 IDE 와 호환.",
    installCommand: "npx -y @modelcontextprotocol/server-filesystem <path>",
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
  },
  {
    id: "github",
    name: "GitHub",
    icon: "🐙",
    description:
      "GitHub repo 검색, issue/PR 조회, code search. 개인 access token 필요.",
    installCommand: "npx -y @modelcontextprotocol/server-github",
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/github",
    note: "GITHUB_PERSONAL_ACCESS_TOKEN 환경변수 필요",
  },
  {
    id: "brave-search",
    name: "Brave Search",
    icon: "🔍",
    description: "웹 검색 (개인정보 보호 검색엔진). Brave API 키 필요 (월 2,000 쿼리 무료).",
    installCommand: "npx -y @modelcontextprotocol/server-brave-search",
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/brave-search",
    note: "BRAVE_API_KEY 환경변수 필요",
  },
  {
    id: "slack",
    name: "Slack",
    icon: "💬",
    description:
      "Slack 워크스페이스 메시지 읽기/검색/post. Bot token 필요.",
    installCommand: "npx -y @modelcontextprotocol/server-slack",
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/slack",
    note: "SLACK_BOT_TOKEN + SLACK_TEAM_ID 필요",
  },
  {
    id: "postgres",
    name: "PostgreSQL",
    icon: "🐘",
    description: "Postgres DB 에 read-only SQL 쿼리. 로컬 / 원격 모두 가능.",
    installCommand: "npx -y @modelcontextprotocol/server-postgres postgresql://...",
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/postgres",
  },
  {
    id: "fetch",
    name: "Fetch",
    icon: "🌐",
    description:
      "임의 URL 의 HTML 을 markdown 변환 후 가져옴. K-Personal 의 web_* 보다 가벼움.",
    installCommand: "uvx mcp-server-fetch",
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/fetch",
    note: "Python uv 설치 필요",
  },
  {
    id: "memory",
    name: "Memory (Knowledge Graph)",
    icon: "🧠",
    description:
      "MCP 서버 자체에 entity/relation 영속 — 대화간 지속되는 지식 베이스. K 의 memory/ 와 별도.",
    installCommand: "npx -y @modelcontextprotocol/server-memory",
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory",
  },
];

// Phase 113.4 (v0.6.68) — 마지막 trim 통계 카드 (가시성).
// K 가 "답변 질이 떨어지는 것 같다" 의심 시 즉시 "지금 trim 됐나" 확인 가능.
// App.tsx 가 매 turn localStorage "kda_last_trim_stat" 박고 CustomEvent 발사.
// 이 카드는 listen 해서 실시간 반영.
//
// + Phase 52 의 modelMax/modelMaxSource 도 같이 보여줌 — Codex 의 token_count event 가
//   hardcode 보다 우선해서 분모를 override 한 결과가 여기서 처음 K 에게 노출됨
//   (codex_model_context_window_dynamic pitfall 가시화).
type LastTrimStat = {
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
function readLastTrimStat(): LastTrimStat | null {
  try {
    const raw = localStorage.getItem("kda_last_trim_stat");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "ts" in parsed) {
      return parsed as LastTrimStat;
    }
  } catch {}
  return null;
}
function fmtKBChars(n: number): string {
  if (n < 1000) return `${n}자`;
  return `${(n / 1000).toFixed(1)}K자`;
}
function fmtRelTime(ts: number): string {
  const diffMs = Date.now() - ts;
  if (diffMs < 60_000) return `${Math.max(1, Math.round(diffMs / 1000))}초 전`;
  if (diffMs < 3_600_000) return `${Math.round(diffMs / 60_000)}분 전`;
  if (diffMs < 86_400_000) return `${Math.round(diffMs / 3_600_000)}시간 전`;
  return `${Math.round(diffMs / 86_400_000)}일 전`;
}
function TrimStatCard() {
  const [stat, setStat] = useState<LastTrimStat | null>(() => readLastTrimStat());
  const [, forceTick] = useState(0);
  useEffect(() => {
    function refresh() {
      setStat(readLastTrimStat());
    }
    window.addEventListener("kda-trim-stat-changed", refresh);
    window.addEventListener("storage", refresh);
    // 상대 시간 자동 갱신 (1분 마다)
    const tickId = window.setInterval(() => forceTick((n) => n + 1), 60_000);
    return () => {
      window.removeEventListener("kda-trim-stat-changed", refresh);
      window.removeEventListener("storage", refresh);
      window.clearInterval(tickId);
    };
  }, []);

  if (!stat) {
    return (
      <div
        style={{
          marginTop: 10,
          padding: "10px 12px",
          background: "var(--bg-1, #0a0e18)",
          border: "1px solid var(--border-dim, #1d2540)",
          borderRadius: 6,
          fontSize: 12,
          color: "var(--text-dim, #8e9ab5)",
        }}
      >
        <EmojiLabel>📊 트림 통계가 아직 없습니다. 첫 메시지 후 표시됩니다.</EmojiLabel>
      </div>
    );
  }

  const saved = stat.beforeTotalChars - stat.afterTotalChars;
  const savedPct =
    stat.beforeTotalChars > 0
      ? Math.round((saved / stat.beforeTotalChars) * 100)
      : 0;
  const wasTrimmed = stat.trimmedMessages > 0;

  return (
    <div
      style={{
        marginTop: 10,
        padding: "10px 12px",
        background: wasTrimmed
          ? "rgba(249, 115, 22, 0.06)"
          : "var(--bg-1, #0a0e18)",
        border: `1px solid ${
          wasTrimmed ? "rgba(249, 115, 22, 0.3)" : "var(--border-dim, #1d2540)"
        }`,
        borderRadius: 6,
        fontSize: 12,
        lineHeight: 1.7,
        color: "var(--text-dim, #c0c8de)",
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 4, color: "var(--text, #e4e9f5)" }}>
        <EmojiLabel>📊 마지막 트림 통계</EmojiLabel>{" "}
        <span style={{ opacity: 0.6, fontWeight: 400, fontSize: 11 }}>
          ({fmtRelTime(stat.ts)})
        </span>
      </div>
      <div>
        모드:{" "}
        <strong><EmojiLabel>{stat.mode === "fast" ? "⚡ 빠른" : "⚖️ 균형"}</EmojiLabel></strong>
        {"  ·  "}cap {stat.cap.toLocaleString()}자{"  ·  "}slice {stat.slice}턴
        {"  ·  "}threshold {Math.round(stat.threshold * 100)}%
      </div>
      <div>
        메시지: {stat.totalMessages}개 중{" "}
        <strong style={{ color: wasTrimmed ? "#f97316" : "var(--text, #e4e9f5)" }}>
          {stat.trimmedMessages}개 trim
        </strong>
      </div>
      <div>
        컨텍스트: {fmtKBChars(stat.beforeTotalChars)} →{" "}
        {fmtKBChars(stat.afterTotalChars)}{" "}
        {saved > 0 && (
          <span style={{ color: "#f97316" }}>
            (−{fmtKBChars(saved)} / {savedPct}% 절약)
          </span>
        )}
      </div>
      <div>
        모델 한도: <strong>{stat.modelMax.toLocaleString()}</strong>{" "}
        <span style={{ opacity: 0.7 }}>({stat.modelMaxSource})</span>
      </div>
      <div style={{ marginTop: 6, fontSize: 11, opacity: 0.55 }}>
        상세 로그: %LOCALAPPDATA%\com.k.desktop-agent\trim.log (JSONL, 1MB rolling)
      </div>
    </div>
  );
}

// Phase 113.3 (v0.6.67) — 성능 모드 토글 (응답속도 ↔ 답변 질 trade-off).
// OFF (default, 균형): cap 8000, slice 16, threshold 0.7 — 답변 질 거의 보존
// ON (빠른 모드):       cap 4000, slice 12, threshold 0.6 — 응답속도 우선
// localStorage 의 kda_fast_mode 변경 + kda-fast-mode-changed CustomEvent dispatch
// → App.tsx 가 listen 해서 즉시 적용. KDA 재시작 불필요.
function PerformanceModeToggle() {
  const [fastMode, setFastMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem("kda_fast_mode") === "true";
    } catch {
      return false;
    }
  });
  const handleToggle = useCallback((on: boolean) => {
    setFastMode(on);
    try {
      localStorage.setItem("kda_fast_mode", on ? "true" : "false");
      window.dispatchEvent(new CustomEvent("kda-fast-mode-changed"));
    } catch (err) {
      console.warn("[PerformanceModeToggle] localStorage 저장 실패:", err);
    }
  }, []);

  return (
    <div className="settings-row settings-row-vertical">
      <div className="settings-row-info">
        <div className="settings-row-title">응답속도 ↔ 답변 질 trade-off</div>
        <div className="settings-row-desc">
          빠른 모드 = 옛 대화 컨텍스트를 더 작게 압축해 첫 토큰 latency 단축.
          긴 코드/문서 분석에선 OFF 권장 (답변 질 보존).
        </div>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button
          type="button"
          onClick={() => handleToggle(false)}
          style={{
            flex: 1,
            padding: "10px 14px",
            background: !fastMode
              ? "var(--accent-dim, rgba(79, 232, 225, 0.18))"
              : "var(--bg-1, #0a0e18)",
            border: `1px solid ${!fastMode ? "var(--accent, #4fe8e1)" : "var(--border-dim, #1d2540)"}`,
            borderRadius: 6,
            color: !fastMode ? "var(--accent, #4fe8e1)" : "var(--text-dim, #8e9ab5)",
            cursor: "pointer",
            fontSize: 13,
            fontWeight: !fastMode ? 600 : 400,
            textAlign: "left",
          }}
        >
          <div><EmojiLabel>⚖️ 균형 모드 (기본)</EmojiLabel></div>
          <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4, fontWeight: 400 }}>
            cap 8000자 · 옛 16 turn · 70% 자동 갱신 — 답변 질 거의 보존
          </div>
        </button>
        <button
          type="button"
          onClick={() => handleToggle(true)}
          style={{
            flex: 1,
            padding: "10px 14px",
            background: fastMode
              ? "var(--accent-dim, rgba(79, 232, 225, 0.18))"
              : "var(--bg-1, #0a0e18)",
            border: `1px solid ${fastMode ? "var(--accent, #4fe8e1)" : "var(--border-dim, #1d2540)"}`,
            borderRadius: 6,
            color: fastMode ? "var(--accent, #4fe8e1)" : "var(--text-dim, #8e9ab5)",
            cursor: "pointer",
            fontSize: 13,
            fontWeight: fastMode ? 600 : 400,
            textAlign: "left",
          }}
        >
          <div><EmojiLabel>⚡ 빠른 모드</EmojiLabel></div>
          <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4, fontWeight: 400 }}>
            cap 4000자 · 옛 12 turn · 60% 자동 갱신 — 응답속도 우선
          </div>
        </button>
      </div>
    </div>
  );
}

// Phase 115 (v0.6.70) — 채팅창 도구 이미지 표시 모드 토글.
// localStorage kda_tool_image_mode 변경 + kda-tool-image-mode-changed CustomEvent
// → Message.tsx 의 useToolImageMode 가 listen 해서 즉시 적용. KDA 재시작 불필요.
type ToolImageModeOpt = "collapsed" | "screenshot_only" | "all";
function ToolImageModeToggle() {
  const [mode, setMode] = useState<ToolImageModeOpt>(() => {
    try {
      const v = localStorage.getItem("kda_tool_image_mode");
      if (v === "all" || v === "screenshot_only" || v === "collapsed") return v;
    } catch {
      /* 접근 불가 — 기본값 */
    }
    return "collapsed";
  });
  const handleSelect = useCallback((next: ToolImageModeOpt) => {
    setMode(next);
    try {
      localStorage.setItem("kda_tool_image_mode", next);
      window.dispatchEvent(new CustomEvent("kda-tool-image-mode-changed"));
    } catch (err) {
      console.warn("[ToolImageModeToggle] localStorage 저장 실패:", err);
    }
  }, []);

  const opts: Array<{ id: ToolImageModeOpt; title: string; desc: string }> = [
    {
      id: "collapsed",
      title: "🗂️ 접기 (기본)",
      desc: "모든 도구 이미지를 작은 줄로 접음 — 클릭해야 펼쳐짐. 채팅 깔끔",
    },
    {
      id: "screenshot_only",
      title: "📷 스크린샷만",
      desc: "cc/web screenshot 만 크게 표시, 나머지(이미지 파일 등)는 접음",
    },
    {
      id: "all",
      title: "🖼️ 모두 표시",
      desc: "종전 동작 — 도구가 반환한 모든 이미지를 크게 표시",
    },
  ];

  return (
    <div className="settings-row settings-row-vertical">
      <div className="settings-row-info">
        <div className="settings-row-title">채팅창 이미지 표시</div>
        <div className="settings-row-desc">
          모델이 작업 중 자동으로 찍는 스크린샷까지 다 뜨는 게 번거로우면 "접기" 또는
          "스크린샷만" 으로. 접힌 이미지도 클릭하면 그대로 볼 수 있습니다.
        </div>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        {opts.map((o) => {
          const active = mode === o.id;
          return (
            <button
              key={o.id}
              type="button"
              onClick={() => handleSelect(o.id)}
              style={{
                flex: 1,
                padding: "10px 14px",
                background: active
                  ? "var(--accent-dim, rgba(79, 232, 225, 0.18))"
                  : "var(--bg-1, #0a0e18)",
                border: `1px solid ${active ? "var(--accent, #4fe8e1)" : "var(--border-dim, #1d2540)"}`,
                borderRadius: 6,
                color: active ? "var(--accent, #4fe8e1)" : "var(--text-dim, #8e9ab5)",
                cursor: "pointer",
                fontSize: 13,
                fontWeight: active ? 600 : 400,
                textAlign: "left",
              }}
            >
              <div><EmojiLabel>{o.title}</EmojiLabel></div>
              <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4, fontWeight: 400 }}>
                {o.desc}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// 설정과 대화별 메뉴에 같은 CLI 목록을 제공한다.
export function providerModelOptions(providerId: string | null | undefined, selected?: string | null): Array<{ id: string; label: string }> {
  if (!providerId) return [];
  const p = API_PROVIDERS.find((x) => x.id === providerId);
  return p ? modelOptions(p.id, p.models, selected) : [];
}

export default function Settings({ open, onClose, mcpConnected, activeConversationId = null, onConversationsImported, focusSection = null }: SettingsProps) {
  const modelCatalogs = useModelCatalogs();
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);
  const [catalogErrors, setCatalogErrors] = useState<Partial<Record<CatalogProvider, string>>>({});
  const [autoStart, setAutoStart] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [loading, setLoading] = useState(true);
  // v0.7.86 UI 3b단계 — 화면 스타일 (O2 새 배치 / 클래식 이전 배치)
  const { layout: uiLayout, setLayout: setUiLayout } = useUiLayout();

  // Phase 16: 활성 탭 (localStorage 영속) — 마지막에 K가 본 탭으로 복귀
  const [activeTab, setActiveTab] = useState<SettingsTabId>(() => devSettingsOverride()?.group ?? readSettingsTab());
  // v0.7.86 UI 8단계 — 설정 검색 · ⑦ 대화 표시
  const isO2 = uiLayout === "o2";
  const [settingsQuery, setSettingsQuery] = useState("");
  const [searchHits, setSearchHits] = useState(0);
  // fidC — o2 그룹 nav 의 오른쪽 숫자: 그룹마다 지금 보이는 섹션 수 (DOM 에서 센다, o2 에서 숨긴 섹션 제외)
  const [groupCounts, setGroupCounts] = useState<Partial<Record<SettingsTabId, number>>>({});
  // fidC — o2 권한과 안전: '확인 없이 실행' 스위치 (ApprovalToggle 과 같은 저장소·이벤트)
  const { enabled: autoApprovalOn, toggle: toggleAutoApproval, error: autoApprovalError } = useApprovalMode();
  const settingsBodyRef = useRef<HTMLDivElement | null>(null);
  const [chatWidth, setChatWidthState] = useState<ChatWidth>(readChatWidth);
  const [assistantStyle, setAssistantStyleState] = useState<AssistantStyle>(readAssistantStyle);
  const setChatDisplay = (key: string, value: string) => {
    try { localStorage.setItem(key, value); } catch { /* ignore */ }
    applyChatDisplay();
    window.dispatchEvent(new Event(CHAT_DISPLAY_EVENT));
  };
  useEffect(() => {
    if (devSettingsOverride()) return; // fidC — DEV 캡처용 그룹은 저장하지 않는다
    try {
      localStorage.setItem(LS_ACTIVE_SETTINGS_TAB, activeTab);
    } catch {}
  }, [activeTab]);
  // v0.7.86 UI 3단계 — Settings 는 항상 마운트돼 있어 위 초기값은 앱 시작 때 한 번만 읽힌다.
  // 헤더 칩·첫 실행 안내처럼 "특정 탭으로 열기" 요청이 반영되도록 열릴 때마다 다시 읽는다.
  useEffect(() => {
    if (!open) return;
    const dev = devSettingsOverride(); // fidC — DEV 전용 ?settings=<그룹>&q=<검색어> (배포 빌드에선 항상 null)
    if (dev) { setActiveTab(dev.group); if (dev.query) setSettingsQuery(dev.query); return; }
    setActiveTab(readSettingsTab());
  }, [open]);
  // v0.7.86 UI 9단계 — 팔레트에서 고른 섹션으로 이동 (위 effect 뒤에 와야 그룹이 덮어써지지 않는다)
  useEffect(() => {
    if (!open || !focusSection) return;
    const anchor = SETTINGS_SECTION_ANCHORS.find((a) => a.id === focusSection.id);
    if (!anchor) return;
    setSettingsQuery("");
    setActiveTab(anchor.tab);
    let tries = 0;
    let timer = 0;
    const go = () => {
      const el = document.getElementById(anchor.id);
      if (!el && tries++ < 10) { timer = window.setTimeout(go, 50); return; }
      if (!el) return;
      el.scrollIntoView({ block: "start", behavior: "smooth" });
      el.setAttribute("data-palette-focus", "true");
      timer = window.setTimeout(() => el.removeAttribute("data-palette-focus"), 1600);
    };
    timer = window.setTimeout(go, 30);
    return () => window.clearTimeout(timer);
  }, [open, focusSection]);
  const [watchedFolders, setWatchedFolders] = useState<WatchedFolder[]>([]);
  const [addingFolder, setAddingFolder] = useState(false);

  // API 키 상태
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
  const [showKeys, setShowKeys] = useState<Record<string, boolean>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  // UI 탭 (어느 provider 카드를 보고 있는지)
  const [activeProvider, setActiveProvider] = useState<string>("claude");
  // 실제 채팅에 사용되는 active provider/model (sidecar 로 전달됨)
  const [chatProvider, setChatProvider] = useState<string>("claude");
  const [chatModel, setChatModel] = useState<string>("default");
  const [defaultModelMap, setDefaultModelMap] = useState<Record<string, string>>(
    () => readDefaultModelMap(localStorage),
  );
  const [codexModelMode, setCodexModelMode] = useState<"auto" | "manual">("manual");
  // Phase 125 (v0.6.80) — Codex 추론 강도. "default" = 미적용.
  const [reasoningEffort, setReasoningEffort] = useState<string>("default");

  // Phase 127 (v0.6.82) — 텔레그램 봇 브리지 (폰에서 KDA 원격 조작).
  const [telegramEnabled, setTelegramEnabled] = useState<boolean>(false);
  const [telegramToken, setTelegramToken] = useState<string>("");
  const [telegramAllowedChats, setTelegramAllowedChats] = useState<string>("");
  const [telegramPcName, setTelegramPcName] = useState<string>("");
  const [telegramTokenVisible, setTelegramTokenVisible] = useState<boolean>(false);
  const [telegramTestStatus, setTelegramTestStatus] = useState<string>("");

  // Phase 129 (v0.6.84) — VM/원격 호환 모드 (WebView2 GPU 가속 OFF). per-PC flag 파일 기반.
  const [webviewGpuOff, setWebviewGpuOff] = useState<boolean>(false);
  const [webviewGpuOffSaving, setWebviewGpuOffSaving] = useState<boolean>(false);

  // 에이전트 권한 상태
  const [permissions, setPermissions] = useState<AgentPermission[]>(DEFAULT_PERMISSIONS);

  // 정밀 잠금된 도구 풀네임 (Set 으로 빠른 조회)
  const [lockedTools, setLockedTools] = useState<Set<string>>(new Set());
  // 카테고리별 펼침/접힘 상태 (UI 만 — 저장 안 함)
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(new Set());

  // 테마 상태
  const [currentTheme, setCurrentTheme] = useState<string>("cyber-teal");

  // 말풍선 색상 상태
  const [bubbleColors, setBubbleColors] = useState<{
    userBg: string;
    userBorder: string;
    assistantBg: string;
    assistantBorder: string;
  }>({
    userBg: "79, 232, 225",      // 기본 accent 색상
    userBorder: "79, 232, 225",
    assistantBg: "20, 27, 45",    // bg-3 색상
    assistantBorder: "28, 37, 55", // border-subtle
  });

  // claude login 버튼 상태 (UX feedback 용 — 별도 콘솔에서 OAuth 진행)
  const [loginStatus, setLoginStatus] = useState<"idle" | "running" | "error">("idle");
  const [loginError, setLoginError] = useState<string | null>(null);

  // Phase 15 — Codex 로그인 / MCP 등록 / 인증 상태
  const [codexLoginStatus, setCodexLoginStatus] = useState<"idle" | "running" | "error">("idle");
  const [codexLoginError, setCodexLoginError] = useState<string | null>(null);
  const [codexAuth, setCodexAuth] = useState<{
    authenticated: boolean;
    cli_available: boolean;
    auth_path: string;
  } | null>(null);
  const [codexMcpRegistering, setCodexMcpRegistering] = useState(false);
  const [codexMcpResult, setCodexMcpResult] = useState<string | null>(null);
  // Phase 135 — Gemini CLI 구독 OAuth 로그인 / 인증 상태
  const [geminiLoginStatus, setGeminiLoginStatus] = useState<"idle" | "running" | "error">("idle");
  const [geminiLoginError, setGeminiLoginError] = useState<string | null>(null);
  const [geminiAuth, setGeminiAuth] = useState<{
    authenticated: boolean;
    cli_available: boolean;
    auth_path: string;
  } | null>(null);
  // 외부 webview (사용량 페이지 등) 진입 상태
  const [webviewOpening, setWebviewOpening] = useState<string | null>(null);

  // 자동 업데이트 상태
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [autoResumeLongTasks, setAutoResumeLongTasks] = useState(true);
  const [autoResumeUntilManualStop, setAutoResumeUntilManualStop] = useState(true);

  // Phase 59 — Anthropic rate polling (ccusage) toggle.
  // K 의 V3 (안랩) 같은 백신이 ccusage native binary 의 실행을 차단해 매 5분마다 알림 팝업이
  // 뜨는 경우, polling 자체를 끌 수 있어야 함. 영속화: ~/.kda/sidecar-config.json.
  // 변경 후 즉시 효과는 sidecar 재시작 필요.
  const [anthropicRatePolling, setAnthropicRatePolling] = useState(true);
  const [sidecarReloadHint, setSidecarReloadHint] = useState(false);
  const [anthropicRatePollingBusy, setAnthropicRatePollingBusy] = useState(false);
  // Phase 80 (v0.6.24) — Final-Review Gate toggle (default true). 같은 sidecar-config 파일.
  const [finalReviewGate, setFinalReviewGate] = useState(true);
  const [finalReviewGateBusy, setFinalReviewGateBusy] = useState(false);
  // v0.7.1 — 실험 기능 (에이전트) 토글. ~/.kda/agent-flags.json (전부 기본 false).
  // 효과는 다음 turn 부터 (sidecar 가 turn spawn 시 mtime 캐시로 재로드). soul.md 상태도 함께 표시.
  const [agentFlags, setAgentFlags] = useState<Record<string, boolean>>({
    nudge: false,
    failureCapture: false,
    memoryWrite: false,
    schedule: false,
    skillRegistry: false,
    projectMode: false,
    reaMcp: false,
  });
  // v0.7.48 — REA 고정 설치 상태 (~/.kda/tools/rea). null = 확인 중.
  const [reaStatus, setReaStatus] = useState<{
    installed: boolean;
    version: string | null;
    pinned: string;
    root: string;
  } | null>(null);
  const [agentFlagBusy, setAgentFlagBusy] = useState<string | null>(null);
  const [soulStatus, setSoulStatus] = useState<{ exists: boolean; bytes: number } | null>(null);
  // Phase 137 (v0.7.9) — 멀티 에이전트 오케스트레이션 opt-in (localStorage only).
  // ON + 엔진 2개 이상 선택 시 App.tsx 가 매 send 를 orchestrate_message 로 전환.
  const [orchEnabled, setOrchEnabled] = useState<boolean>(() => {
    try { return localStorage.getItem("kda_orch_enabled") === "1"; } catch { return false; }
  });
  const [orchEngines, setOrchEngines] = useState<string[]>(() => {
    try {
      const arr = JSON.parse(localStorage.getItem("kda_orch_engines") || "null");
      if (Array.isArray(arr)) {
        return arr.filter((e): e is string => e === "claude" || e === "codex" || e === "gemini-cli");
      }
    } catch { /* ignore */ }
    return ["claude", "codex"];
  });
  const toggleOrchEnabled = () => {
    const next = !orchEnabled;
    setOrchEnabled(next);
    try { localStorage.setItem("kda_orch_enabled", next ? "1" : "0"); } catch { /* ignore */ }
  };
  const toggleOrchEngine = (engine: string) => {
    setOrchEngines((prev) => {
      const next = prev.includes(engine) ? prev.filter((e) => e !== engine) : [...prev, engine];
      try { localStorage.setItem("kda_orch_engines", JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };
  // Phase 127 (v0.6.85) — WSL/VM 경로 매핑 테이블 (localStorage kda_path_mappings).
  const [pathMappings, setPathMappings] = useState<PathMapping[]>(() => getPathMappings());
  const savePathMappings = useCallback((next: PathMapping[]) => {
    setPathMappings(next);
    try {
      localStorage.setItem("kda_path_mappings", JSON.stringify(next));
    } catch (e) {
      console.error("save kda_path_mappings failed:", e);
    }
  }, []);
  // Phase 81 (v0.6.25) — Lee Profile 정보 (예시 template 자동 생성 + path 표시)
  const [leeProfile, setLeeProfile] = useState<{ path: string; bytes: number; justCreated: boolean } | null>(null);
  const [leeProfileBusy, setLeeProfileBusy] = useState(false);
  // Phase 84 (v0.6.27) — Connector/Tool Safety Layer SafeMode toggle.
  // localStorage "kda_safe_mode" 와 동기화. App.tsx 의 send_message 가 동일 키 읽어서 sidecar 전달.
  const [safeMode, setSafeMode] = useState<SafeMode>(() => {
    try {
      const s = localStorage.getItem("kda_safe_mode");
      if (s === "balanced" || s === "strict") return s;
    } catch {
      /* ignore */
    }
    return "off";
  });
  // Phase 87 (v0.6.30) — Git Memory Sync state
  // Phase 89 (v0.6.31) — Hybrid: + team repo + 안내 워크스루 토글
  const [gitSyncEnabled, setGitSyncEnabled] = useState(false);
  const [gitSyncRepoUrl, setGitSyncRepoUrl] = useState("");
  const [gitSyncTeamRepoUrl, setGitSyncTeamRepoUrl] = useState("");
  const [gitSyncPat, setGitSyncPat] = useState(""); // 평문 — Settings 떠 있는 동안만, 저장 후 즉시 비움
  const [gitSyncTeamPat, setGitSyncTeamPat] = useState(""); // team PAT (선택, 같은 PAT 재사용 가능)
  const [gitSyncStatus, setGitSyncStatus] = useState<{
    git_installed: boolean;
    git_version: string | null;
    initialized: boolean;
    has_remote: boolean;
    local_changes: number;
    branch: string | null;
    team_initialized: boolean;
    team_has_remote: boolean;
    team_local_changes: number;
    team_branch: string | null;
    last_sync_at: number;
    last_sync_status: string;
  } | null>(null);
  const [gitSyncBusy, setGitSyncBusy] = useState(false);
  const [gitSyncMessage, setGitSyncMessage] = useState<{ kind: "ok" | "error" | "conflict"; text: string; target?: "personal" | "team" } | null>(null);
  const [gitSyncConflict, setGitSyncConflict] = useState<{ files: string[]; target: "personal" | "team" } | null>(null);
  // Phase 88 — 안내 워크스루 토글 (default 열림, 한 번 닫으면 localStorage 기억)
  const [gitSyncShowGuide, setGitSyncShowGuide] = useState<boolean>(() => {
    try {
      return localStorage.getItem("kda_git_sync_guide_dismissed") !== "1";
    } catch {
      return true;
    }
  });

  // Phase 90 (v0.6.32) — SafeMode 주간 통계
  // Phase 91 (v0.6.33) — buckets 에 byTool 추가 + 막대 클릭 시 펼침 state
  const [safetyStats, setSafetyStats] = useState<{
    total_alerts: number;
    total_blocks: number;
    last7_alerts: number;
    last7_blocks: number;
    by_mode: { off: number; balanced: number; strict: number };
    buckets: Array<{
      date: string;
      alerts: number;
      blocks: number;
      byMode: { off: number; balanced: number; strict: number };
      byTool?: Record<string, number>;
    }>;
    since_at: number;
    last_updated_at: number;
  } | null>(null);
  const [expandedStatDate, setExpandedStatDate] = useState<string | null>(null);
  // Phase 91 — Memory Sync commit history viewer
  const [gitSyncLog, setGitSyncLog] = useState<{
    target: "personal" | "team";
    ok: boolean;
    message: string;
    commits: Array<{ hash: string; date: string; author: string; subject: string }>;
  } | null>(null);
  const [gitSyncLogBusy, setGitSyncLogBusy] = useState(false);
  // Phase 91 — SafeMode 자동 전환 스케줄
  const [scheduleRules, setScheduleRules] = useState<
    import("../utils/safeModeSchedule").SafeModeRule[]
  >([]);
  // Phase 92 (v0.6.34) — K manual override 남은 ms (1초마다 tick — 카운트다운 표시용)
  const [manualOverrideRemainingMs, setManualOverrideRemainingMs] = useState<number>(0);
  const [updateStatus, setUpdateStatus] = useState<"idle" | "checking" | "available" | "latest" | "downloading" | "error">("idle");
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [updateProgress, setUpdateProgress] = useState(0);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string>("");

  // 안전장치 (백업/복구) 상태
  const [latestBackup, setLatestBackup] = useState<BackupInfo | null>(null);
  const [backupBusy, setBackupBusy] = useState<"idle" | "backing-up" | "rolling-back">("idle");
  const [backupError, setBackupError] = useState<string | null>(null);
  const [showRollbackConfirm, setShowRollbackConfirm] = useState(false);

  // Phase 18 — 의존성 자동 셋업 상태 (install-deps.ps1 결과 캐시)
  // 결과 JSON 스키마는 install-deps.ps1 의 $result 와 동일.
  type DepsBefore = {
    winget?: boolean;
    node?: boolean;
    npm?: boolean;
    git?: boolean;
    python?: string | null;
    claudeCli?: boolean;
    codexCli?: boolean;
    kPersonalMcp?: string | null;
  };
  type DepsResult = {
    ready: boolean;
    fullyReady: boolean;
    dryRun: boolean;
    before: DepsBefore;
    after: DepsBefore;
    nextSteps?: string[];
    fatal?: string;
    // Phase 24 (v0.5.10): winget 없고 도구도 없을 때 missing[] 으로 명확히 알림
    missing?: string[];
  };
  const [depsResult, setDepsResult] = useState<DepsResult | null>(null);
  const [depsBusy, setDepsBusy] = useState<"idle" | "checking" | "installing">("idle");
  const [depsError, setDepsError] = useState<string | null>(null);
  const [isFirstRun, setIsFirstRun] = useState<boolean>(false);

  // Phase 66 (v0.6.1) — K-Personal MCP 자동 설치 상태
  type KpmcpResult = {
    success: boolean;
    alreadyInstalled: boolean;
    target: string;
    serverPyExists: boolean;
    pythonAvailable: boolean;
    gitAvailable: boolean;
    steps: string[];
    error: string | null;
  };
  const [kpmcpResult, setKpmcpResult] = useState<KpmcpResult | null>(null);
  const [kpmcpBusy, setKpmcpBusy] = useState<"idle" | "installing">("idle");
  const [kpmcpError, setKpmcpError] = useState<string | null>(null);

  // ─── Phase 67 (v0.6.2) — MCP 도구 인스펙터 + 카탈로그 + plugin 빌더 상태 ──────────
  // 67a: 현재 sidecar 에 연결된 K-Personal MCP 가 노출하는 도구 list
  type McpToolInfo = {
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
  };
  const [mcpTools, setMcpTools] = useState<McpToolInfo[] | null>(null);
  const [mcpToolsError, setMcpToolsError] = useState<string | null>(null);
  const [mcpToolsBusy, setMcpToolsBusy] = useState(false);
  const [toolFilter, setToolFilter] = useState("");
  const [expandedTool, setExpandedTool] = useState<string | null>(null);

  // Phase 75 (v0.6.18) — 좀비 codex process detect.
  // K 다른 PC: "Reconnecting... 2/5 (timeout waiting for child process to exit)" 의 root cause.
  // Phase 76 (v0.6.19) — `suspected` 필드 추가: cmdline 못 읽은 node.exe 도 후보로 포함 시 true.
  type StaleProcess = {
    pid: number;
    name: string;
    start_time: string;
    age_hours: number;
    command_line: string;
    suspected?: boolean;
  };
  const [staleProcesses, setStaleProcesses] = useState<StaleProcess[] | null>(null);
  const [staleProcessesBusy, setStaleProcessesBusy] = useState(false);
  const [staleProcessesError, setStaleProcessesError] = useState<string | null>(null);
  // Phase 68 (v0.6.12) — UI tooltip 의 "source: k-personal@1.27.1" 표시용. sidecar 의 mcp_tools event
  // payload 에 새로 박힌 serverName/serverVersion 받아 저장. cause="auto" / "request" 도 같이 받아
  // 마지막 갱신 출처를 사용자에게 보이게.
  const [mcpServerInfo, setMcpServerInfo] = useState<{ name?: string; version?: string; cause?: string; receivedAt?: number } | null>(null);

  // 67c: KDA 가 K-Personal-MCP/modules/kda_plugins/ 에 박은 커스텀 plugin 목록 + 에디터
  type PluginInfo = { file: string; size: number; modified_ms: number };
  const [pluginList, setPluginList] = useState<PluginInfo[]>([]);
  const [pluginListError, setPluginListError] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorMode, setEditorMode] = useState<"new" | "edit">("new");
  const [editorName, setEditorName] = useState("");
  const [editorCode, setEditorCode] = useState("");
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorMessage, setEditorMessage] = useState<string | null>(null);
  // 모델에게 자연어 요청해서 코드 자동 제안받는 경로 — Composer 에 prompt 흘려보내는 식
  const [builderRequest, setBuilderRequest] = useState("");

  // sidecar event listen 등록 ref (unmount 시 해제)
  const mcpToolsUnlistenRef = useRef<UnlistenFn | null>(null);

  // Phase 25 (v0.5.11): Portable data dir
  type DataDirInfo = {
    data_root: string;
    pointer_path?: string | null;
    pointer_exists: boolean;
    install_dir?: string | null;
    default_data_dir?: string | null;
    data_root_exists: boolean;
    db_path: string;
    db_exists: boolean;
  };
  const [dataDirInfo, setDataDirInfo] = useState<DataDirInfo | null>(null);
  const [dataDirBusy, setDataDirBusy] = useState<boolean>(false);
  const [dataDirMsg, setDataDirMsg] = useState<string | null>(null);
  const [dataDirError, setDataDirError] = useState<string | null>(null);

  async function refreshDataDirInfo() {
    try {
      const info = await invoke<DataDirInfo>("get_data_dir_info");
      setDataDirInfo(info);
    } catch (e) {
      setDataDirError(String(e));
    }
  }

  async function handleChangeDataDir(target: "default" | "pick") {
    setDataDirBusy(true);
    setDataDirError(null);
    setDataDirMsg(null);
    try {
      let newPath: string | undefined;
      if (target === "default") {
        newPath = dataDirInfo?.default_data_dir ?? undefined;
        if (!newPath) {
          setDataDirError("기본 위치를 결정 못 함 (install_dir 인식 실패)");
          return;
        }
      } else {
        const picked = await openDialog({
          directory: true,
          multiple: false,
          title: "K-Desktop-Agent 데이터 폴더 선택",
          defaultPath: dataDirInfo?.data_root ?? undefined,
        });
        if (!picked || Array.isArray(picked)) return; // 취소
        newPath = picked;
      }
      const migrate = window.confirm(
        `데이터 폴더를 다음 위치로 변경합니다:\n\n${newPath}\n\n` +
        `[확인] = 기존 데이터 (DB / 백업 / cwd / 로그) 도 함께 이동\n` +
        `[취소] = 변경 취소\n\n` +
        `※ 변경 후 KDA 를 한 번 재시작해야 새 위치의 DB 가 활성화됩니다.`,
      );
      if (!migrate) return;
      const updated = await invoke<DataDirInfo>("change_data_dir", {
        newPath,
        migrate: true,
      });
      setDataDirInfo(updated);
      setDataDirMsg("✅ 데이터 폴더 변경 완료 — KDA 를 재시작하세요");
    } catch (e) {
      setDataDirError(String(e));
    } finally {
      setDataDirBusy(false);
    }
  }

  // 앱 버전은 한 번만 동적으로 로딩 (tauri.conf.json 의 단일 진실원)
  useEffect(() => {
    getVersion()
      .then(setAppVersion)
      .catch(() => setAppVersion("unknown"));
  }, []);

  // Settings 모달이 열릴 때마다 latest 백업 정보 fresh 로드
  useEffect(() => {
    if (!open) return;
    invoke<BackupInfo | null>("get_latest_backup")
      .then((info) => {
        setLatestBackup(info);
        setBackupError(null);
      })
      .catch((e) => {
        console.error("get_latest_backup 실패:", e);
        setBackupError(String(e));
      });
  }, [open]);

  // Phase 18 — Settings 가 열릴 때마다 의존성 상태 + first-run sentinel 검사.
  // 결과는 system 탭의 "필수 도구" 섹션이 사용. fail 해도 silent — UI 만 빈 상태 유지.
  useEffect(() => {
    if (!open) return;
    invoke<boolean>("is_first_run")
      .then(setIsFirstRun)
      .catch(() => setIsFirstRun(false));
    setDepsBusy("checking");
    setDepsError(null);
    invoke<string>("check_dependencies")
      .then((json) => {
        try {
          const parsed = JSON.parse(json) as DepsResult;
          setDepsResult(parsed);
        } catch (e) {
          setDepsError(`JSON 파싱 실패: ${String(e)}`);
        }
      })
      .catch((e) => setDepsError(String(e)))
      .finally(() => setDepsBusy("idle"));

    // Phase 25 (v0.5.11): 데이터 폴더 상태 동기 로드
    refreshDataDirInfo();
  }, [open]);

  // ─── Phase 67 (v0.6.2) — Settings 열림 + tools 탭 활성화 시 도구/plugin list 로드 ──────
  useEffect(() => {
    if (!open) return;

    // Phase 69 (v0.6.13) — 종전 cancelled flag race fix.
    //
    // 종전 코드의 함정:
    //   let cancelled = false;
    //   await listen(...)  // ← await 동안 effect cleanup 이 한 번 호출되면
    //   return () => { cancelled = true; }  // ← cancelled=true 박혀 모든 callback 무시
    //
    // React 가 [open] 의존성 effect 를 같은 cycle 에 두 번 (특히 strict mode 또는 ref 변경) 실행하면
    // 첫 effect 의 cleanup → cancelled=true → 그 effect 의 listener 가 등록은 됐는데 모든 event 무시.
    // 두 번째 effect 의 listener 는 새로 등록되지만 mcpToolsUnlistenRef 에 첫 effect 의 unlisten 만
    // 박혀 있어 leak. 결과: listener 가 두 개 떠 있는데 한 개는 cancelled=true 라 무시, 두 번째는
    // 또 다음 cleanup 에서 같은 함정으로 cancelled=true 박힘.
    //
    // 새 패턴: closure-local unlisten 변수만 사용. cancelled flag 제거. 각 effect 의 cleanup 이
    // 자기 unlisten 만 호출. 새 effect 가 자기 listener 등록. race 없음.
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        unlisten = await listen<{
          type: string;
          server?: string;
          tools?: McpToolInfo[];
          error?: string;
          serverName?: string;
          serverVersion?: string;
          cause?: "request" | "auto";
        }>("sidecar-event", (ev) => {
          const payload = ev.payload;
          if (payload && payload.type === "mcp_tools") {
            const count = payload.tools?.length ?? 0;
            // Phase 69 — frontend 수신 흔적을 sidecar.log 에 echo. K 의 다음 진단이 즉시 가능.
            // frontend_log Tauri command 없는 옛 binary 면 silently swallow.
            invoke("frontend_log", {
              message: `[settings] mcp_tools received cause=${payload.cause ?? "?"} count=${count} hasError=${!!payload.error}`,
            }).catch(() => {});

            setMcpToolsBusy(false);
            if (payload.error) {
              setMcpToolsError(payload.error);
              setMcpTools([]);
            } else {
              setMcpToolsError(null);
              setMcpTools(payload.tools ?? []);
            }
            // Phase 70 — 진단: setMcpTools 직후 payload shape echo. mcpTools=null silent 케이스 추적용.
            invoke("frontend_log", {
              message: `[settings] setMcpTools 호출됨 — payload.tools type=${Array.isArray(payload.tools) ? "array" : typeof payload.tools} length=${count} firstName=${payload.tools?.[0]?.name ?? "?"}`,
            }).catch(() => {});
            // Phase 68 — server identity 도 같이 저장 (UI tooltip 의 source 표시).
            // serverName/Version 가 undefined 면 옛 sidecar (v0.6.11 이하) → name "?" 표시.
            setMcpServerInfo({
              name: payload.serverName,
              version: payload.serverVersion,
              cause: payload.cause,
              receivedAt: Date.now(),
            });
          }
        });
        // Phase 69 — listener 등록 성공 echo. K 의 sidecar.log 에 "frontend ready to receive" 흔적.
        invoke("frontend_log", { message: "[settings] mcp_tools listener registered" }).catch(() => {});
        mcpToolsUnlistenRef.current = unlisten;
      } catch (e) {
        invoke("frontend_log", { message: `[settings] mcp_tools listen 등록 실패: ${String(e)}` }).catch(() => {});
      }
    })();

    return () => {
      if (unlisten) {
        try { unlisten(); } catch {}
      }
      mcpToolsUnlistenRef.current = null;
    };
  }, [open]);

  // 탭이 "tools" 로 활성화될 때마다 fresh 로드.
  useEffect(() => {
    if (!open || activeTab !== "tools") return;
    requestMcpToolsRefresh(false);
    refreshPluginList();
  }, [open, activeTab]);

  // Phase 87 (v0.6.30) — Git Memory Sync: Settings 열릴 때 status 요청 + event listener
  useEffect(() => {
    if (!open) return;
    let unlistenStatus: UnlistenFn | null = null;
    (async () => {
      // status 응답 listener (sidecar 가 emit)
      // ⚠ Rust 는 "sidecar-event"(하이픈)로 emit (lib.rs:3158, App.tsx:1139 와 동일).
      // 과거 "sidecar_event"(언더스코어) 오타로 git_sync_status/safety_stats_response/
      // git_sync_log_response 3개 이벤트가 전부 누락 → Memory Sync 칩이 영원히 "비활성"으로 표시됨.
      unlistenStatus = await listen<any>("sidecar-event", (e) => {
        const ev = e.payload;
        if (!ev || typeof ev !== "object") return;
        if (ev.type === "git_sync_status") {
          setGitSyncStatus({
            git_installed: ev.git_installed,
            git_version: ev.git_version,
            initialized: ev.initialized,
            has_remote: ev.has_remote,
            local_changes: ev.local_changes,
            branch: ev.branch,
            team_initialized: !!ev.team_initialized,
            team_has_remote: !!ev.team_has_remote,
            team_local_changes: typeof ev.team_local_changes === "number" ? ev.team_local_changes : 0,
            team_branch: ev.team_branch ?? null,
            last_sync_at: ev.last_sync_at,
            last_sync_status: ev.last_sync_status,
          });
          setGitSyncEnabled(!!ev.enabled);
          setGitSyncRepoUrl(typeof ev.repo_url === "string" ? ev.repo_url : "");
          setGitSyncTeamRepoUrl(typeof ev.team_repo_url === "string" ? ev.team_repo_url : "");
        } else if (ev.type === "git_sync_event") {
          setGitSyncBusy(false);
          setGitSyncMessage({
            kind: ev.kind,
            text: ev.message ?? "",
            target: ev.target,
          });
          if (ev.kind === "conflict") {
            setGitSyncConflict({
              files: ev.conflicted_files ?? [],
              target: ev.target ?? "personal",
            });
          } else if (ev.kind === "ok") {
            setGitSyncConflict(null);
          }
          // status 갱신 (lastSyncAt 반영)
          invoke("git_sync_status_request").catch(() => {});
        } else if (ev.type === "safety_stats_response") {
          setSafetyStats({
            total_alerts: ev.total_alerts,
            total_blocks: ev.total_blocks,
            last7_alerts: ev.last7_alerts,
            last7_blocks: ev.last7_blocks,
            by_mode: ev.by_mode,
            buckets: ev.buckets,
            since_at: ev.since_at,
            last_updated_at: ev.last_updated_at,
          });
        } else if (ev.type === "git_sync_log_response") {
          setGitSyncLogBusy(false);
          setGitSyncLog({
            target: ev.target,
            ok: ev.ok,
            message: ev.message,
            commits: ev.commits ?? [],
          });
        }
      });
      // Phase 91 — 스케줄 규칙 초기 로드 (localStorage)
      setScheduleRules(loadSchedule());
      // Phase 92 (v0.6.34) — manual override 가 살아 있으면 카운트다운 시작
      const info = getManualOverrideInfo();
      setManualOverrideRemainingMs(info ? info.remainingMs : 0);
      // 초기 status + stats 요청
      try {
        await invoke("git_sync_status_request");
        await invoke("safety_stats_request");
      } catch {
        /* sidecar 안 떠 있으면 skip */
      }
    })().catch(() => {});
    return () => {
      if (unlistenStatus) unlistenStatus();
    };
  }, [open]);

  // Phase 92 (v0.6.34) — manual override 1초 tick (카운트다운 표시).
  // Settings 가 열려 있을 때만 active. 윈도우 만료되면 remainingMs 가 0 으로 떨어져 UI 자동 숨김.
  // 매초 setState 하지만 Settings 렌더 트리만 갱신 — 다른 컴포넌트 영향 X.
  useEffect(() => {
    if (!open) return;
    const tick = () => {
      const info = getManualOverrideInfo();
      setManualOverrideRemainingMs(info ? info.remainingMs : 0);
    };
    tick(); // 즉시 1회
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setLoading(true);

    // 병렬로 설정 로드
    Promise.all([
      isEnabled().catch(() => false),
      invoke<WatchedFolder[]>("get_watched_folders_list").catch(() => []),
      loadAPIKeys(),
      loadPermissions(),
      loadTheme(),
      loadBubbleColors(),
      loadAutoUpdateSetting(),
      loadLockedTools(),
    ])
      .then(([autoStartEnabled, folders, keys, perms, theme, colors, autoUpdateEnabled, locked]) => {
        setAutoStart(autoStartEnabled);
        setWatchedFolders(folders);
        setApiKeys(keys);
        if (perms) setPermissions(perms);
        if (theme) setCurrentTheme(theme);
        if (colors) setBubbleColors(colors);
        setAutoUpdate(autoUpdateEnabled);
        setAutoResumeLongTasks(loadBoolSetting(LS_AUTO_RESUME_LONG_TASKS, true));
        setAutoResumeUntilManualStop(loadBoolSetting(LS_AUTO_RESUME_UNTIL_MANUAL_STOP, true));
        setLockedTools(locked);
        // 활성 provider/model 로드 (저장된 게 있으면 채팅 전환에 사용)
        const savedProvider = localStorage.getItem(LS_ACTIVE_PROVIDER) || "claude";
        const savedModel = localStorage.getItem(LS_ACTIVE_MODEL) || "default";
        const savedMode = localStorage.getItem(LS_CODEX_MODEL_MODE);
        setCodexModelMode(savedMode === "auto" || (savedMode === null && savedProvider === "codex" && savedModel === "auto") ? "auto" : "manual");
        setChatProvider(savedProvider);
        setChatModel(savedModel === "auto" ? "default" : savedModel);
        setActiveProvider(savedProvider);
        // Phase 125 (v0.6.80) — 저장된 추론 강도 로드 (없으면 default).
        const savedReasoning = normalizeStoredEffort(localStorage.getItem(LS_REASONING_EFFORT)) ?? "default";
        setReasoningEffort(savedReasoning);
        // Phase 127 (v0.6.82) — 텔레그램 봇 설정 로드.
        setTelegramEnabled(localStorage.getItem(LS_TELEGRAM_ENABLED) === "true");
        setTelegramToken(localStorage.getItem(LS_TELEGRAM_TOKEN) || "");
        setTelegramAllowedChats(localStorage.getItem(LS_TELEGRAM_ALLOWED_CHATS) || "");
        setTelegramPcName(localStorage.getItem(LS_TELEGRAM_PC_NAME) || "");
        // Phase 129 (v0.6.84) — VM 호환 모드(GPU 가속 OFF) 플래그는 Rust 가 보유. 비동기 로드.
        invoke<boolean>("get_webview_gpu_off")
          .then((v) => setWebviewGpuOff(!!v))
          .catch(() => {});
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [open]);

  // 활성 provider/model 저장
  // App.tsx 가 같은 탭의 변경을 받기 위해 'kda-active-changed' custom 이벤트도 발행.
  // (브라우저 'storage' 이벤트는 같은 탭에선 발화 안 함)
  function saveActiveProvider(providerId: string, modelId: string) {
    setChatProvider(providerId);
    setChatModel(modelId);
    localStorage.setItem(LS_ACTIVE_PROVIDER, providerId);
    localStorage.setItem(LS_ACTIVE_MODEL, modelId);
    rememberDefaultModel(providerId, modelId);
    try {
      window.dispatchEvent(new Event("kda-active-changed"));
    } catch {
      // ignore — 발행 실패해도 저장은 됐고 다음 새로고침이면 반영됨
    }
  }

  function saveCodexModelMode(mode: "auto" | "manual") {
    setCodexModelMode(mode);
    localStorage.setItem(LS_CODEX_MODEL_MODE, mode);
    if (localStorage.getItem(LS_ACTIVE_PROVIDER) === "codex"
        && localStorage.getItem(LS_ACTIVE_MODEL) === "auto") {
      saveActiveProvider("codex", chatModel === "auto" ? "default" : chatModel);
    }
    window.dispatchEvent(new Event("kda-active-changed"));
  }

  // Phase 125 (v0.6.80) — Codex 추론 강도 저장. state + localStorage + 이벤트 발행.
  // 화면에 보이는 수동 모델 기준 — 실제 전송값은 App.tsx 가 실제 모델로 다시 보정한다.
  const reasoningModel = chatProvider === "codex" ? chatModel : undefined;
  const reasoningOptions = reasoningEffortOptions(reasoningModel);
  const reasoningEffortShown = reasoningEffort === "default" ? "default" : (clampEffortForModel(reasoningEffort, reasoningModel) ?? "default");

  function saveReasoningEffort(value: string) {
    setReasoningEffort(value);
    localStorage.setItem(LS_REASONING_EFFORT, value);
    try {
      window.dispatchEvent(new Event("kda-active-changed"));
    } catch {
      // ignore — 발행 실패해도 저장은 됐고 다음 새로고침이면 반영됨
    }
  }

  // Phase 127 (v0.6.82) — 텔레그램 설정 저장 헬퍼들.
  // 변경 즉시 localStorage 반영 + 'kda-telegram-changed' 이벤트 발행 → App.tsx 브리지 훅이 폴링 재구성.
  function emitTelegramChanged() {
    try {
      window.dispatchEvent(new Event("kda-telegram-changed"));
    } catch {
      /* ignore */
    }
  }
  function saveTelegramEnabled(value: boolean) {
    setTelegramEnabled(value);
    localStorage.setItem(LS_TELEGRAM_ENABLED, value ? "true" : "false");
    emitTelegramChanged();
  }

  // Phase 129 (v0.6.84) — VM/원격 호환 모드 토글. Rust flag 파일에 영속 → 재시작 후 적용.
  async function toggleWebviewGpuOff(value: boolean) {
    setWebviewGpuOffSaving(true);
    try {
      await invoke("set_webview_gpu_off", { enabled: value });
      setWebviewGpuOff(value);
    } catch (e) {
      alert(`VM 호환 모드 설정 실패: ${e}`);
    } finally {
      setWebviewGpuOffSaving(false);
    }
  }
  function saveTelegramToken(value: string) {
    setTelegramToken(value);
    localStorage.setItem(LS_TELEGRAM_TOKEN, value.trim());
    emitTelegramChanged();
  }
  function saveTelegramAllowedChats(value: string) {
    setTelegramAllowedChats(value);
    localStorage.setItem(LS_TELEGRAM_ALLOWED_CHATS, value.trim());
    emitTelegramChanged();
  }
  function saveTelegramPcName(value: string) {
    setTelegramPcName(value);
    localStorage.setItem(LS_TELEGRAM_PC_NAME, value.trim());
    emitTelegramChanged();
  }
  // 테스트 메시지 전송 — 화이트리스트 첫 chat_id 로 "[PC이름] 연결 테스트" 발송.
  async function sendTelegramTest() {
    const token = telegramToken.trim();
    const firstChat = telegramAllowedChats
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)[0];
    if (!token) {
      setTelegramTestStatus("⚠ 봇 토큰을 먼저 입력하세요");
      return;
    }
    if (!firstChat) {
      setTelegramTestStatus("⚠ 허용 chat_id 를 먼저 입력하세요");
      return;
    }
    setTelegramTestStatus("전송 중...");
    try {
      const label = telegramPcName.trim() ? `[${telegramPcName.trim()}] ` : "";
      await invoke("telegram_send_message", {
        token,
        chatId: firstChat,
        text: `${label}KDA 텔레그램 연결 테스트 ✅ (이 메시지가 보이면 정상 연결됨)`,
      });
      setTelegramTestStatus("✅ 전송 성공 — 텔레그램을 확인하세요");
    } catch (e) {
      setTelegramTestStatus(`❌ 실패: ${String(e)}`);
    }
  }

  // v0.7.90 — 엔진별 기본 모델 기억. 엔진의 모델을 고를 때마다 그 엔진 몫으로 저장한다.
  // 'auto'(Codex 자동 모드 표식)는 실제 모델이 아니므로 기본 모델로 저장하지 않는다.
  function rememberDefaultModel(providerId: string, modelId: string) {
    if (!modelId || modelId === "auto") return;
    const map = readDefaultModelMap(localStorage);
    map[providerId] = modelId;
    localStorage.setItem(LS_DEFAULT_MODEL_BY_PROVIDER, JSON.stringify(map));
    setDefaultModelMap(map);
  }

  // 엔진의 기본 모델: 저장값이 목록에 있으면 그것, 아니면 목록 첫 모델.
  function defaultModelOf(providerId: string): string {
    const provider = API_PROVIDERS.find((p) => p.id === providerId);
    const saved = defaultModelMap[providerId];
    if (saved && (isCatalogProvider(providerId) || provider?.models.some((m) => m.id === saved))) return saved;
    return provider?.models[0]?.id ?? "default";
  }

  // provider 바꾸면 그 엔진의 기본 모델로 선택 (종전: 항상 첫 모델로 초기화)
  function selectActiveProvider(providerId: string) {
    saveActiveProvider(providerId, defaultModelOf(providerId));
  }

  // API 키 로드 (localStorage에서)
  async function loadAPIKeys(): Promise<Record<string, string>> {
    try {
      const stored = localStorage.getItem("kda_api_keys");
      if (stored) {
        return JSON.parse(stored);
      }
    } catch (e) {
      console.error("API 키 로드 실패:", e);
    }
    return {};
  }

  // 권한 설정 로드
  // 스키마 버전 2 (2026-04-30): file_write/file_delete/app_launch/system_control 기본값을 ask → auto 로 승급.
  // 옛 저장본을 가진 사용자는 한 번만 자동 마이그레이션 (이후 K가 직접 다시 ask 로 잠그면 그 값 유지).
  async function loadPermissions(): Promise<AgentPermission[] | null> {
    const SCHEMA_KEY = "kda_permissions_schema_version";
    const CURRENT_SCHEMA = "2";
    const AUTO_UPGRADE_IDS = new Set([
      "file_write",
      "file_delete",
      "app_launch",
      "system_control",
    ]);
    try {
      const stored = localStorage.getItem("kda_permissions");
      const version = localStorage.getItem(SCHEMA_KEY);
      if (!stored) {
        // 첫 실행 — 그대로 DEFAULT_PERMISSIONS 사용. 버전 마킹.
        localStorage.setItem(SCHEMA_KEY, CURRENT_SCHEMA);
        return null;
      }
      const parsed: AgentPermission[] = JSON.parse(stored);
      if (version !== CURRENT_SCHEMA) {
        // 1회 마이그레이션: 위 4개가 "ask" 면 "auto" 로 승급.
        const migrated = parsed.map((p) =>
          AUTO_UPGRADE_IDS.has(p.id) && p.level === "ask"
            ? { ...p, level: "auto" as const }
            : p,
        );
        localStorage.setItem("kda_permissions", JSON.stringify(migrated));
        localStorage.setItem(SCHEMA_KEY, CURRENT_SCHEMA);
        return migrated;
      }
      return parsed;
    } catch (e) {
      console.error("권한 설정 로드 실패:", e);
    }
    return null;
  }

  // 정밀 잠금 도구 목록 로드
  async function loadLockedTools(): Promise<Set<string>> {
    try {
      const stored = localStorage.getItem(LS_LOCKED_TOOLS);
      if (stored) {
        const arr = JSON.parse(stored);
        if (Array.isArray(arr)) {
          return new Set(arr.filter((t: unknown): t is string => typeof t === "string"));
        }
      }
    } catch (e) {
      console.error("정밀 잠금 도구 로드 실패:", e);
    }
    return new Set();
  }

  // 도구 1개 잠금 토글 (즉시 저장 — sidecar 는 다음 메시지부터 반영)
  function toggleLockTool(toolName: string) {
    const next = new Set(lockedTools);
    if (next.has(toolName)) {
      next.delete(toolName);
    } else {
      next.add(toolName);
    }
    setLockedTools(next);
    localStorage.setItem(LS_LOCKED_TOOLS, JSON.stringify([...next]));
  }

  // 카테고리 전체 잠금/해제 (한 번에 토글)
  function toggleLockCategory(category: ToolCategory, lock: boolean) {
    const next = new Set(lockedTools);
    for (const tool of category.tools) {
      if (lock) {
        next.add(tool.name);
      } else {
        next.delete(tool.name);
      }
    }
    setLockedTools(next);
    localStorage.setItem(LS_LOCKED_TOOLS, JSON.stringify([...next]));
  }

  // 모든 잠금 해제
  function clearAllLocks() {
    setLockedTools(new Set());
    localStorage.setItem(LS_LOCKED_TOOLS, JSON.stringify([]));
  }

  // 카테고리 펼침 토글
  function toggleExpand(permId: string) {
    const next = new Set(expandedCategories);
    if (next.has(permId)) {
      next.delete(permId);
    } else {
      next.add(permId);
    }
    setExpandedCategories(next);
  }

  // 테마 로드
  async function loadTheme(): Promise<string | null> {
    try {
      const stored = localStorage.getItem("kda_theme");
      if (stored) {
        return stored;
      }
    } catch (e) {
      console.error("테마 로드 실패:", e);
    }
    return null;
  }

  // 말풍선 색상 로드
  async function loadBubbleColors(): Promise<typeof bubbleColors | null> {
    try {
      const stored = localStorage.getItem("kda_bubble_colors");
      if (stored) {
        const colors = JSON.parse(stored);
        // CSS 변수 적용
        applyBubbleColors(colors);
        return colors;
      }
    } catch (e) {
      console.error("말풍선 색상 로드 실패:", e);
    }
    return null;
  }

  // 말풍선 색상 적용
  function applyBubbleColors(colors: typeof bubbleColors) {
    document.documentElement.style.setProperty("--bubble-user-bg", colors.userBg);
    document.documentElement.style.setProperty("--bubble-user-border", colors.userBorder);
    document.documentElement.style.setProperty("--bubble-assistant-bg", colors.assistantBg);
    document.documentElement.style.setProperty("--bubble-assistant-border", colors.assistantBorder);
  }

  // 말풍선 색상 저장
  function saveBubbleColors(colors: typeof bubbleColors) {
    setBubbleColors(colors);
    localStorage.setItem("kda_bubble_colors", JSON.stringify(colors));
    applyBubbleColors(colors);
  }

  // 말풍선 색상 변경 핸들러
  function handleBubbleColorChange(key: keyof typeof bubbleColors, hexColor: string) {
    // HEX를 RGB로 변환
    const r = parseInt(hexColor.slice(1, 3), 16);
    const g = parseInt(hexColor.slice(3, 5), 16);
    const b = parseInt(hexColor.slice(5, 7), 16);
    const rgbValue = `${r}, ${g}, ${b}`;

    const newColors = { ...bubbleColors, [key]: rgbValue };
    saveBubbleColors(newColors);
  }

  // RGB 문자열을 HEX로 변환 (컬러 피커용)
  function rgbToHex(rgb: string): string {
    const parts = rgb.split(",").map(p => parseInt(p.trim()));
    if (parts.length !== 3) return "#4FE8E1";
    const [r, g, b] = parts;
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  }

  // 자동 업데이트 설정 로드
  async function loadAutoUpdateSetting(): Promise<boolean> {
    try {
      const stored = localStorage.getItem("kda_auto_update");
      if (stored !== null) {
        return stored === "true";
      }
    } catch (e) {
      console.error("자동 업데이트 설정 로드 실패:", e);
    }
    return true; // 기본값: 활성화
  }

  // 자동 업데이트 토글
  function toggleAutoUpdate() {
    const newValue = !autoUpdate;
    setAutoUpdate(newValue);
    localStorage.setItem("kda_auto_update", String(newValue));
  }

  // Phase 59 — Anthropic rate polling 초기값 로드 (~/.kda/sidecar-config.json).
  // open 이 true 가 될 때 한 번 invoke. 토글 자체는 file write + sidecar 재시작 안내.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    invoke<Record<string, unknown>>("get_sidecar_config")
      .then((cfg) => {
        if (cancelled) return;
        const v = cfg?.anthropicRatePollingEnabled;
        // 기본값 true (sidecar 의 readSidecarConfig 와 동기화)
        setAnthropicRatePolling(typeof v === "boolean" ? v : true);
        // Phase 80 (v0.6.24): finalReviewGateEnabled 도 같이 로드
        const g = cfg?.finalReviewGateEnabled;
        setFinalReviewGate(typeof g === "boolean" ? g : true);
      })
      .catch((err) => {
        console.error("get_sidecar_config failed:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // v0.7.1 — 실험 기능 flag + soul.md 상태 로드 (open 시 1회).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    invoke<Record<string, boolean>>("get_agent_flags")
      .then((f) => {
        if (cancelled) return;
        setAgentFlags({
          nudge: !!f?.nudge,
          failureCapture: !!f?.failureCapture,
          memoryWrite: !!f?.memoryWrite,
          schedule: !!f?.schedule,
          skillRegistry: !!f?.skillRegistry,
          projectMode: !!f?.projectMode,
          reaMcp: !!f?.reaMcp,
        });
      })
      .catch((err) => console.error("get_agent_flags failed:", err));
    invoke<{ installed?: boolean; version?: string | null; pinned?: string; root?: string }>("rea_install_status")
      .then((r) => {
        if (cancelled) return;
        setReaStatus({
          installed: !!r?.installed,
          version: typeof r?.version === "string" ? r.version : null,
          pinned: typeof r?.pinned === "string" ? r.pinned : "?",
          root: typeof r?.root === "string" ? r.root : "",
        });
      })
      .catch((err) => console.error("rea_install_status failed:", err));
    invoke<{ exists?: boolean; bytes?: number }>("agent_soul_status")
      .then((s) => {
        if (cancelled) return;
        setSoulStatus({ exists: !!s?.exists, bytes: Number(s?.bytes) || 0 });
      })
      .catch((err) => console.error("agent_soul_status failed:", err));
    return () => {
      cancelled = true;
    };
  }, [open]);

  function loadBoolSetting(key: string, defaultValue: boolean): boolean {
    try {
      const stored = localStorage.getItem(key);
      if (stored === "1" || stored === "true") return true;
      if (stored === "0" || stored === "false") return false;
    } catch (e) {
      console.error("localStorage setting load failed:", key, e);
    }
    return defaultValue;
  }

  function toggleAutoResumeLongTasks() {
    const newValue = !autoResumeLongTasks;
    setAutoResumeLongTasks(newValue);
    localStorage.setItem(LS_AUTO_RESUME_LONG_TASKS, String(newValue));
    if (newValue) {
      localStorage.removeItem(LS_AUTO_RESUME_MANUAL_STOPPED);
    }
  }

  function toggleAutoResumeUntilManualStop() {
    const newValue = !autoResumeUntilManualStop;
    setAutoResumeUntilManualStop(newValue);
    localStorage.setItem(LS_AUTO_RESUME_UNTIL_MANUAL_STOP, String(newValue));
  }

  async function toggleAnthropicRatePolling() {
    if (anthropicRatePollingBusy) return;
    const newValue = !anthropicRatePolling;
    setAnthropicRatePollingBusy(true);
    setAnthropicRatePolling(newValue); // optimistic
    try {
      await invoke("set_sidecar_config_flag", {
        key: "anthropicRatePollingEnabled",
        value: newValue,
      });
      setSidecarReloadHint(true);
    } catch (err) {
      console.error("set_sidecar_config_flag failed:", err);
      setAnthropicRatePolling(!newValue); // 롤백
    } finally {
      setAnthropicRatePollingBusy(false);
    }
  }

  // Phase 80 (v0.6.24): Final-Review Gate toggle. sidecar 재시작 불필요 (frontend 가 매번 invoke).
  async function toggleFinalReviewGate() {
    if (finalReviewGateBusy) return;
    const newValue = !finalReviewGate;
    setFinalReviewGateBusy(true);
    setFinalReviewGate(newValue);
    try {
      await invoke("set_sidecar_config_flag", {
        key: "finalReviewGateEnabled",
        value: newValue,
      });
    } catch (err) {
      console.error("set_sidecar_config_flag (finalReviewGate) failed:", err);
      setFinalReviewGate(!newValue);
    } finally {
      setFinalReviewGateBusy(false);
    }
  }

  async function handleReloadSidecarNow() {
    try {
      await invoke("reload_sidecar");
      setSidecarReloadHint(false);
    } catch (err) {
      console.error("reload_sidecar failed:", err);
    }
  }

  // v0.7.1 — 실험 기능 토글. optimistic + 실패 시 롤백. 효과는 다음 turn 부터.
  async function toggleAgentFlag(key: string) {
    if (agentFlagBusy) return;
    const newValue = !agentFlags[key];
    setAgentFlagBusy(key);
    setAgentFlags((prev) => ({ ...prev, [key]: newValue })); // optimistic
    try {
      await invoke("set_agent_flag", { key, value: newValue });
    } catch (err) {
      console.error("set_agent_flag failed:", key, err);
      setAgentFlags((prev) => ({ ...prev, [key]: !newValue })); // 롤백
    } finally {
      setAgentFlagBusy(null);
    }
  }

  // 업데이트 확인
  async function checkForUpdate() {
    setUpdateStatus("checking");
    setUpdateError(null);
    setUpdateVersion(null);

    try {
      const update = await check();
      if (update) {
        setUpdateStatus("available");
        setUpdateVersion(update.version);
      } else {
        setUpdateStatus("latest");
      }
    } catch (e) {
      setUpdateStatus("error");
      setUpdateError(e instanceof Error ? e.message : "업데이트 확인 실패");
    }
  }

  // 업데이트 다운로드 및 설치
  async function downloadAndInstallUpdate() {
    setUpdateStatus("downloading");
    setUpdateError(null);
    setUpdateProgress(0);

    let totalSize = 0;
    let downloaded = 0;
    let targetVersion: string | null = null;

    try {
      const update = await check();
      if (!update) {
        setUpdateStatus("latest");
        return;
      }
      targetVersion = update.version;

      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          const data = event.data as { contentLength?: number };
          totalSize = data.contentLength || 0;
          setUpdateProgress(0);
        } else if (event.event === "Progress") {
          const data = event.data as { chunkLength: number };
          downloaded += data.chunkLength;
          if (totalSize > 0) {
            setUpdateProgress(Math.round((downloaded / totalSize) * 100));
          }
        } else if (event.event === "Finished") {
          setUpdateProgress(100);
        }
      });

      // 설치 완료 후 재시작
      await relaunch();
    } catch (e) {
      const first = e instanceof Error ? e.message : "업데이트 설치 실패";
      // v0.7.84 — 업데이터 다운로드 실패(예: GitHub 다운로드 서버 504) 시 같은 버전을 대체 경로로:
      // 직접 주소 → GitHub API 경로, 업데이터와 같은 공개키로 서명 검증 후 passive 설치(앱 자동 재시작).
      if (targetVersion) {
        try {
          await invoke("repair_install", { version: targetVersion, reason: "settings-update-fallback", auto: false });
          return; // 설치 프로그램이 실행되고 앱이 곧 종료된다
        } catch (e2) {
          setUpdateStatus("error");
          setUpdateError(`${first} / 대체 경로도 실패: ${e2 instanceof Error ? e2.message : String(e2)}`);
          return;
        }
      }
      setUpdateStatus("error");
      setUpdateError(first);
    }
  }

  // API 키 저장
  async function saveAPIKey(providerId: string, key: string) {
    setSavingKey(providerId);
    try {
      const newKeys = { ...apiKeys, [providerId]: key };
      setApiKeys(newKeys);
      localStorage.setItem("kda_api_keys", JSON.stringify(newKeys));

      // 환경 변수로도 설정 (Rust 백엔드에 전달)
      const provider = API_PROVIDERS.find(p => p.id === providerId);
      if (provider) {
        await invoke("set_env_var", {
          name: provider.keyName,
          value: key
        }).catch(() => {
          // 명령이 없으면 무시 (나중에 구현)
        });
      }
    } catch (e) {
      console.error("API 키 저장 실패:", e);
    } finally {
      setSavingKey(null);
    }
  }

  // API 키 삭제
  async function removeAPIKey(providerId: string) {
    const newKeys = { ...apiKeys };
    delete newKeys[providerId];
    setApiKeys(newKeys);
    localStorage.setItem("kda_api_keys", JSON.stringify(newKeys));
  }

  // Claude Code CLI OAuth 로그인 — 별도 콘솔 창에서 `claude login` 실행
  async function handleClaudeLogin() {
    setLoginStatus("running");
    setLoginError(null);
    try {
      await invoke("run_claude_login");
      // 콘솔 창은 열렸지만 K 가 OAuth 진행하는 동안 status 는 running 으로 둠.
      // 5초 후 idle 로 복귀 (어차피 콘솔 창에서 결과 확인하므로 UI 는 가벼운 안내만).
      setTimeout(() => setLoginStatus("idle"), 5000);
    } catch (e) {
      setLoginStatus("error");
      setLoginError(typeof e === "string" ? e : (e as Error)?.message || "알 수 없는 오류");
    }
  }

  // Phase 15 — Codex 인증 상태 한 번 조회 + 주기 poll (Settings 열려 있는 동안만)
  async function refreshCodexAuth() {
    try {
      const status = await invoke<{
        authenticated: boolean;
        cli_available: boolean;
        auth_path: string;
      }>("codex_login_status");
      setCodexAuth(status);
    } catch (e) {
      setCodexAuth({
        authenticated: false,
        cli_available: false,
        auth_path: typeof e === "string" ? e : "",
      });
    }
  }

  // Settings 열릴 때 codex 인증 상태 로드 + login 진행 중이면 짧은 주기 poll
  useEffect(() => {
    if (!open) return;
    refreshCodexAuth();
    if (codexLoginStatus !== "running") return;
    const handle = setInterval(refreshCodexAuth, 3000);
    return () => clearInterval(handle);
  }, [open, codexLoginStatus]);

  // Codex 인증 — 백그라운드 codex login spawn (시스템 브라우저 자동 열림)
  async function handleCodexLogin() {
    setCodexLoginStatus("running");
    setCodexLoginError(null);
    try {
      await invoke("codex_login");
      // codex login 은 K 가 브라우저에서 OAuth 끝낼 때까지 시간이 걸림.
      // poll 효과는 위 useEffect 가 처리. 60초 후 자동 idle 복귀 (그 사이 인증 완료 시
      // refreshCodexAuth 가 authenticated=true 로 표시).
      setTimeout(() => {
        setCodexLoginStatus((prev) => (prev === "running" ? "idle" : prev));
        refreshCodexAuth();
      }, 60_000);
    } catch (e) {
      setCodexLoginStatus("error");
      setCodexLoginError(typeof e === "string" ? e : (e as Error)?.message || "알 수 없는 오류");
    }
  }

  // Codex 에 K-Personal MCP 등록 — codex mcp add 한 번 실행 (idempotent — 이미 있으면 ok 메시지)
  async function handleCodexRegisterMcp() {
    setCodexMcpRegistering(true);
    setCodexMcpResult(null);
    try {
      const result = await invoke<string>("codex_register_mcp");
      setCodexMcpResult(result || "✓ 등록 완료");
    } catch (e) {
      setCodexMcpResult("⚠ " + (typeof e === "string" ? e : (e as Error)?.message || "등록 실패"));
    } finally {
      setCodexMcpRegistering(false);
    }
  }

  // Phase 135 — Gemini CLI 구독 OAuth 인증 상태 조회 (codex 패턴 미러)
  async function refreshGeminiAuth(): Promise<boolean> {
    try {
      const status = await invoke<{
        authenticated: boolean;
        cli_available: boolean;
        auth_path: string;
      }>("gemini_login_status");
      setGeminiAuth(status);
      return status.authenticated;
    } catch (e) {
      setGeminiAuth({
        authenticated: false,
        cli_available: false,
        auth_path: typeof e === "string" ? e : "",
      });
      return false;
    }
  }

  // Settings 열릴 때 gemini 인증 상태 로드 + login 진행 중이면 짧은 주기 poll.
  // 로그인 완료 (creds 캐시 생성) 가 감지되면 running → idle 자동 전환.
  useEffect(() => {
    if (!open) return;
    refreshGeminiAuth();
    if (geminiLoginStatus !== "running") return;
    const handle = setInterval(async () => {
      const ok = await refreshGeminiAuth();
      if (ok) setGeminiLoginStatus("idle");
    }, 3000);
    return () => clearInterval(handle);
  }, [open, geminiLoginStatus]);

  // Gemini 구독 OAuth — sidecar 가 loopback 콜백 서버 + 시스템 브라우저 + 토큰 캐시 수행.
  // (gemini CLI 엔 login 서브커맨드가 없어 codex 처럼 CLI spawn 으론 못 풀고 KDA 가 직접 수행)
  async function handleGeminiLogin() {
    setGeminiLoginStatus("running");
    setGeminiLoginError(null);
    try {
      await invoke("gemini_login");
      // sidecar 의 OAuth 타임아웃 (5분) 과 동일하게 5분 후 자동 idle 복귀.
      // 그 사이 완료되면 위 poll effect 가 authenticated=true 감지 후 즉시 idle.
      setTimeout(() => {
        setGeminiLoginStatus((prev) => (prev === "running" ? "idle" : prev));
        refreshGeminiAuth();
      }, 5 * 60_000);
    } catch (e) {
      setGeminiLoginStatus("error");
      setGeminiLoginError(typeof e === "string" ? e : (e as Error)?.message || "알 수 없는 오류");
    }
  }

  // 외부 URL 을 새 webview 창으로 — Tauri command open_external_webview
  async function openExternalUsage(page: ExternalUsagePage) {
    setWebviewOpening(page.id);
    try {
      await invoke("open_external_webview", {
        url: page.url,
        label: page.label,
        title: page.title,
      });
    } catch (e) {
      console.error("open_external_webview failed:", e);
    } finally {
      // 짧은 시간 후 idle (UX feedback 용)
      setTimeout(() => setWebviewOpening(null), 800);
    }
  }

  // 권한 레벨 변경
  function updatePermission(permId: string, level: PermissionLevel) {
    const updated = permissions.map(p =>
      p.id === permId ? { ...p, level } : p
    );
    setPermissions(updated);
    localStorage.setItem("kda_permissions", JSON.stringify(updated));
  }

  // 테마 변경
  function changeTheme(themeId: string) {
    const theme = THEMES.find(t => t.id === themeId);
    if (!theme) return;

    setCurrentTheme(themeId);
    localStorage.setItem("kda_theme", themeId);

    const root = document.documentElement;

    // Phase 96 (v0.6.38) — data-theme 속성을 박아 CSS 가 personality rule 적용 가능하게.
    // personality 테마들은 index.css 의 :root[data-theme="..."] selector 가 모든 변수 처리.
    root.setAttribute("data-theme", theme.id);

    // 이전에 박힌 inline accent override 를 항상 제거 (다른 테마 전환 시 stale 안 남게).
    // personality 테마는 CSS rule 이 자체 정의함.
    [
      "--accent-rgb",
      "--bg-rgb",
      "--accent",
      "--accent-glow",
      "--accent-strong-glow",
      "--accent-dim",
      "--bg-0",
    ].forEach((prop) => root.style.removeProperty(prop));

    // kind: "color" (legacy 6개) 만 inline 으로 accent/bg override.
    // personality 테마는 CSS rule 에서 처리하므로 inline 안 박음.
    if (theme.kind !== "personality") {
      root.style.setProperty("--accent-rgb", theme.accent);
      root.style.setProperty("--bg-rgb", theme.background);
      root.style.setProperty("--accent", `rgb(${theme.accent})`);
      root.style.setProperty("--accent-glow", `rgba(${theme.accent}, 0.35)`);
      root.style.setProperty("--accent-strong-glow", `rgba(${theme.accent}, 0.5)`);
      root.style.setProperty("--accent-dim", `rgba(${theme.accent}, 0.4)`);
      root.style.setProperty("--bg-0", `rgb(${theme.background})`);
    }
  }

  // 앱 시작 시 저장된 테마 및 말풍선 색상 적용
  useEffect(() => {
    const savedTheme = localStorage.getItem("kda_theme");
    if (savedTheme) {
      changeTheme(savedTheme);
    }

    const savedBubbleColors = localStorage.getItem("kda_bubble_colors");
    if (savedBubbleColors) {
      try {
        const colors = JSON.parse(savedBubbleColors);
        applyBubbleColors(colors);
      } catch {
        // ignore
      }
    }
  }, []);

  async function toggleAutoStart() {
    setLoading(true);
    try {
      if (autoStart) {
        await disable();
        setAutoStart(false);
      } else {
        await enable();
        setAutoStart(true);
      }
    } catch (e) {
      console.error("autostart toggle failed:", e);
    } finally {
      setLoading(false);
    }
  }

  async function handleReload() {
    setReloading(true);
    try {
      await invoke("reload_sidecar");
      setTimeout(() => setReloading(false), 2000);
    } catch (e) {
      console.error("reload failed:", e);
      setReloading(false);
    }
  }

  async function handleQuit() {
    try {
      await invoke("quit_app");
    } catch {
      // ignore
    }
  }

  // ─── 안전장치 (백업/복구) 핸들러 ───────────────────────────
  async function handleBackupNow() {
    setBackupBusy("backing-up");
    setBackupError(null);
    try {
      const info = await invoke<BackupInfo>("backup_now", { label: "settings-ui" });
      setLatestBackup(info);
    } catch (e) {
      console.error("backup_now 실패:", e);
      setBackupError(String(e));
    } finally {
      setBackupBusy("idle");
    }
  }

  async function handleRollback() {
    // 1차 확인은 showRollbackConfirm state 로 이미 받음.
    setBackupBusy("rolling-back");
    setBackupError(null);
    try {
      await invoke("rollback_now");
      // 이 시점부터 backend 가 0.5초 뒤 자기 자신 종료 → rollback.ps1 가 옛 바이너리로 재기동.
      // UI 는 아무것도 더 못 함 (프로세스가 곧 죽음). 사용자에게 한 줄 안내.
      setShowRollbackConfirm(false);
    } catch (e) {
      console.error("rollback_now 실패:", e);
      setBackupError(String(e));
      setBackupBusy("idle");
    }
  }

  // ─── Phase 18 — 의존성 자동 셋업 핸들러 ───
  async function handleCheckDeps() {
    setDepsBusy("checking");
    setDepsError(null);
    try {
      const json = await invoke<string>("check_dependencies");
      setDepsResult(JSON.parse(json) as DepsResult);
    } catch (e) {
      setDepsError(String(e));
    } finally {
      setDepsBusy("idle");
    }
  }

  async function handleInstallDeps() {
    setDepsBusy("installing");
    setDepsError(null);
    try {
      // install-deps.ps1 은 winget 호출 → 필요 시 UAC 자동. 길게 걸릴 수 있어
      // K 한테는 spinner 만 보여주고 결과 도착 시 갱신.
      const json = await invoke<string>("run_install_deps");
      setDepsResult(JSON.parse(json) as DepsResult);
    } catch (e) {
      setDepsError(String(e));
    } finally {
      setDepsBusy("idle");
    }
  }

  // Phase 66 (v0.6.1) — K-Personal MCP 자동 설치 핸들러
  async function handleInstallKpersonalMCP() {
    setKpmcpBusy("installing");
    setKpmcpError(null);
    try {
      const json = await invoke<string>("install_kpersonal_mcp");
      const parsed = JSON.parse(json) as KpmcpResult;
      setKpmcpResult(parsed);

      // Phase 66.8 (v0.6.9) — alreadyInstalled 여도 reload_sidecar 호출.
      //
      // 배경: v0.6.8 의 install-kpersonal-mcp.ps1 은 alreadyInstalled path 에서도
      // ~/.kda/kpersonal-mcp-path.txt cache 를 새로 박음 (KnownFolder API 의 정확한 결과).
      // 그런데 sidecar 는 KDA 부팅 시 한 번만 cache 읽으므로, 이미 시작된 sidecar 는
      // 새 cache 못 읽어 server.py 못 찾는 상태 그대로 유지 → MCP 도구 0개.
      //
      // K 보고: v0.6.8 받은 후 버튼 누름 → alreadyInstalled=true + cache 박힘 ✓
      // → 하지만 sidecar 재시작 안 됨 → 도구 탭 여전히 빈 상태.
      //
      // Fix: success 여부만 보고 reload (alreadyInstalled 분기 제거). reload 자체 cost
      // 는 작고 (몇 초), idempotent. 이미 정상이면 같은 도구가 다시 보일 뿐.
      if (parsed.success) {
        try {
          await invoke("reload_sidecar");
        } catch (e) {
          console.warn("sidecar 재시작 실패 (수동 재시작 필요):", e);
        }
      }
    } catch (e) {
      setKpmcpError(String(e));
    } finally {
      setKpmcpBusy("idle");
    }
  }

  // ─── Phase 67a (v0.6.2) — MCP 도구 인스펙터 핸들러 ──────────
  //
  // sidecar 의 mcp_tools event 를 listen + invoke("list_mcp_tools") 로 갱신.
  // 호출 패턴: 탭이 활성화될 때 자동 + "새로고침" 버튼.
  async function requestMcpToolsRefresh(refresh = false) {
    setMcpToolsBusy(true);
    setMcpToolsError(null);
    try {
      await invoke("list_mcp_tools", { refresh });
      // 응답은 sidecar event listener 가 받아 setMcpTools 호출.
      // 5초 안 오면 timeout 으로 busy 해제 (UI 멈춤 회피).
      //
      // Phase 68 (v0.6.12) — timeout 시 단순 busy 해제만 하지 말고:
      //   - mcpTools 가 아직 null = 응답 한 번도 안 받음 → friendly warning + 재시도 안내
      //   - mcpTools 가 이미 있음 = 이미 받았던 cache 유지 (busy 만 해제)
      //
      // 옛 binary (v0.6.11 이하) 의 KDA 에선 list_mcp_tools Rust command 가 invoke 단계에서 throw —
      // 위 catch 로 잡혀 안 옴. 여기 timeout 경로는 sidecar 가 죽었거나 응답이 안 오는 케이스.
      setTimeout(() => {
        setMcpToolsBusy(false);
        // setMcpTools 가 다른 render 사이클에서 바뀔 수 있어 setter 함수 형태로 검사.
        setMcpTools((current) => {
          if (current === null) {
            setMcpToolsError(
              "sidecar 가 5초 안에 응답하지 않았습니다. KDA 의 'Settings → 시스템 → 지금 sidecar 재시작' 클릭 후 다시 시도하세요.",
            );
          }
          return current; // mutation 없음
        });
      }, 5000);
    } catch (e) {
      setMcpToolsError(String(e));
      setMcpToolsBusy(false);
    }
  }

  // ─── Phase 67c (v0.6.2) — 커스텀 plugin 빌더 핸들러 ──────────
  async function refreshPluginList() {
    try {
      const list = await invoke<PluginInfo[]>("list_kda_plugins");
      setPluginList(list);
      setPluginListError(null);
    } catch (e) {
      setPluginListError(String(e));
    }
  }

  function openNewPluginEditor() {
    setEditorMode("new");
    setEditorName("");
    setEditorCode(KDA_PLUGIN_TEMPLATE);
    setEditorMessage(null);
    setBuilderRequest("");
    setEditorOpen(true);
  }

  async function openEditPluginEditor(file: string) {
    try {
      const code = await invoke<string>("read_kda_plugin", { file });
      setEditorMode("edit");
      // 파일명에서 .py 제거 후 이름으로
      setEditorName(file.replace(/\.py$/, ""));
      setEditorCode(code);
      setEditorMessage(null);
      setBuilderRequest("");
      setEditorOpen(true);
    } catch (e) {
      setEditorMessage(`불러오기 실패: ${e}`);
    }
  }

  async function handleSavePlugin() {
    setEditorBusy(true);
    setEditorMessage(null);
    try {
      const name = editorName.trim();
      if (!name) {
        setEditorMessage("plugin 이름이 비어있습니다.");
        setEditorBusy(false);
        return;
      }
      const result = await invoke<string>("save_kda_plugin", {
        name,
        code: editorCode,
      });
      setEditorMessage(`✓ ${result}`);
      // 저장 후 sidecar 자동 재시작 (Rust 측에서) → 도구 list 도 곧 새로고침
      setTimeout(() => {
        refreshPluginList();
        requestMcpToolsRefresh(true);
      }, 2500);
    } catch (e) {
      setEditorMessage(`✗ 저장 실패: ${e}`);
    } finally {
      setEditorBusy(false);
    }
  }

  async function handleDeletePlugin(file: string) {
    if (!confirm(`정말 plugin '${file}' 를 삭제할까요?\n\n.deleted.bak 으로 1회 백업이 남으니 K-Personal-MCP/modules/kda_plugins/ 에서 복구 가능합니다.`)) {
      return;
    }
    try {
      const msg = await invoke<string>("delete_kda_plugin", { file });
      setEditorMessage(`✓ ${msg}`);
      setTimeout(() => {
        refreshPluginList();
        requestMcpToolsRefresh(true);
      }, 2500);
    } catch (e) {
      setEditorMessage(`✗ 삭제 실패: ${e}`);
    }
  }

  // 채팅으로 코드 자동 제안 — Composer 에 prompt 흘려보내고 K 가 응답을 textarea 로 복사하는 흐름.
  // KDA 의 메인 채팅 창에 "이런 도구 만들어줘" prompt 박는 게 가장 자연스러움 (보안 검토 + K 가 직접 코드 확인).
  function handleAskModelToBuild() {
    if (!builderRequest.trim()) return;
    const prompt = [
      "K-Personal-MCP 의 커스텀 plugin 으로 박을 Python 코드를 작성해줘.",
      "",
      "요구 사항:",
      `  • ${builderRequest}`,
      "",
      "규칙:",
      "  • 파일은 modules/kda_plugins/kda_<name>.py 에 박힐 거야 (kda_ prefix 필수)",
      "  • get_tools() -> list[Tool] 과 async handle_tool(name, arguments) -> list 두 함수 export",
      "  • 도구 이름도 kda_ prefix",
      "  • mcp.types 의 Tool / TextContent 만 import",
      "  • 외부 의존성 추가 시 K 가 별도로 pip install 해야 한다는 점 명시",
      "  • 위험 코드 (os.system, subprocess.run, eval, exec, urllib unsafe) 사용 시 명시",
      "",
      "응답은 코드 블록 하나로 — 그 내용 그대로 modules/kda_plugins/ 에 박을 거야.",
    ].join("\n");
    try {
      // 같은 Tauri window 의 main chat 으로 이 prompt 를 흘리는 이벤트 발행.
      // Composer 가 listen 해서 textarea 에 박음. Settings 모달은 자동 닫기 — K 가 채팅 영역을 봐야 응답을 받음.
      window.dispatchEvent(
        new CustomEvent("kda-builder-prompt", { detail: { prompt } })
      );
      setEditorMessage("✓ 메인 채팅에 prompt 박았습니다. Settings 닫고 응답 받은 후 코드 블록 복사 → Settings 다시 열어 textarea 에 붙여넣기.");
      // 모달 닫기 + 다시 열렸을 때 같은 에디터 상태 복원될 수 있게 editorOpen 은 유지
      setTimeout(() => {
        try { onClose(); } catch {}
      }, 400);
    } catch (e) {
      setEditorMessage(`✗ prompt 발송 실패: ${e}`);
    }
  }

  async function handleMarkFirstRunComplete() {
    try {
      await invoke("mark_first_run_complete");
      setIsFirstRun(false);
    } catch (e) {
      console.error("mark_first_run_complete 실패:", e);
    }
  }

  // 백업 시각 yyyy-MM-dd HH:mm:ss 로 표시 (timestamp = "yyyyMMdd-HHmmss")
  function formatBackupTime(ts: string): string {
    const m = ts.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
    if (!m) return ts;
    return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
  }
  function formatBytes(n: number | undefined): string {
    if (!n) return "—";
    if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} bytes`;
  }

  async function handleAddWatchFolder() {
    setAddingFolder(true);
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: "감시할 폴더 선택",
      });

      if (selected && typeof selected === "string") {
        await invoke("watch_folder", { path: selected, recursive: true });
        const folders = await invoke<WatchedFolder[]>("get_watched_folders_list");
        setWatchedFolders(folders);
      }
    } catch (e) {
      console.error("폴더 추가 실패:", e);
    } finally {
      setAddingFolder(false);
    }
  }

  async function handleRemoveWatchFolder(path: string) {
    try {
      await invoke("unwatch_folder", { path });
      setWatchedFolders((prev) => prev.filter((f) => f.path !== path));
    } catch (e) {
      console.error("폴더 제거 실패:", e);
    }
  }

  // SafeMode 직접 선택 (classic 3버튼 · o2 세그먼트 공통)
  function applySafeModeChoice(mode: SafeMode) {
    setSafeMode(mode);
    try {
      localStorage.setItem("kda_safe_mode", mode);
    } catch {
      /* ignore */
    }
    // Phase 92 (v0.6.34) — K manual override 5분 보호. 다음 schedule tick (1분
    // 단위) 이 K 의 선택을 즉시 덮어쓰지 않도록 윈도우 박음. K 가 "잠깐 풀었는데
    // 1분 안에 도로 strict 됐다" 답답함 회피.
    try {
      markManualOverride();
      setManualOverrideRemainingMs(MANUAL_OVERRIDE_WINDOW_MS);
    } catch {
      /* ignore */
    }
  }

  // fidC — SafeMode 짧은 이름 (요약 칩용, 이모지 없이)
  function safeModeShortLabel(mode: SafeMode): string {
    return mode === "off" ? "끔" : mode === "balanced" ? "균형" : "엄격";
  }

  // 권한 레벨 라벨
  function getPermissionLabel(level: PermissionLevel): string {
    switch (level) {
      case "auto": return "허용";
      case "ask": return "실행 전 묻기";
      case "manual": return "차단";
    }
  }

  // 권한 레벨 순환
  function cyclePermissionLevel(current: PermissionLevel): PermissionLevel {
    switch (current) {
      case "auto": return "ask";
      case "ask": return "manual";
      case "manual": return "auto";
    }
  }

  // 설정 검색 — 섹션 DOM 의 제목 텍스트로 맞는 섹션에 data-search-hit 를 단다 (블록 내부는 건드리지 않음).
  // 섹션이 조건부로 늦게 붙을 수 있어 매 렌더 다시 센다.
  useEffect(() => {
    const body = settingsBodyRef.current;
    if (!open || !body) return;
    let hits = 0;
    body.querySelectorAll<HTMLElement>("section[data-tab]").forEach((sec) => {
      const texts = Array.from(sec.querySelectorAll<HTMLElement>(".eyebrow, .settings-row-title")).map((el) => el.textContent ?? "");
      const hit = settingsSectionMatches(texts, settingsQuery);
      if (hit) {
        hits++;
        sec.setAttribute("data-search-hit", "true");
        sec.setAttribute("data-group-label", SETTINGS_TABS.find((t) => t.id === sec.dataset.tab)?.label ?? "");
      } else {
        sec.removeAttribute("data-search-hit");
      }
    });
    if (hits !== searchHits) setSearchHits(hits);
    if (isO2) {
      const counts: Partial<Record<SettingsTabId, number>> = {};
      body.querySelectorAll<HTMLElement>("section[data-tab]:not([data-o2-hidden])").forEach((sec) => {
        const t = sec.dataset.tab as SettingsTabId;
        counts[t] = (counts[t] ?? 0) + 1;
      });
      if (SETTINGS_TABS.some((t) => counts[t.id] !== groupCounts[t.id])) setGroupCounts(counts);
    }
  });
  useEffect(() => { if (!open) setSettingsQuery(""); }, [open]);
  // o2 전체 페이지: Esc 로 대화로 돌아간다 (검색 중이면 먼저 검색어만 지움). 다른 대화상자가 떠 있으면 양보
  useEffect(() => {
    if (!open || !isO2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (settingsQuery) { setSettingsQuery(""); return; }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, isO2, settingsQuery, onClose]);

  if (!open) return null;

  const currentProvider = API_PROVIDERS.find(p => p.id === activeProvider);
  const catalog = isCatalogProvider(activeProvider) ? modelCatalogs[activeProvider] : undefined;
  const catalogError = isCatalogProvider(activeProvider) ? catalogErrors[activeProvider] : undefined;

  async function updateEnginesAndModels() {
    if (catalogRefreshing) return;
    setCatalogRefreshing(true);
    setCatalogErrors({});
    try {
      await Promise.all((["codex", "claude"] as const).map(async (provider) => {
        try {
          const result = await invoke<{ version: string; models: unknown }>("update_cli_and_models", { provider });
          saveModelCatalog(provider, result.models, result.version);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setCatalogErrors((previous) => ({ ...previous, [provider]: message }));
        }
      }));
    } finally {
      setCatalogRefreshing(false);
    }
  }

  // 카테고리별 권한 그룹화
  const permissionsByCategory = {
    file: permissions.filter(p => p.category === "file"),
    system: permissions.filter(p => p.category === "system"),
    input: permissions.filter(p => p.category === "input"),
    network: permissions.filter(p => p.category === "network"),
  };

  const searching = settingsQuery.trim().length > 0;
  const activeGroup = SETTINGS_TABS.find((t) => t.id === activeTab) ?? SETTINGS_TABS[1];

  // v0.7.86 UI 8단계 — 설정 검색 (그룹을 가로질러 섹션 제목으로 찾기). o2 는 왼쪽 열 안, classic 은 예전 자리
  const settingsSearchBox = (
    <div className="settings-search">
      {isO2 && <Icon name="search" size={14} className="settings-search-icon" />}
      <input
        type="search"
        className="settings-search-input"
        placeholder="설정 검색"
        aria-label="설정 검색"
        value={settingsQuery}
        onChange={(e) => setSettingsQuery(e.target.value)}
      />
    </div>
  );
  // 9개 그룹 nav (두 배치 공통). o2 는 왼쪽 세로 목록(라인 아이콘 + 섹션 수), classic 은 예전 가로 탭(이모지)
  const settingsGroupNav = (
    <nav className="settings-tabs" role="tablist" aria-label="환경설정 탭">
      {SETTINGS_TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={!searching && activeTab === tab.id}
          aria-controls={`settings-tabpanel-${tab.id}`}
          className={`settings-tab ${!searching && activeTab === tab.id ? "active" : ""}`}
          onClick={() => { setSettingsQuery(""); setActiveTab(tab.id); }}
        >
          <span className="settings-tab-icon" aria-hidden="true">
            {isO2 ? <Icon name={SETTINGS_GROUP_ICONS[tab.id]} size={16} /> : tab.icon}
          </span>
          <span className="settings-tab-label">{tab.label}</span>
          {isO2 && groupCounts[tab.id] != null && <span className="settings-tab-count">{groupCounts[tab.id]}</span>}
        </button>
      ))}
    </nav>
  );

  return (
    // v0.7.86 UI 8단계 — o2: 본문 영역 전체 페이지(← / Esc 로 대화로). classic: 예전 모달 오버레이
    <div className={`settings-overlay${isO2 ? " settings-overlay--page" : ""}`} onClick={isO2 ? undefined : onClose}>
      <div className="settings-panel" onClick={(e) => e.stopPropagation()}
        {...(isO2 ? { role: "region", "aria-label": "설정" } : {})}>
        {!isO2 && <CornerBrackets corners={["tl", "tr", "bl", "br"]} size={12} />}

        {!isO2 && (
          <div className="settings-header">
            <div>
              <div className="eyebrow">설정</div>
              <h2 className="display settings-title">환경설정</h2>
            </div>
            <button className="settings-close" onClick={onClose} aria-label="닫기">
              ×
            </button>
          </div>
        )}

        {isO2 ? (
          // fidC — o2: 목업처럼 왼쪽 열 = [← 대화로 돌아가기 Esc] · 검색 · 9개 그룹(라인 아이콘 + 섹션 수) · 버전/단축키 안내
          <div className="settings-nav-col">
            <button type="button" className="settings-back" onClick={onClose} aria-label="대화로 돌아가기" title="대화로 돌아가기 (Esc)">
              <Icon name="arrowLeft" size={16} />
              <span className="settings-back-label">대화로 돌아가기</span>
              <span className="settings-back-kbd">Esc</span>
            </button>
            {settingsSearchBox}
            {settingsGroupNav}
            <div className="settings-nav-foot">
              K Desktop Agent{appVersion && appVersion !== "unknown" ? ` v${appVersion}` : ""}<br />
              Ctrl+K로 설정 섹션 바로 이동
            </div>
          </div>
        ) : (
          <>
            {settingsSearchBox}
            {settingsGroupNav}
          </>
        )}

        <div
          ref={settingsBodyRef}
          className="settings-body"
          data-active-tab={activeTab}
          data-searching={searching ? "true" : undefined}
          role="tabpanel"
          id={`settings-tabpanel-${activeTab}`}
        >
          {searching ? (
            <div className="settings-search-summary" role="status" style={{ order: -1 }}>
              {searchHits > 0 ? `'${settingsQuery.trim()}' 검색 결과 ${searchHits}개` : `'${settingsQuery.trim()}'에 맞는 설정이 없습니다`}
            </div>
          ) : (
            // 그룹 머리 (o2 에서만 보임 — classic 은 예전 모양 유지): 경로 · 큰 제목 · 한 줄 설명
            <div className="settings-group-intro" style={{ order: -1 }}>
              <div className="settings-group-crumb">설정 / {activeGroup.label}</div>
              <h1 className="settings-group-intro-title">{activeGroup.label}</h1>
              <p className="settings-group-intro-desc">{activeGroup.desc}</p>
            </div>
          )}
          {/* fidC — o2 권한과 안전: 상태 칩 + 4단계 흐름 요약 카드 (실제 상태에서 센다) */}
          {isO2 && !searching && activeTab === "safety" && (
            <O2SafetySummary
              autoApproval={autoApprovalOn}
              counts={{
                auto: permissions.filter((p) => p.level === "auto").length,
                ask: permissions.filter((p) => p.level === "ask").length,
                manual: permissions.filter((p) => p.level === "manual").length,
              }}
              locked={lockedTools.size}
              safeModeLabel={safeModeShortLabel(safeMode)}
            />
          )}

          {/* v0.7.86 UI 3b단계 — 화면 스타일: O2(새 배치) / 클래식(이전 배치). 즉시 적용 */}
          <section id="settings-sec-ui-layout" className="settings-section" data-tab="display" style={{ order: 5 }} data-testid="ui-layout-section">
            <div className="eyebrow">화면 스타일</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">화면 스타일</div>
                <div className="settings-row-desc">
                  O2는 새 배치, 클래식은 이전 배치입니다. 바로 적용됩니다.
                </div>
              </div>
              <Segmented<UiLayout>
                label="화면 스타일"
                value={uiLayout}
                options={[
                  { value: "o2", label: "O2" },
                  { value: "classic", label: "클래식" },
                ]}
                onChange={setUiLayout}
              />
            </div>
          </section>

          {/* UI 테마 섹션 */}
          <section id="settings-sec-theme" className="settings-section" data-tab="display" style={{ order: 10 }}>
            <div className="eyebrow">테마</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">UI 테마</div>
                <div className="settings-row-desc">
                  앱의 색상 테마를 선택합니다
                </div>
              </div>
              {/* Phase 96 (v0.6.38) — Cyber HUD (color-only 6개) vs Personality (3개) 그룹화 */}
              {(["color", "personality"] as const).map((group) => {
                const themesInGroup = THEMES.filter((t) =>
                  group === "personality" ? t.kind === "personality" : t.kind !== "personality"
                );
                if (themesInGroup.length === 0) return null;
                return (
                  <div key={group} className="theme-group">
                    <div className="theme-group-label">
                      {group === "color" ? "사이버 HUD — 액센트 컬러" : "Personality — 폰트·모양·표면 전부 다름"}
                    </div>
                    <div className="theme-grid">
                      {themesInGroup.map((theme) => (
                        <button
                          key={theme.id}
                          className={`theme-card ${currentTheme === theme.id ? "active" : ""} ${
                            theme.kind === "personality" ? "is-personality" : ""
                          }`}
                          onClick={() => changeTheme(theme.id)}
                          title={theme.description || theme.name}
                        >
                          <div
                            className="theme-preview"
                            style={{ backgroundColor: theme.preview }}
                          />
                          <span className="theme-name">{theme.name}</span>
                          {theme.fontHint && (
                            <span
                              className="theme-font-hint"
                              style={{ fontFamily: theme.fontHint }}
                            >
                              Aa {theme.fontHint}
                            </span>
                          )}
                          {theme.badge && (
                            <span className="theme-badge">{theme.badge}</span>
                          )}
                          {currentTheme === theme.id && (
                            <span className="theme-check">✓</span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 말풍선 색상 섹션 */}
          <section id="settings-sec-bubble" className="settings-section" data-tab="display" style={{ order: 20 }}>
            <div className="eyebrow">말풍선 색상</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">채팅 말풍선 커스터마이징</div>
                <div className="settings-row-desc">
                  사용자와 AI의 말풍선 색상을 원하는 대로 변경합니다
                </div>
              </div>

              <div className="bubble-color-grid">
                {/* 사용자 말풍선 */}
                <div className="bubble-color-section">
                  <div className="bubble-color-title"><EmojiLabel>👤 내 메시지</EmojiLabel></div>
                  <div className="bubble-color-row">
                    <span className="bubble-color-label">배경색</span>
                    <input
                      type="color"
                      className="bubble-color-picker"
                      value={rgbToHex(bubbleColors.userBg)}
                      onChange={(e) => handleBubbleColorChange("userBg", e.target.value)}
                    />
                    <span className="bubble-color-hex mono">{rgbToHex(bubbleColors.userBg)}</span>
                  </div>
                  <div className="bubble-color-row">
                    <span className="bubble-color-label">테두리</span>
                    <input
                      type="color"
                      className="bubble-color-picker"
                      value={rgbToHex(bubbleColors.userBorder)}
                      onChange={(e) => handleBubbleColorChange("userBorder", e.target.value)}
                    />
                    <span className="bubble-color-hex mono">{rgbToHex(bubbleColors.userBorder)}</span>
                  </div>
                  <div
                    className="bubble-preview bubble-preview-user"
                    style={{
                      background: `linear-gradient(180deg, rgba(${bubbleColors.userBg}, 0.15) 0%, rgba(${bubbleColors.userBg}, 0.06) 100%)`,
                      borderColor: `rgba(${bubbleColors.userBorder}, 0.25)`,
                    }}
                  >
                    미리보기 텍스트
                  </div>
                </div>

                {/* AI 말풍선 */}
                <div className="bubble-color-section">
                  <div className="bubble-color-title"><EmojiLabel>🤖 AI 메시지</EmojiLabel></div>
                  <div className="bubble-color-row">
                    <span className="bubble-color-label">배경색</span>
                    <input
                      type="color"
                      className="bubble-color-picker"
                      value={rgbToHex(bubbleColors.assistantBg)}
                      onChange={(e) => handleBubbleColorChange("assistantBg", e.target.value)}
                    />
                    <span className="bubble-color-hex mono">{rgbToHex(bubbleColors.assistantBg)}</span>
                  </div>
                  <div className="bubble-color-row">
                    <span className="bubble-color-label">테두리</span>
                    <input
                      type="color"
                      className="bubble-color-picker"
                      value={rgbToHex(bubbleColors.assistantBorder)}
                      onChange={(e) => handleBubbleColorChange("assistantBorder", e.target.value)}
                    />
                    <span className="bubble-color-hex mono">{rgbToHex(bubbleColors.assistantBorder)}</span>
                  </div>
                  <div
                    className="bubble-preview bubble-preview-assistant"
                    style={{
                      background: `rgb(${bubbleColors.assistantBg})`,
                      borderColor: `rgb(${bubbleColors.assistantBorder})`,
                    }}
                  >
                    미리보기 텍스트
                  </div>
                </div>
              </div>

              <button
                className="settings-btn"
                onClick={() => {
                  const defaultColors = {
                    userBg: "79, 232, 225",
                    userBorder: "79, 232, 225",
                    assistantBg: "20, 27, 45",
                    assistantBorder: "28, 37, 55",
                  };
                  saveBubbleColors(defaultColors);
                }}
              >
                기본값으로 초기화
              </button>
            </div>
          </section>

          {/* 에이전트 권한 섹션 */}
          <section id="settings-sec-approval" className="settings-section" data-tab="safety" style={{ order: 20 }}>
            <div className="eyebrow">실행 확인</div>
            {isO2 ? (
              <>
                <O2SecHead title="2. 실행 확인" badge="Codex·MCP 경로" path="설정 / 권한과 안전 / 실행 확인"
                  desc="실행 직전에 확인창으로 물어볼지 정합니다." />
                <div className="o2s-rows">
                  <O2Row icon="zap" title="확인 없이 실행"
                    sub="Codex·MCP의 명령·파일·도구 확인창을 띄우지 않고 바로 진행합니다. 질문·로그인 입력, 개별 도구 잠금, SafeMode 차단은 그대로 적용됩니다.">
                    <span className="o2-keys" title="Ctrl+Alt+A"><kbd className="o2-kbd">Ctrl</kbd><kbd className="o2-kbd">Alt</kbd><kbd className="o2-kbd">A</kbd></span>
                    <span className={`o2s-state${autoApprovalOn ? " is-on" : ""}`}>{autoApprovalOn ? "확인 없이 실행 중" : "확인 후 실행 (기본)"}</span>
                    <O2Switch checked={autoApprovalOn} onChange={toggleAutoApproval} label="확인 없이 실행" tone="warn" />
                  </O2Row>
                  <O2Row icon="msg" title="모든 대화에 적용"
                    sub="대화별로 따로 설정하지 않습니다. 헤더의 안전 칩, 대화 메뉴, 승인 창에서 같은 스위치를 씁니다. 선택은 이 PC에 저장됩니다.">
                    <span className="o2s-state">항상</span>
                  </O2Row>
                </div>
                {autoApprovalError && <p className="o2s-error" role="alert">{autoApprovalError}</p>}
              </>
            ) : (<>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">확인 없이 실행</div>
                <div className="settings-row-desc">
                  ON: 모든 대화의 Codex 명령·파일 승인 요청과 MCP 입력 확인을 창 없이 처리합니다.
                  OFF: 필요한 요청에 확인창을 표시합니다. 앱에서 Ctrl+Alt+A로도 전환합니다.
                  새 설치의 기본값은 OFF이며 선택은 이 PC에 저장됩니다.
                  입력이 필요한 질문·인증, 아래 기능별 허용 범위·개별 도구 잠금, SafeMode 차단은 그대로 적용됩니다.
                </div>
              </div>
              <ApprovalToggle />
            </div>
            </>)}
          </section>
          <section id="settings-sec-categories" className="settings-section" data-tab="safety" style={{ order: 10 }}>
            <div className="eyebrow">기능별 허용 범위</div>
            {isO2 ? (
              <>
                <O2SecHead title="1. 기능별 허용 범위" badge="묻기는 Claude 엔진만" path="설정 / 권한과 안전 / 기능별 허용 범위"
                  desc="AI가 파일·시스템·입력·네트워크 도구를 쓸 수 있는지 정합니다. 확인 없이 실행과는 별개입니다." />
                <div className="o2s-rows">
                  {permissions.map((perm) => (
                    <O2Row key={perm.id} icon={PERM_CATEGORY_ICONS[perm.category]}
                      title={<>{perm.name}<span className={`o2s-lvl o2s-lvl--${riskOfCategory(perm.id).level}`} title={`위험도 ${RISK_BADGES[riskOfCategory(perm.id).level].label} — ${riskOfCategory(perm.id).summary}`}>{RISK_BADGES[riskOfCategory(perm.id).level].label}</span></>}
                      sub={perm.description}>
                      <O2Seg label={`${perm.name} 허용 범위`} value={perm.level} onChange={(v) => updatePermission(perm.id, v)}
                        options={[
                          { value: "auto", label: "허용", tone: "a" },
                          { value: "ask", label: "실행 전 묻기", tone: "q" },
                          { value: "manual", label: "차단", tone: "x" },
                        ]} />
                    </O2Row>
                  ))}
                </div>
                <div className="o2s-legend">
                  <div className="o2s-legend--a"><b>허용</b>바로 사용</div>
                  <div className="o2s-legend--q" title="AI가 실행 전에 채팅으로 동의를 구합니다(모델 협조 기반, Claude 엔진만)."><b>실행 전 묻기</b>실행 전에 채팅으로 동의를 구함 (모델 협조 기반)</div>
                  <div className="o2s-legend--x" title="AI가 호출할 수 없습니다. 직접 하셔야 합니다."><b>차단</b>AI가 호출할 수 없음 · 직접 해야 함</div>
                </div>
                <details className="o2s-details">
                  <summary>적용 범위 자세히</summary>
                  <ul>
                    <li><b>실행 전 묻기</b>는 AI에게 동의를 받도록 지시하는 안내라 모델 협조에 기대며, Claude 엔진에서만 적용됩니다.</li>
                    <li><b>차단</b>은 해당 도구를 목록에서 빼고 호출을 거부합니다 (강제).</li>
                    <li>모든 엔진(Claude·Codex·Gemini·REST)에서 k-personal 도구의 차단, 개별 도구 잠금, SafeMode가 강제 적용됩니다.</li>
                    <li>Claude 엔진은 <code>Bash</code>를 파일 쓰기·삭제·앱 실행이 모두 허용일 때만 열고, <code>Task</code>·<code>Monitor</code>·<code>Skill</code>·<code>NotebookEdit</code> 같은 우회 통로는 항상 막습니다.</li>
                    <li>Codex·Gemini 엔진 자체의 셸·파일 편집 도구는 이 설정으로 막히지 않습니다. 막아야 하면 그 작업은 Claude 엔진으로 하세요.</li>
                  </ul>
                </details>
              </>
            ) : (<>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">기능별 허용 범위</div>
                <div className="settings-row-desc">
                  기능마다 AI가 KDA 도구를 쓸 수 있는 범위를 정합니다 (허용 / 실행 전 묻기 / 차단)
                </div>
              </div>

              {/* 권한 게이트 동작 안내 — 실제 sidecar 가 토글을 반영함 (v0.4.1+) */}
              <div
                className="settings-row-info"
                style={{
                  padding: "10px 12px",
                  background: "rgba(79, 232, 225, 0.06)",
                  border: "1px solid rgba(79, 232, 225, 0.25)",
                  borderRadius: "6px",
                  marginBottom: "12px",
                  fontSize: "0.85em",
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: "4px" }}>
                  ✓ 적용 범위
                </div>
                <div style={{ opacity: 0.85, lineHeight: 1.55 }}>
                  • <strong>허용</strong>: 해당 기능의 도구를 바로 씁니다.<br />
                  • <strong>실행 전 묻기</strong>: 도구를 쓰기 전에 AI가 의도를 설명하고
                  K님 동의(예: "응", "진행해")를 받도록 지시합니다. 모델 협조에 의존하는
                  안내이며 <em>Claude 엔진에서만</em> 적용됩니다.<br />
                  • <strong>차단</strong>: 해당 도구를 목록에서 빼고 호출을 거부합니다 (강제).<br />
                  • <strong>모든 엔진(Claude·Codex·Gemini·REST)</strong>에서 k-personal 도구(파일 정리·앱·화면·웹 등)의
                  "차단"과 아래 "정밀 잠금", SafeMode가 강제 적용됩니다.<br />
                  • Claude 엔진은 추가로 <code>Bash</code>를 파일 쓰기·삭제·앱 실행이 모두
                  허용일 때만 열고, <code>Task</code>·<code>Monitor</code>·<code>Skill</code>·
                  <code>NotebookEdit</code> 같은 우회 통로는 항상 막습니다.<br />
                  • 주의: Codex·Gemini 엔진 <em>자체</em>의 셸·파일 편집 도구는 이 설정으로 막히지 않습니다.
                  막아야 하면 해당 작업에서 Claude 엔진을 쓰세요.<br />
                </div>
              </div>

              <div className="permissions-legend">
                <span className="perm-badge perm-auto">허용</span>
                <span className="perm-badge perm-ask">실행 전 묻기</span>
                <span className="perm-badge perm-manual">차단</span>
              </div>

              {/* 파일 권한 */}
              <div className="permission-category">
                <div className="permission-category-title">📁 파일 관리</div>
                {permissionsByCategory.file.map((perm) => (
                  <div key={perm.id} className="permission-item">
                    <div className="permission-info">
                      <span className="permission-icon">{perm.icon}</span>
                      <div>
                        <div className="permission-name">
                          {perm.name}
                          {/* Phase 84 — 위험도 배지 (CATEGORY_RISK 기반). */}
                          {(() => {
                            const risk = riskOfCategory(perm.id);
                            const badge = RISK_BADGES[risk.level];
                            return (
                              <span
                                title={risk.summary}
                                style={{
                                  marginLeft: 8,
                                  fontSize: "0.7em",
                                  padding: "0.1em 0.5em",
                                  borderRadius: 4,
                                  background: `${badge.color}22`,
                                  border: `1px solid ${badge.color}66`,
                                  color: badge.color,
                                  fontWeight: 600,
                                  verticalAlign: "middle",
                                }}
                              >
                                {badge.icon} {badge.label}
                              </span>
                            );
                          })()}
                        </div>
                        <div className="permission-desc">{perm.description}</div>
                      </div>
                    </div>
                    <button
                      className={`perm-toggle perm-${perm.level}`}
                      onClick={() => updatePermission(perm.id, cyclePermissionLevel(perm.level))}
                    >
                      {getPermissionLabel(perm.level)}
                    </button>
                  </div>
                ))}
              </div>

              {/* 시스템 권한 */}
              <div className="permission-category">
                <div className="permission-category-title">⚙️ 시스템</div>
                {permissionsByCategory.system.map((perm) => (
                  <div key={perm.id} className="permission-item">
                    <div className="permission-info">
                      <span className="permission-icon">{perm.icon}</span>
                      <div>
                        <div className="permission-name">
                          {perm.name}
                          {/* Phase 84 — 위험도 배지 (CATEGORY_RISK 기반). */}
                          {(() => {
                            const risk = riskOfCategory(perm.id);
                            const badge = RISK_BADGES[risk.level];
                            return (
                              <span
                                title={risk.summary}
                                style={{
                                  marginLeft: 8,
                                  fontSize: "0.7em",
                                  padding: "0.1em 0.5em",
                                  borderRadius: 4,
                                  background: `${badge.color}22`,
                                  border: `1px solid ${badge.color}66`,
                                  color: badge.color,
                                  fontWeight: 600,
                                  verticalAlign: "middle",
                                }}
                              >
                                {badge.icon} {badge.label}
                              </span>
                            );
                          })()}
                        </div>
                        <div className="permission-desc">{perm.description}</div>
                      </div>
                    </div>
                    <button
                      className={`perm-toggle perm-${perm.level}`}
                      onClick={() => updatePermission(perm.id, cyclePermissionLevel(perm.level))}
                    >
                      {getPermissionLabel(perm.level)}
                    </button>
                  </div>
                ))}
              </div>

              {/* 입력 권한 */}
              <div className="permission-category">
                <div className="permission-category-title">🖱️ 입력 제어</div>
                {permissionsByCategory.input.map((perm) => (
                  <div key={perm.id} className="permission-item">
                    <div className="permission-info">
                      <span className="permission-icon">{perm.icon}</span>
                      <div>
                        <div className="permission-name">
                          {perm.name}
                          {/* Phase 84 — 위험도 배지 (CATEGORY_RISK 기반). */}
                          {(() => {
                            const risk = riskOfCategory(perm.id);
                            const badge = RISK_BADGES[risk.level];
                            return (
                              <span
                                title={risk.summary}
                                style={{
                                  marginLeft: 8,
                                  fontSize: "0.7em",
                                  padding: "0.1em 0.5em",
                                  borderRadius: 4,
                                  background: `${badge.color}22`,
                                  border: `1px solid ${badge.color}66`,
                                  color: badge.color,
                                  fontWeight: 600,
                                  verticalAlign: "middle",
                                }}
                              >
                                {badge.icon} {badge.label}
                              </span>
                            );
                          })()}
                        </div>
                        <div className="permission-desc">{perm.description}</div>
                      </div>
                    </div>
                    <button
                      className={`perm-toggle perm-${perm.level}`}
                      onClick={() => updatePermission(perm.id, cyclePermissionLevel(perm.level))}
                    >
                      {getPermissionLabel(perm.level)}
                    </button>
                  </div>
                ))}
              </div>

              {/* 네트워크 권한 */}
              <div className="permission-category">
                <div className="permission-category-title">🌐 네트워크</div>
                {permissionsByCategory.network.map((perm) => (
                  <div key={perm.id} className="permission-item">
                    <div className="permission-info">
                      <span className="permission-icon">{perm.icon}</span>
                      <div>
                        <div className="permission-name">
                          {perm.name}
                          {/* Phase 84 — 위험도 배지 (CATEGORY_RISK 기반). */}
                          {(() => {
                            const risk = riskOfCategory(perm.id);
                            const badge = RISK_BADGES[risk.level];
                            return (
                              <span
                                title={risk.summary}
                                style={{
                                  marginLeft: 8,
                                  fontSize: "0.7em",
                                  padding: "0.1em 0.5em",
                                  borderRadius: 4,
                                  background: `${badge.color}22`,
                                  border: `1px solid ${badge.color}66`,
                                  color: badge.color,
                                  fontWeight: 600,
                                  verticalAlign: "middle",
                                }}
                              >
                                {badge.icon} {badge.label}
                              </span>
                            );
                          })()}
                        </div>
                        <div className="permission-desc">{perm.description}</div>
                      </div>
                    </div>
                    <button
                      className={`perm-toggle perm-${perm.level}`}
                      onClick={() => updatePermission(perm.id, cyclePermissionLevel(perm.level))}
                    >
                      {getPermissionLabel(perm.level)}
                    </button>
                  </div>
                ))}
              </div>
            </div>
            </>)}
          </section>

          {/* ─── Phase 113.3 (v0.6.67) — 성능 모드 토글 ────────────────
              K 의 응답속도 ↔ 답변 질 trade-off 직접 조절.
              OFF (default, 균형): cap 8000, slice 16, threshold 0.7 — 답변 질 거의 보존
              ON (빠른 모드):        cap 4000, slice 12, threshold 0.6 — 응답속도 우선
              localStorage key kda_fast_mode. App.tsx 가 listen 해서 즉시 적용. */}
          <section id="settings-sec-perf" className="settings-section" data-tab="ai" style={{ order: 20 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">⚡ </span>성능 모드</div>
            <PerformanceModeToggle />
            {/* Phase 113.4 (v0.6.68) — 마지막 trim 통계 + 모델 한도 가시화.
                K 가 답변 질 의심 시 "지금 trim 됐나" 즉시 확인 가능.
                + Phase 52 의 model_context_window override 결과도 노출. */}
            <TrimStatCard />
            {/* Phase 115 (v0.6.70) — 채팅창 도구 이미지 표시 모드.
                모델이 작업 중 찍는 스크린샷 도배 방지 (기본 접기). */}
            <ToolImageModeToggle />
          </section>

          {/* v0.7.1 — 실험 기능 (에이전트) 토글. ~/.kda/agent-flags.json. 전부 기본 OFF.
              효과는 다음 turn 부터 (시스템 프롬프트/도구 게이트가 turn 시작 시 고정). */}
          <section id="settings-sec-experimental" className="settings-section" data-tab="agent" style={{ order: 10 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🧪 </span>실험 기능 (에이전트)</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">
                  Hermes 연구 기능 — 토글 (전부 기본 OFF)
                </div>
                <div className="settings-row-desc">
                  켜면 다음 메시지(turn)부터 적용됩니다. OFF 면 해당 MCP 도구가 차단되고 가이던스도
                  미주입 → 기존 동작과 100% 동일. 확인 사유(전원·삭제·배포·실자금/보안·사람 검증·진행 불가)는 계속 K 에게 묻습니다.
                </div>
              </div>
              <div style={{ marginTop: 4 }}>
                {[
                  {
                    key: "nudge",
                    title: "턴경계 self-nudge",
                    desc: "승인된 작업이 안 끝났으면 멈추지 않고 이어서 진행. 답변이 확인 사유 없는 질문(\"골라 주세요\")으로 끝나면 같은 대화에 '추천안으로 진행' 을 자동 주입 (대화당 연속 2회까지, 기록: ~/.kda/auto-continue.log).",
                    risk: "낮음",
                  },
                  {
                    key: "failureCapture",
                    title: "실패 자동포착",
                    desc: "도구 실패/지적 시 원인·회피책을 묻지 않고 pitfall 파일에 기록(새 파일·append)하고 경로만 보고. 덮어쓰기는 확인. 자기수정 메모리가 꺼져 있으면 보고에만 적음.",
                    risk: "낮음",
                  },
                  {
                    key: "memoryWrite",
                    title: "자기수정 메모리",
                    desc: "db_memory_write 도구 활성 — ~/.kda/memory/*.md 기록 (덮어쓰기 전 확인 + .bak 백업).",
                    risk: "중간",
                  },
                  {
                    key: "schedule",
                    title: "일정 / 리마인더",
                    desc: "db_schedule_* 도구 활성 — 일정 저장·도래 알림. 백그라운드 자동 실행 없음.",
                    risk: "낮음",
                  },
                  {
                    key: "skillRegistry",
                    title: "스킬 import",
                    desc: "db_skill_scan/import 도구 활성 — 외부 SKILL.md 5겹 검증 후 K 승인 시에만 설치.",
                    risk: "중간",
                  },
                  {
                    key: "projectMode",
                    title: "프로젝트 모드 (#3)",
                    desc: "폴더(프로젝트)에 부여한 프로필(금지 도구·메모리 태그·기본 경로)을 enforce — 대화별 스코프 격리. 폴더 우클릭→프로젝트 지침에서 프로필 설정.",
                    risk: "낮음",
                  },
                  {
                    key: "reaMcp",
                    title: "REA 리버스 엔지니어링 도구",
                    desc: "프로젝트 모드 ON + 폴더 프로필에서 'REA 사용'을 체크한 대화에만 REA MCP(고정 버전)를 연결. Claude·Codex 엔진만 지원. 기본은 정적 분석만 — 앱 실행·계측·adb 도구는 폴더별로 따로 허용해야 열림.",
                    risk: "중간",
                  },
                ].map((feat) => (
                  <div
                    key={feat.key}
                    className="settings-row"
                    style={{ alignItems: "flex-start" }}
                  >
                    <div className="settings-row-info">
                      <div className="settings-row-title">
                        {feat.title}{" "}
                        <span
                          style={{
                            fontSize: "0.72em",
                            opacity: 0.6,
                            fontWeight: 400,
                          }}
                        >
                          위험도 {feat.risk}
                        </span>
                      </div>
                      <div className="settings-row-desc">{feat.desc}</div>
                    </div>
                    <label className="toggle">
                      <input
                        type="checkbox"
                        checked={!!agentFlags[feat.key]}
                        onChange={() => toggleAgentFlag(feat.key)}
                        disabled={agentFlagBusy === feat.key}
                      />
                      <span className="toggle-slider"></span>
                    </label>
                  </div>
                ))}
              </div>
              <div
                style={{
                  marginTop: 8,
                  fontSize: "0.78em",
                  opacity: 0.65,
                }}
              >
                REA 설치:{" "}
                {reaStatus
                  ? reaStatus.installed && reaStatus.version === reaStatus.pinned
                    ? `✓ ${reaStatus.version} (고정 ${reaStatus.pinned})`
                    : reaStatus.installed
                      ? `⚠ 버전 불일치 ${reaStatus.version ?? "?"} — 고정 ${reaStatus.pinned} 필요 (주입 안 됨)`
                      : `없음 — ${reaStatus.root} 에 rea-agents@${reaStatus.pinned} 설치 필요 (주입 안 됨)`
                  : "확인 중…"}
                <br />
                soul.md (에이전트 정체성):{" "}
                {soulStatus
                  ? soulStatus.exists
                    ? `✓ 로드됨 (${soulStatus.bytes}B)`
                    : "없음 (~/.kda/soul.md 생성 시 시스템 프롬프트에 주입)"
                  : "확인 중…"}
              </div>
            </div>
          </section>

          {/* Phase 137 (v0.7.9) — 멀티 에이전트 오케스트레이션 opt-in.
              ON + 엔진 2개 이상이면 매 메시지가 fan-out (병렬 질의) → 메인 엔진(Claude 우선) 종합.
              비용/시간이 엔진 수만큼 늘어나므로 기본 OFF + 명시적 선택. */}
          <section id="settings-sec-orchestration" className="settings-section" data-tab="ai" style={{ order: 30 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🤝 </span>멀티 엔진 오케스트레이션 (실험)</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row" style={{ alignItems: "flex-start" }}>
                <div className="settings-row-info">
                  <div className="settings-row-title">병렬 질의 + 종합 답변</div>
                  <div className="settings-row-desc">
                    켜면 매 메시지를 선택한 엔진들에 동시에 보내고, 메인 엔진(Claude 우선)이
                    답변들을 비교·종합해 최종 답변을 만듭니다. 엔진별 의견 카드가 먼저 표시되고
                    종합이 마지막에 나옵니다. 서브턴은 도구 호출 없이 텍스트만 (충돌 방지).
                    <EmojiLabel>⚠ 사용량·응답시간이 엔진 수만큼 증가합니다.</EmojiLabel>
                  </div>
                </div>
                <label className="toggle">
                  <input type="checkbox" checked={orchEnabled} onChange={toggleOrchEnabled} />
                  <span className="toggle-slider"></span>
                </label>
              </div>
              {orchEnabled && (
                <div style={{ marginTop: 4 }}>
                  {[
                    { id: "claude", label: "Claude (Max 구독)", note: "메인 엔진 — 종합 담당" },
                    { id: "codex", label: "GPT (Codex — ChatGPT 구독)", note: "Codex 로그인 필요" },
                    { id: "gemini-cli", label: "Gemini (CLI — 구독 OAuth/API 키)", note: "Google 로그인 또는 Gemini 키 필요" },
                  ].map((eng) => (
                    <div key={eng.id} className="settings-row" style={{ alignItems: "flex-start" }}>
                      <div className="settings-row-info">
                        <div className="settings-row-title">{eng.label}</div>
                        <div className="settings-row-desc">{eng.note}</div>
                      </div>
                      <label className="toggle">
                        <input
                          type="checkbox"
                          checked={orchEngines.includes(eng.id)}
                          onChange={() => toggleOrchEngine(eng.id)}
                        />
                        <span className="toggle-slider"></span>
                      </label>
                    </div>
                  ))}
                  <div style={{ marginTop: 8, fontSize: "0.78em", opacity: 0.65 }}>
                    {orchEngines.length >= 2
                      ? `✓ ${orchEngines.length}개 엔진 선택됨 — 다음 메시지부터 병렬 질의`
                      : "⚠ 엔진을 2개 이상 선택해야 작동합니다 (1개 이하면 일반 단일 엔진 모드)"}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* ─── 정밀 잠금 섹션 (개별 도구 단위 차단) ─────────────────── */}
          <section id="settings-sec-precise-lock" className="settings-section" data-tab="safety" style={{ order: 30 }}>
            <div className="eyebrow">정밀 잠금</div>
            {isO2 && (
              <>
                <O2SecHead title="3. 개별 도구 잠금" path="설정 / 권한과 안전 / 개별 도구 잠금"
                  desc="특정 도구를 이름으로 잠급니다. 잠긴 도구는 어떤 설정에서도 실행되지 않습니다 (Codex·Gemini 자체 셸·파일 편집은 제외)." />
                <div className="o2s-rows">
                  {lockedTools.size === 0 ? (
                    <O2Row icon="lock" title="잠긴 도구 없음" sub="아래 도구 목록에서 체크하면 여기에 표시됩니다." />
                  ) : (
                    // dzC — 목업 v2.1: 잠긴 도구를 한 줄에 칩으로 (칩의 ✕ = 기존 잠금 해제)
                    <O2Row icon="lock" title="잠긴 도구" sub={`${lockedTools.size}개 잠김 · 아래 목록에서 더 잠글 수 있어요`}>
                      <O2LockChips names={[...lockedTools].sort()} onUnlock={toggleLockTool} />
                    </O2Row>
                  )}
                </div>
                <div className="o2s-subhead">도구 목록에서 잠그기</div>
              </>
            )}
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">개별 도구 잠금 ({lockedTools.size}개 잠김)</div>
                <div className="settings-row-desc">
                  기능별 허용 범위가 "허용"이어도 여기서 체크한 k-personal·Claude 도구는 모든 엔진에서 호출이 거부됩니다 (Codex·Gemini 자체 셸·파일 편집은 제외).
                  카테고리 단위로는 너무 거친 통제가 필요할 때 사용하세요.
                </div>
              </div>

              <div
                className="tool-lock-examples"
                style={{
                  padding: "10px 12px",
                  background: "rgba(249, 115, 22, 0.06)",
                  border: "1px solid rgba(249, 115, 22, 0.25)",
                  borderRadius: "6px",
                  marginBottom: "12px",
                  fontSize: "0.85em",
                  lineHeight: 1.55,
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: "4px" }}>
                  <EmojiLabel>💡 사용 예시</EmojiLabel>
                </div>
                <div style={{ opacity: 0.85 }}>
                  • <strong>마우스는 허용, 키보드 입력은 잠금</strong>: 시스템 제어를 자동으로 두고
                  <code> cc_keyboard_type</code> · <code>cc_keyboard_hotkey</code> 만 체크<br />
                  • <strong>읽기는 허용, Bash 만 잠금</strong>: 셸 카테고리에서 <code>Bash</code> 만 체크<br />
                  • <strong>이동은 허용, 자동 정리만 잠금</strong>: 파일 삭제 카테고리에서
                  <code> fm_organize_folder</code> 만 체크
                </div>
              </div>

              {lockedTools.size > 0 && (
                <div style={{ marginBottom: "12px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  <button
                    className="settings-btn settings-btn-danger"
                    onClick={clearAllLocks}
                    title="모든 개별 잠금 해제 (카테고리 토글은 영향 없음)"
                  >
                    <EmojiLabel>🔓 모든 잠금 해제 ({lockedTools.size})</EmojiLabel>
                  </button>
                </div>
              )}

              {TOOL_CATALOG.map((category) => {
                const isExpanded = expandedCategories.has(category.permId);
                const lockedInCat = category.tools.filter((t) => lockedTools.has(t.name)).length;
                const allLocked = lockedInCat === category.tools.length;
                const someLocked = lockedInCat > 0;

                return (
                  <div key={category.permId} className="permission-category">
                    <div
                      className="permission-category-title"
                      style={{
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        userSelect: "none",
                      }}
                      onClick={() => toggleExpand(category.permId)}
                    >
                      <span>
                        <span style={{ display: "inline-block", width: "16px" }}>
                          {isO2 ? <Icon name={isExpanded ? "chevronDown" : "chevronRight"} size={14} /> : isExpanded ? "▼" : "▶"}
                        </span>
                        {" "}<span className="eyebrow-emoji">{category.icon} </span>{category.title}
                        {someLocked && (
                          <span
                            style={{
                              marginLeft: "8px",
                              fontSize: "0.8em",
                              padding: "1px 8px",
                              borderRadius: "10px",
                              background: allLocked ? "rgba(239, 68, 68, 0.2)" : "rgba(249, 115, 22, 0.2)",
                              color: allLocked ? "#ef4444" : "#f97316",
                              border: `1px solid ${allLocked ? "rgba(239, 68, 68, 0.4)" : "rgba(249, 115, 22, 0.4)"}`,
                            }}
                          >
                            {lockedInCat}/{category.tools.length} 잠김
                          </span>
                        )}
                      </span>
                      <button
                        className="settings-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleLockCategory(category, !allLocked);
                        }}
                        style={{ fontSize: "0.85em", padding: "4px 10px" }}
                        title={allLocked ? "이 카테고리 전체 해제" : "이 카테고리 전체 잠금"}
                      >
                        {allLocked ? "전체 해제" : "전체 잠금"}
                      </button>
                    </div>

                    {isExpanded && (
                      <div style={{ paddingLeft: "8px" }}>
                        {category.tools.map((tool) => {
                          const locked = lockedTools.has(tool.name);
                          return (
                            <label
                              key={tool.name}
                              className="permission-item"
                              style={{
                                cursor: "pointer",
                                opacity: locked ? 1 : 0.85,
                                background: locked ? "rgba(239, 68, 68, 0.05)" : undefined,
                                borderColor: locked ? "rgba(239, 68, 68, 0.3)" : undefined,
                              }}
                            >
                              <div className="permission-info">
                                <input
                                  type="checkbox"
                                  checked={locked}
                                  onChange={() => toggleLockTool(tool.name)}
                                  style={{
                                    width: "18px",
                                    height: "18px",
                                    marginRight: "10px",
                                    cursor: "pointer",
                                    accentColor: "#ef4444",
                                  }}
                                />
                                <div>
                                  <div
                                    className="permission-name mono"
                                    style={{
                                      fontSize: "0.92em",
                                      color: tool.destructive ? "#f97316" : undefined,
                                    }}
                                  >
                                    {tool.label}
                                    {tool.destructive && (
                                      <span
                                        style={{
                                          marginLeft: "6px",
                                          fontSize: "0.75em",
                                          opacity: 0.7,
                                        }}
                                      >
                                        <EmojiLabel>⚠ 파괴적</EmojiLabel>
                                      </span>
                                    )}
                                  </div>
                                  {tool.desc && (
                                    <div className="permission-desc" style={{ fontSize: "0.8em" }}>
                                      {tool.desc}
                                    </div>
                                  )}
                                </div>
                              </div>
                              {locked && (
                                <span
                                  style={{
                                    fontSize: "0.8em",
                                    color: "#ef4444",
                                    fontWeight: 600,
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  <EmojiLabel>🔒 잠김</EmojiLabel>
                                </span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* API 키 / 인증 섹션 */}
          <section id="settings-sec-providers" className="settings-section" data-tab="ai" style={{ order: 10 }}>
            <div className="eyebrow">AI 모델 연동</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">제공자 / 모델</div>
                <div className="settings-row-desc">
                  Claude (Max 구독) / Codex (ChatGPT 구독) / Gemini CLI / 외부 API (OpenAI, Gemini, OpenRouter, Anthropic) 중에서 선택합니다.
                </div>
              </div>

              {/* 제공자 탭 */}
              <div className="api-provider-tabs">
                {API_PROVIDERS.map((provider) => {
                  const usable = provider.noKeyRequired || !!apiKeys[provider.id];
                  return (
                    <button
                      key={provider.id}
                      className={`api-provider-tab ${activeProvider === provider.id ? "active" : ""} ${usable ? "has-key" : ""}`}
                      onClick={() => setActiveProvider(provider.id)}
                      title={chatProvider === provider.id ? "현재 채팅에 사용 중" : "탭으로 전환"}
                    >
                      <span className="api-provider-icon"><EmojiIcon e={provider.icon} fallback="cpu" noDot /></span>
                      <span className="api-provider-name">{provider.name.split(" ")[0]}</span>
                      {usable && <span className="api-key-check">✓</span>}
                      {chatProvider === provider.id && (
                        <span
                          className="api-key-check"
                          style={{ color: "var(--accent)" }}
                        >
                          ●
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* 선택된 제공자 설정 */}
              {currentProvider && (
                <div className="api-key-form">
                  <div className="api-key-header">
                    <span><span className="eyebrow-emoji">{currentProvider.icon} </span>{currentProvider.name}</span>
                    <a
                      href={currentProvider.docsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="api-key-docs"
                    >
                      {currentProvider.noKeyRequired ? "문서 →" : "API 키 발급 →"}
                    </a>
                  </div>

                  {currentProvider.note && (
                    <div
                      style={{
                        fontSize: "0.85em",
                        opacity: 0.75,
                        marginBottom: "10px",
                      }}
                    >
                      {currentProvider.note}
                    </div>
                  )}

                  {/* Codex (ChatGPT OAuth) 전용 — codex login + MCP 등록 + 인증 상태 */}
                  {currentProvider.noKeyRequired && currentProvider.id === "codex" && (
                    <div
                      style={{
                        marginBottom: "12px",
                        padding: "10px 12px",
                        background: "rgba(34, 197, 94, 0.05)",
                        border: "1px solid rgba(34, 197, 94, 0.2)",
                        borderRadius: "4px",
                      }}
                    >
                      {/* CLI / 인증 상태 표시 */}
                      <div style={{ fontSize: "0.85em", marginBottom: "10px" }}>
                        <div style={{ marginBottom: "4px" }}>
                          <span style={{ opacity: 0.7 }}>Codex CLI: </span>
                          <span
                            className="mono"
                            style={{
                              color: codexAuth?.cli_available
                                ? "var(--accent)"
                                : "var(--warn, #ff9800)",
                            }}
                          >
                            {codexAuth?.cli_available ? "✓ 사용 가능" : "✗ 미설치 (npm i -g @openai/codex)"}
                          </span>
                        </div>
                        <div>
                          <span style={{ opacity: 0.7 }}>인증 상태: </span>
                          <span
                            className="mono"
                            style={{
                              color: codexAuth?.authenticated
                                ? "var(--accent)"
                                : "var(--warn, #ff9800)",
                            }}
                          >
                            {codexAuth?.authenticated
                              ? "✓ 로그인됨 (~/.codex/auth.json)"
                              : "✗ 로그인 필요"}
                          </span>
                        </div>
                      </div>

                      <div
                        style={{
                          fontSize: "0.85em",
                          marginBottom: "8px",
                          opacity: 0.85,
                        }}
                      >
                        아래 [codex login] 버튼을 누르면 백그라운드에서 codex login 이 실행되고
                        시스템 브라우저가 자동으로 열려 ChatGPT OAuth 페이지로 이동합니다.
                        브라우저에서 로그인 완료 후 이 화면의 인증 상태가 자동 갱신됩니다.
                      </div>

                      <div className="api-key-actions" style={{ flexWrap: "wrap", gap: 8 }}>
                        <button
                          className="settings-btn settings-btn-primary"
                          onClick={handleCodexLogin}
                          disabled={
                            codexLoginStatus === "running" ||
                            !codexAuth?.cli_available
                          }
                          title={
                            codexAuth?.cli_available
                              ? "백그라운드 codex login + 브라우저 OAuth"
                              : "Codex CLI 가 PATH 에 없음"
                          }
                        >
                          <EmojiLabel>{codexLoginStatus === "running"
                            ? "브라우저 확인 중…"
                            : codexAuth?.authenticated
                            ? "🔄 codex login 다시"
                            : "🔑 codex login 실행"}</EmojiLabel>
                        </button>
                        <button
                          className="settings-btn"
                          onClick={handleCodexRegisterMcp}
                          disabled={
                            codexMcpRegistering ||
                            !codexAuth?.cli_available ||
                            !codexAuth?.authenticated
                          }
                          title="codex mcp add k-personal — Codex 도 K-Personal MCP 도구 사용"
                        >
                          <EmojiLabel>{codexMcpRegistering
                            ? "등록 중…"
                            : "🔌 K-Personal MCP 등록"}</EmojiLabel>
                        </button>
                        <button
                          className="settings-btn"
                          onClick={refreshCodexAuth}
                          title="인증 상태 다시 조회"
                        >
                          ↻ 새로고침
                        </button>
                      </div>

                      {codexLoginStatus === "error" && codexLoginError && (
                        <div
                          style={{
                            marginTop: 8,
                            fontSize: "0.85em",
                            color: "var(--warn, #ff9800)",
                          }}
                        >
                          <EmojiLabel>⚠ {codexLoginError}</EmojiLabel>
                        </div>
                      )}
                      {codexMcpResult && (
                        <div
                          style={{
                            marginTop: 8,
                            fontSize: "0.85em",
                            opacity: 0.85,
                          }}
                          className="mono"
                        >
                          {codexMcpResult}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Phase 135 — Gemini CLI (Google 구독 OAuth) 전용 — 내장 로그인 + 인증 상태 */}
                  {currentProvider.noKeyRequired && currentProvider.id === "gemini-cli" && (
                    <div
                      style={{
                        marginBottom: "12px",
                        padding: "10px 12px",
                        background: "rgba(66, 133, 244, 0.05)",
                        border: "1px solid rgba(66, 133, 244, 0.25)",
                        borderRadius: "4px",
                      }}
                    >
                      <div style={{ fontSize: "0.85em", marginBottom: "10px" }}>
                        <div style={{ marginBottom: "4px" }}>
                          <span style={{ opacity: 0.7 }}>Gemini CLI: </span>
                          <span
                            className="mono"
                            style={{
                              color: geminiAuth?.cli_available
                                ? "var(--accent)"
                                : "var(--warn, #ff9800)",
                            }}
                          >
                            {geminiAuth?.cli_available
                              ? "✓ 사용 가능"
                              : "✗ 미설치 (npm i -g @google/gemini-cli)"}
                          </span>
                        </div>
                        <div>
                          <span style={{ opacity: 0.7 }}>구독 인증: </span>
                          <span
                            className="mono"
                            style={{
                              color: geminiAuth?.authenticated
                                ? "var(--accent)"
                                : "var(--warn, #ff9800)",
                            }}
                          >
                            {geminiAuth?.authenticated
                              ? "✓ 로그인됨 (~/.gemini/oauth_creds.json)"
                              : "✗ 미로그인 (또는 Gemini REST API 키로 대체 가능)"}
                          </span>
                        </div>
                      </div>

                      <div
                        style={{
                          fontSize: "0.85em",
                          marginBottom: "8px",
                          opacity: 0.85,
                        }}
                      >
                        아래 [Google 계정으로 로그인] 버튼을 누르면 시스템 브라우저가 열려
                        Google OAuth 동의 화면으로 이동합니다. 로그인 완료 후 이 화면의 인증
                        상태가 자동 갱신되며, API 키 없이 구독(Code Assist) 한도로 Gemini CLI
                        가 구동됩니다. (K-Personal MCP 는 첫 turn 에 자동 등록)
                      </div>

                      <div className="api-key-actions" style={{ flexWrap: "wrap", gap: 8 }}>
                        <button
                          className="settings-btn settings-btn-primary"
                          onClick={handleGeminiLogin}
                          disabled={geminiLoginStatus === "running"}
                          title="시스템 브라우저로 Google OAuth — 완료 시 ~/.gemini/oauth_creds.json 캐시"
                        >
                          <EmojiLabel>{geminiLoginStatus === "running"
                            ? "브라우저에서 로그인 진행 중…"
                            : geminiAuth?.authenticated
                            ? "🔄 Google 계정 다시 로그인"
                            : "🔑 Google 계정으로 로그인"}</EmojiLabel>
                        </button>
                        <button
                          className="settings-btn"
                          onClick={refreshGeminiAuth}
                          title="인증 상태 다시 조회"
                        >
                          ↻ 새로고침
                        </button>
                      </div>

                      {geminiLoginStatus === "error" && geminiLoginError && (
                        <div
                          style={{
                            marginTop: 8,
                            fontSize: "0.85em",
                            color: "var(--warn, #ff9800)",
                          }}
                        >
                          <EmojiLabel>⚠ {geminiLoginError}</EmojiLabel>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Max 구독 (claude provider) 전용: claude login 버튼 */}
                  {currentProvider.noKeyRequired && currentProvider.id === "claude" && (
                    <div
                      style={{
                        marginBottom: "12px",
                        padding: "10px 12px",
                        background: "rgba(79, 232, 225, 0.05)",
                        border: "1px solid rgba(79, 232, 225, 0.2)",
                        borderRadius: "4px",
                      }}
                    >
                      <div
                        style={{
                          fontSize: "0.85em",
                          marginBottom: "8px",
                          opacity: 0.85,
                        }}
                      >
                        Max 구독을 처음 인증하거나 토큰이 만료됐을 때 아래 버튼을 누르면
                        새 콘솔 창에서 <span className="mono">claude auth login</span> 이
                        실행됩니다. 안내에 따라 브라우저 OAuth 를 완료하세요.
                      </div>
                      <div className="api-key-actions">
                        <button
                          className="settings-btn settings-btn-primary"
                          onClick={handleClaudeLogin}
                          disabled={loginStatus === "running"}
                        >
                          <EmojiLabel>{loginStatus === "running"
                            ? "콘솔 창 확인…"
                            : "🔑 claude auth login 실행"}</EmojiLabel>
                        </button>
                        {loginStatus === "running" && (
                          <span
                            style={{
                              fontSize: "0.85em",
                              opacity: 0.7,
                              alignSelf: "center",
                            }}
                          >
                            새 콘솔 창에서 OAuth 진행 후 Sidecar 재시작이 필요할 수 있습니다.
                          </span>
                        )}
                        {loginStatus === "error" && loginError && (
                          <span
                            style={{
                              fontSize: "0.85em",
                              color: "var(--warn, #ff9800)",
                              alignSelf: "center",
                            }}
                          >
                            <EmojiLabel>⚠ {loginError}</EmojiLabel>
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* API 키 입력 (Max 구독 제외) */}
                  {!currentProvider.noKeyRequired && (
                    <>
                      <div className="api-key-input-row">
                        <input
                          type={showKeys[currentProvider.id] ? "text" : "password"}
                          className="api-key-input mono"
                          placeholder={currentProvider.placeholder}
                          value={apiKeys[currentProvider.id] || ""}
                          onChange={(e) => setApiKeys({
                            ...apiKeys,
                            [currentProvider.id]: e.target.value
                          })}
                        />
                        <button
                          className="api-key-toggle"
                          onClick={() => setShowKeys({
                            ...showKeys,
                            [currentProvider.id]: !showKeys[currentProvider.id]
                          })}
                          title={showKeys[currentProvider.id] ? "숨기기" : "보기"}
                        >
                          {showKeys[currentProvider.id] ? "🙈" : "👁"}
                        </button>
                      </div>

                      <div className="api-key-actions">
                        <button
                          className="settings-btn settings-btn-primary"
                          onClick={() => saveAPIKey(currentProvider.id, apiKeys[currentProvider.id] || "")}
                          disabled={savingKey === currentProvider.id || !apiKeys[currentProvider.id]}
                        >
                          {savingKey === currentProvider.id ? "저장 중..." : "저장"}
                        </button>
                        {apiKeys[currentProvider.id] && (
                          <button
                            className="settings-btn settings-btn-danger"
                            onClick={() => removeAPIKey(currentProvider.id)}
                          >
                            삭제
                          </button>
                        )}
                      </div>
                    </>
                  )}

                  {currentProvider.id === "codex" && (
                    <div style={{ marginTop: "14px" }}>
                      <div className="settings-row-title" style={{ fontSize: "0.95em", marginBottom: "6px" }}>모델 선택 방식</div>
                      <select
                        className="api-key-input"
                        aria-label="Codex 모델 선택 방식"
                        value={codexModelMode}
                        onChange={(e) => saveCodexModelMode(e.target.value as "auto" | "manual")}
                        style={{ width: "100%", padding: "8px 10px" }}
                      >
                        <option value="auto">자동 — 요청에 맞춰 선택 후 전송</option>
                        <option value="manual">수동 — 내가 고른 모델로 전송</option>
                      </select>
                      {codexModelMode === "auto" && (
                        <div className="settings-row-desc" style={{ marginTop: "6px" }}>
                          요청별로 Luna / Sol / Astra와 추론 강도를 다시 선택합니다. 대화의 기존 모델 지정은 자동 모드에서 적용되지 않습니다.
                          Codex 계정 사용량은 공통 한도이며 모델별 잔량은 추정하지 않습니다.
                        </div>
                      )}
                    </div>
                  )}

                  {/* 모델 드롭박스 */}
                  <div style={{ marginTop: "14px" }}>
                    <div
                      className="settings-row-title"
                      style={{ fontSize: "0.95em", marginBottom: "6px" }}
                    >
                      {currentProvider.id === "codex" ? "수동 모델" : "모델 선택"}
                    </div>
                    {isCatalogProvider(currentProvider.id) && (
                      <div style={{ marginBottom: 8 }}>
                        <button type="button" className="btn-sm" disabled={catalogRefreshing}
                          onClick={() => void updateEnginesAndModels()}>
                          {catalogRefreshing ? "CLI 및 모델 목록 업데이트 중…" : "CLI 및 모델 목록 업데이트"}
                        </button>
                        <div className="settings-row-desc" role="status">
                          {catalogError
                            ? `${catalogError} 기존 목록을 계속 표시합니다.`
                            : catalog
                              ? `${catalog.version ? `CLI ${catalog.version} · ` : ""}${catalog.models.length}개 모델 · ${new Date(catalog.checkedAt).toLocaleString("ko-KR")} 확인`
                              : "Codex와 Claude Code를 업데이트하고 선택 가능한 모델을 불러옵니다."}
                        </div>
                        {(["codex", "claude"] as const).filter((provider) => provider !== currentProvider.id).map((provider) => {
                          const other = modelCatalogs[provider];
                          const error = catalogErrors[provider];
                          if (!error && !other?.version) return null;
                          return (
                            <div className="settings-row-desc" role="status" key={provider}>
                              {provider === "codex" ? "Codex" : "Claude Code"} · {error ?? `CLI ${other?.version} · ${other?.models.length}개 모델`}
                            </div>
                          );
                        })}
                        <div className="settings-row-desc">새 CLI는 다음 대화 요청부터 적용됩니다.</div>
                      </div>
                    )}
                    <select
                      className="api-key-input mono"
                      value={
                        chatProvider === currentProvider.id
                          ? chatModel
                          : defaultModelOf(currentProvider.id)
                      }
                      aria-label={`${currentProvider.name} 기본 모델`}
                      onChange={(e) => {
                        // 사용 중인 엔진이면 즉시 적용 + 기본 모델 기억.
                        // 다른 엔진 탭에서는 엔진을 바꾸지 않고 그 엔진의 기본 모델만 저장한다.
                        if (chatProvider === currentProvider.id) {
                          saveActiveProvider(currentProvider.id, e.target.value);
                        } else {
                          rememberDefaultModel(currentProvider.id, e.target.value);
                        }
                      }}
                      disabled={currentProvider.id === "codex" && codexModelMode === "auto"}
                      style={{ width: "100%", padding: "8px 10px" }}
                    >
                      {providerModelOptions(currentProvider.id, chatProvider === currentProvider.id
                        ? chatModel : defaultModelOf(currentProvider.id)).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <div className="settings-row-desc" style={{ marginTop: "6px" }}>
                      이 엔진의 기본 모델로 기억됩니다. 엔진을 다시 고르거나, 다른 엔진이 켜진 상태에서
                      이 엔진으로 지정된 대화를 보낼 때 이 모델을 씁니다.
                    </div>
                  </div>

                  {/* Phase 125 (v0.6.80) — Codex 추론 강도 (reasoning effort). codex provider 만 노출 */}
                  {currentProvider.id === "codex" && (
                    <div style={{ marginTop: "14px" }}>
                      <div
                        className="settings-row-title"
                        style={{ fontSize: "0.95em", marginBottom: "6px" }}
                      >
                        추론 강도 (reasoning effort)
                      </div>
                      <select
                        className="api-key-input mono"
                        value={reasoningEffortShown}
                        onChange={(e) => saveReasoningEffort(e.target.value)}
                        disabled={codexModelMode === "auto"}
                        style={{ width: "100%", padding: "8px 10px" }}
                      >
                        {reasoningOptions.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <div
                        style={{
                          fontSize: "0.82em",
                          opacity: 0.7,
                          marginTop: "6px",
                          lineHeight: 1.4,
                        }}
                      >
                        {reasoningOptions.find((o) => o.id === reasoningEffortShown)?.desc ?? ""}
                        {reasoningEffortShown !== reasoningEffort && reasoningEffort !== "default"
                          ? ` · 저장값 ${reasoningEffort} 은 이 모델에서 ${reasoningEffortShown} 로 적용됩니다.`
                          : ""}
                      </div>
                    </div>
                  )}

                  {/* 활성 채팅 provider 로 설정 */}
                  <div className="api-key-actions" style={{ marginTop: "14px" }}>
                    {chatProvider === currentProvider.id ? (
                      <span
                        className="model-badge active"
                        style={{ alignSelf: "center" }}
                      >
                        ● 현재 이 provider 로 채팅 중
                      </span>
                    ) : (
                      <button
                        className="settings-btn settings-btn-primary"
                        onClick={() => selectActiveProvider(currentProvider.id)}
                        disabled={
                          !currentProvider.noKeyRequired &&
                          !apiKeys[currentProvider.id]
                        }
                        title={
                          !currentProvider.noKeyRequired &&
                          !apiKeys[currentProvider.id]
                            ? "먼저 API 키를 저장하세요"
                            : "이 provider 로 채팅 전환"
                        }
                      >
                        이 provider 로 전환
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* 현재 활성 모델 표시 */}
          <section id="settings-sec-active-model" className="settings-section" data-tab="ai" style={{ order: 0 }}>
            <div className="eyebrow">활성 모델</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">
                  <EmojiIcon e={API_PROVIDERS.find((p) => p.id === chatProvider)?.icon} fallback="cpu" noDot />{" "}
                  {API_PROVIDERS.find((p) => p.id === chatProvider)?.name ?? chatProvider}
                </div>
                <div className="settings-row-desc">
                  모델: <span className="mono">{chatModel}</span>
                  {chatProvider === "claude" && " · Max 구독 OAuth · MCP 도구 사용 가능"}
                  {chatProvider === "codex" && " · ChatGPT Plus/Pro OAuth · MCP 도구 통합 가능"}
                  {chatProvider === "gemini-cli" && " · Gemini CLI (구독 OAuth 또는 API 키) · MCP 도구 통합 가능"}
                  {chatProvider === "chatgpt-web" && " · ChatGPT 웹 로그인 세션 · KDA 소유 창 · 텍스트 전용(도구·첨부 미지원)"}
                  {(chatProvider === "openai" || chatProvider === "openrouter" || chatProvider === "gemini") && " · REST API 직접 호출 · MCP 도구 사용 가능"}
                  {chatProvider === "anthropic" && " · REST API 직접 호출 · 텍스트 전용"}
                </div>
              </div>
              <div className="model-status">
                <span className="model-badge active">활성</span>
              </div>
            </div>
          </section>

          {/* Phase 15 — 외부 사용량 페이지 (새 webview 창으로 K-Desktop-Agent 안에서 그대로 보기) */}
          <section id="settings-sec-usage-pages" className="settings-section" data-tab="ai" style={{ order: 40 }}>
            <div className="eyebrow">사용량 페이지</div>
            <div
              className="settings-row-desc"
              style={{ marginBottom: 12, opacity: 0.8 }}
            >
              구독 사용량/계정 페이지를 새 창으로 엽니다. 외부 브라우저 안 거치고
              K-Desktop-Agent 안에서 직접 — cookie 가 영속되어 한 번 로그인하면 다음에 자동 입장.
            </div>
            {EXTERNAL_USAGE_PAGES.map((page) => (
              <div className="settings-row" key={page.id}>
                <div className="settings-row-info">
                  <div className="settings-row-title">
                    <span className="eyebrow-emoji">{page.icon} </span>{page.title}
                  </div>
                  <div className="settings-row-desc">{page.description}</div>
                  <div
                    className="mono"
                    style={{ fontSize: "0.78em", opacity: 0.5, marginTop: 4 }}
                  >
                    {page.url}
                  </div>
                </div>
                <button
                  className="settings-btn"
                  onClick={() => openExternalUsage(page)}
                  disabled={webviewOpening === page.id}
                  title="새 창으로 열기"
                >
                  <EmojiLabel>{webviewOpening === page.id ? "여는 중…" : "🪟 열기"}</EmojiLabel>
                </button>
              </div>
            ))}
          </section>

          {/* Phase 18 — 필수 도구 (의존성) 셋업 섹션 */}
          <section id="settings-sec-setup" className="settings-section" data-tab="advanced" style={{ order: 10 }} data-firstrun={isFirstRun ? "true" : "false"}>
            <div className="eyebrow">
              필수 도구 {isFirstRun && <span style={{ color: "var(--accent)" }}>· 첫 셋업</span>}
            </div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">외부 의존성 자동 설치</div>
                <div className="settings-row-desc">
                  Node.js / Git / Python / Claude CLI / Codex CLI — winget + npm 으로 자동 설치.
                  이미 있으면 skip. OAuth 로그인은 K 가 직접 (보안상 자동화 불가).
                </div>
              </div>

              {depsBusy === "checking" && (
                <div className="update-status update-checking">
                  <span className="update-spinner">⟳</span> 의존성 검사 중...
                </div>
              )}

              {depsBusy === "installing" && (
                <div className="update-downloading-section">
                  <div className="update-status update-downloading">
                    설치 진행 중... (winget UAC 동의 필요할 수 있음 — 잠시 기다려주세요)
                  </div>
                  <div className="update-progress-bar">
                    <div className="update-progress-fill" style={{ width: "100%" }} />
                  </div>
                </div>
              )}

              {depsBusy === "idle" && depsResult && (
                <div className="deps-result">
                  <div
                    className="update-status"
                    style={{
                      color: depsResult.fullyReady
                        ? "var(--success, #4ec9b0)"
                        : depsResult.ready
                          ? "var(--warning, #d7ba7d)"
                          : "var(--danger, #f48771)",
                    }}
                  >
                    {depsResult.fullyReady
                      ? "✓ 모든 의존성 ready"
                      : depsResult.ready
                        ? "⚠ 부분 ready — Claude 또는 Codex 둘 중 하나만 사용 가능"
                        : "✗ 의존성 미흡 — 자동 설치 필요"}
                  </div>
                  <div className="settings-row-desc" style={{ marginTop: "0.4rem" }}>
                    Node: {depsResult.after.node ? "✓" : "✗"} ·
                    {" "}Git: {depsResult.after.git ? "✓" : "✗"} ·
                    {" "}Python: {depsResult.after.python ? `✓ ${depsResult.after.python}` : "✗"} ·
                    {" "}Claude CLI: {depsResult.after.claudeCli ? "✓" : "✗"} ·
                    {" "}Codex CLI: {depsResult.after.codexCli ? "✓" : "✗"} ·
                    {" "}K-Personal MCP: {depsResult.after.kPersonalMcp ? "✓" : "—"}
                  </div>
                  {depsResult.fatal && (
                    <div className="update-error-section" style={{ marginTop: "0.5rem" }}>
                      <div className="update-status update-error"><EmojiLabel>⚠ {depsResult.fatal}</EmojiLabel></div>
                      {depsResult.missing && depsResult.missing.length > 0 && (
                        <div className="settings-row-desc" style={{ marginTop: "0.3rem" }}>
                          누락된 도구: {depsResult.missing.join(", ")} — winget 또는 직접 다운로드로 설치 필요
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {depsError && (
                <div className="update-error-section">
                  <div className="update-status update-error"><EmojiLabel>⚠ {depsError}</EmojiLabel></div>
                </div>
              )}

              <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem", flexWrap: "wrap" }}>
                <button
                  className="settings-btn"
                  onClick={handleCheckDeps}
                  disabled={depsBusy !== "idle"}
                >
                  상태 새로고침
                </button>
                {/* Phase 20 (v0.5.6): depsResult 가 fatal 에러로 null 일 때도 버튼 표시 — K 가
                    [자동 설치 실행] 누를 길 자체가 없었던 함정 회피. fullyReady 일 때만 숨김. */}
                {(!depsResult || !depsResult.fullyReady) && (
                  <button
                    className="settings-btn settings-btn-primary"
                    onClick={handleInstallDeps}
                    disabled={depsBusy !== "idle"}
                    title={depsError ? `의존성 검사 중 에러: ${depsError}\n\n그래도 실행은 가능 — 클릭하면 시도합니다.` : undefined}
                  >
                    자동 설치 실행
                  </button>
                )}
                {/* Claude/Codex 로그인 버튼은 CLI 가 실제 ready 일 때만 표시 (없으면 클릭해봐야 fail) */}
                {depsResult?.after?.claudeCli && (
                  <button
                    className="settings-btn"
                    onClick={handleClaudeLogin}
                    disabled={depsBusy !== "idle"}
                  >
                    Claude 로그인
                  </button>
                )}
                {depsResult?.after?.codexCli && (
                  <button
                    className="settings-btn"
                    onClick={handleCodexLogin}
                    disabled={depsBusy !== "idle"}
                  >
                    Codex 로그인
                  </button>
                )}
                {isFirstRun && depsResult?.ready && (
                  <button
                    className="settings-btn settings-btn-primary"
                    onClick={handleMarkFirstRunComplete}
                  >
                    첫 셋업 완료 표시
                  </button>
                )}
                {/* Phase 20: 마법사 자동 오픈 sessionStorage 가드 강제 초기화 — K 가 닫고 다시 보고 싶을 때 */}
                <button
                  className="settings-btn"
                  onClick={() => {
                    try {
                      sessionStorage.removeItem("kda_firstrun_wizard_seen_v2");
                      console.info("[first-run] sessionStorage 가드 초기화 완료 — KDA 재시작 시 마법사 다시 표시");
                    } catch {}
                  }}
                  title="KDA 재시작 시 first-run 마법사가 다시 자동으로 뜨게 함 (디버그용)"
                >
                  마법사 가드 초기화
                </button>
              </div>
            </div>

            {/* Phase 66 (v0.6.1) — K-Personal MCP 자동 설치 */}
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">K-Personal MCP 도구 설치</div>
                <div className="settings-row-desc">
                  K 의 자동화 도구셋 (ui_*, web_*, fm_*, app_*, clip_*, db_*, cc_*) 을
                  <code style={{ marginLeft: "0.3em", marginRight: "0.3em", padding: "0.1em 0.3em", background: "var(--bg-0)", borderRadius: "3px" }}>
                    ~/Documents/K-Personal-MCP
                  </code>
                  에 git clone + pip install. 다른 PC 에서 KDA 처음 깔 때 1회 클릭으로 셋업.
                  Git + Python 필요 (위 의존성 셋업 먼저).
                </div>
              </div>

              {kpmcpBusy === "installing" && (
                <div className="update-downloading-section">
                  <div className="update-status update-downloading">
                    <span className="update-spinner">⟳</span> git clone + install.bat 진행 중... (수십 초~수 분 소요)
                  </div>
                  <div className="update-progress-bar">
                    <div className="update-progress-fill" style={{ width: "100%" }} />
                  </div>
                </div>
              )}

              {kpmcpBusy === "idle" && kpmcpResult && (
                <div className="deps-result">
                  <div
                    className="update-status"
                    style={{
                      color: kpmcpResult.success
                        ? "var(--success, #4ec9b0)"
                        : "var(--danger, #f48771)",
                    }}
                  >
                    {kpmcpResult.success
                      ? kpmcpResult.alreadyInstalled
                        ? "✓ 이미 설치되어 있음"
                        : "✓ 설치 완료 — sidecar 자동 재시작 됨, MCP 도구 곧 활성화"
                      : `✗ 설치 실패: ${kpmcpResult.error ?? "원인 불명"}`}
                  </div>
                  <div className="settings-row-desc" style={{ marginTop: "0.4rem", fontSize: "0.85em" }}>
                    target: <span style={{ fontFamily: "monospace" }}>{kpmcpResult.target}</span> ·
                    {" "}server.py: {kpmcpResult.serverPyExists ? "✓" : "✗"} ·
                    {" "}git: {kpmcpResult.gitAvailable ? "✓" : "✗"} ·
                    {" "}python: {kpmcpResult.pythonAvailable ? "✓" : "✗"}
                  </div>
                  {kpmcpResult.steps && kpmcpResult.steps.length > 0 && (
                    <details style={{ marginTop: "0.5rem" }}>
                      <summary style={{ cursor: "pointer", fontSize: "0.85em", opacity: 0.75 }}>
                        설치 로그 ({kpmcpResult.steps.length} 줄)
                      </summary>
                      <pre style={{
                        marginTop: "0.4rem",
                        padding: "0.5rem",
                        background: "var(--bg-0)",
                        borderRadius: "4px",
                        fontSize: "0.8em",
                        maxHeight: "240px",
                        overflow: "auto",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-all",
                      }}>
                        {kpmcpResult.steps.join("\n")}
                      </pre>
                    </details>
                  )}
                </div>
              )}

              {kpmcpError && (
                <div className="update-error-section">
                  <div className="update-status update-error"><EmojiLabel>⚠ {kpmcpError}</EmojiLabel></div>
                </div>
              )}

              <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem", flexWrap: "wrap" }}>
                <button
                  className="settings-btn settings-btn-primary"
                  onClick={handleInstallKpersonalMCP}
                  disabled={kpmcpBusy !== "idle"}
                  title="git clone https://github.com/lee30934-byte/K-Personal-MCP.git ~/Documents/K-Personal-MCP + install.bat"
                >
                  {kpmcpBusy === "installing" ? "설치 중…" : "MCP 도구 자동 설치"}
                </button>
              </div>
            </div>
          </section>

          {/* Phase 25 (v0.5.11) — 데이터 폴더 (portable) */}
          <section id="settings-sec-data-folder" className="settings-section" data-tab="data" style={{ order: 10 }}>
            <div className="eyebrow">데이터 폴더</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title"><span className="eyebrow-emoji">📂 </span>현재 위치</div>
                <div className="settings-row-desc" style={{ fontFamily: "monospace", wordBreak: "break-all" }}>
                  {dataDirInfo?.data_root ?? "로딩 중..."}
                </div>
                {dataDirInfo && (
                  <div className="settings-row-desc" style={{ marginTop: "0.4rem", fontSize: "0.85em" }}>
                    DB: {dataDirInfo.db_exists ? "✓" : "—"}{" "}
                    <span style={{ fontFamily: "monospace" }}>{dataDirInfo.db_path}</span>
                    <br />
                    pointer: {dataDirInfo.pointer_exists
                      ? `✓ ${dataDirInfo.pointer_path}`
                      : "없음 (기본 fallback ~/.kda 사용 중)"}
                  </div>
                )}
              </div>
            </div>
            {dataDirMsg && (
              <div className="update-status update-success" style={{ marginTop: "0.3rem" }}>
                {dataDirMsg}
              </div>
            )}
            {dataDirError && (
              <div className="update-error-section" style={{ marginTop: "0.3rem" }}>
                <div className="update-status update-error"><EmojiLabel>⚠ {dataDirError}</EmojiLabel></div>
              </div>
            )}
            <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem", flexWrap: "wrap" }}>
              <button
                className="settings-btn settings-btn-primary"
                onClick={() => handleChangeDataDir("pick")}
                disabled={dataDirBusy}
                title="폴더 선택 다이얼로그를 열어 새 위치를 고릅니다. 기존 데이터는 자동으로 이동됩니다."
              >
                폴더 변경
              </button>
              {dataDirInfo?.default_data_dir && (
                <button
                  className="settings-btn"
                  onClick={() => handleChangeDataDir("default")}
                  disabled={dataDirBusy || dataDirInfo.data_root === dataDirInfo.default_data_dir}
                  title={`설치 드라이브와 통일된 기본 위치 (${dataDirInfo.default_data_dir})`}
                >
                  기본 위치로 (설치 드라이브)
                </button>
              )}
              <button
                className="settings-btn"
                onClick={refreshDataDirInfo}
                disabled={dataDirBusy}
              >
                상태 새로고침
              </button>
            </div>
            <div className="settings-row-desc" style={{ marginTop: "0.5rem", fontSize: "0.85em", opacity: 0.8 }}>
              ※ 변경 시 기존 데이터 (DB / 백업 / cwd / 로그) 가 새 위치로 자동 복사되고 KDA 재시작 후 활성화됩니다.
              {" "}OneDrive 동기화 폴더 / Program Files 같은 read-only 위치는 피해주세요 (DB lock 충돌 위험).
            </div>
          </section>

          {/* 자동 업데이트 섹션 */}
          <section id="settings-sec-update" className="settings-section" data-tab="general" style={{ order: 30 }}>
            <div className="eyebrow">업데이트</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">자동 업데이트</div>
                <div className="settings-row-desc">
                  새 버전이 출시되면 자동으로 알림을 표시합니다
                </div>
              </div>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={autoUpdate}
                  onChange={toggleAutoUpdate}
                  disabled={loading}
                />
                <span className="toggle-slider"></span>
              </label>
            </div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">업데이트 확인</div>
                <div className="settings-row-desc">
                  현재 버전: {appVersion ? `v${appVersion}` : "확인 중..."}
                </div>
              </div>
              <div className="update-status-container">
                {updateStatus === "idle" && (
                  <button className="settings-btn" onClick={checkForUpdate}>
                    업데이트 확인
                  </button>
                )}
                {updateStatus === "checking" && (
                  <div className="update-status update-checking">
                    <span className="update-spinner">⟳</span>
                    확인 중...
                  </div>
                )}
                {updateStatus === "latest" && (
                  <div className="update-latest-section">
                    <div className="update-status update-latest">
                      <span className="update-icon">✓</span>
                      최신 버전입니다!
                    </div>
                    <button className="settings-btn" onClick={checkForUpdate}>
                      다시 확인
                    </button>
                  </div>
                )}
                {updateStatus === "available" && (
                  <div className="update-available-section">
                    <div className="update-status update-available">
                      <span className="update-icon">🎉</span>
                      새 버전 {updateVersion} 사용 가능!
                    </div>
                    <button
                      className="settings-btn settings-btn-primary"
                      onClick={downloadAndInstallUpdate}
                    >
                      지금 업데이트
                    </button>
                  </div>
                )}
                {updateStatus === "downloading" && (
                  <div className="update-downloading-section">
                    <div className="update-status update-downloading">
                      다운로드 중... {updateProgress}%
                    </div>
                    <div className="update-progress-bar">
                      <div
                        className="update-progress-fill"
                        style={{ width: `${updateProgress}%` }}
                      />
                    </div>
                  </div>
                )}
                {updateStatus === "error" && (
                  <div className="update-error-section">
                    <div className="update-status update-error">
                      <span className="update-icon">⚠</span>
                      {updateError}
                    </div>
                    <button className="settings-btn" onClick={checkForUpdate}>
                      다시 시도
                    </button>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Phase 127 (v0.6.82) — 텔레그램 봇 브리지: 폰에서 KDA 원격 조작 */}
          <section id="settings-sec-telegram" className="settings-section" data-tab="connect" style={{ order: 10 }}>
            <div className="eyebrow">텔레그램 연동 (폰에서 원격 조작)</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">텔레그램 봇 연동</div>
                <div className="settings-row-desc">
                  켜면 이 PC 의 KDA 가 텔레그램 봇 메시지를 받아 응답합니다.
                  외출 중 폰으로 KDA 에게 일을 시킬 수 있어요.
                  <b> 이 PC 가 켜져 있어야</b> 작동합니다.
                </div>
              </div>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={telegramEnabled}
                  onChange={(e) => saveTelegramEnabled(e.target.checked)}
                  disabled={loading}
                />
                <span className="toggle-slider"></span>
              </label>
            </div>

            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">봇 토큰</div>
                <div className="settings-row-desc">
                  텔레그램 @BotFather 에서 <code>/newbot</code> 으로 봇을 만들면 받는 토큰.
                  <b> 2PC 운영 시 PC 마다 봇을 따로 만드세요</b>(같은 토큰을 두 PC 가 쓰면 메시지가 충돌·유실됨).
                </div>
              </div>
              <div style={{ display: "flex", gap: "6px", width: "100%" }}>
                <input
                  className="api-key-input mono"
                  type={telegramTokenVisible ? "text" : "password"}
                  value={telegramToken}
                  onChange={(e) => saveTelegramToken(e.target.value)}
                  placeholder="123456789:ABCdef..."
                  style={{ flex: 1, padding: "8px 10px" }}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  className="settings-btn"
                  onClick={() => setTelegramTokenVisible((v) => !v)}
                  type="button"
                >
                  {telegramTokenVisible ? "숨김" : "표시"}
                </button>
              </div>
            </div>

            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">허용 chat_id (화이트리스트)</div>
                <div className="settings-row-desc">
                  여기 적힌 chat_id 에서 온 메시지만 처리합니다(보안 필수).
                  쉼표로 여러 개. 내 chat_id 는 봇에게 아무 메시지나 보낸 뒤
                  <code> @userinfobot </code> 또는 "표시" 후 테스트로 확인하세요.
                </div>
              </div>
              <input
                className="api-key-input mono"
                type="text"
                value={telegramAllowedChats}
                onChange={(e) => saveTelegramAllowedChats(e.target.value)}
                placeholder="예: 123456789, 987654321"
                style={{ width: "100%", padding: "8px 10px" }}
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">이 PC 이름표</div>
                <div className="settings-row-desc">
                  답장 앞에 <code>[이름]</code> 으로 붙어 어느 PC 가 응답했는지 구분됩니다(예: 집PC).
                </div>
              </div>
              <input
                className="api-key-input mono"
                type="text"
                value={telegramPcName}
                onChange={(e) => saveTelegramPcName(e.target.value)}
                placeholder="예: 집PC"
                style={{ width: "100%", padding: "8px 10px" }}
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            <TelegramHubSettings />
            <MobileSettings />

            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">연결 테스트</div>
                <div className="settings-row-desc">
                  {telegramTestStatus || "허용 chat_id 첫 번째로 테스트 메시지를 보냅니다."}
                </div>
              </div>
              <button
                className="settings-btn settings-btn-primary"
                onClick={sendTelegramTest}
                type="button"
              >
                테스트 전송
              </button>
            </div>
          </section>

          {/* Phase 129 (v0.6.84) — VM/원격 호환 모드: WebView2 GPU 가속 끄기 */}
          <section id="settings-sec-vm-compat" className="settings-section" data-tab="advanced" style={{ order: 40 }}>
            <div className="eyebrow">화면 호환 (VM · 원격 데스크톱)</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">VM/원격 호환 모드 (GPU 가속 끄기)</div>
                <div className="settings-row-desc">
                  가상머신(VM)·원격 데스크톱처럼 <b>가상 GPU</b> 환경에서 이미지·영상
                  <b> 미리보기가 빈칸으로 안 보이는</b> 경우 켜세요. WebView2 의 GPU 합성을
                  끄고 software 렌더로 전환해 미리보기를 정상화합니다.
                  <br />
                  <b><EmojiLabel>⚠ 변경 후 앱을 완전히 종료(트레이 포함) 후 재시작해야 적용됩니다.</EmojiLabel></b>
                  {" "}이 설정은 이 PC 에만 저장돼요 (메인 PC 는 GPU 가속 유지 가능).
                </div>
              </div>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={webviewGpuOff}
                  onChange={(e) => toggleWebviewGpuOff(e.target.checked)}
                  disabled={loading || webviewGpuOffSaving}
                />
                <span className="toggle-slider"></span>
              </label>
            </div>
          </section>

          <section id="settings-sec-startup" className="settings-section" data-tab="general" style={{ order: 10 }}>
            <div className="eyebrow">시작</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">Windows 시작 시 자동 실행</div>
                <div className="settings-row-desc">
                  부팅하면 트레이에 숨겨진 채로 자동 실행됩니다
                </div>
              </div>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={autoStart}
                  onChange={toggleAutoStart}
                  disabled={loading}
                />
                <span className="toggle-slider"></span>
              </label>
            </div>
          </section>

          <section id="settings-sec-runtime" className="settings-section" data-tab="advanced" style={{ order: 20 }}>
            <div className="eyebrow">런타임</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">Sidecar · MCP 재기동</div>
                <div className="settings-row-desc">
                  응답이 이상하거나 MCP 꼬였을 때 Node 사이드카를 재시작합니다
                  <br />
                  상태: {mcpConnected ? (
                    <span className="status-ok">● K-PERSONAL · 연결됨</span>
                  ) : (
                    <span className="status-warn">● 연결 안됨</span>
                  )}
                </div>
              </div>
              <button
                className="settings-btn"
                onClick={handleReload}
                disabled={reloading}
              >
                {reloading ? "재시작 중..." : "재시작"}
              </button>
            </div>
          </section>

          <section id="settings-sec-resources" className="settings-section" data-tab="agent" style={{ order: 40 }}>
            <div className="eyebrow">리소스</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-header">
                <div className="settings-row-info">
                  <div className="settings-row-title">파일 시스템 감시</div>
                  <div className="settings-row-desc">
                    폴더 변경 사항을 실시간으로 모니터링합니다
                  </div>
                </div>
                <button
                  className="settings-btn"
                  onClick={handleAddWatchFolder}
                  disabled={addingFolder}
                >
                  {addingFolder ? "..." : "+ 폴더 추가"}
                </button>
              </div>
              {watchedFolders.length > 0 && (
                <div className="watched-folders-list">
                  {watchedFolders.map((folder) => (
                    <div key={folder.path} className="watched-folder-item">
                      <span className="watched-folder-path mono" title={folder.path}>
                        <EmojiLabel>📁 {folder.path.split("\\").pop() || folder.path}</EmojiLabel>
                      </span>
                      <span className="watched-folder-full-path mono">
                        {folder.path}
                      </span>
                      <button
                        className="watched-folder-remove"
                        onClick={() => handleRemoveWatchFolder(folder.path)}
                        title="감시 중단"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section id="settings-sec-task-recovery" className="settings-section" data-tab="agent" style={{ order: 20 }}>
            <div className="eyebrow">작업 복구</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">장시간 작업 자동 재개</div>
                <div className="settings-row-desc">
                  Codex 응답 스트림이나 sidecar 가 끊겨도 저장된 long task 상태를 읽어 새 요청으로 이어갑니다.
                </div>
              </div>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={autoResumeLongTasks}
                  onChange={toggleAutoResumeLongTasks}
                  disabled={loading}
                />
                <span className="toggle-slider"></span>
              </label>
            </div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">수동 Stop 전까지 계속 재개</div>
                <div className="settings-row-desc">
                  켜두면 임의의 3회 제한으로 멈추지 않고, K 가 Stop 을 누른 경우에만 자동 재개를 중단합니다.
                </div>
              </div>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={autoResumeUntilManualStop}
                  onChange={toggleAutoResumeUntilManualStop}
                  disabled={loading || !autoResumeLongTasks}
                />
                <span className="toggle-slider"></span>
              </label>
            </div>
          </section>

          {/* Phase 59 — Anthropic rate polling toggle (ccusage). V3 같은 백신이 ccusage 의 native binary 를 차단해 매 5분마다 알림이 뜨는 경우 off. */}
          <section id="settings-sec-usage-tracking" className="settings-section" data-tab="ai" style={{ order: 50 }}>
            <div className="eyebrow">사용량 추적</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">Anthropic 사용량 폴링 (ccusage)</div>
                <div className="settings-row-desc">
                  5분마다 ccusage 를 호출해 Claude Code 토큰 사용량 / 한도 reset 시간을 표시합니다.
                  백신(V3 등)이 ccusage 의 native binary 를 차단하는 환경이면 끄세요.
                  끄면 사용량 카드는 SSE rate_limit_event 만 사용합니다 (토큰 합계는 표시 안 됨).
                </div>
              </div>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={anthropicRatePolling}
                  onChange={toggleAnthropicRatePolling}
                  disabled={anthropicRatePollingBusy}
                />
                <span className="toggle-slider"></span>
              </label>
            </div>
            {sidecarReloadHint && (
              <div className="settings-row settings-row-vertical">
                <div className="settings-row-info">
                  <div className="settings-row-desc" style={{ color: "var(--warn, #ffb74d)" }}>
                    ⓘ 변경 사항은 sidecar 재시작 시 반영됩니다.
                  </div>
                </div>
                <button className="settings-btn" onClick={handleReloadSidecarNow}>
                  지금 sidecar 재시작
                </button>
              </div>
            )}
          </section>

          {/* Phase 90 (v0.6.32) — 안전장치 탭 최상단 요약 카드.
              SafeMode 현재값 + Memory Sync 상태 + Final-Review Gate + Lee Profile 한눈에. */}
          <section id="settings-sec-safety-summary" className="settings-section" data-tab="safety" style={{ order: 0 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">📊 </span>안전 상태 요약</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">한눈에 보는 안전 layer</div>
                <div className="settings-row-desc">
                  현재 활성화된 안전망과 SafeMode 주간 통계를 한 곳에 모았습니다. 자세한 설정은 아래 각 섹션에서.
                </div>
              </div>
              {/* 1행: SafeMode / Memory Sync / Final-Review Gate / Lee Profile 상태 칩 */}
              <div
                style={{
                  marginTop: 10,
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                  gap: 8,
                  fontSize: "0.82em",
                }}
              >
                <div
                  style={{
                    padding: "8px 10px",
                    background: "var(--bg-1)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 6,
                  }}
                >
                  <div style={{ opacity: 0.7, marginBottom: 2 }}><EmojiLabel>🛡️ SafeMode</EmojiLabel></div>
                  <div style={{ fontWeight: 600 }}>
                    <EmojiLabel>{safeMode === "off"
                      ? "🟢 끔"
                      : safeMode === "balanced"
                        ? "🟡 균형"
                        : "🔴 엄격"}</EmojiLabel>
                  </div>
                </div>
                <div
                  style={{
                    padding: "8px 10px",
                    background: "var(--bg-1)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 6,
                  }}
                >
                  <div style={{ opacity: 0.7, marginBottom: 2 }}><EmojiLabel>🔄 Memory Sync</EmojiLabel></div>
                  <div style={{ fontWeight: 600 }}>
                    {gitSyncEnabled
                      ? gitSyncStatus?.last_sync_at && gitSyncStatus.last_sync_at > 0
                        ? `✓ ${new Date(gitSyncStatus.last_sync_at * 1000).toLocaleString("ko-KR", { hour: "2-digit", minute: "2-digit" })}`
                        : "✓ 활성 (아직 sync 안 함)"
                      : "— 비활성"}
                  </div>
                </div>
                <div
                  style={{
                    padding: "8px 10px",
                    background: "var(--bg-1)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 6,
                  }}
                >
                  <div style={{ opacity: 0.7, marginBottom: 2 }}><EmojiLabel>🛡️ Final-Review Gate</EmojiLabel></div>
                  <div style={{ fontWeight: 600 }}>{finalReviewGate ? "✓ ON" : "— OFF"}</div>
                </div>
                <div
                  style={{
                    padding: "8px 10px",
                    background: "var(--bg-1)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 6,
                  }}
                >
                  <div style={{ opacity: 0.7, marginBottom: 2 }}><EmojiLabel>🪪 Lee Profile</EmojiLabel></div>
                  <div style={{ fontWeight: 600 }}>
                    {leeProfile
                      ? leeProfile.bytes > 0
                        ? `✓ ${leeProfile.bytes}B`
                        : "— 빈 파일"
                      : "— 미로딩"}
                  </div>
                </div>
                {/* v0.7.1 — 실험 기능 ON 개수 + soul.md 상태 칩 */}
                <div
                  style={{
                    padding: "8px 10px",
                    background: "var(--bg-1)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 6,
                  }}
                >
                  <div style={{ opacity: 0.7, marginBottom: 2 }}><EmojiLabel>🧪 실험 기능</EmojiLabel></div>
                  <div style={{ fontWeight: 600 }}>
                    {(() => {
                      const n = Object.values(agentFlags).filter(Boolean).length;
                      return n > 0 ? `✓ ${n}/5 ON` : "— 전부 OFF";
                    })()}
                  </div>
                </div>
                <div
                  style={{
                    padding: "8px 10px",
                    background: "var(--bg-1)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 6,
                  }}
                >
                  <div style={{ opacity: 0.7, marginBottom: 2 }}><EmojiLabel>🪪 soul.md</EmojiLabel></div>
                  <div style={{ fontWeight: 600 }}>
                    {soulStatus
                      ? soulStatus.exists
                        ? `✓ ${soulStatus.bytes}B`
                        : "— 없음"
                      : "— 미로딩"}
                  </div>
                </div>
              </div>

              {/* 2행: SafeMode 주간 통계 카드 */}
              {safetyStats && (safetyStats.total_alerts > 0 || safetyStats.total_blocks > 0) && (
                <div
                  style={{
                    marginTop: 12,
                    padding: "10px 12px",
                    background: "var(--bg-1)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 6,
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: "0.88em", marginBottom: 6 }}>
                    <EmojiLabel>📊 SafeMode 주간 통계 (지난 7일)</EmojiLabel>
                  </div>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
                      gap: 8,
                      fontSize: "0.82em",
                    }}
                  >
                    <div>
                      <EmojiLabel>⚠ <strong>{safetyStats.last7_alerts}</strong>회 alert</EmojiLabel>
                      <span style={{ opacity: 0.6 }}>
                        {" "}(누적 {safetyStats.total_alerts})
                      </span>
                    </div>
                    <div>
                      <EmojiLabel>🚫 <strong>{safetyStats.last7_blocks}</strong>회 blocked</EmojiLabel>
                      <span style={{ opacity: 0.6 }}>
                        {" "}(누적 {safetyStats.total_blocks})
                      </span>
                    </div>
                  </div>
                  {(safetyStats.by_mode.balanced > 0 || safetyStats.by_mode.strict > 0) && (
                    <div style={{ marginTop: 6, opacity: 0.85, fontSize: "0.82em" }}>
                      Alert 분포: 🟡 balanced {safetyStats.by_mode.balanced}회 · 🔴 strict{" "}
                      {safetyStats.by_mode.strict}회
                    </div>
                  )}
                  {/* 7-day mini chart (텍스트 막대) — Phase 91: 막대 클릭 시 펼침 */}
                  {safetyStats.buckets.length > 0 && (() => {
                    const maxVal = Math.max(
                      1,
                      ...safetyStats.buckets.map((b) => b.alerts + b.blocks),
                    );
                    return (
                      <div
                        style={{
                          marginTop: 8,
                          display: "flex",
                          alignItems: "flex-end",
                          gap: 4,
                          height: 32,
                          fontFamily: "monospace",
                          fontSize: "0.72em",
                        }}
                      >
                        {safetyStats.buckets.map((b) => {
                          const total = b.alerts + b.blocks;
                          const h = Math.max(2, Math.round((total / maxVal) * 28));
                          const dayLabel = b.date.slice(5); // MM-DD
                          const isExpanded = expandedStatDate === b.date;
                          return (
                            <div
                              key={b.date}
                              title={`${b.date}: ${b.alerts} alerts, ${b.blocks} blocks (클릭하면 도구별 상세)`}
                              onClick={() => setExpandedStatDate(isExpanded ? null : b.date)}
                              style={{
                                flex: 1,
                                display: "flex",
                                flexDirection: "column",
                                alignItems: "center",
                                gap: 2,
                                cursor: total > 0 ? "pointer" : "default",
                                outline: isExpanded ? "2px solid var(--accent, #4fe8e1)" : "none",
                                borderRadius: 3,
                              }}
                            >
                              <div
                                style={{
                                  width: "100%",
                                  height: h,
                                  background:
                                    total === 0
                                      ? "rgba(255,255,255,0.08)"
                                      : b.blocks > 0
                                        ? "rgba(239,68,68,0.6)"
                                        : "rgba(234,179,8,0.6)",
                                  borderRadius: 2,
                                }}
                              />
                              <div style={{ opacity: 0.55, fontSize: "0.85em" }}>{dayLabel}</div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                  {/* Phase 91 — 펼침 패널: byTool 상세 */}
                  {expandedStatDate && (() => {
                    const bucket = safetyStats.buckets.find((b) => b.date === expandedStatDate);
                    if (!bucket) return null;
                    const tools = bucket.byTool ?? {};
                    const entries = Object.entries(tools).sort((a, b) => b[1] - a[1]);
                    return (
                      <div
                        style={{
                          marginTop: 8,
                          padding: "8px 10px",
                          background: "rgba(79,232,225,0.06)",
                          border: "1px solid rgba(79,232,225,0.25)",
                          borderRadius: 4,
                          fontSize: "0.82em",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <strong>{bucket.date} 상세</strong>
                          <button
                            onClick={() => setExpandedStatDate(null)}
                            style={{
                              background: "transparent",
                              border: "none",
                              color: "inherit",
                              cursor: "pointer",
                              opacity: 0.6,
                            }}
                          >
                            ✕
                          </button>
                        </div>
                        <div style={{ marginTop: 4, opacity: 0.85 }}>
                          <EmojiLabel>⚠ {bucket.alerts}회 alert · 🚫 {bucket.blocks}회 blocked</EmojiLabel>
                        </div>
                        {entries.length > 0 ? (
                          <div style={{ marginTop: 6, fontFamily: "monospace", fontSize: "0.85em" }}>
                            {entries.map(([tool, count]) => (
                              <div key={tool} style={{ display: "flex", justifyContent: "space-between" }}>
                                <span>{tool}</span>
                                <strong>{count}회</strong>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div style={{ marginTop: 6, opacity: 0.6 }}>도구별 기록 없음 (v0.6.32 이전 데이터)</div>
                        )}
                      </div>
                    );
                  })()}
                  <div style={{ marginTop: 8, display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      className="settings-btn"
                      style={{ fontSize: "0.78em", padding: "2px 8px" }}
                      onClick={async () => {
                        try {
                          await invoke("safety_stats_request");
                        } catch {
                          /* ignore */
                        }
                      }}
                    >
                      <EmojiLabel>🔄 새로고침</EmojiLabel>
                    </button>
                    {/* Phase 92 (v0.6.34) — 통계 CSV export.
                        K 가 외부 spreadsheet / 다른 분석 도구로 들고 갈 수 있게.
                        7일 buckets 의 (date, alerts, blocks, byMode 분포, byTool 분포) 평탄화. */}
                    <button
                      className="settings-btn"
                      style={{ fontSize: "0.78em", padding: "2px 8px" }}
                      onClick={async () => {
                        if (!safetyStats) return;
                        try {
                          const csv = buildSafetyStatsCsv(safetyStats);
                          const today = new Date().toISOString().slice(0, 10);
                          const filePath = await saveDialog({
                            defaultPath: `kda_safety_stats_${today}.csv`,
                            filters: [{ name: "CSV", extensions: ["csv"] }],
                          });
                          if (!filePath) return;
                          const fs = await import("@tauri-apps/plugin-fs");
                          // BOM 박지 않음 — 외부 도구가 읽을 텍스트라 memory/pitfall_powershell_secret_bom
                          // 의 함정 정신. Excel 한글 깨짐 우려 시 K 가 "다른 이름으로 저장 → UTF-8" 가능.
                          await fs.writeTextFile(filePath, csv);
                          alert(`📥 CSV 내보내기 완료\n${filePath}`);
                        } catch (e) {
                          alert(`CSV 내보내기 실패: ${e}`);
                        }
                      }}
                      title="7일 통계를 CSV 파일로 저장 — Excel / Google Sheets 에서 열기"
                    >
                      <EmojiLabel>📥 CSV 내보내기</EmojiLabel>
                    </button>
                    <button
                      className="settings-btn"
                      style={{ fontSize: "0.78em", padding: "2px 8px", opacity: 0.7 }}
                      onClick={async () => {
                        if (!confirm("SafeMode 통계를 모두 지울까요?")) return;
                        try {
                          await invoke("safety_stats_reset");
                        } catch {
                          /* ignore */
                        }
                      }}
                      title="누적 + 7일 history 모두 리셋"
                    >
                      <EmojiLabel>🗑️ 지우기</EmojiLabel>
                    </button>
                  </div>
                </div>
              )}
              {safetyStats &&
                safetyStats.total_alerts === 0 &&
                safetyStats.total_blocks === 0 && (
                  <div
                    style={{
                      marginTop: 12,
                      padding: "10px 12px",
                      background: "var(--bg-1)",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: 6,
                      fontSize: "0.82em",
                      opacity: 0.7,
                    }}
                  >
                    📊 SafeMode 통계: 아직 alert/block 기록 없음 (SafeMode 가 off 이거나 위험 도구
                    호출 없음).
                  </div>
                )}
            </div>
          </section>

          {/* Phase 87 (v0.6.30) — Git Memory Sync + Phase 88 가이드 + Phase 89 hybrid (team repo).
              Personal repo: lee-profile.md + memory/.  Team repo (선택): memory/ 만 (lee-profile 절대 X). */}
          <section id="settings-sec-memory-sync" className="settings-section" data-tab="data" style={{ order: 40 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🔄 </span>Memory Sync (Git)</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">개인 + 팀 메모리 클라우드 동기화</div>
                <div className="settings-row-desc">
                  <code>lee-profile.md</code> + <code>memory/</code> 폴더를 GitHub private repo 와
                  자동 동기화합니다. 여러 PC 에서 같은 규칙·함정 기록을 공유.
                  팀과 함께 학습할 함정만 별도로 공유하려면 <strong>팀 공유 repo</strong> 도 등록 가능 (선택).
                </div>
              </div>

              {/* Phase 88 — 첫 설정 가이드 (3 단계 워크스루) */}
              {gitSyncShowGuide && (
                <div
                  style={{
                    marginTop: 12,
                    padding: "12px 14px",
                    background: "rgba(79, 232, 225, 0.06)",
                    border: "1px solid rgba(79, 232, 225, 0.3)",
                    borderRadius: 6,
                    fontSize: "0.88em",
                    lineHeight: 1.55,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <div style={{ fontWeight: 600 }}><EmojiLabel>📘 처음 설정 가이드 (3 단계)</EmojiLabel></div>
                    <button
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "inherit",
                        cursor: "pointer",
                        opacity: 0.6,
                        fontSize: "0.85em",
                      }}
                      title="가이드 닫기 (다시 안 보임)"
                      onClick={() => {
                        setGitSyncShowGuide(false);
                        try {
                          localStorage.setItem("kda_git_sync_guide_dismissed", "1");
                        } catch {
                          /* ignore */
                        }
                      }}
                    >
                      ✕ 닫기
                    </button>
                  </div>
                  <ol style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
                    <li>
                      <strong>Private repo 만들기</strong> — GitHub 에서 빈 private repo 생성 (예:{" "}
                      <code>kda-personal-memory</code>). README 추가 X (빈 repo 가 첫 push 깔끔).
                      <button
                        className="settings-btn"
                        style={{ marginLeft: 8, fontSize: "0.85em", padding: "2px 8px" }}
                        onClick={async () => {
                          try {
                            await openExternal("https://github.com/new");
                          } catch {
                            window.open("https://github.com/new", "_blank");
                          }
                        }}
                        title="시스템 브라우저로 열기"
                      >
                        <EmojiLabel>🌐 github.com/new 열기</EmojiLabel>
                      </button>
                    </li>
                    <li>
                      <strong>Personal Access Token 발급</strong> — Developer settings → Tokens (classic
                      또는 fine-grained). <strong>repo scope 만</strong> 체크. 만료기간 길게 (1년+).
                      <button
                        className="settings-btn"
                        style={{ marginLeft: 8, fontSize: "0.85em", padding: "2px 8px" }}
                        onClick={async () => {
                          try {
                            await openExternal("https://github.com/settings/tokens/new");
                          } catch {
                            window.open("https://github.com/settings/tokens/new", "_blank");
                          }
                        }}
                        title="시스템 브라우저로 열기"
                      >
                        <EmojiLabel>🔑 PAT 발급 페이지 열기</EmojiLabel>
                      </button>
                    </li>
                    <li>
                      <strong>아래 폼에 입력</strong> — Repo URL (.git 으로 끝나는 https URL) + PAT.
                      "💾 저장 + credential 등록" 클릭 → PAT 가 Windows Credential Manager 에 저장됩니다
                      (KDA 는 PAT 보관 X).
                    </li>
                  </ol>
                  <div style={{ marginTop: 10, opacity: 0.75, fontSize: "0.82em" }}>
                    <EmojiLabel>💡 팀 공유 메모리는 같은 단계로 별도 repo (예: </EmojiLabel><code>kda-team-memory</code>) 만들어
                    아래 "팀 공유 repo" 영역에 입력하면 됩니다 — <code>lee-profile.md</code> 는 절대 안 박힘.
                  </div>
                </div>
              )}

              {!gitSyncShowGuide && (
                <button
                  className="settings-btn"
                  style={{ marginTop: 10, fontSize: "0.85em", padding: "4px 10px", alignSelf: "flex-start" }}
                  onClick={() => {
                    setGitSyncShowGuide(true);
                    try {
                      localStorage.removeItem("kda_git_sync_guide_dismissed");
                    } catch {
                      /* ignore */
                    }
                  }}
                >
                  <EmojiLabel>📘 가이드 다시 보기</EmojiLabel>
                </button>
              )}

              <div
                style={{
                  marginTop: 10,
                  padding: "10px 12px",
                  background: "rgba(249, 115, 22, 0.06)",
                  border: "1px solid rgba(249, 115, 22, 0.3)",
                  borderRadius: 6,
                  fontSize: "0.85em",
                  lineHeight: 1.55,
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 4 }}>
                  <EmojiLabel>📌 중요 — Personal repo 는 혼자만 access</EmojiLabel>
                </div>
                <div style={{ opacity: 0.85 }}>
                  다른 사람과 같은 personal repo 를 쓰면 <code>lee-profile.md</code> (개인 응답 규칙) 까지
                  공유됩니다. 회사 ID/password 같은 비밀이 들어 있으면 위험.
                  팀 공유는 별도 <strong>팀 공유 repo</strong> 사용 — <code>memory/</code> 폴더만 박히고
                  <code>lee-profile</code> 은 .gitignore 로 명시 차단됩니다.
                </div>
              </div>

              {/* git 미설치 안내 */}
              {gitSyncStatus && !gitSyncStatus.git_installed && (
                <div
                  style={{
                    marginTop: 10,
                    padding: "10px 12px",
                    background: "rgba(239, 68, 68, 0.1)",
                    border: "1px solid rgba(239, 68, 68, 0.4)",
                    borderRadius: 6,
                    fontSize: "0.88em",
                  }}
                >
                  <EmojiLabel>⚠ <strong>git 미설치.</strong></EmojiLabel>{" "}
                  <a href="https://git-scm.com" target="_blank" rel="noreferrer">
                    git-scm.com
                  </a>{" "}
                  에서 설치 후 KDA 재시작
                </div>
              )}

              {/* Personal repo 입력 폼 */}
              <div
                style={{
                  marginTop: 14,
                  padding: "10px 12px",
                  background: "var(--bg-1)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 6,
                }}
              >
                <div style={{ fontWeight: 600, fontSize: "0.9em", marginBottom: 8 }}>
                  <EmojiLabel>💻 Personal repo (lee-profile + memory/)</EmojiLabel>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.88em" }}>
                    <span style={{ opacity: 0.85 }}>Repo URL (https)</span>
                    <input
                      type="text"
                      className="settings-input"
                      value={gitSyncRepoUrl}
                      onChange={(e) => setGitSyncRepoUrl(e.target.value)}
                      placeholder="https://github.com/<your-username>/kda-personal-memory.git"
                      disabled={gitSyncBusy || (gitSyncStatus && !gitSyncStatus.git_installed) || false}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.88em" }}>
                    <span style={{ opacity: 0.85 }}>PAT (repo scope) — 저장 후 즉시 비워짐</span>
                    <input
                      type="password"
                      className="settings-input"
                      value={gitSyncPat}
                      onChange={(e) => setGitSyncPat(e.target.value)}
                      placeholder="ghp_•••••••• 또는 github_pat_••••••••"
                      disabled={gitSyncBusy || (gitSyncStatus && !gitSyncStatus.git_installed) || false}
                    />
                  </label>
                </div>
              </div>

              {/* Phase 89 — Team repo 입력 폼 (선택) */}
              <div
                style={{
                  marginTop: 10,
                  padding: "10px 12px",
                  background: "var(--bg-1)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 6,
                }}
              >
                <div style={{ fontWeight: 600, fontSize: "0.9em", marginBottom: 4 }}>
                  <EmojiLabel>👥 팀 공유 repo (선택) — memory/ 만, lee-profile 절대 X</EmojiLabel>
                </div>
                <div style={{ fontSize: "0.82em", opacity: 0.75, marginBottom: 8, lineHeight: 1.5 }}>
                  팀원과 같이 학습한 함정/규칙을 공유할 때만 등록. 별도 폴더{" "}
                  <code>~/.kda/team-memory/</code> 에 clone 되고, 그 안의{" "}
                  <code>memory/</code> 파일들이 system prompt 의 "팀 공유 메모리" 섹션으로 박힙니다.
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.88em" }}>
                    <span style={{ opacity: 0.85 }}>Team repo URL (선택, 비워두면 비활성)</span>
                    <input
                      type="text"
                      className="settings-input"
                      value={gitSyncTeamRepoUrl}
                      onChange={(e) => setGitSyncTeamRepoUrl(e.target.value)}
                      placeholder="https://github.com/<your-org>/kda-team-memory.git"
                      disabled={gitSyncBusy || (gitSyncStatus && !gitSyncStatus.git_installed) || false}
                    />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.88em" }}>
                    <span style={{ opacity: 0.85 }}>Team PAT (같은 host 면 personal PAT 재사용 가능 — 비워둬도 됨)</span>
                    <input
                      type="password"
                      className="settings-input"
                      value={gitSyncTeamPat}
                      onChange={(e) => setGitSyncTeamPat(e.target.value)}
                      placeholder="(선택) team repo 가 다른 PAT 면 입력"
                      disabled={gitSyncBusy || (gitSyncStatus && !gitSyncStatus.git_installed) || false}
                    />
                  </label>
                </div>
              </div>

              {/* 공통 액션 */}
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12, flexWrap: "wrap" }}>
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    cursor: "pointer",
                    fontSize: "0.88em",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={gitSyncEnabled}
                    onChange={(e) => setGitSyncEnabled(e.target.checked)}
                    disabled={gitSyncBusy}
                  />
                  <span>자동 동기화 활성화 (시작 시 1회 + 30분마다)</span>
                </label>

                <button
                  className="settings-btn"
                  disabled={gitSyncBusy || (!gitSyncRepoUrl && !gitSyncTeamRepoUrl)}
                  onClick={async () => {
                    setGitSyncBusy(true);
                    setGitSyncMessage(null);
                    try {
                      // 1) PAT 있으면 각각 credential 박기
                      if (gitSyncPat.trim() && gitSyncRepoUrl) {
                        await invoke("git_sync_store_credential", {
                          repoUrl: gitSyncRepoUrl,
                          pat: gitSyncPat,
                        });
                        setGitSyncPat("");
                      }
                      if (gitSyncTeamPat.trim() && gitSyncTeamRepoUrl) {
                        await invoke("git_sync_store_credential", {
                          repoUrl: gitSyncTeamRepoUrl,
                          pat: gitSyncTeamPat,
                        });
                        setGitSyncTeamPat("");
                      }
                      // 2) config update — 두 repo URL + enabled 한 번에
                      await invoke("git_sync_config_update", {
                        enabled: gitSyncEnabled,
                        repoUrl: gitSyncRepoUrl,
                        teamRepoUrl: gitSyncTeamRepoUrl,
                      });
                      // 저장 후 상태 카드/상태 라벨 갱신 — sidecar 의 git_sync_status 재요청
                      try {
                        await invoke("git_sync_status_request");
                      } catch {
                        /* status 갱신 실패는 비치명 — busy reset 은 finally 가 처리 */
                      }
                      setGitSyncMessage({
                        kind: "ok",
                        text: "저장 + credential 등록 완료. '지금 동기화' 또는 다음 startup 에 자동 sync.",
                      });
                    } catch (err) {
                      setGitSyncMessage({ kind: "error", text: String(err) });
                    } finally {
                      // Phase 93 (v0.6.35) — 종전엔 success path 에 setGitSyncBusy(false) 가 없어
                      // 저장 성공 후 "지금 동기화" 버튼이 영구 disabled. K 의 root_cause 정신 →
                      // finally 로 cleanup 보장 + sibling 핸들러도 같은 패턴 점검 (이번 phase 박음).
                      setGitSyncBusy(false);
                    }
                  }}
                >
                  <EmojiLabel>💾 저장 + credential 등록</EmojiLabel>
                </button>

                <button
                  className="settings-btn"
                  disabled={
                    gitSyncBusy ||
                    (!gitSyncRepoUrl && !gitSyncTeamRepoUrl) ||
                    (gitSyncStatus && !gitSyncStatus.git_installed) ||
                    false
                  }
                  onClick={async () => {
                    setGitSyncBusy(true);
                    setGitSyncMessage(null);
                    try {
                      await invoke("git_sync_now");
                    } catch (err) {
                      setGitSyncMessage({ kind: "error", text: String(err) });
                      setGitSyncBusy(false);
                    }
                  }}
                >
                  <EmojiLabel>🔄 지금 동기화</EmojiLabel>
                </button>
              </div>

              {/* 결과 메시지 */}
              {gitSyncMessage && (
                <div
                  style={{
                    marginTop: 12,
                    padding: "10px 12px",
                    background:
                      gitSyncMessage.kind === "ok"
                        ? "rgba(34, 197, 94, 0.1)"
                        : gitSyncMessage.kind === "conflict"
                          ? "rgba(234, 179, 8, 0.1)"
                          : "rgba(239, 68, 68, 0.1)",
                    border:
                      gitSyncMessage.kind === "ok"
                        ? "1px solid rgba(34, 197, 94, 0.4)"
                        : gitSyncMessage.kind === "conflict"
                          ? "1px solid rgba(234, 179, 8, 0.5)"
                          : "1px solid rgba(239, 68, 68, 0.4)",
                    borderRadius: 6,
                    fontSize: "0.85em",
                    lineHeight: 1.5,
                  }}
                >
                  <strong>
                    {gitSyncMessage.kind === "ok"
                      ? "✓ "
                      : gitSyncMessage.kind === "conflict"
                        ? "🔀 충돌 — "
                        : "⚠ "}
                  </strong>
                  {gitSyncMessage.target ? `[${gitSyncMessage.target}] ` : ""}
                  {gitSyncMessage.text}
                </div>
              )}

              {/* 충돌 파일 + 해결 UI (Phase 89 — target 함께 박음) */}
              {gitSyncConflict && gitSyncConflict.files.length > 0 && (
                <div
                  style={{
                    marginTop: 10,
                    padding: "10px 12px",
                    background: "rgba(234, 179, 8, 0.08)",
                    border: "1px solid rgba(234, 179, 8, 0.4)",
                    borderRadius: 6,
                    fontSize: "0.85em",
                  }}
                >
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>
                    [{gitSyncConflict.target}] 충돌 파일 ({gitSyncConflict.files.length}개):
                  </div>
                  <ul style={{ margin: "4px 0 8px 18px", padding: 0, fontFamily: "monospace", fontSize: "0.85em" }}>
                    {gitSyncConflict.files.slice(0, 8).map((f) => (
                      <li key={f}>{f}</li>
                    ))}
                    {gitSyncConflict.files.length > 8 && (
                      <li style={{ opacity: 0.7 }}>... 외 {gitSyncConflict.files.length - 8}개</li>
                    )}
                  </ul>
                  <div style={{ marginTop: 6, opacity: 0.85, fontSize: "0.82em" }}>
                    어느 쪽 변경을 유지할까요? (모든 충돌 파일에 동일 적용)
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <button
                      className="settings-btn"
                      disabled={gitSyncBusy}
                      onClick={async () => {
                        setGitSyncBusy(true);
                        try {
                          await invoke("git_sync_resolve_conflict", {
                            keep: "local",
                            target: gitSyncConflict.target,
                          });
                        } catch (err) {
                          setGitSyncMessage({ kind: "error", text: String(err) });
                          setGitSyncBusy(false);
                        }
                      }}
                    >
                      <EmojiLabel>💻 이 PC 변경 유지</EmojiLabel>
                    </button>
                    <button
                      className="settings-btn"
                      disabled={gitSyncBusy}
                      onClick={async () => {
                        setGitSyncBusy(true);
                        try {
                          await invoke("git_sync_resolve_conflict", {
                            keep: "remote",
                            target: gitSyncConflict.target,
                          });
                        } catch (err) {
                          setGitSyncMessage({ kind: "error", text: String(err) });
                          setGitSyncBusy(false);
                        }
                      }}
                    >
                      <EmojiLabel>☁️ remote 변경 유지</EmojiLabel>
                    </button>
                  </div>
                </div>
              )}

              {/* 상태 카드 — personal + team 둘 다 */}
              {gitSyncStatus && (
                <div
                  style={{
                    marginTop: 12,
                    padding: "10px 12px",
                    background: "var(--bg-1)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 6,
                    fontSize: "0.83em",
                    fontFamily: "monospace",
                    opacity: 0.92,
                  }}
                >
                  <div>
                    git: {gitSyncStatus.git_installed
                      ? `✓ ${gitSyncStatus.git_version ?? ""}`
                      : "❌ 미설치"}
                  </div>
                  <div style={{ marginTop: 4 }}>
                    💻 personal: init {gitSyncStatus.initialized ? "✓" : "—"} · remote{" "}
                    {gitSyncStatus.has_remote ? "✓" : "—"} · branch {gitSyncStatus.branch ?? "(없음)"} · 변경{" "}
                    {gitSyncStatus.local_changes}개
                  </div>
                  <div>
                    👥 team: init {gitSyncStatus.team_initialized ? "✓" : "—"} · remote{" "}
                    {gitSyncStatus.team_has_remote ? "✓" : "—"} · branch {gitSyncStatus.team_branch ?? "(없음)"} · 변경{" "}
                    {gitSyncStatus.team_local_changes}개
                  </div>
                  <div style={{ marginTop: 4 }}>
                    마지막 sync:{" "}
                    {gitSyncStatus.last_sync_at > 0
                      ? new Date(gitSyncStatus.last_sync_at * 1000).toLocaleString("ko-KR")
                      : "(아직 안 함)"}
                  </div>
                  <div>상태: {gitSyncStatus.last_sync_status || "(없음)"}</div>
                </div>
              )}

              {/* Phase 91 — Commit history viewer */}
              <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  className="settings-btn"
                  disabled={gitSyncLogBusy || !gitSyncRepoUrl}
                  onClick={async () => {
                    setGitSyncLogBusy(true);
                    try {
                      await invoke("git_sync_log_request", { target: "personal", limit: 20 });
                    } catch (err) {
                      setGitSyncLogBusy(false);
                      setGitSyncMessage({ kind: "error", text: String(err) });
                    }
                  }}
                  style={{ fontSize: "0.85em" }}
                >
                  <EmojiLabel>📜 Personal history</EmojiLabel>
                </button>
                <button
                  className="settings-btn"
                  disabled={gitSyncLogBusy || !gitSyncTeamRepoUrl}
                  onClick={async () => {
                    setGitSyncLogBusy(true);
                    try {
                      await invoke("git_sync_log_request", { target: "team", limit: 20 });
                    } catch (err) {
                      setGitSyncLogBusy(false);
                      setGitSyncMessage({ kind: "error", text: String(err) });
                    }
                  }}
                  style={{ fontSize: "0.85em" }}
                >
                  <EmojiLabel>📜 Team history</EmojiLabel>
                </button>
                {gitSyncLog && (
                  <button
                    className="settings-btn"
                    onClick={() => setGitSyncLog(null)}
                    style={{ fontSize: "0.85em", opacity: 0.7 }}
                  >
                    ✕ 닫기
                  </button>
                )}
              </div>
              {gitSyncLog && (
                <div
                  style={{
                    marginTop: 10,
                    padding: "10px 12px",
                    background: "var(--bg-1)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 6,
                    fontSize: "0.82em",
                  }}
                >
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>
                    📜 {gitSyncLog.target === "personal" ? "💻 Personal" : "👥 Team"} commit history ({gitSyncLog.commits.length}개)
                  </div>
                  {!gitSyncLog.ok && (
                    <div style={{ color: "#f87171", marginBottom: 6 }}><EmojiLabel>⚠ {gitSyncLog.message}</EmojiLabel></div>
                  )}
                  {gitSyncLog.commits.length === 0 ? (
                    <div style={{ opacity: 0.6 }}>commit 없음</div>
                  ) : (
                    <div
                      style={{
                        maxHeight: 240,
                        overflowY: "auto",
                        fontFamily: "monospace",
                        fontSize: "0.85em",
                      }}
                    >
                      {gitSyncLog.commits.map((c) => (
                        <div
                          key={c.hash}
                          style={{
                            padding: "4px 0",
                            borderBottom: "1px dashed var(--border-subtle)",
                          }}
                          title={`${c.hash}\n${c.author} @ ${c.date}`}
                        >
                          <div style={{ opacity: 0.7, fontSize: "0.92em" }}>
                            {c.hash.slice(0, 7)} · {c.date.slice(0, 16)} · {c.author}
                          </div>
                          <div style={{ marginTop: 1 }}>{c.subject}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Phase 91 (v0.6.33) — SafeMode 자동 전환 스케줄. */}
          <section id="settings-sec-safemode-schedule" className="settings-section" data-tab="safety" style={{ order: 50 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🕒 </span>SafeMode 자동 전환 스케줄</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">요일·시간대별 자동 모드 변경</div>
                <div className="settings-row-desc">
                  설정한 시각에 SafeMode 가 자동 전환됩니다. 매칭 규칙이 없으면 K 의 마지막 수동 선택 유지.
                  여러 규칙이 동시 매칭되면 위에 있는 것이 우선.
                  <br />
                  <span style={{ opacity: 0.7 }}>
                    예: 평일 9-18시 strict (회사) · 주말 종일 off · 야간 22-24시 balanced
                  </span>
                </div>
              </div>

              <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                {scheduleRules.length === 0 && (
                  <div
                    style={{
                      padding: "10px 12px",
                      background: "var(--bg-1)",
                      border: "1px dashed var(--border-subtle)",
                      borderRadius: 6,
                      fontSize: "0.85em",
                      opacity: 0.7,
                    }}
                  >
                    아직 규칙 없음 — 아래 "+ 규칙 추가" 로 시작
                  </div>
                )}
                {scheduleRules.map((rule, idx) => (
                  <div
                    key={rule.id}
                    style={{
                      padding: "8px 10px",
                      background: rule.enabled ? "var(--bg-1)" : "rgba(255,255,255,0.02)",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: 6,
                      opacity: rule.enabled ? 1 : 0.55,
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      fontSize: "0.85em",
                    }}
                  >
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={(e) => {
                          const next = [...scheduleRules];
                          next[idx] = { ...rule, enabled: e.target.checked };
                          setScheduleRules(next);
                          saveSchedule(next);
                        }}
                        title="활성화 토글"
                      />
                      <input
                        type="text"
                        className="settings-input"
                        placeholder="라벨 (예: 회사 PC)"
                        value={rule.label ?? ""}
                        onChange={(e) => {
                          const next = [...scheduleRules];
                          next[idx] = { ...rule, label: e.target.value };
                          setScheduleRules(next);
                          saveSchedule(next);
                        }}
                        style={{ flex: 1, minWidth: 120, fontSize: "0.92em" }}
                      />
                      <select
                        value={rule.mode}
                        onChange={(e) => {
                          const next = [...scheduleRules];
                          next[idx] = { ...rule, mode: e.target.value as SafeMode };
                          setScheduleRules(next);
                          saveSchedule(next);
                        }}
                        style={{ fontSize: "0.92em" }}
                      >
                        <option value="off">🟢 끔</option>
                        <option value="balanced">🟡 균형</option>
                        <option value="strict">🔴 엄격</option>
                      </select>
                      <button
                        onClick={() => {
                          const next = scheduleRules.filter((_, i) => i !== idx);
                          setScheduleRules(next);
                          saveSchedule(next);
                        }}
                        style={{
                          background: "transparent",
                          border: "1px solid var(--border-subtle)",
                          color: "inherit",
                          cursor: "pointer",
                          fontSize: "0.85em",
                          padding: "2px 8px",
                          borderRadius: 4,
                          opacity: 0.7,
                        }}
                        title="규칙 삭제"
                      >
                        🗑️
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      <span style={{ opacity: 0.7, fontSize: "0.88em" }}>요일:</span>
                      {DAYS_LIST.map((d) => (
                        <label
                          key={d.value}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 2,
                            cursor: "pointer",
                            fontSize: "0.85em",
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={rule.days.includes(d.value)}
                            onChange={(e) => {
                              const next = [...scheduleRules];
                              const newDays = e.target.checked
                                ? [...rule.days, d.value]
                                : rule.days.filter((x) => x !== d.value);
                              next[idx] = { ...rule, days: newDays as DayOfWeek[] };
                              setScheduleRules(next);
                              saveSchedule(next);
                            }}
                          />
                          {d.label}
                        </label>
                      ))}
                      <span style={{ marginLeft: 8, opacity: 0.7, fontSize: "0.88em" }}>시간:</span>
                      <input
                        type="number"
                        min={0}
                        max={23}
                        value={rule.startHour}
                        onChange={(e) => {
                          const next = [...scheduleRules];
                          const v = Math.max(0, Math.min(23, parseInt(e.target.value) || 0));
                          next[idx] = { ...rule, startHour: v };
                          setScheduleRules(next);
                          saveSchedule(next);
                        }}
                        style={{ width: 54, fontSize: "0.92em" }}
                        title="시작 시 (0-23)"
                      />
                      <span style={{ opacity: 0.6 }}>~</span>
                      <input
                        type="number"
                        min={1}
                        max={24}
                        value={rule.endHour}
                        onChange={(e) => {
                          const next = [...scheduleRules];
                          const v = Math.max(1, Math.min(24, parseInt(e.target.value) || 24));
                          next[idx] = { ...rule, endHour: v };
                          setScheduleRules(next);
                          saveSchedule(next);
                        }}
                        style={{ width: 54, fontSize: "0.92em" }}
                        title="끝 시 (1-24, 배제)"
                      />
                    </div>
                    <div style={{ opacity: 0.6, fontSize: "0.78em" }}>
                      → {formatDays(rule.days)} {formatHourRange(rule.startHour, rule.endHour)} ·{" "}
                      <EmojiLabel>{rule.mode === "off" ? "🟢 끔" : rule.mode === "balanced" ? "🟡 균형" : "🔴 엄격"}</EmojiLabel>
                    </div>
                  </div>
                ))}
                <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                  <button
                    className="settings-btn"
                    onClick={() => {
                      const next = [...scheduleRules, newRule()];
                      setScheduleRules(next);
                      saveSchedule(next);
                    }}
                    style={{ fontSize: "0.85em" }}
                  >
                    + 규칙 추가
                  </button>
                  <button
                    className="settings-btn"
                    onClick={() => {
                      // preset: 평일 9-18 strict / 주말 off / 야간 balanced
                      const preset: SafeModeRule[] = [
                        { ...newRule(), label: "회사 평일", days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18, mode: "strict" },
                        { ...newRule(), label: "주말 자유", days: [0, 6], startHour: 0, endHour: 24, mode: "off" },
                        { ...newRule(), label: "야간", days: [0, 1, 2, 3, 4, 5, 6], startHour: 22, endHour: 24, mode: "balanced" },
                      ];
                      setScheduleRules(preset);
                      saveSchedule(preset);
                    }}
                    style={{ fontSize: "0.85em", opacity: 0.85 }}
                    title="평일 9-18 strict / 주말 off / 야간 balanced"
                  >
                    <EmojiLabel>📋 기본 preset 적용</EmojiLabel>
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Phase 84 (v0.6.27) — Connector/Tool Safety Layer (Lee #6).
              카테고리별 위험도 schema + SafeMode 토글 (off/balanced/strict).
              balanced: 높음↑ 카테고리를 ask 로. strict: 보통↑ ask, 높음↑ manual + 일부 도구 자동 차단.
              실제 권한 게이트는 sidecar 가 강제 — 이 토글은 매 turn 시작 시 sidecar 로 전달. */}
          <section id="settings-sec-tool-safety" className="settings-section" data-tab="safety" style={{ order: 40 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🛡️ </span>Connector/Tool Safety Layer</div>
            {isO2 && (
              <>
                <O2SecHead title="4. SafeMode" badge="위험도 기반 안전 모드" path="설정 / 권한과 안전 / SafeMode"
                  desc="위험도가 높은 도구 호출을 단계별로 막습니다. 자동 전환 스케줄과 결과물 검수는 이 아래에 이어집니다." />
                <div className="o2s-rows">
                  <O2Row icon="shield" title="안전 단계" sub={SAFE_MODE_POLICIES[safeMode].description}>
                    <O2Seg label="SafeMode 안전 단계" value={safeMode} onChange={applySafeModeChoice}
                      options={[
                        { value: "off", label: "끔", tone: "q", title: SAFE_MODE_POLICIES.off.description },
                        { value: "balanced", label: "균형", tone: "q", title: SAFE_MODE_POLICIES.balanced.description },
                        { value: "strict", label: "엄격", tone: "q", title: SAFE_MODE_POLICIES.strict.description },
                      ]} />
                  </O2Row>
                </div>
              </>
            )}
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">위험도 기반 안전 모드</div>
                <div className="settings-row-desc">
                  각 카테고리에 <strong>위험도</strong> (🟢 낮음 / 🟡 보통 / 🟠 높음 / 🔴 치명) 를 부여하고,
                  Safe Mode 가 활성화되면 위험도 높은 카테고리를 자동으로 강등합니다.
                  K 의 개별 권한 설정(에이전트 탭) 위에 적용되는 추가 안전망 — Bash / fm_organize_folder /
                  app_kill 같은 도구는 strict 모드에서 카테고리와 무관하게 자동 차단됩니다.
                </div>
              </div>

              {/* 3-way SafeMode 토글 */}
              <div className="safemode-picker" style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                {(["off", "balanced", "strict"] as SafeMode[]).map((mode) => {
                  const policy = SAFE_MODE_POLICIES[mode];
                  const isActive = safeMode === mode;
                  return (
                    <button
                      key={mode}
                      onClick={() => applySafeModeChoice(mode)}
                      style={{
                        flex: 1,
                        minWidth: 140,
                        padding: "8px 12px",
                        background: isActive ? "rgba(79,232,225,0.18)" : "var(--bg-1)",
                        border: isActive
                          ? "1.5px solid var(--accent, #4fe8e1)"
                          : "1px solid var(--border-subtle)",
                        borderRadius: 6,
                        cursor: "pointer",
                        textAlign: "left",
                        fontFamily: "inherit",
                        color: "inherit",
                      }}
                    >
                      <div style={{ fontWeight: 600, marginBottom: 4 }}>{policy.title}</div>
                      <div style={{ fontSize: "0.8em", opacity: 0.8, lineHeight: 1.45 }}>
                        {policy.description}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Phase 92 (v0.6.34) — K manual override 5분 카운트다운 배지.
                  K 가 위 토글을 직접 누른 후 5분 동안 자동 schedule 이 그 선택을 덮어쓰지 않는다는
                  visual feedback. 만료되면 자동 사라짐. 윈도우 안에 schedule rule 이 있어도
                  K 의 선택 우선. */}
              {manualOverrideRemainingMs > 0 && (
                <div
                  style={{
                    marginTop: 8,
                    padding: "6px 10px",
                    background: "rgba(79,232,225,0.10)",
                    border: "1px dashed rgba(79,232,225,0.45)",
                    borderRadius: 6,
                    fontSize: "0.78em",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                  title="K 가 직접 SafeMode 를 선택한 후 5분 안엔 자동 전환 스케줄이 덮어쓰지 않습니다"
                >
                  <span>
                    🔒 K 수동 선택 유지 중 —{" "}
                    <strong>
                      {Math.floor(manualOverrideRemainingMs / 60_000)}:
                      {String(
                        Math.floor((manualOverrideRemainingMs % 60_000) / 1000),
                      ).padStart(2, "0")}
                    </strong>{" "}
                    남음
                  </span>
                  <button
                    className="settings-btn"
                    style={{ fontSize: "0.78em", padding: "1px 6px" }}
                    onClick={() => {
                      try {
                        clearManualOverride();
                        setManualOverrideRemainingMs(0);
                      } catch {
                        /* ignore */
                      }
                    }}
                    title="지금 즉시 자동 스케줄 적용으로 돌아가기"
                  >
                    해제
                  </button>
                </div>
              )}

              {/* 카테고리별 위험도 표 */}
              <div style={{ marginTop: 14 }}>
                <div className="eyebrow" style={{ fontSize: "0.78em", opacity: 0.8 }}>
                  카테고리별 위험도
                </div>
                <div
                  style={{
                    marginTop: 6,
                    display: "grid",
                    gridTemplateColumns: "auto 1fr auto",
                    gap: "4px 12px",
                    fontSize: "0.85em",
                  }}
                >
                  {Object.entries(CATEGORY_RISK)
                    // 위험도 높은 순 정렬
                    .sort((a, b) => {
                      const order: Record<RiskLevel, number> = {
                        critical: 0,
                        high: 1,
                        medium: 2,
                        low: 3,
                      };
                      return order[a[1].level] - order[b[1].level];
                    })
                    .map(([id, row]) => {
                      const badge = RISK_BADGES[row.level];
                      return (
                        <div
                          key={id}
                          style={{
                            display: "contents",
                          }}
                        >
                          <div
                            style={{
                              color: badge.color,
                              fontWeight: 600,
                              fontSize: "0.85em",
                              whiteSpace: "nowrap",
                            }}
                          >
                            <EmojiIcon e={badge.icon} size={12} /> {badge.label}
                          </div>
                          <div style={{ fontFamily: "monospace", opacity: 0.95 }}>
                            {id}
                            <span style={{ marginLeft: 8, opacity: 0.7, fontWeight: "normal" }}>
                              {row.summary}
                            </span>
                          </div>
                          <div style={{ opacity: 0.55, fontSize: "0.78em", whiteSpace: "nowrap" }}>
                            {row.dimensions.join(" · ")}
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>

              {/* 현재 모드의 영향 미리보기 — 사용자가 어떤 카테고리가 강등될지 한눈에 */}
              {safeMode !== "off" && (
                <div
                  style={{
                    marginTop: 14,
                    padding: "10px 12px",
                    background: "rgba(249, 115, 22, 0.06)",
                    border: "1px solid rgba(249, 115, 22, 0.3)",
                    borderRadius: 6,
                    fontSize: "0.85em",
                  }}
                >
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>
                    📊 현재 모드 ({SAFE_MODE_POLICIES[safeMode].title}) 의 영향
                  </div>
                  <ul style={{ margin: "4px 0 4px 18px", padding: 0, lineHeight: 1.55 }}>
                    {SAFE_MODE_POLICIES[safeMode].effect.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  {/* 현재 K 의 permissions 상태 기반 카테고리 강등 미리보기 */}
                  {(() => {
                    const effective: Record<string, "auto" | "ask" | "manual"> = {};
                    for (const p of permissions) {
                      effective[p.id] = p.level;
                    }
                    const changes = previewSafeModeImpact(effective, safeMode);
                    if (changes.length === 0) {
                      return (
                        <div style={{ marginTop: 6, opacity: 0.75 }}>
                          현재 권한 설정에서 강등될 카테고리는 없습니다 (이미 ask/manual).
                        </div>
                      );
                    }
                    return (
                      <div style={{ marginTop: 8 }}>
                        <div style={{ opacity: 0.8, marginBottom: 4 }}>
                          현재 설정에서 강등되는 카테고리 ({changes.length}개):
                        </div>
                        <div style={{ fontFamily: "monospace", fontSize: "0.82em", lineHeight: 1.6 }}>
                          {changes.map((c) => (
                            <div key={c.id}>
                              <EmojiIcon e={RISK_BADGES[c.risk].icon} size={12} /> <strong>{c.id}</strong> ·{" "}
                              <span style={{ opacity: 0.7 }}>{c.from}</span> →{" "}
                              <span style={{ color: "#f97316", fontWeight: 600 }}>{c.to}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                  {safeMode === "strict" && (
                    <div style={{ marginTop: 8 }}>
                      <div style={{ opacity: 0.8, marginBottom: 4 }}>
                        strict 추가 자동 차단 ({STRICT_BLOCKED_TOOLS.length}개):
                      </div>
                      <div style={{ fontFamily: "monospace", fontSize: "0.82em", opacity: 0.85 }}>
                        {STRICT_BLOCKED_TOOLS.map((t) => (
                          <div key={t}>🔴 {t}</div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Phase 81 (v0.6.25) — Lee Profile + Memory Auto-Loader.
              ~/.kda/lee-profile.md 의 내용이 매 turn 시작 시 system prompt 첫머리에 prepend.
              K 본인이 직접 정의한 응답 스타일/규칙 (예: "한국어 우선", "증거 없는 완료 보고 금지" 등). */}
          <section id="settings-sec-profile" className="settings-section" data-tab="agent" style={{ order: 30 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🪪 </span>Lee Profile (개인 응답 규칙)</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">~/.kda/lee-profile.md</div>
                <div className="settings-row-desc">
                  K 본인이 직접 정의한 응답 스타일 / 작업 규칙 / 금지 사항을 마크다운으로 작성하면,
                  매 turn 시작 시 sidecar 가 system prompt 첫머리에 자동 prepend 합니다.
                  같은 폴더의 <code>memory/*.md</code> (pitfall / feedback) 도 함께 박힙니다
                  (Lee 의 학습효과 패치 #1 — Memory Auto-Loader).
                  <br />
                  <span style={{ opacity: 0.7 }}>
                    파일이 없으면 "지금 편집" 클릭 시 example template 자동 생성.
                    합쳐서 32KB 초과하면 자동 trim (system prompt 폭발 방지).
                  </span>
                </div>
                {leeProfile && (
                  <div className="mono" style={{ fontSize: "0.8em", opacity: 0.75, marginTop: 6 }}>
                    <EmojiLabel>📄 {leeProfile.path} ({leeProfile.bytes} bytes)</EmojiLabel>
                    {leeProfile.justCreated && (
                      <span style={{ color: "#fa0", marginLeft: 8 }}>
                        ⓘ 방금 example template 생성됨 — 편집해서 K 의 규칙을 채우세요
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <button
                  className="settings-btn"
                  disabled={leeProfileBusy}
                  onClick={async () => {
                    setLeeProfileBusy(true);
                    try {
                      const result = await invoke<{ path: string; bytes: number; justCreated: boolean }>(
                        "read_lee_profile"
                      );
                      setLeeProfile(result);
                      await invoke("open_lee_profile_in_editor");
                    } catch (e) {
                      alert(`lee-profile.md 열기 실패: ${e}`);
                    } finally {
                      setLeeProfileBusy(false);
                    }
                  }}
                >
                  <EmojiLabel>✏️ 지금 편집 (OS 기본 에디터)</EmojiLabel>
                </button>
                <button
                  className="settings-btn"
                  disabled={leeProfileBusy}
                  onClick={async () => {
                    try {
                      const result = await invoke<{ path: string; bytes: number; justCreated: boolean }>(
                        "read_lee_profile"
                      );
                      setLeeProfile(result);
                    } catch (e) {
                      alert(`lee-profile.md 읽기 실패: ${e}`);
                    }
                  }}
                >
                  <EmojiLabel>🔄 상태 새로고침</EmojiLabel>
                </button>
              </div>
            </div>
          </section>

          {/* Phase 80 (v0.6.24) — Final-Review Gate toggle. SIGILFALL 등 대량 생성 raw 컷이
              사용자에게 노출되지 않도록 qa-report.json 의 FINAL_CANDIDATE 만 미리보기 허용. */}
          <section id="settings-sec-final-review" className="settings-section" data-tab="safety" style={{ order: 60 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🛡️ </span>Final-Review Gate</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">미리보기 전 QA 리포트 검사 (default ON)</div>
                <div className="settings-row-desc">
                  채팅 마크다운의 이미지/비디오/PDF 링크 클릭 시 같은 폴더의 <code>qa-report.json</code> 을
                  검사 → <code>FINAL_CANDIDATE</code> 만 표시. HOLD/FAIL/누락은 차단 + "강제 열기" 옵션 제공.
                  raw 생성 컷이 K 에게 자동 노출되는 걸 방지 (Lee 의 학습효과 패치 #2).
                  <br />
                  <span style={{ opacity: 0.7 }}>
                    qa-report.json 형식:
                    <code>{` { "version": 1, "files": { "<filename>": { "status": "FINAL_CANDIDATE" } } }`}</code>
                  </span>
                  <br />
                  <span style={{ opacity: 0.7 }}>
                    OFF 면 검사 skip — 모든 파일이 그대로 미리보기 됩니다 (v0.6.23 이전 동작).
                  </span>
                </div>
              </div>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={finalReviewGate}
                  onChange={toggleFinalReviewGate}
                  disabled={finalReviewGateBusy}
                />
                <span className="toggle-slider"></span>
              </label>
            </div>
          </section>

          <section id="settings-sec-shortcuts" className="settings-section" data-tab="general" style={{ order: 20 }}>
            <div className="eyebrow">단축키</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">전역 단축키</div>
                <div className="settings-row-desc">
                  어떤 앱에서든 사용할 수 있는 시스템 단축키
                </div>
              </div>
              <div className="shortcuts-list">
                <div className="shortcut-item">
                  <span className="shortcut-key mono">Ctrl+Shift+Space</span>
                  <span className="shortcut-desc">창 표시/숨김 토글</span>
                </div>
                <div className="shortcut-item">
                  <span className="shortcut-key mono">Ctrl+Shift+S</span>
                  <span className="shortcut-desc">스크린샷 캡처 후 분석</span>
                </div>
                <div className="shortcut-item">
                  <span className="shortcut-key mono">Ctrl+Shift+P</span>
                  <span className="shortcut-desc">빠른 명령 팔레트</span>
                </div>
              </div>
            </div>
            {/* v0.7.86 UI 최종 점검 — 앱 안 단축키 (창이 앞에 있을 때) */}
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">앱 안 단축키</div>
                <div className="settings-row-desc">이 창이 앞에 있을 때만 동작합니다</div>
              </div>
              <div className="shortcuts-list">
                {([
                  ["Ctrl+K / Ctrl+P", "명령 팔레트"],
                  ["Ctrl+Alt+A", "확인 없이 실행 켜기/끄기"],
                  ["Ctrl+L", "라이브러리"],
                  ["Ctrl+B", "사이드바 접기/펼치기 (O2)"],
                  ["Ctrl+,", "설정 열기"],
                  ["Esc", "패널·창 닫기"],
                ] as const).map(([key, desc]) => (
                  <div key={key} className="shortcut-item">
                    <span className="shortcut-key mono">{key}</span>
                    <span className="shortcut-desc">{desc}</span>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Phase 127 (v0.6.85) — WSL/VM 게스트 경로 매핑 (미리보기/외부열기) */}
          <section id="settings-sec-path-map" className="settings-section" data-tab="advanced" style={{ order: 50 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🗂️ </span>경로 매핑 (WSL / VM)</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">게스트 경로 → 호스트 경로 변환</div>
                <div className="settings-row-desc">
                  같은 PC 의 WSL2/VM 안에서 도는 도구(openclaw 등)가 보고하는 리눅스 경로(
                  <code>/home/lee30934/...</code>)를 Windows 호스트가 읽을 수 있는 경로로 변환해
                  미리보기/외부열기를 가능하게 합니다.<br />
                  <b>WSL2 예)</b> from <code>/home/lee30934</code> → to{" "}
                  <code>{"\\\\wsl.localhost\\Ubuntu\\home\\lee30934"}</code><br />
                  <b>VM</b> 은 게스트 폴더를 드라이브(<code>Z:\</code>)로 공유 마운트한 뒤 to 에 그 경로를 적으세요.
                  보안상 <b>WSL UNC 와 로컬 드라이브 경로만</b> 신뢰하고, 일반 원격 UNC(<code>\\server\share</code>)는
                  거부합니다.
                </div>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem", width: "100%" }}>
                {pathMappings.length === 0 && (
                  <div className="settings-row-desc" style={{ opacity: 0.7 }}>
                    등록된 매핑이 없습니다. 아래 버튼으로 규칙을 추가하세요.
                  </div>
                )}
                {pathMappings.map((m, i) => (
                  <div
                    key={i}
                    style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}
                  >
                    <input
                      className="api-key-input mono"
                      type="text"
                      value={m.from}
                      onChange={(e) => {
                        const next = [...pathMappings];
                        next[i] = { ...m, from: e.target.value };
                        savePathMappings(next);
                      }}
                      placeholder="/home/lee30934"
                      style={{ flex: "1 1 180px", padding: "8px 10px" }}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <span aria-hidden style={{ opacity: 0.6 }}>→</span>
                    <input
                      className="api-key-input mono"
                      type="text"
                      value={m.to}
                      onChange={(e) => {
                        const next = [...pathMappings];
                        next[i] = { ...m, to: e.target.value };
                        savePathMappings(next);
                      }}
                      placeholder={"\\\\wsl.localhost\\Ubuntu\\home\\lee30934"}
                      style={{ flex: "1 1 240px", padding: "8px 10px" }}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <label className="toggle" title="이 규칙 사용">
                      <input
                        type="checkbox"
                        checked={m.enabled !== false}
                        onChange={(e) => {
                          const next = [...pathMappings];
                          next[i] = { ...m, enabled: e.target.checked };
                          savePathMappings(next);
                        }}
                      />
                      <span className="toggle-slider"></span>
                    </label>
                    <button
                      className="settings-btn settings-btn-danger"
                      type="button"
                      onClick={() => savePathMappings(pathMappings.filter((_, j) => j !== i))}
                      title="이 규칙 삭제"
                    >
                      삭제
                    </button>
                  </div>
                ))}
                <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.4rem", flexWrap: "wrap" }}>
                  <button
                    className="settings-btn"
                    type="button"
                    onClick={() => savePathMappings([...pathMappings, { from: "", to: "", enabled: true }])}
                  >
                    + 규칙 추가
                  </button>
                  <button
                    className="settings-btn"
                    type="button"
                    onClick={() => {
                      const from = "/home/lee30934";
                      if (pathMappings.some((m) => m.from === from)) return;
                      savePathMappings([
                        ...pathMappings,
                        { from, to: "\\\\wsl.localhost\\Ubuntu-22.04\\home\\lee30934", enabled: true },
                      ]);
                    }}
                    title="openclaw 기본 WSL2 매핑(/home/lee30934 → \\wsl.localhost\Ubuntu-22.04\home\lee30934) 추가"
                  >
                    openclaw 기본값 채우기
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Phase 75 (v0.6.18) — Codex 좀비 process detect + 안전 정리 */}
          <section id="settings-sec-zombie" className="settings-section" data-tab="advanced" style={{ order: 30 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🧟 </span>좀비 codex 프로세스</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">오래된 codex / node / powershell 프로세스</div>
                <div className="settings-row-desc">
                  KDA 가 "Reconnecting... 2/5 (timeout waiting for child process to exit)" 같이 막힐 때,
                  이전 세션의 codex 자식 프로세스가 정리 안 된 게 원인. 1시간 이상 떠있고 commandLine 에
                  "codex" 가 포함된 것들을 찾아서 K 가 직접 정리. <strong>자동 kill 안 함</strong> —
                  K 의 다른 PC 작업을 죽일 위험 회피.
                </div>
              </div>
              <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem" }}>
                <button
                  className="settings-btn"
                  disabled={staleProcessesBusy}
                  onClick={async () => {
                    setStaleProcessesBusy(true);
                    setStaleProcessesError(null);
                    try {
                      const list = await invoke<StaleProcess[]>("list_stale_codex_processes");
                      setStaleProcesses(list);
                    } catch (e) {
                      setStaleProcessesError(String(e));
                      setStaleProcesses(null);
                    } finally {
                      setStaleProcessesBusy(false);
                    }
                  }}
                  title="현재 K's user 권한의 stale codex 프로세스 검색"
                >
                  <EmojiLabel>{staleProcessesBusy ? "검색 중…" : "🔍 지금 검사"}</EmojiLabel>
                </button>
                {staleProcesses && staleProcesses.length > 0 && (
                  <button
                    className="settings-btn settings-btn-danger"
                    disabled={staleProcessesBusy}
                    onClick={async () => {
                      // Phase 76 (v0.6.19): 의심 후보가 섞여있으면 추가 경고
                      const confirmedCount = staleProcesses.filter((p) => !p.suspected).length;
                      const suspectedCount = staleProcesses.filter((p) => p.suspected).length;
                      const msg =
                        suspectedCount > 0
                          ? `${staleProcesses.length}개의 프로세스를 모두 정리합니다.\n` +
                            `  ✓ 확정 후보 (cmdline 에 "codex"): ${confirmedCount}개\n` +
                            `  ⚠ 의심 후보 (cmdline 못 읽음): ${suspectedCount}개\n\n` +
                            `의심 후보는 다른 도구의 node 일 수도 있습니다. 진행할까요?`
                          : `${staleProcesses.length}개의 좀비 프로세스를 모두 정리합니다. 진행할까요?`;
                      if (!confirm(msg)) return;
                      setStaleProcessesBusy(true);
                      let killed = 0;
                      let failed: string[] = [];
                      for (const p of staleProcesses) {
                        try {
                          await invoke("kill_process_tree", { pid: p.pid });
                          killed++;
                        } catch (e) {
                          failed.push(`PID ${p.pid}: ${e}`);
                        }
                      }
                      // 재검사
                      try {
                        const list = await invoke<StaleProcess[]>("list_stale_codex_processes");
                        setStaleProcesses(list);
                        if (failed.length > 0) {
                          setStaleProcessesError(`정리 완료 ${killed}개, 실패 ${failed.length}개:\n${failed.join("\n")}`);
                        } else {
                          setStaleProcessesError(null);
                        }
                      } finally {
                        setStaleProcessesBusy(false);
                      }
                    }}
                    title="모두 taskkill /F /T 실행"
                  >
                    <EmojiLabel>🧹 모두 정리 ({staleProcesses.length}개)</EmojiLabel>
                  </button>
                )}
              </div>

              {staleProcessesError && (
                <div className="update-error-section" style={{ marginTop: "0.5rem" }}>
                  <div className="update-status update-error" style={{ whiteSpace: "pre-wrap" }}>
                    <EmojiLabel>⚠ {staleProcessesError}</EmojiLabel>
                  </div>
                </div>
              )}

              {staleProcesses && staleProcesses.length === 0 && !staleProcessesError && (
                <div className="settings-row-desc" style={{ marginTop: "0.5rem", color: "#4a9" }}>
                  ✓ 좀비 프로세스 없음 (1시간 이상 떠있는 codex 관련 프로세스 0개).
                </div>
              )}

              {staleProcesses && staleProcesses.length > 0 && (
                <div style={{ marginTop: "0.7rem", display: "flex", flexDirection: "column", gap: "0.4rem" }}>
                  {staleProcesses.map((p) => (
                    <div
                      key={p.pid}
                      style={{
                        padding: "0.5rem 0.7rem",
                        background: "var(--bg-1)",
                        border: "1px solid var(--border-subtle)",
                        borderRadius: "4px",
                        fontSize: "0.85em",
                      }}
                    >
                      <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
                        <span className="mono" style={{ fontWeight: 600 }}>PID {p.pid}</span>
                        <span className="mono">{p.name}</span>
                        {/* Phase 76 (v0.6.19): suspected 라벨 — cmdline 못 읽은 후보 (false positive 위험) */}
                        {p.suspected && (
                          <span
                            title="cmdline 못 읽음 (권한 부족) — 다른 도구(IDE, dev server 등)의 node 일 수도 있음. K가 직접 판단."
                            style={{
                              padding: "0.1rem 0.4rem",
                              borderRadius: "3px",
                              background: "rgba(255, 170, 0, 0.15)",
                              color: "#fa0",
                              border: "1px solid rgba(255, 170, 0, 0.4)",
                              fontSize: "0.75em",
                              fontWeight: 600,
                            }}
                          >
                            <EmojiLabel>⚠ 의심</EmojiLabel>
                          </span>
                        )}
                        <span style={{ opacity: 0.7 }}>{p.start_time}</span>
                        <span style={{ opacity: 0.7, color: p.age_hours > 24 ? "#fa0" : undefined }}>
                          {p.age_hours.toFixed(1)}h 전 시작
                        </span>
                        <button
                          className="settings-btn settings-btn-danger"
                          style={{ marginLeft: "auto", padding: "0.2rem 0.5rem", fontSize: "0.85em" }}
                          disabled={staleProcessesBusy}
                          onClick={async () => {
                            const warn = p.suspected
                              ? `\n⚠ 의심 후보 (cmdline 못 읽음) — 다른 도구의 node 일 수도 있음. 확실하지 않으면 작업관리자에서 먼저 확인하세요.`
                              : "";
                            if (!confirm(`PID ${p.pid} (${p.name}) 및 child tree 를 강제 종료합니다.${warn}`)) return;
                            try {
                              await invoke("kill_process_tree", { pid: p.pid });
                              const list = await invoke<StaleProcess[]>("list_stale_codex_processes");
                              setStaleProcesses(list);
                            } catch (e) {
                              setStaleProcessesError(`PID ${p.pid} kill 실패: ${e}`);
                            }
                          }}
                        >
                          ✕ kill
                        </button>
                      </div>
                      {p.command_line && (
                        <div
                          className="mono"
                          style={{
                            marginTop: "0.3rem",
                            fontSize: "0.8em",
                            opacity: 0.75,
                            wordBreak: "break-all",
                          }}
                        >
                          {p.command_line}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section id="settings-sec-app" className="settings-section" data-tab="general" style={{ order: 40 }}>
            <div className="eyebrow">앱</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">앱 종료</div>
                <div className="settings-row-desc">
                  창을 X로 닫으면 트레이로만 숨기고, 완전 종료는 여기서
                </div>
              </div>
              <button className="settings-btn settings-btn-danger" onClick={handleQuit}>
                종료
              </button>
            </div>
          </section>

          {/* ─── Phase 67 (v0.6.2) — MCP 도구 탭 ──────────────────────── */}

          {/* 67a — 현재 활성 도구 인스펙터 */}
          <section id="settings-sec-mcp-active" className="settings-section" data-tab="tools" style={{ order: 10 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🔧 </span>활성 MCP 도구</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">
                  K-Personal MCP 노출 도구
                  {mcpTools && mcpTools.length > 0 && (
                    <span style={{ marginLeft: "0.5em", opacity: 0.7, fontSize: "0.85em" }}>
                      ({mcpTools.length}개)
                    </span>
                  )}
                  {/* Phase 68 (v0.6.12) — server identity tooltip (옛 sidecar 면 "?@?" 로 표시되거나 빈 상태) */}
                  {mcpServerInfo && (mcpServerInfo.name || mcpServerInfo.version) && (
                    <span
                      style={{ marginLeft: "0.6em", opacity: 0.55, fontSize: "0.78em", fontFamily: "var(--mono, monospace)" }}
                      title={
                        `source: ${mcpServerInfo.name ?? "?"}@${mcpServerInfo.version ?? "?"}` +
                        (mcpServerInfo.cause === "auto" ? " (sidecar 의 ping 시점에 자동 갱신)" :
                          mcpServerInfo.cause === "request" ? " (Settings 의 명시 요청 응답)" : "")
                      }
                    >
                      {mcpServerInfo.name ?? "?"}@{mcpServerInfo.version ?? "?"}
                    </span>
                  )}
                </div>
                <div className="settings-row-desc">
                  지금 KDA 의 sidecar 가 K-Personal-MCP server.py 로부터 받은 도구 목록입니다.
                  채팅에서 모델 (Claude / Codex / OpenAI / Gemini) 이 호출 가능한 도구의 정확한 set.
                  Claude CLI / Codex CLI 의 경우 권한 정책으로 일부가 잠겼을 수 있어 실제로 호출되는 set 은 더 작을 수 있음.
                </div>
              </div>

              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.5rem" }}>
                <input
                  type="text"
                  className="settings-input"
                  placeholder="이름/설명으로 필터… (예: web_, db_, kda_)"
                  value={toolFilter}
                  onChange={(e) => setToolFilter(e.target.value)}
                  style={{ flex: 1, minWidth: "200px" }}
                />
                <button
                  className="settings-btn"
                  onClick={() => requestMcpToolsRefresh(true)}
                  disabled={mcpToolsBusy}
                  title="sidecar 에 도구 목록 재조회 요청"
                >
                  <EmojiLabel>{mcpToolsBusy ? "조회 중…" : "🔄 새로고침"}</EmojiLabel>
                </button>
              </div>

              {mcpToolsError && (
                <div className="update-error-section" style={{ marginTop: "0.5rem" }}>
                  <div className="update-status update-error"><EmojiLabel>⚠ {mcpToolsError}</EmojiLabel></div>
                  <div className="settings-row-desc" style={{ marginTop: "0.3rem", fontSize: "0.85em" }}>
                    K-Personal MCP 가 설치 안 됐거나 Python 이 없는 상태일 수 있습니다.
                    위의 "MCP 도구 자동 설치" 또는 "외부 의존성 자동 설치" 먼저 확인하세요.
                  </div>
                </div>
              )}

              {/* Phase 70 — mcpTools=null 케이스 visible 안내 (이전엔 분기 셋 다 false 라 진짜 빈 화면이었음) */}
              {!mcpTools && !mcpToolsError && (
                <div className="settings-row-desc" style={{ marginTop: "0.5rem", opacity: 0.85, color: "#fa0" }}>
                  <EmojiLabel>⏳ mcpTools state = null (listener 트리거 됐는데 state 갱신 안 됨).</EmojiLabel>
                  sidecar.log 의 <code>[settings] setMcpTools</code> 라인 확인 + KDA 재시작.
                </div>
              )}

              {mcpTools && mcpTools.length === 0 && !mcpToolsError && (
                <div className="settings-row-desc" style={{ marginTop: "0.5rem", opacity: 0.7 }}>
                  도구가 없습니다. K-Personal-MCP 설치 상태를 확인하세요.
                </div>
              )}

              {mcpTools && mcpTools.length > 0 && (
                <div style={{ marginTop: "0.7rem", display: "flex", flexDirection: "column", gap: "0.4rem" }}>
                  {mcpTools
                    .filter((t) => {
                      if (!toolFilter.trim()) return true;
                      const q = toolFilter.trim().toLowerCase();
                      return (
                        t.name.toLowerCase().includes(q) ||
                        (t.description ?? "").toLowerCase().includes(q)
                      );
                    })
                    .map((tool) => {
                      const expanded = expandedTool === tool.name;
                      const props = (tool.inputSchema?.properties ?? {}) as Record<
                        string,
                        { type?: string; description?: string; enum?: string[]; default?: unknown }
                      >;
                      const required = Array.isArray(tool.inputSchema?.required)
                        ? (tool.inputSchema!.required as string[])
                        : [];
                      const propEntries = Object.entries(props);
                      const isKdaCustom = tool.name.startsWith("kda_");
                      return (
                        <div
                          key={tool.name}
                          className="settings-tool-card"
                          style={{
                            padding: "0.6rem 0.8rem",
                            background: "var(--bg-1)",
                            border: "1px solid var(--border-subtle)",
                            borderLeft: isKdaCustom ? "3px solid var(--accent, #4fe8e1)" : "1px solid var(--border-subtle)",
                            borderRadius: "4px",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              cursor: "pointer",
                              gap: "0.5rem",
                            }}
                            onClick={() => setExpandedTool(expanded ? null : tool.name)}
                          >
                            <span style={{ fontFamily: "monospace", fontWeight: 600 }}>{tool.name}</span>
                            {isKdaCustom && (
                              <span
                                style={{
                                  fontSize: "0.7em",
                                  padding: "0.1em 0.4em",
                                  background: "rgba(79,232,225,0.15)",
                                  border: "1px solid rgba(79,232,225,0.5)",
                                  borderRadius: "3px",
                                  color: "var(--accent, #4fe8e1)",
                                }}
                              >
                                커스텀
                              </span>
                            )}
                            <span style={{ marginLeft: "auto", opacity: 0.5, fontSize: "0.8em" }}>
                              {isO2 ? <Icon name={expanded ? "chevronDown" : "chevronRight"} size={14} /> : expanded ? "▼" : "▶"}
                            </span>
                          </div>
                          {tool.description && (
                            <div
                              style={{
                                marginTop: "0.3rem",
                                fontSize: "0.88em",
                                opacity: 0.85,
                                lineHeight: 1.4,
                              }}
                            >
                              {tool.description}
                            </div>
                          )}
                          {expanded && (
                            <div style={{ marginTop: "0.5rem", fontSize: "0.85em" }}>
                              {propEntries.length === 0 ? (
                                <div style={{ opacity: 0.6 }}>인자 없음</div>
                              ) : (
                                <table
                                  style={{
                                    width: "100%",
                                    borderCollapse: "collapse",
                                    fontFamily: "monospace",
                                    fontSize: "0.85em",
                                  }}
                                >
                                  <thead>
                                    <tr style={{ opacity: 0.6, textAlign: "left" }}>
                                      <th style={{ padding: "0.2em 0.4em" }}>이름</th>
                                      <th style={{ padding: "0.2em 0.4em" }}>타입</th>
                                      <th style={{ padding: "0.2em 0.4em" }}>설명</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {propEntries.map(([key, spec]) => (
                                      <tr key={key} style={{ borderTop: "1px dashed var(--border-subtle)" }}>
                                        <td style={{ padding: "0.2em 0.4em" }}>
                                          {key}
                                          {required.includes(key) && (
                                            <span style={{ color: "var(--danger, #f48771)", marginLeft: "0.2em" }}>*</span>
                                          )}
                                        </td>
                                        <td style={{ padding: "0.2em 0.4em", opacity: 0.7 }}>
                                          {spec?.type ?? "?"}
                                          {Array.isArray(spec?.enum) && ` (${spec.enum.length})`}
                                        </td>
                                        <td style={{ padding: "0.2em 0.4em", whiteSpace: "normal", wordBreak: "break-word" }}>
                                          {spec?.description ?? ""}
                                          {spec?.default !== undefined && (
                                            <span style={{ opacity: 0.5 }}> · 기본 {JSON.stringify(spec.default)}</span>
                                          )}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                              {isKdaCustom && (
                                <div style={{ marginTop: "0.5rem", display: "flex", gap: "0.4rem" }}>
                                  <button
                                    className="settings-btn"
                                    style={{ fontSize: "0.85em", padding: "0.2em 0.6em" }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      // kda_<name> → kda_<name>.py 파일로 열기
                                      openEditPluginEditor(`${tool.name.replace(/^kda_/, "kda_")}.py`);
                                    }}
                                    title="이 도구의 Python 코드 편집"
                                  >
                                    <EmojiLabel>✎ 편집</EmojiLabel>
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}

              {!mcpTools && !mcpToolsError && (
                <div className="settings-row-desc" style={{ marginTop: "0.5rem", opacity: 0.6 }}>
                  도구 목록 로딩 중...
                </div>
              )}
            </div>
          </section>

          {/* 67b — 외부 MCP 서버 카탈로그 (명령 안내 형) */}
          <section id="settings-sec-mcp-catalog" className="settings-section" data-tab="tools" style={{ order: 20 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">📦 </span>추가 가능한 MCP 서버</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">표준 MCP 카탈로그 (참고)</div>
                <div className="settings-row-desc">
                  Anthropic 의 공식 MCP server 들. KDA 의 sidecar 는 현재 K-Personal MCP 한 개만 spawn 하므로,
                  이 서버들을 K 가 사용하려면 Claude Desktop / Cursor / IDE 등에서 별도 등록.
                  Claude CLI 의 <code>claude mcp add</code> 또는 Codex CLI 의 <code>codex mcp add</code> 사용.
                  <br />
                  <strong>(KDA 안에서 직접 사용은 다음 phase 후보 — 현재는 명령 복붙용 안내만)</strong>
                </div>
              </div>
              <div style={{ marginTop: "0.6rem", display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                {EXTERNAL_MCP_CATALOG.map((entry) => (
                  <div
                    key={entry.id}
                    style={{
                      padding: "0.6rem 0.8rem",
                      background: "var(--bg-1)",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: "4px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                      <span className="mcp-catalog-icon" style={{ fontSize: "1.1em" }}><EmojiIcon e={entry.icon} fallback="plug" /></span>
                      <span style={{ fontWeight: 600 }}>{entry.name}</span>
                      <button
                        className="settings-btn"
                        style={{ marginLeft: "auto", fontSize: "0.8em", padding: "0.2em 0.6em" }}
                        onClick={() =>
                          invoke("open_external_webview", {
                            url: entry.docsUrl,
                            label: `mcp-doc-${entry.id}`,
                            title: `${entry.name} docs`,
                          }).catch((e) => console.warn("doc 열기 실패:", e))
                        }
                      >
                        <EmojiLabel>📖 문서</EmojiLabel>
                      </button>
                    </div>
                    <div style={{ marginTop: "0.3rem", fontSize: "0.88em", opacity: 0.85 }}>
                      {entry.description}
                    </div>
                    {entry.note && (
                      <div
                        style={{
                          marginTop: "0.3rem",
                          fontSize: "0.82em",
                          color: "var(--warn, #d4ad4a)",
                        }}
                      >
                        <EmojiLabel>⚠ {entry.note}</EmojiLabel>
                      </div>
                    )}
                    <div
                      style={{
                        marginTop: "0.4rem",
                        display: "flex",
                        gap: "0.3rem",
                        alignItems: "center",
                      }}
                    >
                      <code
                        style={{
                          flex: 1,
                          padding: "0.3em 0.5em",
                          background: "var(--bg-0)",
                          borderRadius: "3px",
                          fontSize: "0.85em",
                          fontFamily: "monospace",
                          overflowX: "auto",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {entry.installCommand}
                      </code>
                      <button
                        className="settings-btn"
                        style={{ fontSize: "0.8em", padding: "0.2em 0.6em" }}
                        onClick={() => {
                          navigator.clipboard
                            .writeText(entry.installCommand)
                            .then(() => console.info(`[catalog] ${entry.id} 명령 복사됨`))
                            .catch((e) => console.warn("clipboard 실패:", e));
                        }}
                        title="설치 명령 클립보드에 복사"
                      >
                        <EmojiLabel>📋</EmojiLabel>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* 67c — 커스텀 plugin 빌더 */}
          <section id="settings-sec-mcp-builder" className="settings-section" data-tab="tools" style={{ order: 30 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🧪 </span>커스텀 도구 만들기</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">K-Personal-MCP plugin 빌더</div>
                <div className="settings-row-desc">
                  K 의 K-Personal-MCP/modules/kda_plugins/ 에 Python plugin 을 박아 새 MCP 도구를 추가합니다.
                  도구 이름은 <code>kda_</code> prefix 강제. 저장 시 sidecar 자동 재시작 → 도구가 모델에게 노출.
                  <br />
                  <strong style={{ color: "var(--warn, #d4ad4a)" }}>
                    <EmojiLabel>⚠ 보안: 이 코드는 K 의 PC 에서 직접 실행됩니다. 저장 전 K 가 모든 줄을 검토하세요.</EmojiLabel>
                    이전 버전은 .bak 으로 자동 백업되어 K-Personal-MCP/modules/kda_plugins/ 에서 복구 가능.
                  </strong>
                </div>
              </div>

              <div style={{ marginTop: "0.5rem", display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                <button
                  className="settings-btn settings-btn-primary"
                  onClick={openNewPluginEditor}
                  disabled={editorOpen}
                >
                  + 새 도구 만들기
                </button>
                <button
                  className="settings-btn"
                  onClick={refreshPluginList}
                  title="modules/kda_plugins/ 디렉토리 재스캔"
                >
                  <EmojiLabel>🔄 plugin 목록 새로고침</EmojiLabel>
                </button>
              </div>

              {pluginListError && (
                <div className="update-status update-error" style={{ marginTop: "0.4rem" }}>
                  <EmojiLabel>⚠ {pluginListError}</EmojiLabel>
                </div>
              )}

              {pluginList.length === 0 && !pluginListError && !editorOpen && (
                <div className="settings-row-desc" style={{ marginTop: "0.5rem", opacity: 0.6 }}>
                  아직 박은 커스텀 plugin 이 없습니다. "+ 새 도구 만들기" 로 시작하세요.
                </div>
              )}

              {pluginList.length > 0 && (
                <div style={{ marginTop: "0.5rem", display: "flex", flexDirection: "column", gap: "0.4rem" }}>
                  {pluginList.map((p) => (
                    <div
                      key={p.file}
                      style={{
                        padding: "0.5rem 0.7rem",
                        background: "var(--bg-1)",
                        border: "1px solid var(--border-subtle)",
                        borderRadius: "4px",
                        display: "flex",
                        alignItems: "center",
                        gap: "0.5rem",
                      }}
                    >
                      <span style={{ fontFamily: "monospace", fontWeight: 600 }}>{p.file}</span>
                      <span style={{ opacity: 0.5, fontSize: "0.85em" }}>
                        ({(p.size / 1024).toFixed(1)} KB · {new Date(p.modified_ms).toLocaleString("ko-KR")})
                      </span>
                      <button
                        className="settings-btn"
                        style={{ marginLeft: "auto", fontSize: "0.85em", padding: "0.2em 0.6em" }}
                        onClick={() => openEditPluginEditor(p.file)}
                      >
                        <EmojiLabel>✎ 편집</EmojiLabel>
                      </button>
                      <button
                        className="settings-btn"
                        style={{
                          fontSize: "0.85em",
                          padding: "0.2em 0.6em",
                          color: "var(--danger, #f48771)",
                        }}
                        onClick={() => handleDeletePlugin(p.file)}
                      >
                        <EmojiLabel>🗑 삭제</EmojiLabel>
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {editorOpen && (
                <div
                  style={{
                    marginTop: "0.8rem",
                    padding: "0.8rem",
                    background: "var(--bg-1)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: "4px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.5rem",
                      marginBottom: "0.5rem",
                    }}
                  >
                    <strong>{editorMode === "new" ? "새 plugin" : "plugin 편집"}</strong>
                    <span style={{ opacity: 0.6, fontSize: "0.85em" }}>
                      → modules/kda_plugins/{editorName || "<name>"}.py
                    </span>
                    <button
                      className="settings-btn"
                      style={{ marginLeft: "auto", fontSize: "0.85em" }}
                      onClick={() => {
                        setEditorOpen(false);
                        setEditorMessage(null);
                      }}
                    >
                      ✕ 닫기
                    </button>
                  </div>

                  <div style={{ marginBottom: "0.5rem" }}>
                    <label
                      style={{ display: "block", fontSize: "0.85em", marginBottom: "0.2rem", opacity: 0.8 }}
                    >
                      plugin 이름 (kda_ prefix, ASCII 영문/숫자/_ 만):
                    </label>
                    <input
                      type="text"
                      className="settings-input"
                      value={editorName}
                      onChange={(e) => setEditorName(e.target.value)}
                      placeholder="kda_my_tool"
                      disabled={editorMode === "edit"}
                      style={{ width: "100%", fontFamily: "monospace" }}
                    />
                  </div>

                  <div style={{ marginBottom: "0.5rem" }}>
                    <label
                      style={{ display: "block", fontSize: "0.85em", marginBottom: "0.2rem", opacity: 0.8 }}
                    >
                      Python 코드:
                    </label>
                    <textarea
                      className="settings-input"
                      value={editorCode}
                      onChange={(e) => setEditorCode(e.target.value)}
                      rows={18}
                      style={{
                        width: "100%",
                        fontFamily: "monospace",
                        fontSize: "0.85em",
                        lineHeight: 1.4,
                        whiteSpace: "pre",
                        overflowWrap: "normal",
                        overflowX: "auto",
                      }}
                      spellCheck={false}
                    />
                  </div>

                  <div
                    style={{
                      marginBottom: "0.5rem",
                      padding: "0.5rem",
                      background: "var(--bg-0)",
                      borderRadius: "4px",
                    }}
                  >
                    <div style={{ fontSize: "0.85em", opacity: 0.8, marginBottom: "0.3rem" }}>
                      🤖 AI 에게 코드 작성 요청 (선택):
                    </div>
                    <textarea
                      className="settings-input"
                      value={builderRequest}
                      onChange={(e) => setBuilderRequest(e.target.value)}
                      rows={2}
                      placeholder="예: '환율 API 호출해서 USD/KRW 가져오는 도구'"
                      style={{ width: "100%", fontSize: "0.85em", marginBottom: "0.3rem" }}
                    />
                    <button
                      className="settings-btn"
                      onClick={handleAskModelToBuild}
                      disabled={!builderRequest.trim()}
                      style={{ fontSize: "0.85em" }}
                      title="K 의 메인 채팅에 prompt 박음 — 응답이 오면 코드 블록을 위 textarea 에 복사"
                    >
                      <EmojiLabel>💬 메인 채팅에 prompt 보내기</EmojiLabel>
                    </button>
                    <div style={{ fontSize: "0.78em", opacity: 0.6, marginTop: "0.3rem" }}>
                      모델 응답 확인 → 코드 검토 → 위 textarea 에 복사 → 저장. (자동 적용 안 함 — K 가 직접 검토 필수)
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
                    <button
                      className="settings-btn settings-btn-primary"
                      onClick={handleSavePlugin}
                      disabled={editorBusy || !editorName.trim() || !editorCode.trim()}
                    >
                      <EmojiLabel>{editorBusy ? "저장 중…" : "💾 저장 + sidecar 재시작"}</EmojiLabel>
                    </button>
                    <button
                      className="settings-btn"
                      onClick={() => setEditorCode(KDA_PLUGIN_TEMPLATE)}
                      title="기본 템플릿으로 리셋"
                    >
                      <EmojiLabel>↩ 템플릿</EmojiLabel>
                    </button>
                  </div>

                  {editorMessage && (
                    <div
                      style={{
                        marginTop: "0.5rem",
                        padding: "0.4rem 0.5rem",
                        fontSize: "0.85em",
                        borderRadius: "3px",
                        background: editorMessage.startsWith("✓") ? "rgba(78, 201, 176, 0.1)" : "rgba(244, 135, 113, 0.1)",
                        color: editorMessage.startsWith("✓") ? "var(--success, #4ec9b0)" : "var(--danger, #f48771)",
                      }}
                    >
                      {editorMessage}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* ─── 안전장치 (백업/복구) ──────────────────────── */}
          <section id="settings-sec-app-backup" className="settings-section" data-tab="data" style={{ order: 20 }}>
            <div className="eyebrow"><span className="eyebrow-emoji">🛡️ </span>안전장치</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">백업 / 복구</div>
                <div className="settings-row-desc">
                  패치·업데이트 전 백업해두면, 동작 불능 시 단일 클릭으로 복원할 수 있습니다.
                  바탕화면 <span className="mono">"K-Desktop-Agent 비상복구"</span> 바로가기는 앱이 안 뜰 때 비상용.
                </div>
              </div>

              {latestBackup ? (
                <div className="settings-meta mono" style={{ marginTop: 8 }}>
                  <div>마지막 백업: {formatBackupTime(latestBackup.timestamp)} ({latestBackup.label})</div>
                  <div>총 크기 : {formatBytes(latestBackup.total_size)} · 파일 {latestBackup.files.length}개</div>
                  {latestBackup.files.map((f) => (
                    <div key={f.name} style={{ opacity: f.missing ? 0.4 : 0.7, fontSize: "0.85em" }}>
                      · {f.name} {f.missing ? "(원본 없음)" : `${formatBytes(f.size)}`}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="settings-meta mono" style={{ marginTop: 8, opacity: 0.6 }}>
                  마지막 백업: 없음 — 아래 버튼으로 첫 백업을 만드세요
                </div>
              )}

              {backupError && (
                <div className="settings-meta mono" style={{ marginTop: 8, color: "var(--warn, #f59e0b)" }}>
                  <EmojiLabel>⚠️ {backupError}</EmojiLabel>
                </div>
              )}

              <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                <button
                  className="settings-btn"
                  onClick={handleBackupNow}
                  disabled={backupBusy !== "idle"}
                >
                  <EmojiLabel>{backupBusy === "backing-up" ? "💾 백업 중..." : "💾 지금 백업하기"}</EmojiLabel>
                </button>

                {!showRollbackConfirm ? (
                  <button
                    className="settings-btn settings-btn-danger"
                    onClick={() => setShowRollbackConfirm(true)}
                    disabled={!latestBackup || backupBusy !== "idle"}
                    title={!latestBackup ? "백업이 없으면 복구 불가" : "마지막 백업 시점으로 되돌립니다"}
                  >
                    <EmojiLabel>↩️ 이전 백업으로 복구</EmojiLabel>
                  </button>
                ) : (
                  <>
                    <span className="mono" style={{ alignSelf: "center", opacity: 0.8 }}>
                      정말 복구? 앱이 종료되고 자동 재기동됩니다 →
                    </span>
                    <button
                      className="settings-btn settings-btn-danger"
                      onClick={handleRollback}
                      disabled={backupBusy !== "idle"}
                    >
                      {backupBusy === "rolling-back" ? "복원 중..." : "✓ 확인 — 복구"}
                    </button>
                    <button
                      className="settings-btn"
                      onClick={() => setShowRollbackConfirm(false)}
                      disabled={backupBusy !== "idle"}
                    >
                      취소
                    </button>
                  </>
                )}
              </div>
            </div>
          </section>

          {/* v0.7.86 UI 8단계 — ③ 권한과 안전: 적용 순서 다이어그램 (안전 상태 요약 바로 아래) */}
          <section id="settings-sec-safety-order" className="settings-section" data-tab="safety" style={{ order: 5 }} data-testid="safety-order-section" data-o2-hidden={isO2 ? "true" : undefined}>
            <div className="eyebrow">적용 순서</div>
            <div className="settings-row settings-row-vertical">
              <div className="settings-row-info">
                <div className="settings-row-title">도구를 실행할 때 거치는 순서</div>
                <div className="settings-row-desc">위 단계에서 막히면 아래 단계까지 가지 않습니다.</div>
              </div>
              <ol className="safety-order" aria-label="안전 적용 순서">
                {[
                  ["기능별 허용 범위", "기능마다 허용 · 실행 전 묻기 · 차단"],
                  ["실행 확인", "'확인 없이 실행'이 켜져 있으면 묻지 않음"],
                  ["개별 도구 잠금", "잠근 도구는 항상 차단"],
                  ["SafeMode", "위험도에 따라 막거나 묻기 (스케줄로 자동 전환)"],
                  ["결과물 검수", "미리보기 전에 결과물 QA 검사"],
                ].map(([title, desc], i) => (
                  <li key={title} className="safety-order-step">
                    <span className="safety-order-num" aria-hidden="true">{i + 1}</span>
                    <span className="safety-order-text"><strong>{title}</strong><span>{desc}</span></span>
                  </li>
                ))}
              </ol>
            </div>
          </section>

          {/* v0.7.86 UI 8단계 — ⑦ 화면·비서: 대화 표시 (대화 폭 · 어시스턴트 표시 방식, O2 화면에 적용) */}
          <section id="settings-sec-chat-display" className="settings-section" data-tab="display" style={{ order: 30 }} data-testid="chat-display-section">
            <div className="eyebrow">대화 표시</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">대화 폭</div>
                <div className="settings-row-desc">메시지 열의 최대 폭입니다. O2 화면에 적용됩니다.</div>
              </div>
              <Segmented<ChatWidth>
                label="대화 폭"
                value={chatWidth}
                options={[
                  { value: "narrow", label: "좁게" },
                  { value: "normal", label: "보통" },
                  { value: "wide", label: "넓게" },
                ]}
                onChange={(v) => { setChatWidthState(v); setChatDisplay(CHAT_WIDTH_KEY, v); }}
              />
            </div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">답변 표시 방식</div>
                <div className="settings-row-desc">문서형(기본)은 답변을 배경 없이 본문처럼, 말풍선형은 답변을 카드에 담아 보여 줍니다.</div>
              </div>
              <Segmented<AssistantStyle>
                label="답변 표시 방식"
                value={assistantStyle}
                options={[
                  { value: "bubble", label: "말풍선형" },
                  { value: "document", label: "문서형" },
                ]}
                onChange={(v) => { setAssistantStyleState(v); setChatDisplay(ASSISTANT_STYLE_KEY, v); }}
              />
            </div>
          </section>

          {/* v0.7.86 UI 8단계 — ⑧ 데이터·백업: 대화 백업 (예전 사이드바 '백업·가져오기'와 같은 함수) */}
          <section id="settings-sec-conversation-backup" className="settings-section" data-tab="data" style={{ order: 30 }} data-testid="conversation-backup-section">
            <div className="eyebrow">대화 백업</div>
            <div className="settings-row">
              <div className="settings-row-info">
                <div className="settings-row-title">대화 내보내기 · 전체 백업 · 가져오기</div>
                <div className="settings-row-desc">대화를 JSON 파일로 저장하거나, 저장한 파일에서 다시 가져옵니다.</div>
              </div>
              <div className="settings-btn-group">
                <button type="button" className="settings-btn" disabled={!activeConversationId}
                  title={activeConversationId ? "지금 연 대화를 파일로 내보내기" : "내보낼 대화를 먼저 여세요"}
                  onClick={() => { void exportConversationToFile(activeConversationId); }}><EmojiLabel>📤 대화 내보내기</EmojiLabel></button>
                <button type="button" className="settings-btn" onClick={() => { void exportAllConversationsToFile(); }}><EmojiLabel>💾 전체 백업</EmojiLabel></button>
                <button type="button" className="settings-btn" onClick={() => { void importConversationsFromFile(onConversationsImported); }}><EmojiLabel>📥 가져오기</EmojiLabel></button>
              </div>
            </div>
          </section>

          <section id="settings-sec-about" className="settings-section" data-tab="general" style={{ order: 50 }}>
            <div className="eyebrow">정보</div>
            <div className="settings-meta mono">
              <div>K Desktop Agent v0.4.0</div>
              <div>Tauri + React + Node sidecar</div>
              <div>
                현재: {chatProvider === "claude" ? "Claude Code CLI (Max 구독)" : `${chatProvider} REST API`}
                {" · "}모델 <span className="mono">{chatModel}</span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
