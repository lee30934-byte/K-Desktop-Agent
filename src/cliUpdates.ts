import { useSyncExternalStore } from "react";
import type { CatalogProvider } from "./modelCatalog";

/** 하루 한 번 새 CLI 버전이 있는지만 확인한다. 설치는 K 가 버튼을 누를 때만 한다. */
export interface CliVersionCheck { current?: string; latest: string; checkedAt: number }
export type CliVersionChecks = Partial<Record<CatalogProvider, CliVersionCheck>>;
export interface CliUpdateResult { version: string; previousVersion?: string | null; updated: boolean }

const STORAGE_KEY = "kda_cli_version_check_v1";
const PROVIDERS = ["codex", "claude"] as const;
export const CLI_NAMES: Record<CatalogProvider, string> = { codex: "Codex", claude: "Claude Code" };
export const CLI_CHECK_INTERVAL_MS = 24 * 60 * 60_000;
/** 인터넷이 끊긴 경우 등 실패했을 때 다시 시도하는 간격. */
export const CLI_CHECK_RETRY_MS = 60 * 60_000;

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
function versionKey(version: string | null | undefined): number[] | undefined {
  const match = typeof version === "string" ? VERSION.exec(version) : null;
  return match ? match.slice(1).map(Number) : undefined;
}
export function isNewerVersion(candidate: string | null | undefined, current: string | null | undefined): boolean {
  const a = versionKey(candidate), b = versionKey(current);
  if (!a || !b) return false; // 모르는 버전은 새 버전이라고도 최신이라고도 하지 않는다.
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

function normalize(value: any): CliVersionCheck | undefined {
  if (!value || !versionKey(value.latest) || !Number.isFinite(value.checkedAt)) return undefined;
  return { latest: value.latest, checkedAt: value.checkedAt, current: versionKey(value.current) ? value.current : undefined };
}
function load(): CliVersionChecks {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    const out: CliVersionChecks = {};
    for (const provider of PROVIDERS) { const entry = normalize(stored?.[provider]); if (entry) out[provider] = entry; }
    return out;
  } catch { return {}; }
}

let checks = load();
const lastAttempt: Partial<Record<CatalogProvider, number>> = {};
const listeners = new Set<() => void>();
function store(provider: CatalogProvider, entry: CliVersionCheck): void {
  checks = { ...checks, [provider]: entry };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(checks)); } catch { /* 화면 표시는 유지 */ }
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function useCliVersionChecks(): CliVersionChecks { return useSyncExternalStore(subscribe, () => checks); }
export function cliVersionChecks(): CliVersionChecks { return checks; }

/** 표시할 새 버전. 없으면 undefined. */
export function availableCliUpdate(entry: CliVersionCheck | undefined): { from: string; to: string } | undefined {
  return entry?.current && isNewerVersion(entry.latest, entry.current) ? { from: entry.current, to: entry.latest } : undefined;
}

type Fetcher = (provider: CatalogProvider) => Promise<{ current?: string | null; latest: string }>;
/** 때가 된 CLI 만 확인한다. 실패하면 이전 결과를 그대로 두고 "최신"이라고 바꾸지 않는다. */
export async function checkCliUpdatesIfDue(fetcher: Fetcher, now = Date.now()): Promise<void> {
  await Promise.all(PROVIDERS.map(async (provider) => {
    const last = checks[provider]?.checkedAt ?? 0;
    // 시계가 뒤로 바뀌어 기록이 미래가 되면 다시 확인한다.
    if (last <= now && now - last < CLI_CHECK_INTERVAL_MS) return;
    const attempted = lastAttempt[provider];
    if (attempted !== undefined && attempted <= now && now - attempted < CLI_CHECK_RETRY_MS) return;
    lastAttempt[provider] = now;
    const before = checks[provider];
    try {
      const entry = normalize({ ...await fetcher(provider), checkedAt: now });
      // 확인하는 사이 버튼으로 업데이트했다면 그 결과를 옛 정보로 덮지 않는다.
      if (entry && checks[provider] === before) store(provider, entry);
    } catch { /* 다음 확인 때 다시 시도 */ }
  }));
}

/** 버튼으로 업데이트한 직후: 그때 npm 최신 버전도 함께 확인한 것이다. */
export function recordCliUpdate(provider: CatalogProvider, version: string, now = Date.now()): void {
  if (versionKey(version)) store(provider, { current: version, latest: version, checkedAt: now });
}

export function cliUpdateMessage(provider: CatalogProvider, result: CliUpdateResult): string {
  const name = CLI_NAMES[provider];
  if (!result.updated) return `${name} ${result.version} · 이미 최신입니다`;
  return result.previousVersion
    ? `${name} ${result.previousVersion} → ${result.version} 업데이트했습니다`
    : `${name} ${result.version} 설치했습니다`;
}
