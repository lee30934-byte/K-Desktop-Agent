#!/usr/bin/env node
// Phase 139 (v0.7.10) — #8 릴리스 전 자동 게이트.
//
// 동기 (왜 만들었나): v0.7.7~0.7.9 세 번 연속 릴리스가 모두 "사람이 체크리스트를
// 까먹어서" 버그를 동봉했다 — package-lock 버전 불일치, secret BOM 주입,
// webview2 캐시 stale, OAuth 상수 push 차단, 삭제했던 PDF 기능 재유입. 이걸
// 사람 기억이 아니라 스크립트가 강제하도록 단일 게이트로 묶는다.
//
// 이 게이트는 기존 인프라를 "중복 없이" 감싼다:
//   - 버전 동기화      → release-version-guard.mjs `check` 를 spawn (재사용)
//   - 회귀테스트 일괄  → sidecar/test-*.mjs 전부 실행 + 집계 (기존엔 러너 없었음)
//   - 금지 의존성/기능 → package.json deps + 삭제된 소스 파일 재유입 차단
//   - webview 캐시 메타 → index.html 의 no-cache 메타 3종 검증
//   - 빌드 / cargo     → npm run build, sidecar tsc, cargo check (--fast 면 생략)
//   - changelog        → 현재 버전 엔트리 존재 확인 + (--changelog-draft 면 초안 생성)
//
// 사용:
//   node scripts/release-gate.mjs              # 전체 게이트 (빌드 포함, 느림)
//   node scripts/release-gate.mjs --fast       # 정적 검사 + 회귀테스트만 (빌드/cargo 생략)
//   node scripts/release-gate.mjs --changelog-draft   # 마지막 tag 이후 커밋으로 초안 출력
//
// 종료 코드: 0 = 전부 통과, 1 = 하나라도 FAIL. WARN 은 통과로 친다(릴리스 차단 안 함).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

const rootPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const FAST = args.has("--fast");
const WANT_DRAFT = args.has("--changelog-draft");

// ─── 금지 목록 (삭제했던 기능이 다시 기어들어오는 것 차단) ────────────────────
// K 가 새 금지 항목을 추가하려면 여기에만 적으면 된다.
const FORBIDDEN_DEPS = ["pdf2json"]; // v0.7.8 에서 떼어낸 PDF 추출 의존성
const FORBIDDEN_FILES = [
  "sidecar/src/pdfText.ts",
  "sidecar/src/pdf-extract-cli.ts",
  "scripts/extract-pdf-text.ps1",
  "scripts/smoke-pdf-extraction.ps1",
];

// 환경 의존 회귀테스트: 순수 소스 정적 검사가 아니라 런타임 자원이 필요한 테스트.
// 예) test-headless-mcp.mjs 는 Python 을 spawn 하고 K-Personal-MCP server.py +
// 빌드된 sidecar/dist/index.js 를 읽는다. 이것들은 CI 의 fast 게이트 단계(빌드·MCP
// fetch 이전)나 깨끗한 체크아웃엔 없으므로 --fast 에선 건너뛴다(로컬 전체 게이트는 실행).
// 근본 원인: 모든 test-*.mjs 가 정적 검사라는 가정이 틀렸음 → 환경 의존분을 명시 분리.
const ENV_DEPENDENT_TESTS = new Set(["test-headless-mcp.mjs", "test-codex-elicitation-turn.mjs"]);

// ─── 결과 수집 ────────────────────────────────────────────────────────────
const results = [];
function record(name, status, detail) {
  results.push({ name, status, detail: detail || "" });
  const icon = status === "PASS" ? "✅" : status === "WARN" ? "⚠️ " : status === "SKIP" ? "⏭️ " : "❌";
  console.log(`  ${icon} [${status}] ${name}${detail ? " — " + detail : ""}`);
}

function readText(rel) {
  return fs.readFileSync(path.join(rootPath, rel), "utf8");
}
function exists(rel) {
  return fs.existsSync(path.join(rootPath, rel));
}
function readJson(rel) {
  return JSON.parse(readText(rel));
}

