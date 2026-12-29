import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const saved = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); } };
const { availableCliUpdate, checkCliUpdatesIfDue, cliUpdateMessage, cliVersionChecks, isNewerVersion, recordCliUpdate, CLI_CHECK_INTERVAL_MS, CLI_CHECK_RETRY_MS } = await import("../src/cliUpdates.ts");
const DAY = CLI_CHECK_INTERVAL_MS, T = 1_800_000_000_000;

test("버전은 숫자로 비교하고, 모르는 버전은 새 버전이라고 하지 않음", () => {
  assert.equal(isNewerVersion("0.180.0", "0.179.9"), true);
  assert.equal(isNewerVersion("0.100.0", "0.99.0"), true);
  assert.equal(isNewerVersion("2.1.9", "2.1.10"), false);
  assert.equal(isNewerVersion("0.180.0", "0.180.0"), false);
  for (const bad of [undefined, null, "", "latest", "1.2"]) assert.equal(isNewerVersion("9.9.9", bad), false);
});
test("하루 한 번만 확인, 새 버전 표시, 실패하면 이전 결과 유지, 버튼 결과가 우선", async () => {
  const calls: string[] = [];
  let fail = false;
  const latest: Record<string, string> = { codex: "0.180.0", claude: "2.1.358" };
  const fetcher = async (p: string) => { calls.push(p); if (fail) throw new Error("offline"); return { current: p === "codex" ? "0.179.0" : "2.1.358", latest: latest[p] }; };
  await checkCliUpdatesIfDue(fetcher, T);
  assert.deepEqual(calls.sort(), ["claude", "codex"]);
  assert.deepEqual(availableCliUpdate(cliVersionChecks().codex), { from: "0.179.0", to: "0.180.0" });
  assert.equal(availableCliUpdate(cliVersionChecks().claude), undefined);
  await checkCliUpdatesIfDue(fetcher, T + DAY - 1); assert.equal(calls.length, 2, "하루 안에는 다시 조회하지 않음");

  fail = true; const before = cliVersionChecks();
  await checkCliUpdatesIfDue(fetcher, T + DAY); assert.equal(calls.length, 4);
  assert.deepEqual(cliVersionChecks(), before, "실패가 '최신'으로 바뀌지 않음");
  await checkCliUpdatesIfDue(fetcher, T + DAY + 1000); assert.equal(calls.length, 4, "실패 직후 반복 조회하지 않음");
  fail = false; await checkCliUpdatesIfDue(fetcher, T + DAY + CLI_CHECK_RETRY_MS); assert.equal(calls.length, 6);

  recordCliUpdate("codex", "0.180.0", T + DAY * 2);
  assert.equal(availableCliUpdate(cliVersionChecks().codex), undefined);
  // 확인이 도는 사이 버튼으로 업데이트가 끝난 경우
  await checkCliUpdatesIfDue(async (p) => { if (p === "codex") recordCliUpdate("codex", "0.181.0", T + DAY * 4); return { current: "0.180.0", latest: "0.181.0" }; }, T + DAY * 4);
  assert.equal(cliVersionChecks().codex?.current, "0.181.0");
  assert.equal(JSON.parse(saved.get("kda_cli_version_check_v1")!).codex.current, "0.181.0", "재시작 뒤에도 유지");
});
test("누른 결과를 분명히 알림", () => {
  assert.equal(cliUpdateMessage("codex", { version: "0.180.0", previousVersion: "0.180.0", updated: false }), "Codex 0.180.0 · 이미 최신입니다");
  assert.equal(cliUpdateMessage("claude", { version: "2.1.358", previousVersion: "2.1.356", updated: true }), "Claude Code 2.1.356 → 2.1.358 업데이트했습니다");
  assert.equal(cliUpdateMessage("codex", { version: "0.180.0", previousVersion: null, updated: true }), "Codex 0.180.0 설치했습니다");
});
test("설치 명령은 버튼에서만, 자동 확인은 조회 명령만 사용", () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  const app = read("../src/App.tsx"), settings = read("../src/components/Settings.tsx"), card = read("../src/components/CliUpdateCard.tsx");
  assert.match(app, /"check_cli_update"/); assert.doesNotMatch(app, /update_cli_and_models/);
  assert.equal(settings.split("updateEnginesAndModels()").length - 1, 2, "정의 1 + 버튼 1");
  assert.match(settings, /onUpdate=\{\(\) => void updateEnginesAndModels\(\)\}/);
  assert.match(card, /className="settings-btn settings-btn-primary cli-update__btn"/);
  assert.doesNotMatch(settings + card, /btn-sm/);
  for (const c of ["settings-btn", "settings-btn-primary", "cli-update__btn"]) assert.ok(read("../src/App.css").includes("." + c + " {"), c + " 스타일이 실제로 있음");
});