// ─── 1. 버전 동기화 (guard 재사용) ────────────────────────────────────────
function checkVersionSync() {
  console.log("\n[1] 버전 파일 동기화 (release-version-guard check 재사용)");
  const r = spawnSync(process.execPath, [path.join(rootPath, "scripts", "release-version-guard.mjs"), "check"], {
    cwd: rootPath,
    encoding: "utf8",
  });
  const out = (r.stdout || "").trim();
  const err = (r.stderr || "").trim();
  if (r.status === 0) {
    record("version-sync", "PASS", out.replace(/^OK\s*/, ""));
  } else {
    record("version-sync", "FAIL", err || out || "guard check 실패");
  }
}

// ─── 2. webview2 캐시 stale 방지 메타 ─────────────────────────────────────
function checkWebviewCacheMeta() {
  console.log("\n[2] webview2 캐시 stale 방지 메타 (index.html)");
  let html;
  try {
    html = readText("index.html");
  } catch {
    record("webview-cache-meta", "FAIL", "index.html 을 읽을 수 없음");
    return;
  }
  const needles = [
    { re: /http-equiv=["']Cache-Control["'][^>]*no-cache/i, label: "Cache-Control no-cache" },
    { re: /http-equiv=["']Pragma["'][^>]*no-cache/i, label: "Pragma no-cache" },
    { re: /http-equiv=["']Expires["'][^>]*content=["']0["']/i, label: "Expires 0" },
  ];
  const missing = needles.filter((n) => !n.re.test(html)).map((n) => n.label);
  if (missing.length === 0) {
    record("webview-cache-meta", "PASS", "no-cache 메타 3종 존재");
  } else {
    record("webview-cache-meta", "FAIL", `누락: ${missing.join(", ")} — in-app 업데이트 후 옛 번들 캐시 위험`);
  }
}

// ─── 3. 금지 의존성 / 삭제 기능 재유입 ────────────────────────────────────
function checkForbidden() {
  console.log("\n[3] 금지 의존성 / 삭제 기능 재유입 차단");
  const depSources = ["package.json", "sidecar/package.json"];
  const foundDeps = [];
  for (const src of depSources) {
    if (!exists(src)) continue;
    let pkg;
    try {
      pkg = readJson(src);
    } catch {
      continue;
    }
    const all = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    for (const dep of FORBIDDEN_DEPS) {
      if (all[dep]) foundDeps.push(`${dep} (${src})`);
    }
  }
  if (foundDeps.length === 0) {
    record("forbidden-deps", "PASS", `금지 의존성 없음 (${FORBIDDEN_DEPS.join(", ")})`);
  } else {
    record("forbidden-deps", "FAIL", `재유입: ${foundDeps.join(", ")}`);
  }

  const foundFiles = FORBIDDEN_FILES.filter((f) => exists(f));
  if (foundFiles.length === 0) {
    record("forbidden-files", "PASS", `삭제된 소스 파일 없음 (${FORBIDDEN_FILES.length}개 감시)`);
  } else {
    record("forbidden-files", "FAIL", `부활: ${foundFiles.join(", ")}`);
  }
}

// ─── 3b. Tauri npm ↔ Rust 크레이트 버전 정합성 ────────────────────────────
//
// 왜 필요한가 (2026-09-16 실측): Rust 쪽 tauri 를 `=2.11.5` 로 핀했는데 npm 의
// `@tauri-apps/api` 는 ^2.1.1 → 2.10.1 로 남아 있었다. 그 상태로
//   cargo check ✅ / cargo test ✅ / vite build ✅ / 이 게이트 10 PASS ✅
// 가 전부 통과했는데도 `tauri build` 는 시작 5초 만에 거부했다:
//   "Found version mismatched Tauri packages. tauri (v2.11.5) : @tauri-apps/api (v2.10.1)"
// 즉 게이트 통과가 "빌드 가능"을 보장하지 못했다. CLI 가 major.minor 일치를
// 요구하므로, 릴리스 CI 의 실제 빌드 단계에서 터졌을 결함이다. 여기서 먼저 막는다.
//
// 비교 대상은 **실제로 해석된 버전**이다. package.json 의 range(^2.11.1)만 보면
// 설치된 것이 2.10.x 여도 통과해버린다(공허한 검사). node_modules 의 설치본을 읽고,
// 없으면 통과시키지 않고 WARN 으로 남겨 "검사하지 못했음"을 드러낸다.
function checkTauriVersionParity() {
  console.log("\n[3b] Tauri npm ↔ Rust 크레이트 버전 정합성");
  const cargoToml = exists("src-tauri/Cargo.toml") ? readText("src-tauri/Cargo.toml") : "";
  // `tauri = { version = "=2.11.5", ... }` 또는 `tauri = "2.11.5"` 둘 다 받는다.
  const crateLine = /^\s*tauri\s*=\s*(?:\{[^}]*?version\s*=\s*"([^"]+)"|"([^"]+)")/m.exec(cargoToml);
  const crateRaw = crateLine ? (crateLine[1] ?? crateLine[2]) : null;
  if (!crateRaw) {
    record("tauri-version-parity", "WARN", "Cargo.toml 에서 tauri 크레이트 버전을 읽지 못함");
    return;
  }
  const minorOf = (v) => {
    const m = /(\d+)\.(\d+)\./.exec(String(v).replace(/^[=^~><\s]+/, ""));
    return m ? `${m[1]}.${m[2]}` : null;
  };
  const crateMinor = minorOf(crateRaw);

  const npmPkgs = ["@tauri-apps/api", "@tauri-apps/cli"];
  const mismatched = [];
  const unresolved = [];
  const seen = [];
  for (const name of npmPkgs) {
    const rel = `node_modules/${name}/package.json`;
    if (!exists(rel)) {
      unresolved.push(name);
      continue;
    }
    let installed;
    try {
      installed = readJson(rel).version;
    } catch {
      unresolved.push(name);
      continue;
    }
    seen.push(`${name}@${installed}`);
    if (minorOf(installed) !== crateMinor) {
      mismatched.push(`${name} ${installed} ≠ crate ${crateRaw}`);
    }
  }

  if (mismatched.length > 0) {
    record("tauri-version-parity", "FAIL",
      `major.minor 불일치 — ${mismatched.join(" / ")} · tauri build 가 거부한다`);
    return;
  }
  if (unresolved.length > 0) {
    // 설치본을 못 읽었으면 "통과"라고 말하지 않는다 — 검사하지 못한 것이다.
    record("tauri-version-parity", "WARN",
      `설치본 미확인(${unresolved.join(", ")}) — npm install 후 재실행해야 실제 검증됨`);
    return;
  }
  record("tauri-version-parity", "PASS", `crate ${crateRaw} ↔ ${seen.join(", ")}`);
}

// ─── 4. 회귀테스트 일괄 실행 + 집계 ───────────────────────────────────────
function runRegressionTests() {
  console.log("\n[4] 회귀테스트 (sidecar/test-*.mjs 전부)");
  const sidecarDir = path.join(rootPath, "sidecar");
  let files;
  try {
    files = fs.readdirSync(sidecarDir).filter((f) => /^test-.*\.mjs$/.test(f)).sort();
  } catch {
    record("regression", "FAIL", "sidecar 디렉터리를 읽을 수 없음");
    return;
  }
  if (files.length === 0) {
    record("regression", "WARN", "회귀테스트 파일이 없음");
    return;
  }
  let failed = 0;
  let totalPass = 0;
  let totalAll = 0;
  let skipped = 0;
  for (const f of files) {
    if (FAST && ENV_DEPENDENT_TESTS.has(f)) {
      skipped++;
      console.log(`     · ${f}: ⏭️  SKIP (환경 의존 — Python/MCP/dist 필요, --fast 제외)`);
      continue;
    }
    const r = spawnSync(process.execPath, [f], { cwd: sidecarDir, encoding: "utf8" });
    const out = (r.stdout || "") + (r.stderr || "");
    const m = /결과:\s*(\d+)\/(\d+)\s*통과/.exec(out);
    if (m) {
      totalPass += Number(m[1]);
      totalAll += Number(m[2]);
    }
    if (r.status === 0) {
      console.log(`     · ${f}: ${m ? m[1] + "/" + m[2] : "통과"}`);
    } else {
      failed++;
      console.log(`     · ${f}: ❌ exit ${r.status} ${m ? "(" + m[1] + "/" + m[2] + ")" : ""}`);
      console.log(out.split(/\r?\n/).filter((line) => /❌|AssertionError|Error:/.test(line)).slice(0, 8).join("\n"));
    }
  }
  const ran = files.length - skipped;
  const skipNote = skipped > 0 ? `, ${skipped}개 환경의존 SKIP` : "";
  if (failed === 0) {
    record("regression", "PASS", `${ran}개 파일, ${totalPass}/${totalAll} assertion 통과${skipNote}`);
  } else {
    record("regression", "FAIL", `${failed}/${ran}개 파일 실패${skipNote}`);
  }
}

// ─── 4b. node:test 스위트 (scripts/*.test.ts, *.test.cjs) ─────────────────
//
// 왜 별도인가: [4] 는 `sidecar/test-*.mjs` 만 수집한다. BrowserHost / chatgpt-web provider 테스트는
// node:test 형식이라 그 glob 에 안 잡혀, 게이트는 통과인데 **실행 자체가 안 되는** 구멍이 있었다
// (2026-09-15 발견 — 게이트 목록에 없는 검사는 존재하지 않는 검사다).
// 파일이 있는데 못 돌리면 SKIP 이 아니라 **FAIL** 로 막는다. 조용한 누락이 제일 위험하다.
const NODE_TEST_SUITES = [
  { file: "scripts/voice-effects.test.ts", runner: "tsx" }, // bounded DSP, pitch and safe preference migration
  { file: "scripts/dot-bridge.test.ts", runner: "tsx" },
  { file: "scripts/steer-stop.test.ts", runner: "tsx" }, // v0.7.100 stop always unlocks after the engine ended, steering is never dropped
  { file: "scripts/tool-progress.test.ts", runner: "tsx" }, // v0.7.100 natural progress wording, no raw English tool names
  { file: "scripts/cli-updates.test.ts", runner: "tsx" }, // v0.7.100 daily version notice, install only on click
  { file: "scripts/control-tool-results.test.ts", runner: "tsx" }, // actual control failures, screenshot payloads and App persistence
  { file: "scripts/desktop-stall.test.ts", runner: "tsx" },
  { file: "scripts/cc-mouse-drag-registration.test.ts", runner: "tsx" }, // v0.7.88 cc_mouse_drag gated like other input tools // screen-task stall states, both engine paths, bridge timeouts
  { file: "scripts/browser-host.test.ts", runner: "tsx" },
  { file: "scripts/browser-provider.test.ts", runner: "tsx" },
  { file: "scripts/telegram-bridge.test.ts", runner: "tsx" }, // v0.7.53
  { file: "scripts/telegram-router.test.ts", runner: "tsx" }, // v0.7.54
  { file: "scripts/telegram-digest.test.ts", runner: "tsx" }, // v0.7.54
  { file: "scripts/telegram-hub.test.ts", runner: "tsx" }, // v0.7.54
  { file: "scripts/phone-link.test.ts", runner: "tsx" }, // v0.7.92
  { file: "scripts/telegram-ledger.test.ts", runner: "tsx" }, // v0.7.69 명령 장부 · /현황
  { file: "scripts/telegram-absence.test.ts", runner: "tsx" }, // bounded absence and safe request lifecycle
  { file: "scripts/telegram-update-ledger.test.ts", runner: "tsx" }, // at-most-once update dispatch and crash uncertainty guard
  { file: "scripts/absence-continuation.test.ts", runner: "tsx" }, // production App continuation, stop and decision delivery
  { file: "scripts/telegram-app.test.ts", runner: "tsx" }, // actual App handler with isolated transports
  { file: "scripts/auto-continue.test.ts", runner: "tsx" }, // v0.7.57
  { file: "scripts/auto-update.test.ts", runner: "tsx" }, // v0.7.57
  { file: "scripts/install-integrity.test.ts", runner: "tsx" },
  { file: "scripts/codex-computer-use.test.ts", runner: "tsx" },
  { file: "scripts/codex-approval-notice.test.ts", runner: "tsx" },
  { file: "scripts/ui-naming.test.ts", runner: "tsx" },
  { file: "scripts/ui-layout-switch.test.ts", runner: "tsx" }, // v0.7.86 UI 3b 화면 스타일 O2/클래식 전환, classic 은 이전 헤더
  { file: "scripts/ui-slideover.test.ts", runner: "tsx" }, // v0.7.86 UI 4단계 우측 슬라이드오버 탭 구조
  { file: "scripts/ui-metrics-split.test.ts", runner: "tsx" }, // v0.7.86 UI 5단계 MetricsPanel 해체 (o2 링·세션 탭 / classic footer)
  { file: "scripts/ui-sidebar.test.ts", runner: "tsx" }, // v0.7.86 UI 6단계 사이드바 단순화 (o2 내비·하단 행·레일 / classic 예전 구조)
  { file: "scripts/ui-composer.test.ts", runner: "tsx" }, // v0.7.86 UI 7단계 메시지 열·입력창 카드·제안 카드 (o2) / classic 예전 입력창
  { file: "scripts/ui-settings.test.ts", runner: "tsx" }, // v0.7.86 UI 8단계 설정 9그룹·검색·대화 백업 (o2 전체 페이지 / classic 모달)
  { file: "scripts/ui-palette.test.ts", runner: "tsx" }, // v0.7.86 UI 9단계 명령 팔레트 (Ctrl+K · 4그룹 · 옛 이름 키워드 · 설정 앵커, 두 배치)
  { file: "scripts/ui-visual-finish.test.ts", runner: "tsx" }, // v0.7.86 UI 10단계 비주얼 마감 (라인 아이콘 · 무채색 토큰 · 글로우/L자 제거 · 대비 · 960x640, classic 유지)
  { file: "scripts/ui-final-review.test.ts", runner: "tsx" }, // v0.7.86 UI 최종 점검 (o2 ⋯ 확인 없이 실행·이 대화의 엔진·폴더 지침, 엔진 칩 고정 반영, 폴더 지침 이름, Ctrl+,, classic 헤더 유지)
  { file: "scripts/ui-fidelity-main.test.ts", runner: "tsx" }, // v0.7.86 UI 목업 충실도 fidA 메인 화면 (맞붙은 셸·사이드바·헤더·알림 띠·메시지·입력창, 개발용 픽스처는 배포 빌드에서 꺼짐, classic 유지)
  { file: "scripts/ui-fidelity-panel.test.ts", runner: "tsx" }, // v0.7.86 UI 목업 충실도 fidB 우측 슬라이드오버 (밑줄 탭·세션 카드·5칸·한도·작업 카드·아래 줄, ?panel= 은 배포 빌드에서 꺼짐, classic 유지)
  { file: "scripts/ui-fidelity-settings.test.ts", runner: "tsx" }, // v0.7.86 UI 목업 충실도 fidC 설정 전체 페이지 (왼쪽 열·그룹 머리·권한과 안전 요약/번호 섹션·공통 행, ?settings= 는 배포 빌드에서 꺼짐, classic 모달 유지)
  { file: "scripts/ui-fidelity-review.test.ts", runner: "tsx" }, // v0.7.86 UI 목업 충실도 fidR 최종 점검 (슬라이드오버 열림 시 o2 아바타 숨김·닫으면 복귀, classic 유지, 개발용 픽스처 배포 빌드에서 꺼짐)
  { file: "scripts/ui-spacing-main.test.ts", runner: "tsx" }, // spA 여백·글자 다듬기 (Pretendard 로컬 번들 · o2 글자/높이/폭 토큰 · 대화 열 74% · 알림 띠/입력창 같은 폭 · 사이드바 280/패널 420, classic 유지)
  { file: "scripts/ui-spacing-settings.test.ts", runner: "tsx" }, // spB 여백·글자 다듬기 (설정 페이지 넓은 열·행 56·줄 40 · 팔레트 640 · ⋯ 메뉴 248, classic 유지)
  { file: "scripts/ui-design-shell.test.ts", runner: "tsx" }, // dzA 디자인 고도화 (목업 v2.1 토큰 · 상태 5단계 · 포커스 링 · 사이드바 고정됨/폴더/최근 · 헤더 중복 정리 · 컨텍스트 80/90 · 무채색 알림 띠, classic 유지)
  { file: "scripts/ui-design-content.test.ts", runner: "tsx" }, // dzB 메시지 콘텐츠 (말풍선 · 표 · 코드 블록 · 파일 칩 · 도구 카드 · 시스템 카드 · 작성 중 · 빈 화면, DEV 픽스처 ?content=rich|empty, classic 유지)
  { file: "scripts/ui-design-polish.test.ts", runner: "tsx" }, // dzC 설정 전체 페이지·명령 팔레트·⋯ 메뉴·대화상자 (세그먼트 무채색+점 · 4단계 무채색 · 잠긴 도구 칩 · 이모지→라인 아이콘 · 범위 칩·키캡 · 대비, classic 유지)
  { file: "scripts/reasoning-effort.test.ts", runner: "tsx" }, // 2026-11-19 모델별 추론 강도 (xhigh/max/ultra, minimal→low, 모델 지원 단계로 보정, 앱·Rust·사이드카 동일)
  { file: "scripts/companion-antenna.test.ts", runner: "tsx" }, // v0.7.84 antenna ball not cut flat on any pose/tone/tier // v0.7.84 Codex built-in computer_use disabled on every app-server spawn // v0.7.84 incomplete install detection, signed repair, updater fallback
  { file: "scripts/browser-host-adapter.test.cjs", runner: "node" },
];

function runNodeTestSuites() {
  console.log("\n[4b] node:test 스위트 (BrowserHost / chatgpt-web provider)");
  const present = NODE_TEST_SUITES.filter((s) => fs.existsSync(path.join(rootPath, s.file)));
  if (present.length === 0) {
    record("browser-host-tests", "WARN", "대상 테스트 파일 없음 (기능 미도입 상태)");
    return;
  }
  const tsxCli = path.join(rootPath, "sidecar/node_modules/tsx/dist/cli.mjs");
  if (present.some((s) => s.runner === "tsx") && !fs.existsSync(tsxCli)) {
    record("browser-host-tests", "FAIL", "tsx 없음 — sidecar 의존성 설치 후 재실행 (테스트를 건너뛰지 않는다)");
    return;
  }
  let failed = 0;
  let pass = 0;
  let total = 0;
  for (const suite of present) {
    const args = suite.runner === "tsx" ? [tsxCli, "--test", suite.file] : ["--test", suite.file];
    const r = spawnSync(process.execPath, args, { cwd: rootPath, encoding: "utf8" });
    const out = (r.stdout || "") + (r.stderr || "");
    // node:test 요약은 리포터에 따라 `# pass N`(tap) 또는 `ℹ pass N`(spec) 로 나온다. 둘 다 받는다.
    // 숫자를 못 읽으면 0 → 아래 `okCount > 0` 조건에서 FAIL 로 잡힌다(형식 변동을 조용히 통과시키지 않음).
    const okCount = Number(/^[#ℹ]\s*pass\s+(\d+)/m.exec(out)?.[1] ?? 0);
    const failCount = Number(/^[#ℹ]\s*fail\s+(\d+)/m.exec(out)?.[1] ?? 0);
    pass += okCount;
    total += okCount + failCount;
    if (r.status === 0 && failCount === 0 && okCount > 0) {
      console.log(`     · ${suite.file}: ${okCount} 통과`);
    } else {
      failed++;
      console.log(`     · ${suite.file}: ❌ exit ${r.status} (pass ${okCount} / fail ${failCount})`);
      console.log(out.split(/\r?\n/).filter((line) => /not ok|AssertionError|Error:/.test(line)).slice(0, 8).join("\n"));
    }
  }
  if (failed === 0) {
    record("browser-host-tests", "PASS", `${present.length}개 파일, ${pass}/${total} 테스트 통과`);
  } else {
    record("browser-host-tests", "FAIL", `${failed}/${present.length}개 파일 실패`);
  }
}

// ─── 5. changelog 엔트리 / 초안 ───────────────────────────────────────────
function checkChangelog() {
  console.log("\n[5] CHANGELOG 현재 버전 엔트리");
  let version;
  try {
    version = readJson("package.json").version;
  } catch {
    record("changelog", "FAIL", "package.json version 읽기 실패");
    return;
  }
  let changelog = "";
  try {
    changelog = readText("CHANGELOG.md");
  } catch {
    record("changelog", "FAIL", "CHANGELOG.md 없음");
    return;
  }
  const pattern = new RegExp(`^## \\[${version.replaceAll(".", "\\.")}\\] - \\d{4}-\\d{2}-\\d{2}`, "m");
  if (pattern.test(changelog)) {
    record("changelog", "PASS", `## [${version}] 엔트리 존재`);
  } else {
    // 릴리스 직전엔 FAIL 이어야 하나, 개발 중엔 아직 미작성이 정상 → WARN.
    record("changelog", "WARN", `## [${version}] 엔트리 아직 없음 — 릴리스 전 작성 필요 (--changelog-draft 로 초안 생성)`);
  }
}

function generateChangelogDraft() {
  console.log("\n[초안] 마지막 tag 이후 커밋 → CHANGELOG 초안");
  let lastTag = "";
  try {
    lastTag = execFileSync("git", ["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*"], {
      cwd: rootPath,
      encoding: "utf8",
    }).trim();
  } catch {
    lastTag = "";
  }
  const range = lastTag ? `${lastTag}..HEAD` : "HEAD";
  let log = "";
  try {
    log = execFileSync("git", ["log", range, "--no-merges", "--pretty=format:%s"], {
      cwd: rootPath,
      encoding: "utf8",
    }).trim();
  } catch {
    console.log("  (git log 실패 — git 저장소가 아닐 수 있음)");
    return;
  }
  const version = readJson("package.json").version;
  const date = new Date().toISOString().slice(0, 10);
  const lines = log ? log.split(/\r?\n/).filter(Boolean) : [];
  console.log("");
  console.log(`## [${version}] - ${date}`);
  console.log("");
  console.log("### Changed");
  if (lines.length === 0) {
    console.log(`- (${lastTag || "초기"} 이후 커밋 없음)`);
  } else {
    for (const l of lines) console.log(`- ${l}`);
  }
  console.log("");
  console.log(`  (위 초안을 검토·분류해 CHANGELOG.md 의 [Unreleased] 아래에 붙여넣으세요. ${lines.length}개 커밋, range=${range})`);
}

// ─── 6. 빌드 / cargo (heavy, --fast 면 생략) ──────────────────────────────
function runHeavyBuilds() {
  if (FAST) {
    console.log("\n[6] 빌드 검증 [SKIP --fast]");
    record("sidecar-build", "SKIP", "--fast");
    record("frontend-build", "SKIP", "--fast");
    record("cargo-check", "SKIP", "--fast");
    return;
  }
  console.log("\n[6] 빌드 검증 (sidecar tsc / frontend build / cargo check)");

  // 6a. sidecar tsc
  const sc = spawnSync(npmCmd(), ["run", "build"], {
    cwd: path.join(rootPath, "sidecar"),
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  record("sidecar-build", sc.status === 0 ? "PASS" : "FAIL", sc.status === 0 ? "tsc 통과" : tail(sc.stderr || sc.stdout));

  // 6b. frontend build (tsc && vite build)
  const fe = spawnSync(npmCmd(), ["run", "build"], {
    cwd: rootPath,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  record("frontend-build", fe.status === 0 ? "PASS" : "FAIL", fe.status === 0 ? "tsc && vite build 통과" : tail(fe.stderr || fe.stdout));

  // 6c. cargo check
  const cc = spawnSync("cargo", ["check", "--quiet"], {
    cwd: path.join(rootPath, "src-tauri"),
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (cc.error) {
    record("cargo-check", "WARN", "cargo 미설치 — Rust 검증 생략");
  } else {
    record("cargo-check", cc.status === 0 ? "PASS" : "FAIL", cc.status === 0 ? "cargo check 통과" : tail(cc.stderr || cc.stdout));
  }
}

function npmCmd() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}
function tail(s) {
  if (!s) return "(no output)";
  const lines = s.trim().split(/\r?\n/);
  return lines.slice(-3).join(" | ");
}

// ─── 메인 ─────────────────────────────────────────────────────────────────
console.log(`릴리스 전 자동 게이트 (#8)${FAST ? " [--fast]" : ""}\n`);

checkVersionSync();
checkWebviewCacheMeta();
checkForbidden();
checkTauriVersionParity();
checkChangelog();
runHeavyBuilds();
// 전체 게이트는 이번 소스로 생성한 dist를 검사한다. 빌드 전 SKIP을 성공으로 오인하지 않는다.
runRegressionTests();
runNodeTestSuites();
if (WANT_DRAFT) generateChangelogDraft();

// ─── 요약 ─────────────────────────────────────────────────────────────────
const fails = results.filter((r) => r.status === "FAIL");
const warns = results.filter((r) => r.status === "WARN");
console.log("\n────────────────────────────────────────");
console.log(
  `요약: ${results.filter((r) => r.status === "PASS").length} PASS, ${warns.length} WARN, ${fails.length} FAIL, ${results.filter((r) => r.status === "SKIP").length} SKIP`,
);
if (fails.length > 0) {
  console.log(`\n❌ 릴리스 차단 — 다음 게이트 실패:`);
  for (const f of fails) console.log(`   - ${f.name}: ${f.detail}`);
  process.exit(1);
}
if (warns.length > 0) {
  console.log(`\n⚠️  통과(릴리스 가능)하나 확인 필요:`);
  for (const w of warns) console.log(`   - ${w.name}: ${w.detail}`);
}
console.log("\n✅ 릴리스 게이트 통과");
process.exit(0);
