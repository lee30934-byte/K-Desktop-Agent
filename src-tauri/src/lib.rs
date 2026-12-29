mod dot_bridge;
mod task_watch_recovery;
mod browser_host;
mod browser_host_bridge;
mod media_preview;
mod execution_recovery;
mod kpersonal_upgrade;
mod install_integrity;
mod model_catalog;
use model_catalog::{check_cli_update, managed_executable, update_cli_and_models};
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use notify::RecursiveMode;
use notify_debouncer_mini::{new_debouncer, DebouncedEventKind};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, Mutex, RwLock};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent,
};

/// Node sidecar stdin writer 채널. 싱글톤.
static SIDECAR_TX: OnceLock<Arc<Mutex<Option<mpsc::Sender<String>>>>> = OnceLock::new();
/// Sidecar 자식 프로세스 핸들. 리로드 시 kill 하기 위해 보관.
static SIDECAR_CHILD: OnceLock<Arc<Mutex<Option<Child>>>> = OnceLock::new();
/// 파일 감시 대상 폴더들과 watcher 핸들
static WATCHED_FOLDERS: OnceLock<Arc<RwLock<HashMap<String, WatchedFolder>>>> = OnceLock::new();

/// sidecar 를 의도적으로 종료시키는 중(reload/quit)인지 여부. true 면 stdout EOF 에서 재시작하지 않음.
static INTENTIONAL_SHUTDOWN: AtomicBool = AtomicBool::new(false);
static EXECUTION_RECOVERY: AtomicBool = AtomicBool::new(false);
static SIDECAR_GENERATION: AtomicU64 = AtomicU64::new(0);
struct ExecutionRecoveryGuard;
impl Drop for ExecutionRecoveryGuard {
    fn drop(&mut self) { EXECUTION_RECOVERY.store(false, Ordering::SeqCst); }
}
/// 연속 재시작 시도 횟수. 성공 신호(stdout 첫 메시지) 수신 시 0 으로 리셋.
static RESTART_ATTEMPTS: AtomicU32 = AtomicU32::new(0);
/// 재시작 최대 횟수. 초과 시 영구 실패로 UI 알림.
const MAX_RESTART_ATTEMPTS: u32 = 3;
/// sidecar heartbeat/stdout event watchdog. Sidecar emits heartbeat events even when idle.
static LAST_SIDECAR_EVENT_SECS: AtomicU64 = AtomicU64::new(0);
static LAST_SIDECAR_SPAWN_SECS: AtomicU64 = AtomicU64::new(0);
/// 현재 sidecar(node.exe) PID. spawn 시 저장, 종료(reload/restart/quit) 시 트리킬 대상.
/// RunEvent::Exit 같은 동기 컨텍스트에서 tokio Mutex(Child) 를 못 잠그므로 PID 만 별도 보관한다.
/// 0 = 미기동/이미 종료. (pitfall kda_claude_subagent_tree_orphan_happy_path)
static SIDECAR_PID: AtomicU32 = AtomicU32::new(0);
const SIDECAR_WATCHDOG_INTERVAL_SECS: u64 = 30;
const SIDECAR_STARTUP_GRACE_SECS: u64 = 60;
const SIDECAR_HEARTBEAT_TIMEOUT_SECS: u64 = 120;

fn epoch_secs() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
/// Supervisor 채널 — stdout 루프에서 "재시작 해 줘" 요청을 넣는다. 재귀 호출 회피용.
static RESPAWN_TX: OnceLock<mpsc::UnboundedSender<RespawnRequest>> = OnceLock::new();

#[derive(Clone)]
struct RespawnRequest {
    delay_secs: u64,
    attempt: u32,
    generation: u64,
}

#[derive(Clone, serde::Serialize)]
struct WatchedFolder {
    path: String,
    label: String,
    created_count: u32,
    modified_count: u32,
    deleted_count: u32,
    last_event: Option<u64>, // timestamp
}

#[derive(Clone, serde::Serialize)]
struct FileChangeEvent {
    folder_id: String,
    path: String,
    kind: String, // "created", "modified", "deleted"
    timestamp: u64,
}

#[derive(Clone, serde::Serialize)]
struct SystemMemoryStatus {
    total_physical_bytes: u64,
    available_physical_bytes: u64,
    used_physical_bytes: u64,
    used_percent: f64,
}

fn get_watched_folders() -> &'static Arc<RwLock<HashMap<String, WatchedFolder>>> {
    WATCHED_FOLDERS.get_or_init(|| Arc::new(RwLock::new(HashMap::new())))
}

fn get_tx_holder() -> &'static Arc<Mutex<Option<mpsc::Sender<String>>>> {
    SIDECAR_TX.get_or_init(|| Arc::new(Mutex::new(None)))
}

fn get_child_holder() -> &'static Arc<Mutex<Option<Child>>> {
    SIDECAR_CHILD.get_or_init(|| Arc::new(Mutex::new(None)))
}

/// sidecar node.exe + 그 자손(claude.exe / MCP 서버 등) 트리 전체를 taskkill /T /F 로 회수.
/// `child.start_kill()` 은 node.exe 만 죽여 손자 claude.exe 가 고아로 남는다 — 모든 종료 경로
/// (reload / 재기동 watchdog / 앱 quit)에서 start_kill 직전 이 함수를 호출해 고아 누적을 원천 차단.
/// (pitfall kda_claude_subagent_tree_orphan_happy_path). non-Windows 에선 taskkill 부재로 no-op.
fn tree_kill_sidecar_pid(pid: u32) {
    if pid == 0 || pid == std::process::id() {
        return;
    }
    let _ = std::process::Command::new("taskkill")
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .output();
    log_lifecycle(
        "sidecar.log",
        &format!("tree_kill_sidecar_pid: taskkill /T /F PID={}", pid),
    );
}

#[cfg(windows)]
#[tauri::command]
fn get_system_memory_status() -> Result<SystemMemoryStatus, String> {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };

    unsafe {
        GlobalMemoryStatusEx(&mut status)
            .map_err(|e| format!("GlobalMemoryStatusEx failed: {e}"))?;
    }

    let total = status.ullTotalPhys;
    let available = status.ullAvailPhys;
    let used = total.saturating_sub(available);
    let used_percent = if total > 0 {
        (used as f64 / total as f64) * 100.0
    } else {
        0.0
    };

    Ok(SystemMemoryStatus {
        total_physical_bytes: total,
        available_physical_bytes: available,
        used_physical_bytes: used,
        used_percent,
    })
}

#[cfg(not(windows))]
#[tauri::command]
fn get_system_memory_status() -> Result<SystemMemoryStatus, String> {
    Err("system memory status is only available on Windows".to_string())
}

// ────────── Lifecycle logging ──────────

/// `<project_root>/logs/<file>` 에 한 줄 append. 실패 시 조용히 무시 (로깅이 앱을 죽이면 안 됨).
/// file 예시: "crash.log", "shutdown.log", "sidecar.log"
fn log_lifecycle(file: &str, line: &str) {
    let timestamp = chrono_lite_now();
    let log_dir = find_logs_dir();
    let _ = std::fs::create_dir_all(&log_dir);
    let path = log_dir.join(file);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "[{}] {}", timestamp, line);
    }
}

/// 로그 디렉토리 위치 탐지. dev 모드(cwd = src-tauri)와 prod(current_exe 옆) 모두 커버.
/// 프로젝트 루트 기준으로 일관된 `logs/` 경로 반환.
fn find_logs_dir() -> PathBuf {
    // 1. current_exe 에서 부모로 올라가며 프로젝트 루트 표식(package.json 또는 src-tauri 폴더) 탐색
    if let Ok(exe) = std::env::current_exe() {
        let mut current = exe.parent();
        while let Some(p) = current {
            if p.join("package.json").exists() || p.join("src-tauri").exists() {
                return p.join("logs");
            }
            current = p.parent();
        }
    }
    // 2. cwd 가 src-tauri 면 부모의 logs, 아니면 cwd/logs
    if let Ok(cwd) = std::env::current_dir() {
        if cwd.file_name().map(|n| n == "src-tauri").unwrap_or(false) {
            if let Some(parent) = cwd.parent() {
                return parent.join("logs");
            }
        }
        return cwd.join("logs");
    }
    // 3. 최후 fallback
    PathBuf::from("logs")
}

/// chrono 의존성 없이 ISO-8601 비슷한 로컬 타임스탬프. SystemTime 기반.
fn chrono_lite_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 초 단위 epoch 만 기록. 가독성 낮지만 chrono 추가 없이 안전.
    format!("epoch={}", secs)
}

// ────────── Phase 25 (v0.5.11): portable data root ──────────
//
// K 의 요구: "설치 경로 + DB 도 같은 드라이브" — 진짜 portable.
//
// 설계:
//   - `<install_dir>\data-pointer.txt` 에 데이터 폴더의 절대 경로 한 줄 박음 (UTF-8, no BOM).
//   - 인스톨러가 default 로 `<install_dir>\..\data` 박지만 K 가 Settings 에서 변경 가능.
//   - pointer 파일이 없거나 깨졌으면 `~/.kda` 폴백 (이전 v0.5.10 동작 유지 — 회귀 안전).
//
// 이 helper 가 모든 path 의 single source of truth:
//   data_root()/cwd                       → sidecar cwd (Claude session sharding 안정용)
//   data_root()/.backups                  → 백업
//   data_root()/logs                      → 런타임 로그
//   data_root()/conversations.db          → SQLite DB
//   data_root()/first-run-completed.flag  → 첫 실행 sentinel

/// install 디렉토리 (current_exe 부모). dev 환경에선 target/debug 같은 곳.
fn install_dir() -> Option<PathBuf> {
    std::env::current_exe().ok().and_then(|e| e.parent().map(|p| p.to_path_buf()))
}

/// install 폴더 옆의 data-pointer.txt 경로. 인스톨러도 같은 위치를 알아야 한다.
fn data_pointer_path() -> Option<PathBuf> {
    install_dir().map(|d| d.join("data-pointer.txt"))
}

/// 데이터 폴더 (포인터 → 폴백). pure function — side effect 없음.
/// 후속 호출자가 create_dir_all 직접 함.
fn data_root() -> PathBuf {
    // 1순위: data-pointer.txt
    if let Some(pointer) = data_pointer_path() {
        if let Ok(raw) = std::fs::read_to_string(&pointer) {
            // BOM strip + trim — `pitfall_powershell_secret_bom` 함정 방어
            let trimmed = strip_bom(&raw).trim().to_string();
            if !trimmed.is_empty() {
                let p = PathBuf::from(&trimmed);
                // 절대 경로만 인정 (상대 경로는 cwd 가 다르면 깨짐)
                if p.is_absolute() {
                    return p;
                }
            }
        }
    }
    // 2순위: ~/.kda (옛 default — 회귀 안전망)
    if let Ok(home) = std::env::var("USERPROFILE") {
        return PathBuf::from(home).join(".kda");
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".kda");
    }
    // 3순위: cwd 의 .kda (마지막 fallback)
    PathBuf::from(".kda")
}

/// 데이터 폴더가 존재하지 않으면 생성. 초기 부트 + 마이그레이션 후 호출.
fn ensure_data_root() -> Result<PathBuf, String> {
    let root = data_root();
    std::fs::create_dir_all(&root)
        .map_err(|e| format!("data root 생성 실패 ({}): {}", root.display(), e))?;
    Ok(root)
}

// ────────── Commands ──────────

#[tauri::command]
async fn send_message(
    message: String,
    id: String,
    agent_id: Option<String>,
    history: Option<serde_json::Value>,
    api_key: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    // Phase 125 (v0.6.80) — Codex 추론 강도 (reasoning effort).
    // JS 측 `reasoningEffort` 키 → Tauri 자동 케이스 변환으로 `reasoning_effort` 수신.
    // sidecar 는 `reasoningEffort` 키로 읽음 (handleViaCodexCLI). codex provider 에서만 의미.
    reasoning_effort: Option<String>,
    // 권한 정책: { permission_id: "auto" | "ask" | "manual", ... }
    // claude provider 의 sidecar CLI 호출 시 --disallowed-tools 와 시스템 프롬프트 안내 생성.
    // None 이면 sidecar 의 DEFAULT_PERMISSIONS 가 적용.
    permissions: Option<serde_json::Value>,
    // 개별 잠금된 도구 풀네임 목록 (Settings UI "정밀 잠금" 섹션).
    // 카테고리 토글과 독립적으로 --disallowed-tools 에 그대로 추가됨.
    // None / 빈 배열 → 개별 잠금 없음.
    // (JS 호출 측은 Tauri 의 자동 케이스 변환에 따라 `lockedTools` 키로 전달)
    locked_tools: Option<serde_json::Value>,
    // Phase 84 (v0.6.27) — Connector/Tool Safety Layer (Lee #6).
    // "off" | "balanced" | "strict". sidecar 가 위험도 high+ 카테고리를 자동 강등.
    // None / 미지정 → sidecar 가 "off" 로 가정 (백 호환).
    safe_mode: Option<String>,
    // 첨부 파일: [{name, type, size, base64}]
    // sidecar 가 임시 폴더에 디코드해 파일로 저장 후 Claude CLI 에 path 로 안내.
    // Claude CLI 의 Read 도구가 path 를 받아 이미지면 vision, 텍스트면 그대로 처리.
    // None / 빈 배열 → 첨부 없음.
    attachments: Option<serde_json::Value>,
    // Phase 107 (v0.6.56) — 폴더 프로젝트 지침 (활성 conv 의 folder.system_prompt).
    // App.tsx 가 매 turn 보내고 sidecar 가 시스템 프롬프트에 prepend.
    folder_system_prompt: Option<String>,
    // Phase 107 — 폴더 첨부 reference (절대 경로). 새 대화 첫 message 일 때만 박힘.
    // sidecar 는 path 를 prompt 의 "참고 파일" 블록에 안내. Claude CLI 가 Read 로 읽음.
    folder_attachment_paths: Option<Vec<String>>,
    // Phase 138 (v0.7.10) — #3 대화별 프로젝트 모드 프로필.
    // { name?, forbiddenTools?[], memoryTags?[], defaultPath? } (JS `projectProfile`).
    // sidecar 가 agent-flags.json 의 projectMode ON 일 때만 enforce.
    project_profile: Option<serde_json::Value>,
    // Phase 137 (v0.7.9) — 멀티 에이전트 오케스트레이션. 엔진 2개 이상이면
    // type=orchestrate_message 로 전환 → sidecar 가 fan-out/fan-in. 화이트리스트만 통과.
    // (JS 측 `orchestrateEngines` → Tauri 케이스 변환으로 수신)
    orchestrate_engines: Option<Vec<String>>,
    // Phase 137 — 엔진별 API 키 (현재 gemini-cli 만 의미). JS `engineApiKeys`.
    engine_api_keys: Option<serde_json::Value>,
    // v0.7.18 — task-watch: 이 turn 이 속한 KDA conversation id (JS `conversationId`).
    // sidecar 가 claude 에 KDA_CONVERSATION_ID env 로 노출 → 에이전트가 task-watch 마커에
    // 자기 conv id 를 넣을 수 있게 함(완료 turn 을 원래 대화창으로 라우팅). None 이면 미설정.
    conversation_id: Option<String>,
) -> Result<(), String> {
    // Phase 137 — 오케스트레이션 엔진 화이트리스트 검증. 2개 이상이면 orchestrate_message.
    let orch: Vec<String> = orchestrate_engines
        .unwrap_or_default()
        .into_iter()
        .filter(|e| e == "claude" || e == "codex" || e == "gemini-cli")
        .collect();
    let msg_type = if orch.len() >= 2 { "orchestrate_message" } else { "user_message" };
    let mut payload = serde_json::json!({
        "type": msg_type,
        "id": id,
        "content": message,
    });
    if orch.len() >= 2 {
        payload["engines"] = serde_json::json!(orch);
        if let Some(keys) = engine_api_keys {
            payload["engineApiKeys"] = keys;
        }
    }
    // agent_id가 있으면 resume 지원을 위해 추가
    if let Some(aid) = agent_id {
        payload["agent_id"] = serde_json::Value::String(aid);
    }
    // v0.7.18 — conversation_id 를 sidecar 로 전달 (task-watch 원래 창 라우팅용).
    if let Some(cid) = conversation_id {
        payload["conversation_id"] = serde_json::Value::String(cid);
    }
    // history 가 있으면 sidecar 에 그대로 전달 (이전 턴 컨텍스트용)
    if let Some(h) = history {
        payload["history"] = h;
    }
    // API 키와 프로바이더/모델 정보 추가
    if let Some(key) = api_key {
        payload["api_key"] = serde_json::Value::String(key);
    }
    if let Some(prov) = provider {
        payload["provider"] = serde_json::Value::String(prov);
    }
    if let Some(m) = model {
        payload["model"] = serde_json::Value::String(m);
    }
    // Phase 125 (v0.6.80) — Codex 추론 강도. 화이트리스트 값만 전달 (sidecar 도 재검증).
    if let Some(re) = reasoning_effort {
        let r = re.trim();
        // 2026-11-19 — Codex 0.170 카탈로그 단계(low~ultra). minimal 은 옛 설정 호환으로 통과(화면이 low 로 바꿈).
        if matches!(r, "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra") {
            payload["reasoningEffort"] = serde_json::Value::String(r.to_string());
        }
    }
    // 권한 정책 (있으면 그대로 전달; 없으면 sidecar 가 기본값 사용)
    if let Some(p) = permissions {
        payload["permissions"] = p;
    }
    // 개별 잠금 도구 (sidecar 는 lockedTools 키로 읽음 — JSON 키 이름 유지)
    if let Some(lt) = locked_tools {
        payload["lockedTools"] = lt;
    }
    // Phase 84 — SafeMode (sidecar 는 safeMode 키로 읽음)
    if let Some(sm) = safe_mode {
        let s = sm.trim();
        if s == "off" || s == "balanced" || s == "strict" {
            payload["safeMode"] = serde_json::Value::String(s.to_string());
        }
    }
    // 첨부 파일 (sidecar 가 임시 파일로 저장 후 prompt 에 path 안내 추가)
    if let Some(att) = attachments {
        payload["attachments"] = att;
    }
    // Phase 107 (v0.6.56) — 폴더 프로젝트 지침 + 첨부 reference 전달.
    if let Some(prompt) = folder_system_prompt {
        let trimmed = prompt.trim();
        if !trimmed.is_empty() {
            payload["folderSystemPrompt"] = serde_json::Value::String(trimmed.to_string());
        }
    }
    if let Some(paths) = folder_attachment_paths {
        if !paths.is_empty() {
            payload["folderAttachmentPaths"] = serde_json::json!(paths);
        }
    }
    // Phase 138 (v0.7.10) — #3 프로젝트 모드 프로필 전달 (object 이면 그대로).
    // sidecar 는 projectProfile 키로 읽음 (projectMode flag OFF 면 무시).
    if let Some(profile) = project_profile {
        if profile.is_object() {
            payload["projectProfile"] = profile;
        }
    }
    let line = format!("{}\n", payload);
    let tx_holder = get_tx_holder().clone();
    let guard = tx_holder.lock().await;
    let tx = guard.as_ref().ok_or("sidecar not initialized")?;
    tx.send(line).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn interrupt(id: String) -> Result<(), String> {
    let payload = serde_json::json!({ "type": "interrupt", "id": id });
    let line = format!("{}\n", payload);
    let tx_holder = get_tx_holder().clone();
    let guard = tokio::time::timeout(Duration::from_secs(2), tx_holder.lock()).await
        .map_err(|_| "정지 전송 대기 초과 · 실행 엔진 복구를 사용하세요".to_string())?;
    let tx = guard.as_ref().ok_or("sidecar not initialized")?;
    tx.try_send(line).map_err(|e| format!("정지 전송 실패 · 실행 엔진 복구 가능: {e}"))?;
    Ok(())
}

#[tauri::command]
async fn codex_elicitation_response(
    id: String, token: String, thread_id: String, turn_id: Option<String>,
    action: String, content: Option<serde_json::Value>,
) -> Result<(), String> {
    if !["accept", "decline", "cancel"].contains(&action.as_str()) {
        return Err("invalid MCP elicitation action".into());
    }
    let payload = serde_json::json!({
        "type": "codex_elicitation_response", "id": id, "token": token,
        "threadId": thread_id, "turnId": turn_id, "action": action, "content": content,
    });
    let line = format!("{}\n", payload);
    if line.len() > 65536 { return Err("MCP elicitation response too large".into()); }
    let tx_holder = get_tx_holder().clone();
    let guard = tx_holder.lock().await;
    let tx = guard.as_ref().ok_or("sidecar not initialized")?;
    tx.send(line).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn codex_approval_response(
    id: String,
    token: String,
    thread_id: String,
    turn_id: String,
    item_id: String,
    decision: String,
) -> Result<(), String> {
    if decision != "accept" && decision != "decline" {
        return Err("invalid Codex approval decision".into());
    }
    let payload = serde_json::json!({
        "type": "codex_approval_response", "id": id, "token": token,
        "threadId": thread_id, "turnId": turn_id, "itemId": item_id,
        "decision": decision,
    });
    let tx_holder = get_tx_holder().clone();
    let guard = tx_holder.lock().await;
    let tx = guard.as_ref().ok_or("sidecar not initialized")?;
    tx.send(format!("{}\n", payload)).await.map_err(|e| e.to_string())
}

// Phase 69 (v0.6.13) — frontend 가 sidecar.log 에 진단 메시지를 박을 path.
//
// Settings.tsx 의 mcp_tools listener / 다른 React component 가 invoke("frontend_log", { message })
// 호출 → 이 command 가 그대로 sidecar.log 에 `[frontend] ...` 라인 박음. K 가 "frontend 가 진짜
// listener 등록했나? 진짜 event 받았나?" 같은 질문을 sidecar.log grep 한 번으로 확정.
//
// 옛 frontend 가 이 command 호출 시도해도 unknown command 로 fail — 호출자가 .catch(() => {}) 로
// silently swallow. backward compat 보장.
#[tauri::command]
fn frontend_log(message: String) -> Result<(), String> {
    log_lifecycle("sidecar.log", &format!("[frontend] {}", message));
    Ok(())
}

#[tauri::command]
async fn ping_sidecar() -> Result<(), String> {
    let payload = serde_json::json!({ "type": "ping" });
    let line = format!("{}\n", payload);
    let tx_holder = get_tx_holder().clone();
    let guard = tx_holder.lock().await;
    let tx = guard.as_ref().ok_or("sidecar not initialized")?;
    tx.send(line).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn elicitation_response(id: String, confirmed: bool) -> Result<(), String> {
    let payload = serde_json::json!({
        "type": "elicitation_response",
        "id": id,
        "confirmed": confirmed,
    });
    let line = format!("{}\n", payload);
    let tx_holder = get_tx_holder().clone();
    let guard = tx_holder.lock().await;
    let tx = guard.as_ref().ok_or("sidecar not initialized")?;
    tx.send(line).await.map_err(|e| e.to_string())?;
    Ok(())
}

// ─── Phase 87 (v0.6.30) — Git Memory Sync Tauri commands ──────────────
//
// 모두 sidecar stdin 으로 JSON 라인 흘리는 thin wrapper.
// PAT 는 git_sync_store_credential 의 인자로만 sidecar 에 전달 — Rust 측에도 저장 X.
// sidecar 가 git credential helper (Windows Credential Manager) 에 박은 뒤
// 그 다음 호출부터는 git 이 알아서 사용.

async fn send_to_sidecar(payload: serde_json::Value) -> Result<(), String> {
    let line = format!("{}\n", payload);
    let tx_holder = get_tx_holder().clone();
    let guard = tx_holder.lock().await;
    let tx = guard.as_ref().ok_or("sidecar not initialized")?;
    tx.send(line).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn git_sync_store_credential(
    repo_url: String,
    pat: String,
    username: Option<String>,
) -> Result<(), String> {
    send_to_sidecar(serde_json::json!({
        "type": "git_sync_store_credential",
        "repoUrl": repo_url,
        "pat": pat,
        "username": username.unwrap_or_else(|| "x-access-token".to_string()),
    }))
    .await
}

#[tauri::command]
async fn git_sync_config_update(
    enabled: Option<bool>,
    repo_url: Option<String>,
    team_repo_url: Option<String>,
    interval_ms: Option<u64>,
) -> Result<(), String> {
    let mut payload = serde_json::json!({ "type": "git_sync_config_update" });
    if let Some(e) = enabled {
        payload["enabled"] = serde_json::Value::Bool(e);
    }
    if let Some(u) = repo_url {
        payload["repoUrl"] = serde_json::Value::String(u);
    }
    if let Some(u) = team_repo_url {
        payload["teamRepoUrl"] = serde_json::Value::String(u);
    }
    if let Some(ms) = interval_ms {
        payload["intervalMs"] = serde_json::Value::Number(ms.into());
    }
    send_to_sidecar(payload).await
}

#[tauri::command]
async fn git_sync_now() -> Result<(), String> {
    send_to_sidecar(serde_json::json!({ "type": "git_sync_now" })).await
}

#[tauri::command]
async fn git_sync_resolve_conflict(keep: String, target: Option<String>) -> Result<(), String> {
    if keep != "local" && keep != "remote" {
        return Err(format!("invalid keep side: {}", keep));
    }
    // Phase 89 — target: "personal" | "team". 미지정 시 "personal" (백 호환).
    let t = target.unwrap_or_else(|| "personal".to_string());
    if t != "personal" && t != "team" {
        return Err(format!("invalid target kind: {} (personal/team 만 허용)", t));
    }
    send_to_sidecar(serde_json::json!({
        "type": "git_sync_resolve_conflict",
        "keep": keep,
        "target": t,
    }))
    .await
}

#[tauri::command]
async fn git_sync_status_request() -> Result<(), String> {
    send_to_sidecar(serde_json::json!({ "type": "git_sync_status_request" })).await
}

#[tauri::command]
async fn git_sync_log_request(target: String, limit: Option<u32>) -> Result<(), String> {
    if target != "personal" && target != "team" {
        return Err(format!("invalid target kind: {}", target));
    }
    let mut payload = serde_json::json!({
        "type": "git_sync_log_request",
        "target": target,
    });
    if let Some(n) = limit {
        payload["limit"] = serde_json::Value::Number(n.into());
    }
    send_to_sidecar(payload).await
}

// ─── Phase 90 (v0.6.32) — SafeMode 주간 통계 ──────────────

#[tauri::command]
async fn safety_stats_request() -> Result<(), String> {
    send_to_sidecar(serde_json::json!({ "type": "safety_stats_request" })).await
}

#[tauri::command]
async fn safety_stats_reset() -> Result<(), String> {
    send_to_sidecar(serde_json::json!({ "type": "safety_stats_reset" })).await
}

#[tauri::command]
async fn reload_sidecar(app: AppHandle) -> Result<(), String> {
    if EXECUTION_RECOVERY.swap(true, Ordering::SeqCst) {
        return Err("실행 엔진 복구가 이미 진행 중입니다".into());
    }
    let _recovery_guard = ExecutionRecoveryGuard;
    SIDECAR_GENERATION.fetch_add(1, Ordering::SeqCst);
    log_lifecycle("sidecar.log", "reload_sidecar requested");
    // 의도적 종료: stdout EOF 에서 자동 재시작 금지. spawn_sidecar 진입 시 다시 false 로.
    INTENTIONAL_SHUTDOWN.store(true, Ordering::SeqCst);
    // 재시작 카운터도 리셋 — 사용자 의지의 재시작이므로 직전 실패 기록은 잊는다.
    RESTART_ATTEMPTS.store(0, Ordering::SeqCst);

    // 1. 기존 프로세스 kill
    let child_holder = get_child_holder().clone();
    {
        let mut guard = tokio::time::timeout(Duration::from_secs(3), child_holder.lock()).await
            .map_err(|_| "실행 엔진 핸들 대기 초과 · 종료 확인 실패".to_string())?;
        if let Some(child) = guard.as_mut() {
            execution_recovery::stop_process_tree(child).await?;
            guard.take();
            SIDECAR_PID.store(0, Ordering::SeqCst);
        }
    }
    // 2. 기존 채널 제거
    {
        let tx_holder = get_tx_holder().clone();
        let mut tx_guard = tokio::time::timeout(Duration::from_secs(3), tx_holder.lock()).await
            .map_err(|_| "실행 엔진 채널 해제 시간 초과".to_string())?;
        *tx_guard = None;
    }
    // 3. 프론트에 알림
    let _ = app.emit(
        "sidecar-event",
        serde_json::json!({ "type": "reloading", "message": "Sidecar 재기동 중..." }),
    );
    // 4. 재기동
    spawn_sidecar(app).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Out-of-band recovery: does not depend on Node consuming its stdin queue.
#[tauri::command]
async fn recover_execution(app: AppHandle) -> Result<(), String> {
    let result = reload_sidecar(app).await;
    log_lifecycle("sidecar.log", &match &result {
        Ok(()) => "execution recovery: process tree stopped; replacement spawned".to_string(),
        Err(error) => format!("execution recovery: HOLD: {error}"),
    });
    result
}

#[tauri::command]
fn show_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn hide_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    Ok(())
}

/// Claude Code CLI 실행 파일의 절대경로를 해석한다.
/// K 의 PC 처럼 `claude` 가 PATH 에 없는 환경이 실재하므로 npm 글로벌 설치 위치를
/// 먼저 탐색하고, 전부 없을 때만 PATH 이름으로 fallback 한다.
fn claude_cli_path() -> String {
    if let Some(cli) = managed_executable("claude") {
        return cli.to_string_lossy().into_owned();
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let candidates = [
            format!("{}\\npm\\claude.cmd", appdata),
            format!(
                "{}\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
                appdata
            ),
        ];
        for c in candidates {
            if std::path::Path::new(&c).exists() {
                return c;
            }
        }
    }
    "claude.cmd".to_string()
}

/// Claude Code CLI 의 OAuth 로그인 흐름을 별도 콘솔 창에서 실행한다.
/// 새 콘솔에 `"<claude 절대경로>" auth login` 을 띄워서, K 가 브라우저 OAuth 를 끝낸 뒤
/// 결과 메시지를 직접 확인하고 닫을 수 있도록 한다.
/// Windows 한정 — 다른 OS 에서는 단순 에러 반환.
///
/// 2026-08-19 수정 (K 실사용 장애: "브라우저가 안 뜨고 실행창만 뜬다"):
///   - 구식 서브커맨드 `claude login` 은 최신 CLI 에서 브라우저를 열지 않는다 → `auth login`.
///   - `claude` 가 PATH 에 없는 환경이 실재한다 → 절대경로를 해석해서 넘긴다.
///   - 경로에 공백이 있어도 깨지지 않도록 cmd 인자를 raw 로 직접 구성한다.
#[tauri::command]
fn run_claude_login() -> Result<(), String> {
    let cli = claude_cli_path();
    log_lifecycle(
        "runtime.log",
        &format!("run_claude_login invoked cli={}", cli),
    );
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // 최종 커맨드라인:
        //   cmd /c start "Claude Login" cmd /k ""<cli>" auth login"
        // - `start "..."` 의 첫 인자는 창 제목으로 소비됨
        // - `cmd /k` 는 실행 후 창을 유지 (K 가 결과 확인 후 직접 닫음)
        // - 바깥 따옴표로 한 번 더 감싸야 경로에 공백이 있어도 cmd 가 통째로 파싱한다
        let raw = format!("/c start \"Claude Login\" cmd /k \"\"{}\" auth login\"", cli);
        std::process::Command::new("cmd")
            .raw_arg(raw)
            .spawn()
            .map_err(|e| format!("claude auth login 콘솔 기동 실패: {}", e))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Windows 전용 기능입니다".to_string())
    }
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    log_lifecycle("shutdown.log", "quit_app invoked (frontend)");
    INTENTIONAL_SHUTDOWN.store(true, Ordering::SeqCst);
    app.exit(0);
}

// ────────── Safety net (백업/복구) ──────────
//
// "LLM 통신 불능 시에도 K 가 단독 복구 가능" 보장을 위한 이중 방벽.
//   진입점 1: Settings UI 의 "안전장치" 섹션 → 이 모듈의 Tauri command 호출
//   진입점 2: 바탕화면 "K-Desktop-Agent 비상복구.lnk" → scripts/rollback.ps1 직접 실행
// 두 경로 모두 결국 같은 PowerShell 스크립트 (backup.ps1 / rollback.ps1) 를 호출 →
// 로직 한 곳에 모이고 진입점만 다중화.

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct BackupFile {
    name: String,
    size: u64,
    sha256: Option<String>,
    src: String,
    #[serde(default)]
    missing: bool,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct BackupInfo {
    timestamp: String,
    label: String,
    #[serde(rename = "createdBy")]
    created_by: String,
    files: Vec<BackupFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    total_size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dir_path: Option<String>,
}

/// 프로젝트 루트 (logs/ 와 같은 로직 재사용).
fn project_root() -> Result<PathBuf, String> {
    if let Ok(exe) = std::env::current_exe() {
        let mut current = exe.parent();
        while let Some(p) = current {
            if p.join("package.json").exists() || p.join("src-tauri").exists() {
                return Ok(p.to_path_buf());
            }
            current = p.parent();
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        if cwd.file_name().map(|n| n == "src-tauri").unwrap_or(false) {
            if let Some(parent) = cwd.parent() {
                return Ok(parent.to_path_buf());
            }
        }
        return Ok(cwd);
    }
    Err("can't locate project root".into())
}

/// Phase 19 (release path resolution): scripts/<name> 의 절대 경로를 release/dev 자동 분기로 해석.
///
/// 함정 (v0.5.4): `project_root()` 가 release 환경에서 fail 하면 cwd (= K 가 KDA 자동시작/트레이로
/// 띄울 때의 `C:\WINDOWS\system32`) 를 root 로 박아 `C:\WINDOWS\system32\scripts\install-deps.ps1`
/// 같은 잘못된 경로 만들어냄. Tauri release 에선 install dir 의 `scripts/` 가 정답
/// (bundle.resources 에 의해 install dir 에 자동 복사). dev 에선 project root 의 scripts/.
///
/// 우선순위:
///   1. `current_exe().parent()` 의 scripts 폴더 (release path)
///   2. dev project root 폴백 (일부 portable 빌드 포함)
fn resolve_script_path(name: &str) -> Result<PathBuf, String> {
    let mut tried: Vec<PathBuf> = Vec::new();
    fn try_path(p: PathBuf, tried: &mut Vec<PathBuf>) -> Option<PathBuf> {
        if p.exists() {
            return Some(p);
        }
        tried.push(p);
        None
    }
    // Phase 20 (v0.5.6) / Phase 21 (v0.5.7): Tauri v2 의 bundle.resources (array 형식)
    // 가 install dir 어디에 정확히 두는지 NSIS/MSI 빌드별로 다름. 다중 후보 시도.
    //
    // 가능한 위치 (관찰됨):
    //   1. <install>/scripts/<name>                              — bundle 이 source 디렉토리 구조 보존
    //   2. <install>/<name>                                       — bundle 이 source 의 leaf 파일만 복사
    //   3. <install>/resources/scripts/<name>                     — Tauri 의 resource_dir 내부
    //   4. <install>/resources/_up_/scripts/<name>                — updater 가 _up_ sub-dir 사용
    //   5. <install>/_up_/scripts/<name>                          — updater 의 또 다른 layout
    //   6. <install>/resources/<full-prefix>/scripts/<name>       — source 경로 prefix 보존
    if let Ok(exe) = std::env::current_exe() {
        if let Some(install_dir) = exe.parent() {
            let candidates = vec![
                install_dir.join("scripts").join(name),
                install_dir.join(name),
                install_dir.join("resources").join("scripts").join(name),
                install_dir.join("resources").join(name),
                install_dir.join("resources").join("_up_").join("scripts").join(name),
                install_dir.join("_up_").join("scripts").join(name),
                install_dir.join("_up_").join("resources").join("scripts").join(name),
            ];
            for c in candidates {
                if let Some(found) = try_path(c, &mut tried) {
                    return Ok(found);
                }
            }
        }
    }
    if let Ok(root) = project_root() {
        let p = root.join("scripts").join(name);
        if let Some(found) = try_path(p, &mut tried) {
            return Ok(found);
        }
    }
    Err(format!(
        "script '{}' 못 찾음. 시도한 경로 ({}): [{}]",
        name,
        tried.len(),
        tried
            .iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
            .join(", ")
    ))
}

/// K-Personal MCP server.py 절대 경로 해석. sidecar 의 K_PERSONAL_PATH 와 동일한 우선순위
/// 패턴 — release 환경에서도 일관되게 동작하도록.
///
/// 우선순위:
///   1. 환경변수 `K_PERSONAL_MCP_PATH` 명시 지정
///   2. `~/Documents/K-Personal-MCP/server.py` (K 의 평소 위치 — 실제 personal.db 가 사는 곳)
///   3. `~/K-Personal-MCP/server.py`
///   4. Phase 26 (v0.5.13): `<install_dir>/bundled-mcp/server.py` (KDA 가 setup.exe 에 번들로 박은 fallback)
///   5. project_root().parent()/K-Personal-MCP/server.py (dev 환경의 sibling 폴더)
fn resolve_kpersonal_mcp_server() -> Result<PathBuf, String> {
    if let Ok(env_path) = std::env::var("K_PERSONAL_MCP_PATH") {
        let p = PathBuf::from(&env_path);
        if p.exists() {
            return Ok(p);
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        let candidates = [
            PathBuf::from(&home)
                .join("Documents")
                .join("K-Personal-MCP")
                .join("server.py"),
            PathBuf::from(&home)
                .join("K-Personal-MCP")
                .join("server.py"),
        ];
        for c in &candidates {
            if c.exists() {
                return Ok(c.clone());
            }
        }
    }
    // Phase 26: install_dir 의 bundled-mcp 도 후보 (Tauri resource_dir 다중 layout 시도)
    if let Some(install) = install_dir() {
        let candidates = [
            install.join("bundled-mcp").join("server.py"),
            install.join("resources").join("bundled-mcp").join("server.py"),
            install.join("resources").join("_up_").join("bundled-mcp").join("server.py"),
            install.join("_up_").join("bundled-mcp").join("server.py"),
        ];
        for c in &candidates {
            if c.exists() {
                return Ok(c.clone());
            }
        }
    }
    if let Ok(root) = project_root() {
        if let Some(parent) = root.parent() {
            let p = parent.join("K-Personal-MCP").join("server.py");
            if p.exists() {
                return Ok(p);
            }
        }
    }
    Err("K-Personal MCP server.py 못 찾음 (USERPROFILE/Documents · ~ · install_dir/bundled-mcp · dev sibling 모두 없음)".into())
}

/// v0.7.82: install_dir 안의 bundled-mcp 폴더 (번들 사본). 없으면 None (dev 빌드).
fn find_bundled_mcp_dir() -> Option<PathBuf> {
    let install = install_dir()?;
    [
        install.join("bundled-mcp"),
        install.join("resources").join("bundled-mcp"),
        install.join("resources").join("_up_").join("bundled-mcp"),
        install.join("_up_").join("bundled-mcp"),
    ]
    .into_iter()
    .find(|p| p.join("server.py").exists())
}

/// v0.7.82: 이미 설치된 k-personal 이 번들보다 낮은 버전이면 업그레이드 (백그라운드 스레드).
/// 결과는 ~/.kda/kpersonal-update-status.json + "kpersonal-update" 이벤트.
fn spawn_kpersonal_upgrade(app: AppHandle) {
    std::thread::spawn(move || {
        let Some(bundle) = find_bundled_mcp_dir() else {
            log_lifecycle("runtime.log", "kpersonal upgrade: bundled-mcp 없음 — skip (dev 빌드)");
            return;
        };
        let Ok(home) = std::env::var("USERPROFILE") else { return };
        let home = PathBuf::from(home);
        let env_override = std::env::var("K_PERSONAL_MCP_PATH").ok();
        let Some(target) = kpersonal_upgrade::resolve_active_dir(&home, env_override.as_deref()) else {
            log_lifecycle("runtime.log", "kpersonal upgrade: 설치된 k-personal 없음 — skip");
            return;
        };
        if let Some(install) = install_dir() {
            if target.starts_with(&install) {
                return;
            }
        }
        let status = kpersonal_upgrade::run_upgrade(&bundle, &target, &home);
        log_lifecycle(
            "runtime.log",
            &format!("kpersonal upgrade: {}", serde_json::to_string(&status).unwrap_or_default()),
        );
        let _ = app.emit("kpersonal-update", status);
    });
}

#[tauri::command]
fn get_kpersonal_update_status() -> serde_json::Value {
    kpersonal_upgrade::read_status()
}

// ─── v0.7.84: 설치 완료 검사 · 재설치 ───────────────────────────────
// 설치가 중간에 취소되면 실행 파일만 새 버전이고 나머지는 옛 파일로 남을 수 있다 (2026-11-09 실측).
// NSIS 가 마지막 단계에 쓰는 install-complete.txt 로 판정하고, 불완전하면 화면 알림 + 재설치를 제공한다.

fn install_integrity_now(app: &AppHandle) -> serde_json::Value {
    let version = app.package_info().version.to_string();
    let product = app.package_info().name.clone();
    let mut v = match install_dir() {
        Some(dir) => install_integrity::check(&version, &dir, &product),
        None => serde_json::json!({ "state": "dev", "appVersion": version }),
    };
    let repair = install_integrity::read_json(&data_root().join(install_integrity::REPAIR_FILE));
    v["autoAttempts"] = serde_json::json!(install_integrity::auto_attempts(&repair, &version));
    v["maxAutoAttempts"] = serde_json::json!(install_integrity::MAX_AUTO_ATTEMPTS);
    if let Some(err) = repair.get("lastError").filter(|_| repair.get("version").and_then(|x| x.as_str()) == Some(version.as_str())) {
        v["lastRepairError"] = err.clone();
    }
    v
}

fn run_install_integrity_check(app: &AppHandle) {
    let v = install_integrity_now(app);
    let _ = install_integrity::write_json(&data_root().join(install_integrity::STATUS_FILE), &v);
    log_lifecycle("runtime.log", &format!("install integrity: {}", v));
    let _ = app.emit("install-integrity", v);
}

#[tauri::command]
fn get_install_integrity(app: AppHandle) -> serde_json::Value {
    install_integrity_now(&app)
}

/// 서명 검증된 설치 파일을 받아 passive 모드(/P /R: 진행창만, 끝나면 앱 재실행)로 실행하고 앱을 종료한다.
/// version 생략 = 현재 버전 재설치. auto=true 면 버전별 자동 시도 횟수 제한을 적용한다.
/// 업데이터 다운로드가 실패했을 때의 대체 경로로도 쓴다 (version = 새 버전).
static REPAIR_IN_PROGRESS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

struct RepairGuard;
impl Drop for RepairGuard {
    fn drop(&mut self) {
        REPAIR_IN_PROGRESS.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

#[tauri::command]
async fn repair_install(app: AppHandle, version: Option<String>, reason: String, auto: Option<bool>) -> Result<serde_json::Value, String> {
    // 자동(업데이트 흐름)과 수동([다시 설치]) 이 동시에 눌려도 설치기는 하나만 띄운다.
    if REPAIR_IN_PROGRESS.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err("이미 재설치를 준비하고 있습니다".into());
    }
    let _guard = RepairGuard;
    let current = app.package_info().version.to_string();
    let version = version.map(|v| v.trim().trim_start_matches('v').to_string()).unwrap_or_else(|| current.clone());
    if !install_integrity::valid_version(&version) {
        return Err(format!("버전 형식 오류: {}", version));
    }
    let auto = auto.unwrap_or(false);
    let root = data_root();
    let repair_path = root.join(install_integrity::REPAIR_FILE);
    let prev = install_integrity::read_json(&repair_path);
    let attempts = install_integrity::auto_attempts(&prev, &version);
    if auto && attempts >= install_integrity::MAX_AUTO_ATTEMPTS {
        return Err(format!("자동 재설치 한도({}회) 초과 — [다시 설치]를 직접 눌러 주세요", install_integrity::MAX_AUTO_ATTEMPTS));
    }
    let record = |stage: &str, err: Option<&str>| {
        let v = serde_json::json!({
            "version": version, "reason": reason, "stage": stage,
            "autoAttempts": if auto { attempts + 1 } else { attempts },
            "lastError": err, "at": chrono_lite_now(),
        });
        let _ = install_integrity::write_json(&repair_path, &v);
        let _ = auto_update_log(format!("[{}] REPAIR-{} version={} reason={}{}", chrono_lite_now(), stage.to_uppercase(), version, reason, err.map(|e| format!(" error={}", e)).unwrap_or_default()));
    };
    record("start", None);
    let pubkey = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|p| p.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "업데이터 공개키를 찾지 못함".to_string())?;
    let (exe, sig, via) = match install_integrity::download_installer(&version).await {
        Ok(x) => x,
        Err(e) => { record("download-failed", Some(&e)); return Err(e); }
    };
    if let Err(e) = install_integrity::verify_signature(&exe, &sig, &pubkey) {
        record("verify-failed", Some(&e));
        return Err(format!("{} — 설치 파일을 실행하지 않았습니다", e));
    }
    let path = install_integrity::installer_cache_path(&root, &version);
    if let Some(p) = path.parent() { let _ = std::fs::create_dir_all(p); }
    let tmp = path.with_extension("exe.part");
    if let Err(e) = std::fs::write(&tmp, &exe).and_then(|_| std::fs::rename(&tmp, &path)) {
        let msg = format!("설치 파일 저장 실패: {}", e);
        record("save-failed", Some(&msg));
        return Err(msg);
    }
    // KDA 가 받아 둔 다른 버전 설치 파일(약 49MB씩)은 남기지 않는다. 이 폴더는 repair 전용.
    if let Some(dir) = path.parent() {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if p != path && name.starts_with("K.Desktop.Agent_") && (name.ends_with("-setup.exe") || name.ends_with(".exe.part")) {
                    let _ = std::fs::remove_file(&p);
                }
            }
        }
    }
    let args = vec!["/P".to_string(), "/R".to_string(), "/UPDATE".to_string()];
    match spawn_detached(&path.to_string_lossy(), &args, None, &[], None) {
        Ok((pid, _)) => {
            record("launched", None);
            log_lifecycle("runtime.log", &format!("install repair: launched v{} via={} pid={} reason={}", version, via, pid, reason));
            // 설치기의 CheckIfAppIsRunning 보다 먼저 빠진다. passive 모드는 실행 중이면 강제 종료를 시도하지만
            // 실패하면 설치를 중단하고 앱도 다시 켜지 않는다(/R 은 성공 시에만) → 앱이 스스로 먼저 종료.
            let app2 = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(400));
                app2.exit(0);
            });
            Ok(serde_json::json!({ "launched": true, "version": version, "via": via, "pid": pid }))
        }
        Err(e) => { record("launch-failed", Some(&e)); Err(e) }
    }
}

/// Phase 26 (v0.5.13): 새 PC 의 K 가 setup.exe 깐 직후 ~/Documents/K-Personal-MCP/ 가 없으면
/// install_dir 의 bundled-mcp 를 자동 복사해 K 가 [K-Personal MCP 등록] 클릭 한 번으로
/// 모든 도구 작동하게 해준다. K 의 본 PC 에선 이미 폴더 있어 skip.
///
/// data/personal.db 는 새로 빈 SQLite 가 생기는 게 정상 — K-Personal-MCP 의 personal_db.py
/// 가 첫 호출 시 자동 schema 생성. K 의 옛 데이터가 있으면 ~/Documents/K-Personal-MCP/ 가
/// 이미 있어 이 함수는 skip 됨 (조건 검사 첫 줄).
fn deploy_bundled_mcp_if_needed() {
    // 옛 폴더 이미 있으면 보존 — K 의 todos/notes/habits 그대로
    let target_root = match std::env::var("USERPROFILE").ok() {
        Some(h) => PathBuf::from(&h).join("Documents").join("K-Personal-MCP"),
        None => return,
    };
    if target_root.exists() {
        return;
    }
    // install_dir 의 bundled-mcp 후보 다중 시도
    let install = match install_dir() {
        Some(p) => p,
        None => return,
    };
    let bundled_candidates = [
        install.join("bundled-mcp"),
        install.join("resources").join("bundled-mcp"),
        install.join("resources").join("_up_").join("bundled-mcp"),
        install.join("_up_").join("bundled-mcp"),
    ];
    let bundled = match bundled_candidates.iter().find(|p| p.join("server.py").exists()) {
        Some(p) => p.clone(),
        None => {
            log_lifecycle(
                "runtime.log",
                "deploy_bundled_mcp_if_needed: bundled-mcp 못 찾음 — skip (dev/legacy 빌드)",
            );
            return;
        }
    };
    log_lifecycle(
        "runtime.log",
        &format!(
            "deploy_bundled_mcp_if_needed: copying {} → {}",
            bundled.display(),
            target_root.display()
        ),
    );
    if let Err(e) = copy_dir_recursive(&bundled, &target_root) {
        log_lifecycle(
            "runtime.log",
            &format!("warn: bundled-mcp 복사 실패: {}", e),
        );
        return;
    }
    // data/ 빈 폴더 생성 (personal.db 는 첫 호출 시 K-Personal-MCP 가 자동 생성)
    let _ = std::fs::create_dir_all(target_root.join("data"));
    log_lifecycle(
        "runtime.log",
        &format!("bundled-mcp deployed to {}", target_root.display()),
    );
}

/// UTF-8 BOM (`\u{FEFF}`) 이 있으면 떼어낸 슬라이스 반환.
/// 도입 배경 (2026-05-06): scripts/backup.ps1 의 PowerShell 5.1 `Set-Content -Encoding UTF8`
/// 가 latest.txt + manifest.json 첫 3바이트에 BOM (EF BB BF) 을 자동 주입 → `.trim()` 은 BOM 을
/// 공백으로 안 보고 그대로 둠 → label 이 "\u{FEFF}20260506-..." 가 되어 폴더 못 찾는 회귀 발생.
/// backup.ps1 은 UTF8NoBom 으로 패치됐지만, 외부 도구가 BOM 박힌 파일을 만들 가능성에 대한 안전망.
fn strip_bom(s: &str) -> &str {
    s.strip_prefix('\u{FEFF}').unwrap_or(s)
}

/// 백업 폴더의 manifest.json 파싱 + 편의 필드 보강.
fn read_manifest(backup_dir: &std::path::Path) -> Result<BackupInfo, String> {
    let manifest_path = backup_dir.join("manifest.json");
    let raw = std::fs::read_to_string(&manifest_path)
        .map_err(|e| format!("manifest.json 읽기 실패 ({:?}): {}", manifest_path, e))?;
    let raw_no_bom = strip_bom(&raw);
    let mut info: BackupInfo = serde_json::from_str(raw_no_bom)
        .map_err(|e| format!("manifest.json 파싱 실패: {}", e))?;
    info.dir_path = Some(backup_dir.to_string_lossy().to_string());
    info.total_size = Some(info.files.iter().filter(|f| !f.missing).map(|f| f.size).sum());
    Ok(info)
}

/// 마지막(latest) 백업 정보. 없으면 None.
#[tauri::command]
async fn get_latest_backup() -> Result<Option<BackupInfo>, String> {
    // Phase 25 (v0.5.11): 백업은 데이터에 속함 → data_root().
    let root = data_root();
    let latest_file = root.join(".backups").join("latest.txt");
    if !latest_file.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&latest_file).map_err(|e| e.to_string())?;
    // BOM strip → trim — 순서 중요. trim 만으론 BOM 안 떨어짐.
    let label = strip_bom(&raw).trim().to_string();
    if label.is_empty() {
        return Ok(None);
    }
    let backup_dir = root.join(".backups").join(&label);
    if !backup_dir.exists() {
        return Ok(None);
    }
    Ok(Some(read_manifest(&backup_dir)?))
}

/// 모든 백업 스냅샷 목록 (최신순).
#[tauri::command]
async fn list_backups() -> Result<Vec<BackupInfo>, String> {
    let root = data_root();
    let backups_root = root.join(".backups");
    if !backups_root.exists() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&backups_root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let dir = entry.path();
        if dir.join("manifest.json").exists() {
            if let Ok(info) = read_manifest(&dir) {
                out.push(info);
            }
        }
    }
    // 최신 timestamp 가 위로
    out.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    Ok(out)
}

/// 새 백업 생성. scripts/backup.ps1 -AsJson 호출 → 결과 JSON 그대로 BackupInfo 로.
#[tauri::command]
async fn backup_now(label: Option<String>) -> Result<BackupInfo, String> {
    log_lifecycle("runtime.log", "backup_now invoked");
    let script = resolve_script_path("backup.ps1")
        .map_err(|e| format!("backup script 없음: {}", e))?;
    let label_arg = label.unwrap_or_else(|| "settings-ui".to_string());
    let data_root_str = ensure_data_root().unwrap_or_else(|_| data_root()).display().to_string();
    // Phase 23: Windows 콘솔 창 깜빡임 hide.
    // Phase 25 (v0.5.11): -DataRoot 인자 추가 — backup.ps1 가 portable data root 안에서 백업/DB 찾음.
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script.to_str().unwrap(),
        "-Label",
        &label_arg,
        "-DataRoot",
        &data_root_str,
        "-AsJson",
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let output = cmd
        .output()
        .await
        .map_err(|e| format!("backup.ps1 실행 실패: {}", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("backup.ps1 종료 코드 {} — stderr: {}", output.status, stderr.trim()));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stdout_trimmed = stdout.trim();
    if stdout_trimmed.is_empty() {
        return Err("backup.ps1 빈 응답".to_string());
    }
    let info: BackupInfo = serde_json::from_str(stdout_trimmed)
        .map_err(|e| format!("backup.ps1 응답 JSON 파싱 실패: {} (응답: {})", e, stdout_trimmed))?;
    log_lifecycle(
        "runtime.log",
        &format!("backup_now ok: label={} size={}", info.label, info.total_size.unwrap_or(0)),
    );
    Ok(info)
}

/// 마지막 백업 시점으로 복원.
/// rollback.ps1 -Yes 를 detached 로 spawn 하고 자기 자신은 종료.
/// (release 바이너리 자체 swap 이 필요해서 외부 프로세스가 처리해야 함)
#[tauri::command]
async fn rollback_now(app: AppHandle) -> Result<(), String> {
    log_lifecycle("shutdown.log", "rollback_now invoked — spawning rollback.ps1 then exiting self");
    let script = resolve_script_path("rollback.ps1")
        .map_err(|e| format!("rollback script 없음: {}", e))?;
    // detached spawn — 자기 자신이 죽어도 PowerShell 프로세스는 살아남아야 함.
    // Windows 에선 CREATE_NEW_PROCESS_GROUP + CREATE_BREAKAWAY_FROM_JOB 필요할 수 있으나
    // start /B 로 우회.
    std::process::Command::new("cmd")
        .args([
            "/c",
            "start",
            "",
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            script.to_str().unwrap(),
            "-Yes",
        ])
        .spawn()
        .map_err(|e| format!("rollback.ps1 spawn 실패: {}", e))?;

    // 사용자에게 "복원 시작됨" 알림 후 자기 자신 종료.
    let _ = app.emit(
        "sidecar-event",
        serde_json::json!({
            "type": "rolling-back",
            "message": "복원 진행 중 — 잠시 후 옛 버전으로 자동 재기동됩니다."
        }),
    );
    // 0.5초 정도 frontend 알림 시간 확보 후 exit
    tokio::time::sleep(Duration::from_millis(500)).await;
    INTENTIONAL_SHUTDOWN.store(true, Ordering::SeqCst);
    app.exit(0);
    Ok(())
}

// ────────── Phase 18 — 의존성 자동 셋업 + First-run 마법사 ──────────
//
// 다른 PC 에서 setup.exe 만 깔고도 K-Desktop-Agent 가 곧장 동작 가능하도록
// install-deps.ps1 을 호출해 Node/Git/Python/Claude/Codex CLI 등을 자동 설치.
// OAuth 로그인은 K 가 직접 1회 — 보안상 자동화 불가.
//
// First-run sentinel = `~/.kda/first-run-completed.flag`
//   - 없으면: KDA 첫 실행으로 간주 → Settings 의 first-run 마법사 표시
//   - 있으면: 이미 셋업 완료 → 마법사 안 뜸 (Settings 에서 수동 트리거 가능)
// NSIS 가 sentinel 안 박음 — 신규 설치든 업데이트든 K 의 home 에 sentinel 없으면
// 마법사가 자연스럽게 표시. 업데이트 후엔 이미 sentinel 있어서 안 뜸.

fn first_run_sentinel_path() -> Result<PathBuf, String> {
    // Phase 25 (v0.5.11): data_root() 로 일원화 — 옛 ~/.kda 경로도 data_root() 기본 fallback 이라 회귀 안전.
    Ok(data_root().join("first-run-completed.flag"))
}

#[tauri::command]
fn is_first_run() -> Result<bool, String> {
    let sentinel = first_run_sentinel_path()?;
    Ok(!sentinel.exists())
}

#[tauri::command]
fn mark_first_run_complete() -> Result<(), String> {
    let sentinel = first_run_sentinel_path()?;
    if let Some(parent) = sentinel.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("data root 폴더 생성 실패: {}", e))?;
    }
    let now = chrono_lite_now();
    std::fs::write(&sentinel, format!("first-run completed at {}\n", now))
        .map_err(|e| format!("sentinel 파일 작성 실패: {}", e))?;
    log_lifecycle(
        "runtime.log",
        &format!("first-run sentinel created at {}", sentinel.display()),
    );
    Ok(())
}

// ────────── Phase 129 (v0.6.84) — VM/원격 호환 모드 (WebView2 GPU 가속 OFF) ──────────
//
// VM / 원격 데스크톱처럼 가상 GPU 환경에서는 WebView2(Chromium) 의 GPU 합성이 깨져
// 이미지/영상 미리보기가 "로드는 됐지만 화면에 안 그려지는" (빈칸) 증상이 난다.
// flag 파일이 있으면 시작 시 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS 에 --disable-gpu 를
// 주입해 software 렌더로 강제 → 미리보기 정상화. env 는 webview 생성 전에 읽혀야 하므로
// run_with_options() 최상단에서 set (Builder 이전).
//
// flag 는 per-PC (data_root 안) 라 K 의 2PC 운영에서 VM PC 에서만 켜고 메인 PC 는 GPU 가속
// 유지 가능. 토글 변경은 앱 재시작 후 적용.

fn webview_gpu_off_flag_path() -> PathBuf {
    data_root().join("webview-gpu-off.flag")
}

#[tauri::command]
fn get_webview_gpu_off() -> bool {
    webview_gpu_off_flag_path().exists()
}

#[tauri::command]
fn set_webview_gpu_off(enabled: bool) -> Result<(), String> {
    let path = webview_gpu_off_flag_path();
    if enabled {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("data root 폴더 생성 실패: {}", e))?;
        }
        std::fs::write(&path, b"1")
            .map_err(|e| format!("GPU-off 플래그 작성 실패: {}", e))?;
    } else if path.exists() {
        std::fs::remove_file(&path)
            .map_err(|e| format!("GPU-off 플래그 삭제 실패: {}", e))?;
    }
    Ok(())
}

// ────────── Phase 25 (v0.5.11) — Portable data dir ──────────
//
// data-pointer.txt 를 통해 K 가 데이터 폴더를 자유롭게 선택하게 한다.
// 마이그레이션은 모든 데이터 (DB / .backups / cwd / logs / sentinel) 를 통째로 이동.

#[derive(serde::Serialize)]
struct DataDirInfo {
    /// 현재 데이터 폴더 절대 경로
    data_root: String,
    /// install_dir/data-pointer.txt 절대 경로 (없을 수 있음)
    pointer_path: Option<String>,
    /// pointer 파일 존재 여부 (없으면 fallback 동작 중)
    pointer_exists: bool,
    /// install 디렉토리 절대 경로
    install_dir: Option<String>,
    /// 추천 default 데이터 폴더 (install_dir/../data) — UI 가 [기본값으로] 버튼에 사용
    default_data_dir: Option<String>,
    /// 데이터 폴더 자체가 실제 존재하는지
    data_root_exists: bool,
    /// SQLite DB 경로 (data_root/conversations.db)
    db_path: String,
    /// DB 파일 존재 여부
    db_exists: bool,
}

fn default_data_dir_for(install: &PathBuf) -> PathBuf {
    install.parent().map(|p| p.join("data")).unwrap_or_else(|| install.join("data"))
}

#[tauri::command]
fn get_data_dir_info() -> Result<DataDirInfo, String> {
    let install = install_dir();
    let pointer = data_pointer_path();
    let root = data_root();
    let db = root.join("conversations.db");
    Ok(DataDirInfo {
        data_root: root.display().to_string(),
        pointer_path: pointer.as_ref().map(|p| p.display().to_string()),
        pointer_exists: pointer.as_ref().map(|p| p.exists()).unwrap_or(false),
        install_dir: install.as_ref().map(|p| p.display().to_string()),
        default_data_dir: install.as_ref().map(|p| default_data_dir_for(p).display().to_string()),
        data_root_exists: root.exists(),
        db_path: db.display().to_string(),
        db_exists: db.exists(),
    })
}

/// X-4 스케줄러 하트비트용 — K-Personal MCP 의 personal.db 절대 경로 반환.
/// schedules 테이블이 사는 곳. resolve_kpersonal_mcp_server() 와 동일 우선순위로
/// server.py 를 찾아 그 부모/data/personal.db 를 가리킨다 (personal_db.py 의 DB_PATH 와 일치).
/// 파일이 아직 없어도 경로는 반환 (첫 db_schedule_* 호출 시 MCP 가 자동 생성).
#[tauri::command]
fn get_personal_db_path() -> Result<String, String> {
    let server = resolve_kpersonal_mcp_server()?;
    let mcp_root = server
        .parent()
        .ok_or_else(|| "server.py 부모 폴더 해석 실패".to_string())?;
    let db = mcp_root.join("data").join("personal.db");
    Ok(db.display().to_string())
}

/// X-4 스케줄러 하트비트 로그 — `<data_root>/schedule-heartbeat.log` 에 한 줄 append.
/// 프론트가 가독성 있는 로컬시각 포함 라인을 만들어 넘긴다. 실패해도 앱 안 죽임.
#[tauri::command]
fn append_schedule_log(line: String) -> Result<(), String> {
    let root = data_root();
    let _ = std::fs::create_dir_all(&root);
    let path = root.join("schedule-heartbeat.log");
    // 로테이션 — 2026-10-07 실측으로 이 파일이 로테이션 없이 7MB/76,902줄까지 자랐다.
    // 기존 로그는 지우지 않고 `.1` 로 밀어 보존한다(진단 근거).
    rotate_log_if_needed(&path, 5 * 1024 * 1024, 3);
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("schedule-heartbeat.log 열기 실패: {}", e))?;
    writeln!(f, "{}", line).map_err(|e| format!("로그 작성 실패: {}", e))?;
    Ok(())
}

/// v0.7.57 — 자동 이어가기 판정 로그 — `<data_root>/auto-continue.log` 에 한 줄 append.
/// WAIT(확인 사유로 대기) / CONTINUE(주입) / LIMIT(연속 한도) 를 남겨 사후 검증 근거로 쓴다.
#[tauri::command]
fn append_auto_continue_log(line: String) -> Result<(), String> {
    let root = data_root();
    let _ = std::fs::create_dir_all(&root);
    let path = root.join("auto-continue.log");
    rotate_log_if_needed(&path, 2 * 1024 * 1024, 3);
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("auto-continue.log 열기 실패: {}", e))?;
    writeln!(f, "{}", line).map_err(|e| format!("로그 작성 실패: {}", e))?;
    Ok(())
}

/// v0.7.57 — 릴리즈 후 자동 설치: 요청 파일 `<data_root>/auto-update-request.json` 읽기.
/// 없으면 None. 판정·설치는 프론트(src/autoUpdate.ts + 인앱 업데이터 서명 검증)가 한다.
#[tauri::command]
fn auto_update_request_read() -> Result<Option<String>, String> {
    let path = data_root().join("auto-update-request.json");
    if !path.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(&path)
        .map(Some)
        .map_err(|e| format!("auto-update-request.json 읽기 실패: {}", e))
}

/// v0.7.57 — 자동 설치 종료 기록. `result_json` 을 `<data_root>/auto-update.done.json` 에 쓰고
/// (tmp → rename), 요청 파일을 지우고, `auto-update.log` 에 한 줄 남긴다.
/// done 파일은 에이전트의 task-watch 감시 대상이다 (설치 후 검증 이어가기).
#[tauri::command]
fn auto_update_finish(result_json: String, log_line: String) -> Result<(), String> {
    let root = data_root();
    let _ = std::fs::create_dir_all(&root);
    let done = root.join("auto-update.done.json");
    let tmp = root.join("auto-update.done.json.tmp");
    std::fs::write(&tmp, result_json.as_bytes())
        .map_err(|e| format!("auto-update.done.json.tmp 쓰기 실패: {}", e))?;
    std::fs::rename(&tmp, &done).map_err(|e| format!("auto-update.done.json 교체 실패: {}", e))?;
    let req = root.join("auto-update-request.json");
    if req.exists() {
        std::fs::remove_file(&req).map_err(|e| format!("auto-update-request.json 삭제 실패: {}", e))?;
    }
    let log = root.join("auto-update.log");
    rotate_log_if_needed(&log, 1024 * 1024, 3);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&log) {
        let _ = writeln!(f, "{}", log_line);
    }
    Ok(())
}

/// v0.7.57 — 자동 설치 진행 로그만 남김 (대기·설치 시작 등). 실패해도 앱 안 죽임.
#[tauri::command]
fn auto_update_log(line: String) -> Result<(), String> {
    let root = data_root();
    let _ = std::fs::create_dir_all(&root);
    let log = root.join("auto-update.log");
    rotate_log_if_needed(&log, 1024 * 1024, 3);
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log)
        .map_err(|e| format!("auto-update.log 열기 실패: {}", e))?;
    writeln!(f, "{}", line).map_err(|e| format!("로그 작성 실패: {}", e))?;
    Ok(())
}

// ─────────────────────────────────────────────────────────────────────────
// task-watch (v0.7.17) — 장기 분리작업 완료 자동 이어가기.
//
// 배경: KDA 는 Claude 를 `claude -p`(단발성)로 spawn 하므로 에이전트가 turn 안에서
// 띄운 감시자는 세션 경계에서 죽는다(pitfall_background_killed_on_session_boundary).
// 그래서 "빌드/OCR 등 장기 분리작업이 끝나면 에이전트가 혼자 이어가기"가 신뢰성 있게 안 됐다.
//
// 해결: 마커 파일 폴더 `~/.kda/task-watch/*.json` 를 KDA 상주 프로세스(프론트 하트비트)가
// 폴링한다. claude -p 프로세스와 완전히 무관하게 산다. 조건(감시대상 파일 존재 / PID 종료 /
// timeout) 충족 시 프론트가 해당 conversation 에 새 turn 을 주입 → 에이전트가 깨어나 이어감.
// 스케줄러 하트비트(X-4)와 동형이며, time 기반 대신 조건 기반이라는 점만 다르다.
//
// 마커 JSON 스키마(에이전트가 Write/Bash 로 생성):
//   {
//     "id":            "빌드감시-abc123",         // 파일명 stem 과 동일 권장. clear 시 사용.
//     "conversationId":"<env KDA_CONVERSATION_ID 값>",  // 넣으면 원래 창으로, 비면 전용 ⏳ conv 폴백
//     "title":         "5080 빌드 감시",
//     "prompt":        "빌드가 끝났습니다. 결과를 확인하고 이어서 진행하세요.",
//     "watch":         { "type": "file", "path": "C:\\...\\build.done" },  // 존재하면 발화
//                    // 또는 { "type": "pid", "pid": 12345 }               // 종료하면 발화
//     "createdAt":     "2026-07-20T10:00:00.000Z",
//     "timeoutMs":     3600000                     // 생략 가능. 초과 시 timeout 상태로 발화
//   }
// 참고: PID 감시는 PID 재사용(pitfall_sigilfall_keeper_pid_reuse_completed_job) 위험이 있어
// 가능하면 `.done` 마커 파일 방식을 권장. timeoutMs 는 항상 안전망으로 두는 것이 좋다.

/// task-watch 마커 폴더: `~/.kda/task-watch` (USERPROFILE 우선, HOME 폴백).
fn task_watch_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .ok()
        .or_else(|| std::env::var("HOME").ok())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    home.join(".kda").join("task-watch")
}

/// 마커 id 안전성 검사 — 경로 구분자/상위참조 차단 (clear 시 임의 파일 삭제 방지).
fn sanitize_watch_id(id: &str) -> Option<String> {
    if id.is_empty() || id.len() > 200 {
        return None;
    }
    if id.contains('/') || id.contains('\\') || id.contains("..") || id.contains(':') {
        return None;
    }
    Some(id.to_string())
}

#[cfg(windows)]
fn pid_alive(pid: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };
    if pid == 0 {
        return false;
    }
    unsafe {
        match OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            Ok(h) if !h.is_invalid() => {
                let r = WaitForSingleObject(h, 0);
                let _ = CloseHandle(h);
                // WAIT_TIMEOUT → 아직 signaled 안 됨 = 살아있음. WAIT_OBJECT_0 → 종료.
                r == WAIT_TIMEOUT
            }
            // Access denied/unknown is not proof of exit. ERROR_INVALID_PARAMETER means no such PID.
            Err(e) => e.code().0 as u32 != 0x80070057,
            _ => true,
        }
    }
}

#[cfg(not(windows))]
fn pid_alive(_pid: u32) -> bool {
    true
}

/// 마커 하나의 조건을 평가해 상태 문자열을 반환. 발화 아니면 None.
fn eval_watch(marker: &serde_json::Value, now_ms: i64) -> Option<(String, String)> {
    if let Some(done) = eval_watch_condition(marker) { return Some(done); }
    // 완료 조건을 먼저 검사한 뒤, 미충족이면 timeout 안전망을 평가한다.
    // ★ timeout 기준점: `run` 을 띄웠다면 **실제 시작 시각**이 기준이다.
    // createdAt 을 쓰면 startAt 예약 대기 시간까지 타이머에 포함돼 "시작도 전에 timeout" 이
    // 난다(pitfall_taskwatch_stale_createdat_false_timeout).
    //
    // 기준점 계산을 timeoutMs 검사보다 **위로** 뺀 이유: sidecar/test-task-watch.mjs 가
    // `/timeoutMs[\s\S]{0,500}"timeout"/` 로 소스를 정규식 검사한다. 사이에 코드를 끼우면
    // 동작이 멀쩡해도 게이트가 깨진다(pitfall_kda_test_signature_brittleness).
    let run_started_ms = marker
        .get("run")
        .and_then(|r| r.get("startedAtMs"))
        .and_then(|v| v.as_i64());
    let base_label = if run_started_ms.is_some() {
        "run.startedAt"
    } else {
        "createdAt"
    };
    let base_ms = run_started_ms.or_else(|| {
        marker
            .get("createdAt")
            .and_then(|v| v.as_str())
            .and_then(|c| parse_iso_ms(c).ok())
    });
    if let Some(timeout_ms) = marker.get("timeoutMs").and_then(|v| v.as_i64()) {
        if timeout_ms > 0 && base_ms.is_some_and(|b| now_ms - b >= timeout_ms) {
            return Some((
                "timeout".to_string(),
                format!("timeoutMs={}ms 초과 (기준={})", timeout_ms, base_label),
            ));
        }
    }

    None
}

fn eval_watch_condition(marker: &serde_json::Value) -> Option<(String, String)> {
    let watch = marker.get("watch")?;
    let wtype = watch.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match wtype {
        "file" => {
            let p = watch.get("path").and_then(|v| v.as_str())?;
            if std::path::Path::new(p).exists() {
                return Some(("fired".to_string(), format!("파일 존재: {}", p)));
            }
            None
        }
        "pid" => {
            let pid = watch.get("pid").and_then(|v| v.as_u64())? as u32;
            if !pid_alive(pid) {
                return Some(("fired".to_string(), format!("PID {} 종료", pid)));
            }
            None
        }
        _ => None,
    }
}

/// 아주 관대한 ISO-8601 → epoch ms 파서 (외부 크레이트 없이).
/// `2026-07-20T10:00:00.000Z` / `...+09:00` 형태를 처리. 실패 시 Err.
fn parse_iso_ms(s: &str) -> Result<i64, String> {
    let s = s.trim();
    // 날짜/시간 분리
    let (date, rest) = s.split_once(['T', ' ']).ok_or("no time separator")?;
    let dparts: Vec<&str> = date.split('-').collect();
    if dparts.len() != 3 {
        return Err("bad date".into());
    }
    let year: i64 = dparts[0].parse().map_err(|_| "year")?;
    let month: i64 = dparts[1].parse().map_err(|_| "month")?;
    let day: i64 = dparts[2].parse().map_err(|_| "day")?;

    // 타임존 오프셋 추출
    let mut tz_offset_min: i64 = 0;
    let mut time_str = rest.to_string();
    if let Some(stripped) = time_str.strip_suffix('Z') {
        time_str = stripped.to_string();
    } else if let Some(idx) = time_str.rfind(['+', '-']) {
        // 시간 파트 내 ':' 이후에 오는 부호만 오프셋 (밀리초 소수점 뒤)
        if idx > 0 {
            let (t, off) = time_str.split_at(idx);
            let sign = if off.starts_with('-') { -1 } else { 1 };
            let off = &off[1..];
            if let Some((h, m)) = off.split_once(':') {
                let oh: i64 = h.parse().unwrap_or(0);
                let om: i64 = m.parse().unwrap_or(0);
                tz_offset_min = sign * (oh * 60 + om);
            }
            time_str = t.to_string();
        }
    }
    let tparts: Vec<&str> = time_str.split(':').collect();
    if tparts.len() < 2 {
        return Err("bad time".into());
    }
    let hour: i64 = tparts[0].parse().map_err(|_| "hour")?;
    let minute: i64 = tparts[1].parse().map_err(|_| "minute")?;
    let (sec, ms): (i64, i64) = if tparts.len() >= 3 {
        let sp = tparts[2];
        if let Some((sec_s, frac_s)) = sp.split_once('.') {
            let sec: i64 = sec_s.parse().map_err(|_| "sec")?;
            let frac = format!("{:0<3}", &frac_s[..frac_s.len().min(3)]);
            let ms: i64 = frac.parse().unwrap_or(0);
            (sec, ms)
        } else {
            (sp.parse().map_err(|_| "sec")?, 0)
        }
    } else {
        (0, 0)
    };

    // days-from-civil (Howard Hinnant 알고리즘) → epoch days
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;

    let total = days * 86400 * 1000
        + hour * 3600 * 1000
        + minute * 60 * 1000
        + sec * 1000
        + ms
        - tz_offset_min * 60 * 1000;
    Ok(total)
}

/// task-watch 마커 폴더를 스캔해 발화(fired/timeout) 상태인 마커만 반환.
/// 프론트 하트비트가 폴링 → 발화분을 turn 으로 주입 → task_watch_clear 로 정리.
#[tauri::command]
fn task_watch_scan() -> Result<Vec<serde_json::Value>, String> {
    let _guard = TASK_WATCH_IO.lock().map_err(|e| e.to_string())?;
    let dir = task_watch_dir();
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
        return Ok(vec![]);
    }
    let now_ms = current_unix_ms();
    let mut fired: Vec<serde_json::Value> = Vec::new();
    let entries = match std::fs::read_dir(&dir) {
        Ok(e) => e,
        Err(e) => return Err(format!("task-watch 폴더 읽기 실패: {}", e)),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let raw = match std::fs::read_to_string(&path) {
            Ok(s) => s,
            Err(_) => continue,
        };
        // BOM 허용 파싱 + 손상 마커는 **격리하고 로그를 남긴다**(조용한 방치 금지).
        let mut marker: serde_json::Value = match parse_marker_json(&raw) {
            Ok(v) => v,
            Err(e) => {
                quarantine_invalid_marker(&path, &e.to_string());
                continue;
            }
        };

        let stem_for_run = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let run_id = marker
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or(&stem_for_run)
            .to_string();

        // ── v0.7.45 task-run ──
        // `run` 블록 처리를 **_delivery 백오프보다 먼저** 둔다. 전달 재시도 대기 때문에
        // 실행 자체가 굶으면 안 된다(pitfall_taskwatch_deferred_head_starves_queue_20260928 계열).
        let run_note = match if marker.get("_delivery").is_some() { RunGate::NotApplicable } else { process_run_block(&mut marker, &path, &run_id, now_ms) } {
            RunGate::NotApplicable => None,
            RunGate::Waiting => continue, // 예약 대기 / 실행 실패 → 이번 스캔에서 발화 평가 안 함
            RunGate::Active(note) => note,
        };

        let mut delivery = task_watch_recovery::view(&marker, now_ms, task_watch_session());
        let resolvable = matches!(delivery["state"].as_str(), Some("blocked" | "exhausted"));
        if delivery["state"] == "claimed" { continue; }
        let mut observation = eval_watch(&marker, now_ms);
        if delivery["state"] == "result_ready" {
            observation = Some(("result_ready".into(), "저장된 완료 응답을 복구합니다 (모델 재호출 없음)".into()));
        } else if let Some(reason) = task_watch_recovery::observation_block(&marker,
            observation.as_ref().is_some_and(|(status, _)| status == "timeout"), pid_alive) {
            if marker.get("_delivery").is_some() || observation.is_some() {
                delivery["state"] = serde_json::json!("held");
                delivery["reason"] = serde_json::json!(reason);
                observation = Some(("held".into(), reason.into()));
            }
        }
        if let Some((_, note)) = observation.as_mut() {
            if let Some(watch) = marker.get("watch") { note.push_str(&format!(" / 현재 감시 대상: {}", watch)); }
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let id = marker
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or(&stem)
            .to_string();
        if let Some((mut status, note)) = observation {
            if matches!(delivery["state"].as_str(), Some("blocked" | "exhausted" | "held")) { status = "held".into(); }
            // run 경고(.done 선존재 / 고아 pid)가 있으면 주입될 turn 문구에 그대로 실어 보낸다.
            let note = match &run_note {
                Some(w) => format!("{} / {}", note, w),
                None => note,
            };
            fired.push(serde_json::json!({
                "id": id,
                "file": stem,
                "conversationId": marker.get("conversationId").and_then(|v| v.as_str())
                    .or_else(|| marker.get("_delivery").and_then(|v| v.get("conversationId")).and_then(|v| v.as_str())),
                "title": marker.get("title").and_then(|v| v.as_str()).unwrap_or("작업 감시"),
                "prompt": marker.get("prompt").and_then(|v| v.as_str()).unwrap_or(""),
                "status": status,
                "note": note,
                "delivery": delivery,
                "resolvable": resolvable,
            }));
        }
    }
    Ok(fired)
}

/// 발화 처리 끝난(또는 취소할) 마커 삭제. id 는 파일명 stem.
fn task_watch_marker_path(file: &str) -> Result<PathBuf, String> {
    let safe = sanitize_watch_id(file).ok_or_else(|| format!("invalid watch file: {}", file))?;
    Ok(task_watch_dir().join(format!("{}.json", safe)))
}

fn read_task_watch_marker(path: &Path) -> Result<serde_json::Value, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("task-watch marker read failed {}: {}", path.display(), e))?;
    // scan 과 동일하게 BOM 허용 — 한쪽만 고치면 claim/ack 경로에서 또 깨진다.
    parse_marker_json(&raw)
        .map_err(|e| format!("task-watch marker JSON invalid {}: {}", path.display(), e))
}

fn write_task_watch_marker(path: &Path, marker: &serde_json::Value) -> Result<(), String> {
    task_watch_recovery::write(path, marker)
}

static TASK_WATCH_IO: std::sync::Mutex<()> = std::sync::Mutex::new(());
static TASK_WATCH_SESSION: OnceLock<String> = OnceLock::new();
fn task_watch_session() -> &'static str {
    TASK_WATCH_SESSION.get_or_init(|| uuid::Uuid::new_v4().to_string())
}
fn task_watch_claim_marker(path: &Path, turn_id: &str, conversation_id: &str) -> Result<(), String> {
    let marker = read_task_watch_marker(path)?;
    // The scan may be stale after asynchronous history/settings reads. Recheck before any model call.
    let observation = eval_watch(&marker, current_unix_ms());
    if let Some(reason) = task_watch_recovery::observation_block(&marker,
        observation.as_ref().is_some_and(|(status, _)| status == "timeout"), pid_alive) { return Err(reason.into()); }
    task_watch_recovery::claim(path, turn_id, conversation_id, current_unix_ms(), task_watch_session())
}
#[tauri::command]
fn task_watch_claim(file: String, turn_id: String, conversation_id: String) -> Result<(), String> {
    let _guard = TASK_WATCH_IO.lock().map_err(|e| e.to_string())?;
    task_watch_claim_marker(&task_watch_marker_path(&file)?, &turn_id, &conversation_id)
}
fn task_watch_ack_marker(path: &Path, turn_id: &str) -> Result<(), String> {
    task_watch_recovery::ack(path, turn_id)
}
#[tauri::command]
fn task_watch_ack(file: String, turn_id: String) -> Result<(), String> {
    let _guard = TASK_WATCH_IO.lock().map_err(|e| e.to_string())?;
    task_watch_ack_marker(&task_watch_marker_path(&file)?, &turn_id)
}
fn task_watch_release_marker(path: &Path, turn_id: &str, error: &str) -> Result<serde_json::Value, String> {
    task_watch_recovery::release(path, turn_id, error, current_unix_ms())
}
#[tauri::command]
fn task_watch_release(file: String, turn_id: String, error: String) -> Result<serde_json::Value, String> {
    let _guard = TASK_WATCH_IO.lock().map_err(|e| e.to_string())?;
    task_watch_release_marker(&task_watch_marker_path(&file)?, &turn_id, &error)
}
fn task_watch_archive_dir() -> PathBuf {
    task_watch_dir().join("archive").join("resolved")
}
/// K pressed "확인 완료" on a held delivery: archive (never delete) so the banner clears.
#[tauri::command]
fn task_watch_resolve(file: String, reason: String) -> Result<String, String> {
    let _guard = TASK_WATCH_IO.lock().map_err(|e| e.to_string())?;
    let dest = task_watch_recovery::resolve(&task_watch_marker_path(&file)?, &task_watch_archive_dir(), &reason, current_unix_ms(), task_watch_session())?;
    task_watch_log_line(&format!("RESOLVE task-watch \"{}\" reason={} archived={}", file, reason, dest.display()));
    Ok(dest.display().to_string())
}
/// Auto-resume took over an interrupted watch turn; its review-held marker is no longer actionable.
#[tauri::command]
fn task_watch_resolve_turn(turn_id: String, reason: String) -> Result<Vec<String>, String> {
    let _guard = TASK_WATCH_IO.lock().map_err(|e| e.to_string())?;
    let done = task_watch_recovery::resolve_interrupted_turn(&task_watch_dir(), &task_watch_archive_dir(), &turn_id, &reason, current_unix_ms(), task_watch_session())?;
    for d in &done { task_watch_log_line(&format!("RESOLVE task-watch turn={} reason={} archived={}", turn_id, reason, d)); }
    Ok(done)
}
#[tauri::command]
fn task_watch_record_result(file: String, turn_id: String, text: String) -> Result<(), String> {
    let _guard = TASK_WATCH_IO.lock().map_err(|e| e.to_string())?;
    task_watch_recovery::record_result(&task_watch_marker_path(&file)?, &turn_id, &text, current_unix_ms())
}

#[cfg(test)]
mod task_watch_capacity_tests {
    use super::*;
    fn fixture() -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("kda-watch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let done = dir.join("work.done");
        std::fs::write(&done, "complete").unwrap();
        let path = dir.join("watch.json");
        write_task_watch_marker(&path, &serde_json::json!({"id":"watch","conversationId":"chat", "watch":{"type":"file","path":done},"createdAt":"2020-01-01T00:00:00Z","timeoutMs":1})).unwrap();
        (path, done)
    }
    #[test]
    fn task_watch_capacity_result_lifecycle_with_real_files() {
        let (path, _) = fixture();
        assert_eq!(eval_watch(&read_task_watch_marker(&path).unwrap(), current_unix_ms()).unwrap().0, "fired");
        task_watch_claim_marker(&path, "one", "chat").unwrap();
        let d = task_watch_release_marker(&path, "one", "Selected model is at capacity").unwrap();
        assert_eq!(d["state"], "retry_wait");
        assert!(task_watch_claim_marker(&path, "early", "chat").is_err());
        let mut m = read_task_watch_marker(&path).unwrap();
        m["_delivery"]["nextAttemptAt"] = serde_json::json!(0);
        write_task_watch_marker(&path, &m).unwrap();
        task_watch_claim_marker(&path, "two", "chat").unwrap();
        task_watch_recovery::record_result(&path, "two", "completed result", current_unix_ms()).unwrap();
        assert_eq!(task_watch_recovery::view(&read_task_watch_marker(&path).unwrap(), current_unix_ms(), "restart")["state"], "result_ready");
        task_watch_ack_marker(&path, "two").unwrap();
        task_watch_ack_marker(&path, "two").unwrap();
        assert!(task_watch_claim_marker(&path, "duplicate", "chat").is_err());
    }
    #[test]
    fn task_watch_marker_renamed_by_its_own_turn_does_not_block_stop() {
        let (path, _) = fixture();
        task_watch_claim_marker(&path, "one", "chat").unwrap();
        std::fs::rename(&path, path.with_extension("handled-in-running-turn")).unwrap();
        let d = task_watch_release_marker(&path, "one", "사용자가 정지함").unwrap();
        assert_eq!(d["state"], "gone");
        task_watch_recovery::record_result(&path, "one", "final text", current_unix_ms()).unwrap();
        task_watch_ack_marker(&path, "one").unwrap();
        assert!(!path.exists(), "a missing marker is never recreated");
        // A marker that exists but cannot be parsed is still an error.
        std::fs::write(&path, "not json").unwrap();
        assert!(task_watch_release_marker(&path, "one", "x").is_err());
    }
    #[test]
    fn task_watch_claim_rechecks_disappeared_completion() {
        let (path, done) = fixture();
        task_watch_claim_marker(&path, "one", "chat").unwrap();
        task_watch_release_marker(&path, "one", "ECONNRESET").unwrap();
        let mut m = read_task_watch_marker(&path).unwrap();
        m["_delivery"]["nextAttemptAt"] = serde_json::json!(0);
        write_task_watch_marker(&path, &m).unwrap();
        std::fs::remove_file(done).unwrap(); // this test's private fixture only
        assert_eq!(task_watch_claim_marker(&path, "two", "chat").unwrap_err(), "watch-condition-missing");
    }
    #[test]
    #[cfg(windows)]
    fn task_watch_live_producer_is_not_restarted_or_consumed() {
        let (path, _) = fixture();
        let mut m = read_task_watch_marker(&path).unwrap();
        m["run"] = serde_json::json!({"startedAt":"already-started", "pid":std::process::id()});
        write_task_watch_marker(&path, &m).unwrap();
        assert_eq!(task_watch_claim_marker(&path, "one", "chat").unwrap_err(), "producer-still-running");
        assert_eq!(read_task_watch_marker(&path).unwrap()["run"], m["run"]);
    }
}

#[tauri::command]
fn task_watch_clear(id: String) -> Result<(), String> {
    let _guard = TASK_WATCH_IO.lock().map_err(|e| e.to_string())?;
    let safe = sanitize_watch_id(&id).ok_or_else(|| format!("잘못된 watch id: {}", id))?;
    let path = task_watch_dir().join(format!("{}.json", safe));
    match std::fs::remove_file(&path) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()), // 이미 없음 = OK
        Err(e) => Err(format!("마커 삭제 실패 {}: {}", path.display(), e)),
    }
}

/// task-watch 하트비트 로그 — `<data_root>/task-watch.log` 에 한 줄 append.
#[tauri::command]
fn task_watch_log(line: String) -> Result<(), String> {
    let root = data_root();
    let _ = std::fs::create_dir_all(&root);
    let path = root.join("task-watch.log");
    rotate_log_if_needed(&path, 5 * 1024 * 1024, 3);
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("task-watch.log 열기 실패: {}", e))?;
    // 프론트는 이미 로컬시각을 붙여 넘긴다 — 여기서 또 붙이지 않는다.
    writeln!(f, "{}", line).map_err(|e| format!("로그 작성 실패: {}", e))?;
    Ok(())
}

// ─────────────────────────────────────────────────────────────────────────
// v0.7.45 — task-run: 장기작업 "띄우기"까지 KDA 가 담당 (Windows 작업 스케줄러 대체)
//
// 마커에 `run` 블록이 있으면 task_watch_scan 이 **detached 로 직접 실행**하고 pid/startedAt 을
// 마커에 기록한다. 그 뒤는 기존 `watch` 로직이 그대로 완료를 감시한다. 작업 스케줄러가 주던
// 세 가지(예약 시각 / 실행 / 프로세스 트리 바깥)를 전부 대체한다.
//
//   "run": {
//     "exe": "py",
//     "args": ["-3", "-X", "utf8", "C:\\...\\runner.py"],
//     "cwd": "C:\\...",                      // 생략 가능
//     "env": { "PYTHONUTF8": "1" },          // 생략 가능
//     "stdoutLog": "C:\\...\\launch.log",    // 생략 가능 (없으면 출력 버림)
//     // ⚠ stdoutLog 는 **실제 exe**(py/node/where 등)의 출력만 잡힌다. `cmd` 내장명령
//     //    (copy/echo 등)은 콘솔 없는 DETACHED_PROCESS 에서 메시지를 쓰지 않는다 — 2026-10-07 실측.
//     //    cmd 로 뭔가 로깅하려면 자식 쪽에서 직접 `> 파일` 리다이렉트를 하게 만들어야 한다.
//     "startAt": "2026-10-08T09:00:00"       // 생략 가능 = 즉시 실행
//   }
//
// 설계 근거(2026-10-07 실측): KDA 는 job object 안에서 돌지만 자손이 job 밖으로 나갈 수 있다.
// 다만 job 이 breakaway 를 금지하면 CreateProcess 가 ERROR_ACCESS_DENIED 로 **실패**하므로
// breakaway 포함 → 실패 시 breakaway 제외로 재시도하는 2단 폴백을 쓴다
// (`pitfall_work_v138_guard_must_use_fallback_not_continue`). 어느 경로로 떴는지 로그에 남긴다.

/// 로그 로테이션 — 상한 초과 시 `<name>.1` … `<name>.{keep}` 으로 밀어낸다.
/// 기존 로그는 **삭제하지 않고** 뒤로 밀기만 한다(진단 증거 보존).
fn rotate_log_if_needed(path: &Path, max_bytes: u64, keep: usize) {
    let too_big = std::fs::metadata(path)
        .map(|m| m.len() > max_bytes)
        .unwrap_or(false);
    if !too_big {
        return;
    }
    let as_n = |n: usize| -> PathBuf {
        let mut p = path.as_os_str().to_os_string();
        p.push(format!(".{}", n));
        PathBuf::from(p)
    };
    let _ = std::fs::remove_file(as_n(keep));
    for n in (1..keep).rev() {
        let _ = std::fs::rename(as_n(n), as_n(n + 1));
    }
    let _ = std::fs::rename(path, as_n(1));
}

/// 내부용 task-watch 로그 — `task_watch_log` 커맨드와 Rust 내부가 같은 파일을 공유한다.
fn task_watch_log_line(line: &str) {
    let root = data_root();
    let _ = std::fs::create_dir_all(&root);
    let path = root.join("task-watch.log");
    rotate_log_if_needed(&path, 5 * 1024 * 1024, 3);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "[{}] {}", chrono_lite_now(), line);
    }
}

/// 마커 JSON 파싱 — **BOM 허용**. PowerShell `Set-Content -Encoding utf8` 이 쓴 마커는
/// UTF-8 BOM 이 붙어 `serde_json::from_str` 이 실패한다. 2026-10-07 좀비 마커 12건 중 9건이
/// 이 원인이었다(`pitfall_ps51_set_content_encoding_utf8_writes_bom_breaks_json_parsers`).
fn parse_marker_json(raw: &str) -> Result<serde_json::Value, serde_json::Error> {
    serde_json::from_str(strip_bom(raw).trim_start())
}

/// 손상 마커 격리 — 조용히 건너뛰면 영원히 방치된다(실측: 43~78일 좀비 12건).
/// `~/.kda/task-watch/invalid/` 로 옮기고 `MARKER-INVALID` 를 로그에 남긴다.
fn quarantine_invalid_marker(path: &Path, reason: &str) {
    let dir = task_watch_dir().join("invalid");
    let _ = std::fs::create_dir_all(&dir);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_string();
    let dest = dir.join(format!("{}-{}.json", stem, current_unix_ms()));
    match std::fs::rename(path, &dest) {
        Ok(_) => task_watch_log_line(&format!(
            "MARKER-INVALID \"{}\" reason={} → invalid/{}",
            stem,
            reason.chars().take(200).collect::<String>(),
            dest.file_name().and_then(|s| s.to_str()).unwrap_or("?")
        )),
        Err(e) => task_watch_log_line(&format!(
            "MARKER-INVALID \"{}\" reason={} 격리실패={}",
            stem,
            reason.chars().take(200).collect::<String>(),
            e
        )),
    }
}

/// `run` 처리 결과.
enum RunGate {
    /// `run` 없음 — 기존 동작 그대로.
    NotApplicable,
    /// 아직 실행 시각(startAt) 전 — 이번 스캔에서 이 마커는 **건드리지 않는다**.
    Waiting,
    /// 실행 중/실행 완료 상태. 경고가 있으면 발화 note 에 덧붙인다.
    Active(Option<String>),
}

/// `run.exe` 안전성 — 셸을 거치지 않으므로 메타문자는 의미가 없지만,
/// 실수로 `"cmd /c foo & bar"` 처럼 한 줄을 통째로 넣는 것을 막는다.
fn run_exe_is_sane(exe: &str) -> bool {
    !exe.trim().is_empty()
        && exe.len() <= 400
        && !exe.contains('&')
        && !exe.contains('|')
        && !exe.contains('>')
        && !exe.contains('<')
        && !exe.contains('\n')
        && !exe.contains('\r')
}

/// detached 로 실제 spawn. 성공 시 (pid, 사용한 플래그 설명) 반환.
#[cfg(windows)]
fn spawn_detached(
    exe: &str,
    args: &[String],
    cwd: Option<&str>,
    envs: &[(String, String)],
    stdout_log: Option<&str>,
) -> Result<(u32, &'static str), String> {
    use std::os::windows::process::CommandExt;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let build = |flags: u32| -> Result<std::process::Command, String> {
        // ★ 셸 문자열 보간 없음 — exe + args 배열로만 실행한다.
        //   (pitfall_powershell_native_arg_quote / pitfall_bash_heredoc_collapses_backslash)
        let mut cmd = std::process::Command::new(exe);
        cmd.args(args);
        if let Some(d) = cwd {
            cmd.current_dir(d);
        }
        for (k, v) in envs {
            cmd.env(k, v);
        }
        cmd.stdin(Stdio::null());
        match stdout_log {
            Some(p) => {
                if let Some(parent) = Path::new(p).parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let f = OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(p)
                    .map_err(|e| format!("stdoutLog 열기 실패 {}: {}", p, e))?;
                let f2 = f
                    .try_clone()
                    .map_err(|e| format!("stdoutLog 핸들 복제 실패: {}", e))?;
                cmd.stdout(Stdio::from(f));
                cmd.stderr(Stdio::from(f2));
            }
            None => {
                cmd.stdout(Stdio::null());
                cmd.stderr(Stdio::null());
            }
        }
        cmd.creation_flags(flags);
        Ok(cmd)
    };

    let with_breakaway = DETACHED_PROCESS
        | CREATE_NEW_PROCESS_GROUP
        | CREATE_NO_WINDOW
        | CREATE_BREAKAWAY_FROM_JOB;
    let without_breakaway = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW;

    // 1차: breakaway 포함 (앱 종료/job 일괄종료에도 살아남게)
    match build(with_breakaway)?.spawn() {
        Ok(child) => Ok((child.id(), "detached+breakaway")),
        Err(e1) => {
            // job 이 breakaway 를 금지하면 ERROR_ACCESS_DENIED(5). 폴백한다.
            task_watch_log_line(&format!(
                "RUN-FALLBACK breakaway 실패({}) → breakaway 없이 재시도",
                e1
            ));
            match build(without_breakaway)?.spawn() {
                Ok(child) => Ok((child.id(), "detached(no-breakaway)")),
                Err(e2) => Err(format!("spawn 실패: breakaway={} / fallback={}", e1, e2)),
            }
        }
    }
}

#[cfg(not(windows))]
fn spawn_detached(
    exe: &str,
    args: &[String],
    cwd: Option<&str>,
    envs: &[(String, String)],
    _stdout_log: Option<&str>,
) -> Result<(u32, &'static str), String> {
    let mut cmd = std::process::Command::new(exe);
    cmd.args(args).stdin(Stdio::null());
    if let Some(d) = cwd {
        cmd.current_dir(d);
    }
    for (k, v) in envs {
        cmd.env(k, v);
    }
    cmd.spawn()
        .map(|c| (c.id(), "spawn"))
        .map_err(|e| format!("spawn 실패: {}", e))
}

/// 마커의 `run` 블록을 평가해 필요하면 실행한다. 마커를 갱신했으면 `*marker` 가 바뀐다.
fn process_run_block(
    marker: &mut serde_json::Value,
    path: &Path,
    id: &str,
    now_ms: i64,
) -> RunGate {
    let run = match marker.get("run") {
        Some(r) if r.is_object() => r.clone(),
        _ => return RunGate::NotApplicable,
    };

    // ── 이미 띄운 마커: 재실행 금지 + 고아 감지 ──
    // (pitfall_launched_duplicate_of_already_running_job / pitfall_done_marker_shared_by_duplicate_launch
    //  / pitfall_taskwatch_duplicate_turn_relaunches_chain)
    if run.get("startedAt").is_some() {
        let done_exists = marker
            .get("watch")
            .and_then(|w| w.get("path"))
            .and_then(|v| v.as_str())
            .map(|p| Path::new(p).exists())
            .unwrap_or(false);
        let pid = run.get("pid").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        if !done_exists && pid != 0 && !pid_alive(pid) && run.get("orphanReportedAt").is_none() {
            // 프로세스는 죽었는데 .done 이 없다 → 중간에 실패한 것. **재실행하지 않고** 보고만 한다.
            marker["run"]["orphanReportedAt"] = serde_json::json!(now_ms);
            let _ = write_task_watch_marker(path, marker);
            task_watch_log_line(&format!(
                "RUN-ORPHAN \"{}\" pid={} 종료했는데 .done 없음 — 재실행하지 않음",
                id, pid
            ));
            return RunGate::Active(Some(format!(
                "⚠ run pid={} 이 .done 없이 종료했습니다(중도 실패 가능). 자동 재실행은 하지 않았습니다",
                pid
            )));
        }
        return RunGate::Active(None);
    }

    // ── 예약 시각 전이면 아무것도 하지 않는다 ──
    // 여기서 Waiting 을 돌려 eval_watch 를 건너뛰게 한다. 그렇지 않으면 대기 중에
    // timeoutMs 가 createdAt 기준으로 흘러 **시작도 전에 timeout 발화**한다
    // (pitfall_taskwatch_stale_createdat_false_timeout).
    if let Some(start_at) = run.get("startAt").and_then(|v| v.as_str()) {
        match parse_iso_ms(start_at) {
            Ok(start_ms) if now_ms < start_ms => return RunGate::Waiting,
            Ok(_) => {}
            Err(e) => {
                task_watch_log_line(&format!(
                    "RUN-BADSTART \"{}\" startAt={} 파싱실패({}) — 즉시 실행으로 처리",
                    id, start_at, e
                ));
            }
        }
    }

    // ── .done 선존재: 띄우면 완료 판정이 즉시 오염된다 → 실행하지 않고 경고를 붙여 발화 ──
    let done_path = marker
        .get("watch")
        .and_then(|w| w.get("path"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    if let Some(done) = done_path {
        if Path::new(&done).exists() {
            marker["run"]["blockedAt"] = serde_json::json!(now_ms);
            marker["run"]["blockedReason"] = serde_json::json!("done-preexists");
            let _ = write_task_watch_marker(path, marker);
            task_watch_log_line(&format!(
                "RUN-BLOCKED \"{}\" .done 이 실행 전부터 존재({}) — 실행하지 않음",
                id, done
            ));
            return RunGate::Active(Some(format!(
                "⚠ run 을 실행하지 않았습니다 — 감시 대상 .done 이 실행 전부터 존재했습니다({}). 이전 실행의 잔존물인지 확인하세요",
                done
            )));
        }
    }

    // ── 실제 실행 ──
    let exe = match run.get("exe").and_then(|v| v.as_str()) {
        Some(e) if run_exe_is_sane(e) => e.to_string(),
        Some(e) => {
            quarantine_invalid_marker(path, &format!("run.exe 부적합: {}", e));
            return RunGate::Waiting;
        }
        None => {
            quarantine_invalid_marker(path, "run.exe 없음");
            return RunGate::Waiting;
        }
    };
    let args: Vec<String> = run
        .get("args")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let cwd = run.get("cwd").and_then(|v| v.as_str()).map(|s| s.to_string());
    let envs: Vec<(String, String)> = run
        .get("env")
        .and_then(|v| v.as_object())
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        })
        .unwrap_or_default();
    let stdout_log = run
        .get("stdoutLog")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    // 같은 틱/다중 인스턴스 중복 실행 방지 — create_new 는 원자적이다.
    // (pitfall_multiple_kda_sessions_race_same_project)
    let lock = task_watch_dir().join(format!("{}.launch.lock", id));
    if OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&lock)
        .is_err()
    {
        task_watch_log_line(&format!("RUN-SKIP \"{}\" launch.lock 선점됨", id));
        return RunGate::Waiting;
    }

    let result = spawn_detached(
        &exe,
        &args,
        cwd.as_deref(),
        &envs,
        stdout_log.as_deref(),
    );
    let _ = std::fs::remove_file(&lock);

    match result {
        Ok((pid, how)) => {
            marker["run"]["startedAt"] = serde_json::json!(chrono_lite_now());
            marker["run"]["startedAtMs"] = serde_json::json!(now_ms);
            marker["run"]["pid"] = serde_json::json!(pid);
            marker["run"]["spawnMode"] = serde_json::json!(how);
            if let Err(e) = write_task_watch_marker(path, marker) {
                // 기록 실패는 치명적이다 — 다음 스캔에서 또 띄울 수 있다.
                task_watch_log_line(&format!(
                    "RUN-WRITEBACK-FAIL \"{}\" pid={} err={} — 중복실행 위험, 마커 격리",
                    id, pid, e
                ));
                quarantine_invalid_marker(path, "run writeback 실패");
                return RunGate::Waiting;
            }
            task_watch_log_line(&format!(
                "RUN-START \"{}\" pid={} mode={} exe={} args={} log={}",
                id,
                pid,
                how,
                exe,
                args.len(),
                stdout_log.as_deref().unwrap_or("-")
            ));
            RunGate::Active(None)
        }
        Err(e) => {
            marker["run"]["lastSpawnError"] = serde_json::json!(e.clone());
            marker["run"]["lastSpawnErrorAt"] = serde_json::json!(now_ms);
            let _ = write_task_watch_marker(path, marker);
            task_watch_log_line(&format!("RUN-FAIL \"{}\" {}", id, e));
            RunGate::Waiting
        }
    }
}

/// 현재 시각을 Unix epoch ms 로. std 만 사용.
fn current_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod task_run_tests {
    use super::*;

    /// BOM 이 붙은 마커도 파싱돼야 한다 — 좀비 마커 12건 중 9건의 실제 원인.
    #[test]
    fn marker_json_tolerates_utf8_bom() {
        let plain = r#"{"id":"x","title":"t"}"#;
        let with_bom = format!("\u{feff}{}", plain);
        assert!(serde_json::from_str::<serde_json::Value>(&with_bom).is_err(),
            "전제 확인: std 파서는 BOM 에서 실패해야 한다 (실패하면 이 테스트가 공허해짐)");
        let v = parse_marker_json(&with_bom).expect("BOM 마커 파싱");
        assert_eq!(v.get("id").and_then(|x| x.as_str()), Some("x"));
    }

    /// startAt 이 미래면 실행하지 않고 Waiting — 그리고 **timeout 도 흐르지 않아야** 한다.
    #[test]
    fn future_start_at_waits_and_does_not_time_out() {
        let dir = std::env::temp_dir().join(format!("kda-task-run-test-{}", current_unix_ms()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let path = dir.join("m.json");
        let now = current_unix_ms();
        let mut marker = serde_json::json!({
            "id": "m",
            "timeoutMs": 1000,
            "createdAt": "2020-01-01T00:00:00.000Z",
            "watch": { "type": "file", "path": dir.join("never.done").to_string_lossy() },
            "run": { "exe": "cmd", "args": [], "startAt": "2999-01-01T00:00:00.000Z" }
        });
        write_task_watch_marker(&path, &marker).expect("write");

        match process_run_block(&mut marker, &path, "m", now) {
            RunGate::Waiting => {}
            _ => panic!("미래 startAt 은 Waiting 이어야 한다"),
        }
        // createdAt 이 2020 이라 createdAt 기준이면 즉시 timeout 이다. scan 은 Waiting 에서
        // continue 하므로 eval_watch 에 도달하지 않는 것이 정상 — 여기서는 기준점 전환만 검증한다.
        marker["run"]["startedAtMs"] = serde_json::json!(now);
        assert!(
            eval_watch(&marker, now).is_none(),
            "run.startedAt 기준이면 아직 timeout 이 아니어야 한다"
        );
        marker["run"]["startedAtMs"] = serde_json::json!(now - 5000);
        let fired = eval_watch(&marker, now).expect("5초 지났으면 timeout");
        assert_eq!(fired.0, "timeout");
        assert!(fired.1.contains("run.startedAt"), "기준점이 로그에 드러나야 한다: {}", fired.1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// `.done` 이 실행 전부터 있으면 띄우지 않고 경고를 반환한다(완료 오판 방지).
    #[test]
    fn preexisting_done_blocks_launch() {
        let dir = std::env::temp_dir().join(format!("kda-task-run-blk-{}", current_unix_ms()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let done = dir.join("already.done");
        std::fs::write(&done, b"x").expect("done");
        let path = dir.join("m.json");
        let mut marker = serde_json::json!({
            "id": "m",
            "watch": { "type": "file", "path": done.to_string_lossy() },
            "run": { "exe": "cmd", "args": ["/c", "exit"] }
        });
        write_task_watch_marker(&path, &marker).expect("write");
        match process_run_block(&mut marker, &path, "m", current_unix_ms()) {
            RunGate::Active(Some(note)) => assert!(note.contains(".done")),
            _ => panic!("경고와 함께 Active 여야 한다"),
        }
        assert!(marker["run"].get("startedAt").is_none(), "실행되지 않아야 한다");
        assert_eq!(
            marker["run"].get("blockedReason").and_then(|v| v.as_str()),
            Some("done-preexists")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 이미 startedAt 이 있으면 절대 재실행하지 않는다.
    #[test]
    fn already_started_never_relaunches() {
        let dir = std::env::temp_dir().join(format!("kda-task-run-dup-{}", current_unix_ms()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let path = dir.join("m.json");
        let mut marker = serde_json::json!({
            "id": "m",
            "watch": { "type": "file", "path": dir.join("x.done").to_string_lossy() },
            "run": { "exe": "cmd", "args": [], "startedAt": "2026-10-07 18:00:00", "startedAtMs": current_unix_ms(), "pid": 0 }
        });
        write_task_watch_marker(&path, &marker).expect("write");
        match process_run_block(&mut marker, &path, "m", current_unix_ms()) {
            RunGate::Active(None) => {}
            _ => panic!("이미 시작된 마커는 경고 없이 Active 여야 한다"),
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 셸 한 줄 통째로 넣은 exe 는 거부한다.
    #[test]
    fn shell_oneliner_exe_is_rejected() {
        assert!(run_exe_is_sane("py"));
        assert!(run_exe_is_sane(r"C:\Python311\python.exe"));
        assert!(!run_exe_is_sane("cmd /c foo & bar"));
        assert!(!run_exe_is_sane("py runner.py > out.txt"));
        assert!(!run_exe_is_sane(""));
    }

    /// ★ 양성 대조 — **실제로 프로세스를 띄워** 자식이 파일을 만드는 것까지 확인한다.
    /// 위 테스트들은 전부 "띄우지 않는 경로"만 봤다. 이게 없으면 spawn 이 통째로 깨져도 통과한다.
    /// 셸 메타문자를 쓰지 않도록 `cmd /c copy /y nul <file>` 로 빈 파일을 만든다.
    #[cfg(windows)]
    #[test]
    fn real_spawn_creates_done_and_captures_stdout() {
        let dir = std::env::temp_dir().join(format!("kda-task-run-live-{}", current_unix_ms()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let done = dir.join("child.done");
        let log = dir.join("launch.log");
        let path = dir.join("m.json");
        let mut marker = serde_json::json!({
            "id": "live",
            "watch": { "type": "file", "path": done.to_string_lossy() },
            "run": {
                "exe": "cmd",
                "args": ["/c", "copy", "/y", "nul", done.to_string_lossy()],
                "cwd": dir.to_string_lossy(),
                "stdoutLog": log.to_string_lossy()
            }
        });
        write_task_watch_marker(&path, &marker).expect("write");

        // 전제 확인 — 실행 전에는 .done 이 없어야 한다(있으면 RUN-BLOCKED 경로로 가 공허해짐).
        assert!(!done.exists(), "전제: 실행 전 .done 없음");

        match process_run_block(&mut marker, &path, "live", current_unix_ms()) {
            RunGate::Active(None) => {}
            RunGate::Active(Some(w)) => panic!("경고 없이 떠야 한다: {}", w),
            _ => panic!("Active 여야 한다 (spawn 실패)"),
        }

        let pid = marker["run"]["pid"].as_u64().expect("pid 기록돼야 한다");
        assert!(pid > 0, "pid 가 0 이면 안 된다");
        let mode = marker["run"]["spawnMode"].as_str().expect("spawnMode 기록");
        assert!(
            mode.starts_with("detached"),
            "detached 경로여야 한다: {}",
            mode
        );
        assert!(marker["run"]["startedAtMs"].as_i64().is_some());

        // 자식이 실제로 일했는지 — 폴링(최대 15초). rc 가 아니라 **산출물**로 판정한다.
        let mut waited_ms = 0;
        while !done.exists() && waited_ms < 15_000 {
            std::thread::sleep(std::time::Duration::from_millis(200));
            waited_ms += 200;
        }
        assert!(
            done.exists(),
            "자식이 {}ms 안에 .done 을 만들어야 한다 (log={})",
            waited_ms,
            std::fs::read_to_string(&log).unwrap_or_default()
        );

        // stdoutLog 파일 핸들 자체는 열렸어야 한다(우리가 만든다).
        assert!(log.exists(), "stdoutLog 파일이 생성돼야 한다");

        // 그리고 그 .done 으로 기존 watch 로직이 발화해야 한다 — 실행→감시 연결 확인.
        let (status, note) = eval_watch(&marker, current_unix_ms()).expect("발화해야 한다");
        assert_eq!(status, "fired");
        assert!(note.contains("파일 존재"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ★ stdout 배선 전용 — **실제 exe**(`where.exe`)의 출력이 stdoutLog 에 잡히는지 본다.
    /// cmd 내장명령(copy 등)은 콘솔 없는 DETACHED_PROCESS 에서 메시지를 안 쓸 수 있어
    /// 배선 검증용으로 부적합하다(실측으로 확인됨). 실제 exe 로 갈라서 측정한다.
    #[cfg(windows)]
    #[test]
    fn real_exe_stdout_is_captured_to_log() {
        let dir = std::env::temp_dir().join(format!("kda-task-run-out-{}", current_unix_ms()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let log = dir.join("out.log");
        let path = dir.join("m.json");
        let mut marker = serde_json::json!({
            "id": "out",
            "watch": { "type": "file", "path": dir.join("never.done").to_string_lossy() },
            "run": {
                "exe": "where",
                "args": ["cmd"],
                "stdoutLog": log.to_string_lossy()
            }
        });
        write_task_watch_marker(&path, &marker).expect("write");
        match process_run_block(&mut marker, &path, "out", current_unix_ms()) {
            RunGate::Active(None) => {}
            _ => panic!("spawn 되어야 한다"),
        }
        let mut captured = String::new();
        let mut waited = 0;
        while waited < 10_000 {
            captured = std::fs::read_to_string(&log).unwrap_or_default();
            if !captured.trim().is_empty() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
            waited += 200;
        }
        assert!(
            captured.to_lowercase().contains("cmd"),
            "where.exe 출력이 stdoutLog 에 잡혀야 한다 ({}ms 대기, 내용={:?})",
            waited,
            captured
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ★ 음성 대조 — 없는 exe 는 "조용히 성공" 하지 않고 에러를 마커에 남기고 Waiting 이어야 한다.
    #[cfg(windows)]
    #[test]
    fn missing_exe_records_error_and_does_not_mark_started() {
        let dir = std::env::temp_dir().join(format!("kda-task-run-neg-{}", current_unix_ms()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let path = dir.join("m.json");
        let mut marker = serde_json::json!({
            "id": "neg",
            "watch": { "type": "file", "path": dir.join("never.done").to_string_lossy() },
            "run": { "exe": "kda-nonexistent-binary-zzz.exe", "args": [] }
        });
        write_task_watch_marker(&path, &marker).expect("write");
        match process_run_block(&mut marker, &path, "neg", current_unix_ms()) {
            RunGate::Waiting => {}
            _ => panic!("spawn 실패는 Waiting 이어야 한다"),
        }
        assert!(
            marker["run"].get("startedAt").is_none(),
            "실패했는데 startedAt 이 찍히면 재시도가 영구 차단된다"
        );
        assert!(
            marker["run"]["lastSpawnError"].as_str().unwrap_or("").len() > 0,
            "실패 사유가 마커에 남아야 한다"
        );
        // 락이 남아 있으면 영구히 재실행이 막힌다 — 반드시 해제됐어야 한다.
        assert!(
            !task_watch_dir().join("neg.launch.lock").exists(),
            "실패 후 launch.lock 이 남으면 안 된다"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 로테이션은 상한 초과 시에만 돌고, 기존 내용을 `.1` 로 보존한다.
    #[test]
    fn rotation_preserves_old_content() {
        let dir = std::env::temp_dir().join(format!("kda-rot-{}", current_unix_ms()));
        std::fs::create_dir_all(&dir).expect("mkdir");
        let log = dir.join("a.log");
        std::fs::write(&log, b"0123456789").expect("write");
        rotate_log_if_needed(&log, 100, 3);
        assert!(log.exists(), "상한 미달이면 그대로 있어야 한다");
        rotate_log_if_needed(&log, 5, 3);
        assert!(!log.exists(), "상한 초과면 본체가 밀려나야 한다");
        let rotated = std::fs::read_to_string(dir.join("a.log.1")).expect("a.log.1");
        assert_eq!(rotated, "0123456789", "기존 증거가 보존돼야 한다");
        let _ = std::fs::remove_dir_all(&dir);
    }
}


/// 데이터 폴더 변경. 옵션으로 기존 데이터 마이그레이션.
///
/// 흐름:
///   1. new_path 검증 (절대 경로, 존재 가능, write 가능)
///   2. migrate=true 면 옛 data_root() 의 모든 항목을 new_path 로 복사
///      (DB 는 SQLite WAL 때문에 K 가 KDA 재시작해야 lock 해제됨 → 옛 DB 삭제는 안 함)
///   3. data-pointer.txt 갱신 (UTF-8 no BOM)
///   4. K 가 KDA 재시작 시 new_path 가 data_root() 가 됨
///
/// 안전장치:
///   - new_path 가 install_dir 자체이면 거부 (인앱 updater 가 install_dir 정리 시 데이터 삭제 위험)
///   - new_path 부모가 read-only (Program Files 등) 면 경고만 띄우고 K 가 결정
///   - 마이그레이션 도중 에러 — 옛 데이터는 그대로 두고 pointer 갱신 안 함 (회귀 안전)
#[tauri::command]
fn change_data_dir(new_path: String, migrate: bool) -> Result<DataDirInfo, String> {
    let new_root = PathBuf::from(&new_path);
    if !new_root.is_absolute() {
        return Err(format!("절대 경로만 허용 (받은 값: {})", new_path));
    }
    // install_dir 안에 직접 박는 건 위험 (updater 가 _up_/ 정리 중에 실수로 청소될 수 있음)
    if let Some(install) = install_dir() {
        if new_root == install {
            return Err("install 폴더 자체는 데이터 폴더로 사용 불가 (인앱 update 시 손실 위험)".to_string());
        }
    }
    let pointer = data_pointer_path()
        .ok_or_else(|| "install_dir 못 찾음 — data-pointer.txt 위치 결정 불가".to_string())?;

    // 1. 새 폴더 생성
    std::fs::create_dir_all(&new_root)
        .map_err(|e| format!("새 데이터 폴더 생성 실패 ({}): {}", new_root.display(), e))?;

    // 2. 마이그레이션 (옛 → 새)
    let old_root = data_root();
    if migrate && old_root != new_root && old_root.exists() {
        log_lifecycle(
            "runtime.log",
            &format!("data dir migration: {} → {}", old_root.display(), new_root.display()),
        );
        copy_dir_recursive(&old_root, &new_root)
            .map_err(|e| format!("마이그레이션 실패 ({}): {} — pointer 갱신 안 함", e, old_root.display()))?;
    }

    // 3. pointer 파일 갱신 (UTF-8 no BOM)
    let pointer_content = new_root.display().to_string();
    if let Some(parent) = pointer.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("pointer 폴더 생성 실패: {}", e))?;
    }
    std::fs::write(&pointer, pointer_content.as_bytes())
        .map_err(|e| format!("data-pointer.txt 작성 실패 ({}): {}", pointer.display(), e))?;
    log_lifecycle(
        "runtime.log",
        &format!("data-pointer.txt updated → {}", new_root.display()),
    );

    // 4. 새 정보 반환 (UI 가 즉시 갱신)
    get_data_dir_info()
}

/// 옛 K 의 SQLite DB (%APPDATA%\com.k.desktop-agent\conversations.db*) 가 새 data_root()
/// 에 없으면 자동 복사. v0.5.10 → v0.5.11 update 시 K 의 대화 보존.
/// 이미 새 위치에 있으면 skip (idempotent).
fn migrate_legacy_db_if_needed() {
    let new_root = data_root();
    let new_db = new_root.join("conversations.db");
    if new_db.exists() {
        return; // 이미 마이그레이션됨
    }
    let appdata = match std::env::var("APPDATA") {
        Ok(v) => v,
        Err(_) => return,
    };
    let legacy_dir = PathBuf::from(appdata).join("com.k.desktop-agent");
    let legacy_db = legacy_dir.join("conversations.db");
    if !legacy_db.exists() {
        return; // 옛 DB 도 없음 — fresh install
    }
    if let Err(e) = std::fs::create_dir_all(&new_root) {
        log_lifecycle("runtime.log", &format!("warn: data_root 생성 실패 (legacy migration): {}", e));
        return;
    }
    let mut moved = 0u32;
    for name in &["conversations.db", "conversations.db-shm", "conversations.db-wal"] {
        let src = legacy_dir.join(name);
        let dst = new_root.join(name);
        if src.exists() && !dst.exists() {
            match std::fs::copy(&src, &dst) {
                Ok(_) => { moved += 1; }
                Err(e) => log_lifecycle(
                    "runtime.log",
                    &format!("warn: legacy db copy 실패 {} → {}: {}", src.display(), dst.display(), e),
                ),
            }
        }
    }
    log_lifecycle(
        "runtime.log",
        &format!("legacy db migration: {} files copied to {}", moved, new_root.display()),
    );
}

/// 옛 데이터 폴더 → 새 데이터 폴더 재귀 복사. 같은 파일 있으면 skip (idempotent).
/// SQLite WAL/SHM 같은 lock 잡힌 파일은 fail 시 skip 하고 진행 (K 가 재시작 후 자연스럽게 처리).
fn copy_dir_recursive(src: &PathBuf, dst: &PathBuf) -> Result<(), String> {
    if !src.exists() {
        return Ok(());
    }
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let s = entry.path();
        let d = dst.join(entry.file_name());
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        if ft.is_dir() {
            copy_dir_recursive(&s, &d)?;
        } else if ft.is_file() {
            // 이미 있으면 skip (재실행 안전)
            if d.exists() {
                continue;
            }
            // SQLite WAL/SHM lock 가능 — fail 해도 다음 파일로 진행
            if let Err(e) = std::fs::copy(&s, &d) {
                log_lifecycle(
                    "runtime.log",
                    &format!("warn: copy skip {} ({})", s.display(), e),
                );
            }
        }
    }
    Ok(())
}

/// install-deps.ps1 실행 (DryRun=true 면 detect 만, false 면 실제 설치).
///
/// JSON 결과는 PS 스크립트가 stdout 에 박은 그대로 frontend 에 전달 — Settings UI 가
/// 파싱해서 단계별 status / next steps 를 렌더. Rust 쪽에선 schema 까지 신경 안 씀.
async fn run_install_deps_internal(dry_run: bool) -> Result<String, String> {
    log_lifecycle(
        "runtime.log",
        &format!("run_install_deps invoked dry_run={}", dry_run),
    );
    let script = resolve_script_path("install-deps.ps1")
        .map_err(|e| format!("install-deps script 없음: {}", e))?;
    let mut args = vec![
        "-NoProfile".to_string(),
        "-ExecutionPolicy".to_string(),
        "Bypass".to_string(),
        "-File".to_string(),
        script.to_str().unwrap().to_string(),
        "-AsJson".to_string(),
    ];
    if dry_run {
        args.push("-DryRun".to_string());
    }
    // Phase 23 (v0.5.9): Windows 콘솔 창 숨김 — Settings 가 열릴 때마다 (DryRun)
    // PowerShell 깜빡임 UX 함정 해결. CREATE_NO_WINDOW = 0x08000000.
    let mut cmd = Command::new("powershell.exe");
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let output = cmd
        .output()
        .await
        .map_err(|e| format!("install-deps.ps1 실행 실패: {}", e))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stdout_trimmed = stdout.trim();
    let stderr = String::from_utf8_lossy(&output.stderr);
    let code = output.status.code().unwrap_or(-1);
    // Phase 24 (v0.5.10): stdout 에 valid JSON 이 있으면 exit code 무관하게 그대로 반환.
    // PS 스크립트는 fatal 시에도 (winget 없음 등) JSON 결과를 stdout 에 박으므로 UI 가
    // missing[] / fatal 필드 보고 의미있는 메시지를 렌더할 수 있음.
    // exit=2 만 stderr 만 보고 fatal 처리하던 옛 로직은 stdout 이 풍부할 때 손실 큼.
    if !stdout_trimmed.is_empty() && stdout_trimmed.starts_with('{') {
        log_lifecycle(
            "runtime.log",
            &format!(
                "install-deps.ps1 done exit={} stdout_len={} stderr_len={}",
                code,
                stdout_trimmed.len(),
                stderr.len()
            ),
        );
        return Ok(stdout_trimmed.to_string());
    }
    // stdout 비어있거나 JSON 아님 → 진짜 fatal. stderr 가 깨졌어도 일단 그대로 보고.
    Err(format!(
        "install-deps.ps1 실행 실패 (exit={}, stdout 비어있음) — stderr: {}",
        code,
        stderr.trim()
    ))
}

#[tauri::command]
async fn check_dependencies() -> Result<String, String> {
    run_install_deps_internal(true).await
}

#[tauri::command]
async fn run_install_deps() -> Result<String, String> {
    run_install_deps_internal(false).await
}

// ────────── Phase 66 (v0.6.1) — K-Personal MCP 자동 설치 ──────────
//
// K 가 다른 PC 에서도 KDA + MCP 도구 (ui_*, web_*, fm_*, app_*, clip_*, db_*, cc_*) 를
// 한 클릭으로 셋업. Settings UI 의 "MCP 도구 자동 설치" 버튼이 이 command 호출.
//
// 패턴은 run_install_deps_internal 과 동일 — scripts/install-kpersonal-mcp.ps1 을
// powershell.exe -AsJson 으로 실행 + CREATE_NO_WINDOW 로 콘솔 깜빡임 방지.

async fn install_kpersonal_mcp_internal(dry_run: bool) -> Result<String, String> {
    log_lifecycle(
        "runtime.log",
        &format!("install_kpersonal_mcp invoked dry_run={}", dry_run),
    );
    let script = resolve_script_path("install-kpersonal-mcp.ps1")
        .map_err(|e| format!("install-kpersonal-mcp script 없음: {}", e))?;
    let mut args = vec![
        "-NoProfile".to_string(),
        "-ExecutionPolicy".to_string(),
        "Bypass".to_string(),
        "-File".to_string(),
        script.to_str().unwrap().to_string(),
        "-AsJson".to_string(),
    ];
    if dry_run {
        args.push("-DryRun".to_string());
    }
    let mut cmd = Command::new("powershell.exe");
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let output = cmd
        .output()
        .await
        .map_err(|e| format!("install-kpersonal-mcp.ps1 실행 실패: {}", e))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stdout_trimmed = stdout.trim();
    let stderr = String::from_utf8_lossy(&output.stderr);
    let code = output.status.code().unwrap_or(-1);
    if !stdout_trimmed.is_empty() && stdout_trimmed.starts_with('{') {
        log_lifecycle(
            "runtime.log",
            &format!(
                "install-kpersonal-mcp.ps1 done exit={} stdout_len={} stderr_len={}",
                code,
                stdout_trimmed.len(),
                stderr.len()
            ),
        );
        return Ok(stdout_trimmed.to_string());
    }
    Err(format!(
        "install-kpersonal-mcp.ps1 실행 실패 (exit={}, stdout 비어있음) — stderr: {}",
        code,
        stderr.trim()
    ))
}

#[tauri::command]
async fn check_kpersonal_mcp() -> Result<String, String> {
    install_kpersonal_mcp_internal(true).await
}

#[tauri::command]
async fn install_kpersonal_mcp() -> Result<String, String> {
    install_kpersonal_mcp_internal(false).await
}

// ────────── Phase 67a (v0.6.2) — MCP 도구 인스펙터 ──────────
//
// Settings 의 "MCP 도구" 탭이 이 command 호출 → sidecar stdin 에 list_mcp_tools 메시지 흘림.
// sidecar 가 mcp_tools event 로 응답 (frontend 가 listen 으로 받음). ping_sidecar 와 동일 패턴.

#[tauri::command]
async fn list_mcp_tools(refresh: Option<bool>) -> Result<(), String> {
    let payload = serde_json::json!({
        "type": "list_mcp_tools",
        "refresh": refresh.unwrap_or(false),
    });
    let line = format!("{}\n", payload);
    let tx_holder = get_tx_holder().clone();
    let guard = tx_holder.lock().await;
    let tx = guard.as_ref().ok_or("sidecar not initialized")?;
    tx.send(line).await.map_err(|e| e.to_string())?;
    Ok(())
}

// Mobile HTTP stays on loopback. Pairing and work dispatch remain in the desktop.
#[tauri::command]
async fn mobile_control(action: String, id: Option<String>, request_id: Option<String>, result: Option<serde_json::Value>, error: Option<String>, origin: Option<String>, port: Option<u16>) -> Result<(), String> {
    if !["enable", "disable", "status", "rotate", "reply", "claim"].contains(&action.as_str()) { return Err("unsupported mobile action".into()); }
    let payload = serde_json::json!({"type":"mobile_control", "action":action, "id":id, "requestId":request_id, "result":result, "error":error, "origin":origin, "port":port});
    let tx_holder = get_tx_holder().clone();
    let guard = tx_holder.lock().await;
    let tx = guard.as_ref().ok_or("sidecar not initialized")?;
    tx.send(format!("{}\n", payload)).await.map_err(|e| e.to_string())
}

// Voice transport only. Work commands stay in the existing frontend turn gate.
#[tauri::command]
async fn voice_control(action: String, session_id: String, conversation_id: Option<String>, sdp: Option<String>, token: Option<String>, result: Option<serde_json::Value>, text: Option<String>, voice: Option<String>, preview: Option<bool>) -> Result<(), String> {
    uuid::Uuid::parse_str(&session_id).map_err(|_| "invalid voice session")?;
    let payload = match action.as_str() {
        "list" => serde_json::json!({"type":"voice_list","sessionId":session_id}),
        "start" => {
            let conversation = conversation_id.ok_or("missing conversation")?;
            uuid::Uuid::parse_str(&conversation).map_err(|_| "invalid conversation")?;
            let offer = sdp.ok_or("missing SDP")?;
            if !offer.starts_with("v=0") || offer.len() > 100_000 { return Err("invalid SDP".into()); }
            let voice = voice.unwrap_or_default();
            if !voice.is_empty() && (!(2..=24).contains(&voice.len()) || !voice.bytes().all(|b| b.is_ascii_lowercase())) { return Err("invalid voice".into()); }
            serde_json::json!({"type":"voice_start","sessionId":session_id,"conversationId":conversation,"sdp":offer,"voice":voice,"preview":preview.unwrap_or(false)})
        },
        "stop" => serde_json::json!({"type":"voice_stop","sessionId":session_id}),
        "extend" => {
            let token = token.ok_or("missing extension token")?;
            uuid::Uuid::parse_str(&token).map_err(|_| "invalid extension token")?;
            serde_json::json!({"type":"voice_extend","sessionId":session_id,"token":token})
        },
        "speak" => {
            let text = text.ok_or("missing feedback")?;
            if text.trim().is_empty() || text.chars().count() > 1200 { return Err("invalid feedback".into()); }
            serde_json::json!({"type":"voice_speak","sessionId":session_id,"text":text})
        },
        "reply" => {
            let token = token.ok_or("missing command token")?;
            uuid::Uuid::parse_str(&token).map_err(|_| "invalid command token")?;
            let result = result.ok_or("missing command result")?;
            if !result.is_object() || result.to_string().len() > 16_000 { return Err("invalid command result".into()); }
            serde_json::json!({"type":"voice_reply","sessionId":session_id,"token":token,"result":result})
        },
        _ => return Err("unsupported voice action".into()),
    };
    let tx_holder = get_tx_holder().clone();
    let guard = tx_holder.lock().await;
    let tx = guard.as_ref().ok_or("sidecar not initialized")?;
    tx.send(format!("{}\n", payload)).await.map_err(|e| e.to_string())
}

// ────────── Phase 67c (v0.6.2) — KDA 커스텀 도구 plugin 관리 ──────────
//
// K 가 Settings 의 "새 도구 만들기" 로 박는 커스텀 도구는 K-Personal-MCP/modules/kda_plugins/
// 디렉토리에 *.py 로 저장. server.py 의 plugin loader (별도 K-Personal-MCP PR) 가 자동 import +
// get_tools() / handle_tool(name, args) prefix 라우팅.
//
// 모든 커스텀 도구는 "kda_" prefix 강제 — 표준 도구 (cc_/fm_/db_/...) 와 namespace 충돌 방지.
// 또한 K-Personal-MCP repo 의 git tracked 파일을 KDA 가 직접 박지 않게 함 (modules/kda_plugins/
// 디렉토리는 .gitignore 또는 untracked — K-Personal-MCP push 측에서 보장).

fn resolve_kpersonal_plugins_dir() -> Result<std::path::PathBuf, String> {
    // sidecar 의 resolveKPersonalPath 와 같은 우선순위.
    // Phase 66.7 (v0.6.8): OneDrive redirect 함정 + cache 파일 우선 fix.
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| "USERPROFILE/HOME 없음".to_string())?;
    let home_pb = std::path::PathBuf::from(&home);

    // 1. install-kpersonal-mcp.ps1 가 박은 cache 파일 우선 (KnownFolder API 정공법 결과)
    let cache_path = home_pb.join(".kda").join("kpersonal-mcp-path.txt");
    if cache_path.exists() {
        if let Ok(raw) = std::fs::read_to_string(&cache_path) {
            // BOM strip
            let stripped: &str = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
            let first_line = stripped.lines().next().unwrap_or("").trim();
            if !first_line.is_empty() {
                let target = std::path::PathBuf::from(first_line);
                if target.join("server.py").exists() {
                    return Ok(target.join("modules").join("kda_plugins"));
                }
            }
        }
    }

    // 2. candidates (OneDrive redirect 변형 포함)
    let candidates = [
        home_pb.join("Documents").join("K-Personal-MCP"),
        home_pb.join("OneDrive").join("Documents").join("K-Personal-MCP"),
        home_pb.join("OneDrive").join("문서").join("K-Personal-MCP"),
        home_pb.join("K-Personal-MCP"),
    ];
    for base in &candidates {
        if base.join("server.py").exists() {
            return Ok(base.join("modules").join("kda_plugins"));
        }
    }
    Err("K-Personal-MCP 가 설치되지 않았습니다. Settings → 'MCP 도구 자동 설치' 먼저.".into())
}

fn validate_kda_plugin_name(name: &str) -> Result<(), String> {
    if !name.starts_with("kda_") {
        return Err("plugin 이름은 'kda_' 로 시작해야 합니다 (namespace 충돌 회피)".into());
    }
    if name.len() < 5 || name.len() > 64 {
        return Err("plugin 이름은 5~64자".into());
    }
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err("plugin 이름은 ASCII 영문/숫자/언더스코어만".into());
    }
    Ok(())
}

#[derive(serde::Serialize)]
struct KdaPluginInfo {
    file: String,
    size: u64,
    modified_ms: u128,
}

#[tauri::command]
async fn list_kda_plugins() -> Result<Vec<KdaPluginInfo>, String> {
    let dir = match resolve_kpersonal_plugins_dir() {
        Ok(d) => d,
        // 디렉토리가 없는 상태 = plugin 0 개 — 정상 케이스 (K-Personal-MCP 미설치 포함). 빈 list 반환.
        Err(_) => return Ok(vec![]),
    };
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut out = vec![];
    let entries = std::fs::read_dir(&dir).map_err(|e| format!("plugins dir 읽기 실패: {}", e))?;
    for ent in entries.flatten() {
        let p = ent.path();
        if p.extension().and_then(|s| s.to_str()) != Some("py") {
            continue;
        }
        let fname = p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
        if fname.starts_with("__") {
            // __init__.py / __pycache__ skip
            continue;
        }
        let meta = match ent.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis())
            .unwrap_or(0);
        out.push(KdaPluginInfo {
            file: fname,
            size: meta.len(),
            modified_ms,
        });
    }
    out.sort_by(|a, b| a.file.cmp(&b.file));
    Ok(out)
}

#[tauri::command]
async fn read_kda_plugin(file: String) -> Result<String, String> {
    // file 은 단순 basename (예: "kda_my_tool.py") — directory traversal 차단
    if file.contains('/') || file.contains('\\') || file.contains("..") {
        return Err("file 은 단순 파일명만 허용".into());
    }
    if !file.ends_with(".py") {
        return Err("file 은 .py 확장자만".into());
    }
    let dir = resolve_kpersonal_plugins_dir()?;
    let path = dir.join(&file);
    if !path.exists() {
        return Err(format!("plugin 없음: {}", file));
    }
    std::fs::read_to_string(&path).map_err(|e| format!("read 실패: {}", e))
}

#[tauri::command]
async fn save_kda_plugin(
    app: AppHandle,
    name: String,
    code: String,
) -> Result<String, String> {
    // name 은 plugin 식별자 (예: "kda_my_tool" — 확장자 제외). 파일명은 자동으로 .py 추가.
    validate_kda_plugin_name(&name)?;
    if code.is_empty() || code.len() > 200_000 {
        return Err("code 가 비어있거나 너무 큽니다 (200KB 제한)".into());
    }
    let dir = resolve_kpersonal_plugins_dir()?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("plugins dir 생성 실패: {}", e))?;
    // 디렉토리에 __init__.py 가 없으면 같이 박음 (Python package 인식)
    let init_path = dir.join("__init__.py");
    if !init_path.exists() {
        let _ = std::fs::write(
            &init_path,
            "# KDA custom plugins — generated by K-Desktop-Agent Settings UI\n",
        );
    }
    let path = dir.join(format!("{}.py", name));
    // 이전 plugin 이 있으면 .bak 으로 보존 (롤백 용)
    if path.exists() {
        let bak = dir.join(format!("{}.py.bak", name));
        let _ = std::fs::copy(&path, &bak);
    }
    std::fs::write(&path, code).map_err(|e| format!("plugin 저장 실패: {}", e))?;
    log_lifecycle(
        "runtime.log",
        &format!("save_kda_plugin {} ({} bytes)", name, path.metadata().map(|m| m.len()).unwrap_or(0)),
    );
    // sidecar 재기동 → MCP server 재 spawn → 새 도구가 list_tools 에 노출
    reload_sidecar(app).await?;
    Ok(format!("저장 완료: {} (sidecar 재기동 중)", path.display()))
}

#[tauri::command]
async fn delete_kda_plugin(app: AppHandle, file: String) -> Result<String, String> {
    if file.contains('/') || file.contains('\\') || file.contains("..") {
        return Err("file 은 단순 파일명만 허용".into());
    }
    if !file.ends_with(".py") {
        return Err("file 은 .py 확장자만".into());
    }
    let basename = file.trim_end_matches(".py");
    validate_kda_plugin_name(basename)?;
    let dir = resolve_kpersonal_plugins_dir()?;
    let path = dir.join(&file);
    if !path.exists() {
        return Err(format!("plugin 없음: {}", file));
    }
    // .bak 백업 — 실수로 지웠을 때 K-Personal-MCP/modules/kda_plugins/ 에서 직접 복구 가능
    let bak = dir.join(format!("{}.deleted.bak", file));
    let _ = std::fs::copy(&path, &bak);
    std::fs::remove_file(&path).map_err(|e| format!("plugin 삭제 실패: {}", e))?;
    log_lifecycle("runtime.log", &format!("delete_kda_plugin {}", file));
    reload_sidecar(app).await?;
    Ok(format!("삭제 완료 (.deleted.bak 보존)"))
}

// ────────── Phase 15 — 외부 webview 창 + Codex 통합 ──────────
//
// K 의 의도: K-Desktop-Agent 안에서 모든 게 완결.
//   - 사용량 페이지: console.anthropic.com / chatgpt.com 등을 새 webview 창으로 열어서 그대로 보기
//   - Codex 로그인: 백그라운드로 codex login spawn (시스템 브라우저 자동 열림) — 외부 PowerShell 안 거침
//   - K-Personal MCP 등록: codex mcp add 한 번 실행해서 codex 도 같은 도구 쓰게
//
// 새 webview 창은 main 과 별개 cookie storage 를 갖고, K가 한 번 로그인하면 영속.

/// 외부 URL 을 K 의 시스템 기본 브라우저로 엶 (사용량 페이지, OAuth 페이지 등).
///
/// 원래 Phase 15 초기 설계는 새 webview 창으로 띄우는 거였으나 — Google OAuth 가
/// embedded webview (Tauri/Electron) 에서의 로그인을 보안 정책으로 차단함 (2021~).
/// "로그인 중 오류가 발생했습니다" 페이지가 떠서 K 가 anthropic / chatgpt 로그인 못함.
///
/// Phase 74 (v0.6.17) — 로컬 파일을 OS 기본 앱으로 열기.
///
/// SidePanel 의 "외부 열기" 버튼이 호출. 기존 SidePanel.tsx 는 `invoke("open_path")`
/// 시도 후 실패하면 `plugin-shell.open` 폴백이었는데, plugin-shell 의 default scope 는
/// `^((mailto:\w+)|(tel:\w+)|(https?://\w+)).+` 만 허용 — 로컬 파일 path 는 regex
/// validation 에서 거부 ("Scoped command argument at position 0 was found, but failed
/// regex validation"). 그래서 K 보고: "외부 앱에서 열기 실패" 메시지.
///
/// fix: Rust 측 명시적 command 로 path 직접 열기. capabilities scope 우회.
/// Windows 의 `cmd /c start "" "<path>"` 가 path 의 첫 인자를 window title 로 잡는
/// 함정 회피 위해 빈 title 명시.
///
/// Phase 78 (v0.6.21) — input path normalize 헬퍼.
///
/// react-markdown 이 채팅 마크다운 link href 를 URL spec 에 따라 normalize 하면서 Windows
/// path 의 `\` 와 한글을 percent-encode 함:
///   C:\Users\user\Pictures\캡처.PNG
///   → C:%5CUsers%5Cuser%5CPictures%5C%EC%BA%A1%EC%B2%98.PNG
/// canonicalize 가 이 percent-encoded path 못 풀어서 "path canonicalize 실패" 거부.
/// frontend (SidePanel.normalizeLocalPath) 가 이미 처리하지만 옛 binary 호환 / 다른 호출자
/// (CLI, 외부 trigger) 안전망으로 양방향 방어. % 가 없으면 raw return — no-op.
/// Phase 78.1 (v0.6.23) — Windows 의 Path::canonicalize 가 반환하는 UNC long path prefix
/// (`\\?\C:\...`) 제거. canonical_str.starts_with("c:\\users\\...") 매칭이 깨지는 함정.
///
/// Windows API 의 GetFinalPathNameByHandle (canonicalize 가 내부 호출) 은 32K path 지원 위해
/// `\\?\` prefix 를 자동 추가하는데, K 의 trusted_prefixes 는 USERPROFILE/APPDATA 등 env var
/// 기반 raw path 라 prefix 안 붙음 → starts_with 항상 false → "신뢰하지 않는 경로" 거부.
///
/// 회피: canonical_str 의 `\\?\` prefix 만 strip 후 비교. Drive letter (`C:`) 로 시작하는
/// 단순 케이스만 처리 (`\\?\UNC\server\...` 같은 UNC server share 는 strip 안 함 — KDA scope 밖).
fn strip_unc_prefix(s: &str) -> &str {
    // `\\?\C:\...` 또는 `\\?\D:\...` 등 drive letter 형식만. UNC server share 는 보존.
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        // rest 가 `UNC\...` 면 원본 유지 (server share — 별도 케이스)
        if rest.to_lowercase().starts_with("unc\\") {
            return s;
        }
        return rest;
    }
    s
}

/// Phase 114 (v0.6.69) — 로컬 drive-letter 경로 판별 (`c:\...`, `d:/...`).
///
/// K 보고: 작업 파일이 USERPROFILE/APPDATA 밖 (다른 드라이브, 다른 폴더) 에 있으면
/// 프리뷰/외부열기가 "신뢰하지 않는 경로" 로 거부되고, 폴백 plugin-shell.open 이
/// scope regex 에 막혀 cryptic 한 "Unexpected command argument ... but found .txt" 에러가
/// K 에게 그대로 노출됐다.
///
/// 근본 원인: trusted_prefixes 가 USERPROFILE/APPDATA/LOCALAPPDATA/exe폴더 4개로만 제한.
///
/// 근본 대책: open_path / read_preview_file / read_qa_report 는 **K 가 KDA UI 에서 직접
/// 클릭한 파일에만** 호출된다 (AI 모델이 임의로 부르는 command 가 아님 — frontend invoke).
/// 따라서 로컬 drive-letter 경로 전체를 신뢰해도 "모델 경유 임의 파일 읽기" 위험이 없다.
/// 모델의 파일 접근은 별도 레이어 (MCP 권한 토글) 에서 통제된다.
///
/// 네트워크 UNC 경로 (`\\server\share`) 는 drive letter 가 없어 false → 여전히 거부.
/// (canonical_str 은 호출 측에서 lowercase + strip_unc_prefix 적용 후 전달)
fn is_local_drive_path(canonical_str: &str) -> bool {
    let b = canonical_str.as_bytes();
    b.len() >= 3
        && b[0].is_ascii_lowercase()
        && b[1] == b':'
        && (b[2] == b'\\' || b[2] == b'/')
}

/// Phase 127 (v0.6.85) — WSL2 게스트 경로(UNC) 판별.
///
/// K 시나리오: openclaw/SIGILFALL 이 **같은 PC 의 WSL2 안**에서 돌며 산출물을
/// `/home/lee30934/.openclaw/...` (리눅스 절대경로) 로 보고한다. Windows 호스트의 KDA 는
/// 이 경로를 frontend 매핑(`kda_path_mappings`)으로 `\\wsl.localhost\<distro>\home\...` 로
/// 변환해 넘기는데, 기존 path-trust 는 drive-letter 만 허용(`is_local_drive_path`)하고
/// 모든 UNC 를 거부 → "신뢰하지 않는 경로". 그래서 변환해도 막혔다.
///
/// 근본 대책: WSL UNC 만 선별 신뢰. `\\wsl.localhost\` (Win11) / `\\wsl$\` (구버전),
/// 그리고 `canonicalize()` 가 정규화하는 `\\?\UNC\wsl.localhost\...` 형태까지 매칭한다.
/// **일반 원격 UNC (`\\server\share`) 는 여전히 거부** — model 이 markdown 에 박은 원격
/// UNC 를 K 가 클릭 시 SMB 인증 leak / UNC autodisclosure 위험이 있어, 로컬 머신 내부
/// 가상 FS 인 WSL 만 연다. VM(VirtualBox/VMware) 공유폴더는 drive-letter(`Z:\`)로 마운트하면
/// `is_local_drive_path` 가 이미 신뢰하므로 별도 처리 불필요.
///
/// (canonical_str 은 호출 측에서 strip_unc_prefix + lowercase 적용 후 전달.
///  단 strip_unc_prefix 는 `\\?\UNC\...` 를 보존하므로 그 형태도 함께 검사.)
fn is_wsl_unc_path(canonical_str: &str) -> bool {
    let s = canonical_str; // already lowercased by caller
    s.starts_with(r"\\wsl.localhost\")
        || s.starts_with(r"\\wsl$\")
        || s.starts_with(r"\\?\unc\wsl.localhost\")
        || s.starts_with(r"\\?\unc\wsl$\")
}

fn percent_decode_local_path(input: &str) -> String {
    // file:// prefix 제거 (Windows path 는 file:///C:/...)
    let stripped = input
        .strip_prefix("file:///")
        .or_else(|| input.strip_prefix("file://"))
        .unwrap_or(input);
    // 빠른 path: % 가 없으면 raw return (성능 + idempotent)
    if !stripped.contains('%') {
        return stripped.to_string();
    }
    // manual percent-decode (UTF-8 aware). decode 후 invalid UTF-8 면 원본 유지.
    let bytes = stripped.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| stripped.to_string())
}

/// 안전성: path 가 K 의 신뢰 영역 ($HOME, $HOME/.kda, $HOME/Documents, Desktop, AppData,
/// Tauri resource dir) 안인지만 검증. 더 strict 한 path traversal 검증은 PathBuf 의
/// canonicalize 가 ".." 풀어서 absolute path 만들면 자연 차단.
///
/// Phase 78 (v0.6.21) — percent_decode_local_path 로 URL-encoded path 양방향 방어.
/// Phase 78.1 (v0.6.23) — Windows canonicalize 의 `\\?\` UNC long path prefix strip.
///   canonicalize 결과: `\\?\C:\Users\user\Pictures\캡처.PNG`
///   trusted_prefixes: `c:\users\user`
///   strip_unc_prefix 없으면 starts_with 영구 false → forbidden.
#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    use std::path::Path;
    let normalized = percent_decode_local_path(&path);
    let p = Path::new(&normalized);
    let canonical = match p.canonicalize() {
        Ok(c) => c,
        Err(e) => return Err(format!("path canonicalize 실패: {} (입력: {} / 정규화: {})", e, path, normalized)),
    };
    let canonical_full = canonical.to_string_lossy().to_string();
    // Phase 78.1 (v0.6.23): UNC prefix strip 후 비교
    let canonical_str = strip_unc_prefix(&canonical_full).to_lowercase();

    // K 가 신뢰하는 영역만 허용. PC 마다 user 이름 다르므로 ($HOME) 기준.
    let home = std::env::var("USERPROFILE").unwrap_or_default().to_lowercase();
    let resource_dir = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|p| p.to_string_lossy().to_lowercase()));
    let appdata = std::env::var("APPDATA").unwrap_or_default().to_lowercase();
    let localappdata = std::env::var("LOCALAPPDATA").unwrap_or_default().to_lowercase();

    let trusted_prefixes: Vec<String> = vec![
        Some(home.clone()),
        resource_dir,
        Some(appdata.clone()),
        Some(localappdata.clone()),
    ]
    .into_iter()
    .flatten()
    .filter(|s| !s.is_empty())
    .collect();

    // Phase 114 (v0.6.69) — 로컬 drive-letter 경로 전체 신뢰 (K 가 직접 클릭한 파일).
    // 기존 trusted_prefixes 는 OR 안전망으로 보존. UNC 네트워크 경로만 거부됨.
    let trusted = is_local_drive_path(&canonical_str)
        || is_wsl_unc_path(&canonical_str)
        || trusted_prefixes
            .iter()
            .any(|prefix| canonical_str.starts_with(prefix));
    if !trusted {
        return Err(format!(
            "신뢰하지 않는 경로 (외부 열기 거부): {}\n네트워크/UNC 경로는 보안상 지원하지 않습니다.",
            canonical.display(),
        ));
    }

    // Windows 에선 `cmd /c start "" "<path>"` 가 가장 안전. 첫 빈 quote = window title 자리.
    // Phase 78.1 (v0.6.23): cmd start 도 UNC prefix 가 있으면 동작 불안정 — strip 된 raw path 전달.
    #[cfg(target_os = "windows")]
    {
        use std::process::Command as StdCommand;
        let safe_path = strip_unc_prefix(&canonical_full);
        let mut cmd = StdCommand::new("cmd");
        cmd.args(["/c", "start", "", safe_path]);
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| format!("cmd start spawn 실패: {}", e))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        return Err("open_path 는 Windows 전용".to_string());
    }
    Ok(())
}

/// Phase 75 (v0.6.18) — Codex 좀비 process detect.
///
/// K 보고 (다른 PC): KDA 가 "Reconnecting... 2/5 (timeout waiting for child process to exit)" 로
/// 막히는데, 원인은 **이전 세션의 codex.exe / node.exe / powershell 가 K 의 user 권한으로
/// 살아있어서** KDA 의 reconnect 시 child 정리 timeout. 2026-05-22 부터 11일째 떠있는
/// process 까지 확인됨 (`codex exec resume 019e4d8e...`).
///
/// 회피 — Phase 75 의 default OFF + visible UI:
/// 1. Settings 시스템 탭의 "🧟 좀비 codex 프로세스" 섹션이 이 command 로 stale 후보 목록 표시.
/// 2. K 가 직접 "정리하기" 누르면 kill_process_tree 가 taskkill /F /T 호출.
/// 3. 자동 kill 은 default OFF — K 의 다른 PC 의 codex 작업을 죽일 위험 회피.
///
/// "stale" 의 정의 (3가지 동시 만족):
/// (a) 이름이 codex.exe / node.exe / powershell.exe / pwsh.exe 중 하나
/// (b) CommandLine 에 "codex" 포함 (false positive 회피) — 또는 Phase 76 의 "suspected" 분기
/// (c) StartTime 이 1시간 이전 (현재 KDA 의 codex subprocess 는 아닌 게 확실)
/// (d) ParentProcessId 가 현재 KDA process tree 안이 아님 — 다른 KDA 인스턴스 의 child 거나 orphan
///
/// (d) 검증은 비용이 커서 (모든 process 의 parent 추적) v1 에선 (a)+(b)+(c) 만 + KDA 의 PID 자체는 제외.
/// false positive 한 두 개 있어도 K 가 UI 에서 확인하고 직접 kill 하므로 안전.
///
/// Phase 76 (v0.6.19) — 좀비 검출 강화:
/// K 의 다른 PC 진단 결과 7.5시간 떠있는 node.exe 7개가 cmdline=null (권한 부족 / elevated 등)
/// 이라 (b) 조건 못 통과 → UI 가 "좀비 0개" 거짓 표시.
/// 강화: cmdline 빈 node.exe / codex.exe 도 suspected 후보로 포함 (1시간+ AND KDA 자기 PID 아닌 경우).
/// UI 가 suspected 라벨로 구분 표시 + K 가 직접 판단해서 kill 결정.
/// false positive 위험 ↑ (다른 IDE/도구의 node 가 잡힐 수 있음) — UI 에 명시 라벨 + cmdline 빈 경우
/// "권한 부족으로 명령줄 못 가져옴" 안내. 자동 kill 은 여전히 OFF (Phase 75 정책 유지).
#[derive(serde::Serialize)]
struct StaleProcess {
    pid: u32,
    name: String,
    start_time: String,
    age_hours: f64,
    command_line: String,
    /// Phase 76 (v0.6.19): true 면 cmdline 못 읽어서 "codex 일 가능성만 있음" 으로 잡힌 후보.
    /// false 면 cmdline 에 "codex" 가 명시적으로 들어간 확정 후보.
    suspected: bool,
}

#[tauri::command]
fn list_stale_codex_processes() -> Result<Vec<StaleProcess>, String> {
    use std::process::Command as StdCommand;
    // PowerShell Get-CimInstance Win32_Process — StartTime, ParentProcessId, CommandLine 다 한 번에.
    // Format: pipe-delimited. Json 도 가능하지만 datetime 직렬화 까다로움.
    //
    // Phase 76 (v0.6.19): 검출 조건을 두 분기로 확장.
    //   분기 A (확정 후보, suspected=false): cmdline 에 "codex" 포함 (Phase 75 와 동일)
    //   분기 B (의심 후보, suspected=true):  cmdline 이 null/empty 인 node.exe 또는 codex.exe
    //                                        (powershell 은 워낙 많아서 분기 B 제외 — false positive 폭증 방지)
    // 두 분기 OR + 1시간+ AND KDA 자기 PID 아닌 경우. 7번째 컬럼에 suspected 플래그 박음.
    let script = r#"
$now = Get-Date
Get-CimInstance Win32_Process |
  Where-Object {
    ($_.Name -in @('codex.exe','node.exe','powershell.exe','pwsh.exe')) -and
    ($_.CreationDate -lt $now.AddHours(-1)) -and
    (
      ($_.CommandLine -like '*codex*') -or
      (($_.Name -in @('node.exe','codex.exe')) -and [string]::IsNullOrEmpty($_.CommandLine))
    )
  } |
  ForEach-Object {
    $age = [math]::Round(($now - $_.CreationDate).TotalHours, 2)
    $hasCodex = ($_.CommandLine -like '*codex*')
    $suspected = if ($hasCodex) { '0' } else { '1' }
    $cmd = if ($_.CommandLine) { $_.CommandLine.Substring(0, [Math]::Min(300, $_.CommandLine.Length)) } else { '<권한 부족으로 명령줄 못 가져옴>' }
    "$($_.ProcessId)|$($_.Name)|$($_.CreationDate.ToString('yyyy-MM-dd HH:mm:ss'))|$age|$suspected|$cmd"
  }
"#;
    let output = StdCommand::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output()
        .map_err(|e| format!("powershell spawn 실패: {}", e))?;
    if !output.status.success() {
        return Err(format!(
            "powershell exit {}: {}",
            output.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let kda_pid = std::process::id();
    let mut results = Vec::new();
    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        // Phase 76: 6개 필드 (pid|name|start|age|suspected|cmd)
        let parts: Vec<&str> = line.splitn(6, '|').collect();
        if parts.len() < 6 {
            continue;
        }
        let pid: u32 = match parts[0].parse() {
            Ok(p) => p,
            Err(_) => continue,
        };
        // 자기 자신 (KDA) 제외
        if pid == kda_pid {
            continue;
        }
        let age_hours: f64 = parts[3].parse().unwrap_or(0.0);
        let suspected = parts[4] == "1";
        results.push(StaleProcess {
            pid,
            name: parts[1].to_string(),
            start_time: parts[2].to_string(),
            age_hours,
            command_line: parts[5].to_string(),
            suspected,
        });
    }
    Ok(results)
}

/// Phase 75 (v0.6.18) — process tree kill.
///
/// taskkill /F /T /PID <pid> — child 까지 강제 종료. K 가 UI 의 "정리하기" 누를 때 호출.
///
/// Phase 76 (v0.6.19) — stdout/stderr 캡처는 유지하되 (에러 메시지 추출 위해),
/// 부모 prosess (Tauri main) 의 stdout/stderr 로 새지 않음. `.output()` 은 inherit 안 함 — OK.
/// 별도 fix 는 sidecar 측에서 Codex 의 stdout 라인 중 "SUCCESS:" / "성공:" prefix skip (Fix #2-B).
#[tauri::command]
fn kill_process_tree(pid: u32) -> Result<(), String> {
    use std::process::Command as StdCommand;
    let kda_pid = std::process::id();
    if pid == kda_pid {
        return Err(format!("KDA 자기 자신 (PID {}) 은 kill 거부", pid));
    }
    let output = StdCommand::new("taskkill")
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .output()
        .map_err(|e| format!("taskkill spawn 실패: {}", e))?;
    if !output.status.success() {
        return Err(format!(
            "taskkill PID {} 실패 (exit {}): {}",
            pid,
            output.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    Ok(())
}

/// Phase 74 (v0.6.17) — 미리보기 파일을 binary 또는 텍스트로 읽기.
///
/// SidePanel.tsx 의 `loadPreview` 가 기존엔 `@tauri-apps/plugin-fs` 의 readFile/readTextFile
/// 사용 → capabilities 의 `fs:scope` 가 default 라 `~/.kda/cwd/runtime/previews/...` 같은
/// K 워크스페이스 path 를 거부 ("forbidden path: runtime/previews/..."). 결과: 모든 이미지/
/// PDF/비디오/오디오 미리보기 fail.
///
/// fix: Rust 측 명시적 command — plugin-fs scope 우회. 안전 검증은 open_path 와 동일하게
/// 신뢰 prefix (USERPROFILE/APPDATA/LOCALAPPDATA/install dir) 안만 허용.
///
/// 반환: as_text=true 면 UTF-8 텍스트, 아니면 raw bytes (Vec<u8>) — frontend 가 base64 변환.
/// v0.7.51 — read_preview_file / grant_media_preview 공용 경로 신뢰 검증.
/// (Phase 74/78/78.1/114/127 규칙 그대로: percent-decode → canonicalize → UNC strip →
///  로컬 drive-letter 또는 WSL UNC 또는 신뢰 prefix.) 통과 시 canonical 경로 반환.
fn resolve_trusted_preview_path(path: &str, purpose: &str) -> Result<PathBuf, String> {
    // Phase 78 (v0.6.21) — react-markdown URL-encoded path 양방향 방어. open_path 와 동일 로직.
    let path = path.to_string();
    let normalized = percent_decode_local_path(&path);
    let p = Path::new(&normalized);
    let canonical = match p.canonicalize() {
        Ok(c) => c,
        Err(e) => return Err(format!("path canonicalize 실패: {} (입력: {} / 정규화: {})", e, path, normalized)),
    };
    // Phase 78.1 (v0.6.23): UNC `\\?\` prefix strip 후 비교. Windows canonicalize 가
    // long path 위해 자동 추가 → trusted_prefixes 매칭 영구 fail. K 의 다른 PC 진단 4중 함정 #4.
    let canonical_full = canonical.to_string_lossy().to_string();
    let canonical_str = strip_unc_prefix(&canonical_full).to_lowercase();

    let home = std::env::var("USERPROFILE").unwrap_or_default().to_lowercase();
    let resource_dir = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|p| p.to_string_lossy().to_lowercase()));
    let appdata = std::env::var("APPDATA").unwrap_or_default().to_lowercase();
    let localappdata = std::env::var("LOCALAPPDATA").unwrap_or_default().to_lowercase();
    let trusted_prefixes: Vec<String> = vec![
        Some(home),
        resource_dir,
        Some(appdata),
        Some(localappdata),
    ]
    .into_iter()
    .flatten()
    .filter(|s| !s.is_empty())
    .collect();

    // Phase 114 (v0.6.69) — 로컬 drive-letter 경로 전체 신뢰 (K 가 직접 클릭한 파일).
    let trusted = is_local_drive_path(&canonical_str)
        || is_wsl_unc_path(&canonical_str)
        || trusted_prefixes
            .iter()
            .any(|prefix| canonical_str.starts_with(prefix));
    if !trusted {
        return Err(format!(
            "신뢰하지 않는 경로 ({} 거부): {}\n네트워크/UNC 경로는 보안상 지원하지 않습니다.",
            purpose,
            canonical.display(),
        ));
    }
    Ok(canonical)
}

#[tauri::command]
fn read_preview_file(path: String, as_text: bool) -> Result<serde_json::Value, String> {
    let canonical = resolve_trusted_preview_path(&path, "미리보기")?;

    // 파일 크기 cap — 100MB 이상은 거부 (메모리 폭주 회피).
    let metadata = std::fs::metadata(&canonical).map_err(|e| format!("metadata 실패: {}", e))?;
    const MAX_SIZE: u64 = 100 * 1024 * 1024;
    if metadata.len() > MAX_SIZE {
        return Err(format!(
            "파일 크기 100MB 초과 ({}MB) — 미리보기 거부",
            metadata.len() / (1024 * 1024)
        ));
    }

    if as_text {
        let s = std::fs::read_to_string(&canonical).map_err(|e| format!("text read 실패: {}", e))?;
        // 텍스트도 100KB 까지만 (frontend 의 truncate 와 일관성).
        // Phase 116 (v0.6.71) — `&s[..100_000]` 는 byte 슬라이스라 100_000 번째 byte 가
        // 한글 등 멀티바이트 char 중간이면 panic ("not a char boundary"). UTF-8 안전 경계로
        // 내려서 자른다 (한글 3byte/자 → 약 2/3 확률로 panic 하던 latent crash).
        let truncated = if s.len() > 100_000 {
            let mut end = 100_000;
            while end > 0 && !s.is_char_boundary(end) {
                end -= 1;
            }
            format!("{}\n\n... [잘림: 100KB 까지만]", &s[..end])
        } else {
            s
        };
        Ok(serde_json::json!({ "text": truncated }))
    } else {
        let bytes = std::fs::read(&canonical).map_err(|e| format!("binary read 실패: {}", e))?;
        Ok(serde_json::json!({ "bytes": bytes }))
    }
}

/// v0.7.51 — 미리보기용 미디어 스트리밍 토큰 발급 (`kdamedia://`, media_preview.rs 참조).
///
/// SidePanel / 채팅 인라인 플레이어가 K 의 클릭(또는 기존 인라인 이미지 표시)으로 호출한다.
/// read_preview_file 과 **같은 신뢰 검증**을 통과한 파일만 토큰을 받는다. 파일 내용은
/// 여기서 읽지 않고, 웹뷰가 Range 요청으로 필요한 구간만 가져간다 (100MB 상한 없음).
#[tauri::command]
fn grant_media_preview(path: String) -> Result<serde_json::Value, String> {
    let canonical = resolve_trusted_preview_path(&path, "미디어 미리보기")?;
    let meta = std::fs::metadata(&canonical).map_err(|e| format!("metadata 실패: {}", e))?;
    if !meta.is_file() {
        return Err(format!("파일이 아닙니다: {}", canonical.display()));
    }
    let mime = media_preview::mime_for(&canonical);
    let token = media_preview::grant(canonical);
    Ok(serde_json::json!({
        "token": token,
        "scheme": media_preview::SCHEME,
        "size": meta.len(),
        "mime": mime,
    }))
}

/// Phase 119 (v0.6.74) — 탐색기式 "거의 모든 파일" 미리보기.
///
/// 원리: Windows 탐색기 썸네일은 `IShellItemImageFactory::GetImage` 로 각 파일의
/// 미리보기 비트맵(문서 첫 페이지/영상 프레임/이미지 등)을 뽑는다. 설치된 프로그램이
/// 등록한 thumbnail provider 가 거의 모든 형식을 커버 → hwp/dwg/psd 등도 정적 이미지로 표시.
///
/// 인터랙티브 IPreviewHandler 호스팅은 네이티브 HWND 를 WebView2 위에 겹쳐야 해서 취약 →
/// 안정적인 정적 썸네일 방식 채택. 못 뽑으면 frontend 가 기존 "연동 열기" 카드로 폴백.
///
/// 안전성: read_preview_file 과 동일한 신뢰 prefix + UNC strip + 로컬 drive-letter 검증.
/// COM 은 전용 스레드에서 STA 초기화 (tokio worker 의 apartment 충돌 회피).
#[cfg(windows)]
#[tauri::command]
fn get_shell_thumbnail(path: String, size: Option<u32>) -> Result<serde_json::Value, String> {
    use std::path::Path;
    let normalized = percent_decode_local_path(&path);
    let p = Path::new(&normalized);
    let canonical = p
        .canonicalize()
        .map_err(|e| format!("path canonicalize 실패: {} (입력: {})", e, path))?;
    let canonical_full = canonical.to_string_lossy().to_string();
    let stripped = strip_unc_prefix(&canonical_full).to_string();
    let canonical_str = stripped.to_lowercase();

    let home = std::env::var("USERPROFILE").unwrap_or_default().to_lowercase();
    let resource_dir = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|p| p.to_string_lossy().to_lowercase()));
    let appdata = std::env::var("APPDATA").unwrap_or_default().to_lowercase();
    let localappdata = std::env::var("LOCALAPPDATA").unwrap_or_default().to_lowercase();
    let trusted_prefixes: Vec<String> = vec![Some(home), resource_dir, Some(appdata), Some(localappdata)]
        .into_iter()
        .flatten()
        .filter(|s| !s.is_empty())
        .collect();
    let trusted = is_local_drive_path(&canonical_str)
        || is_wsl_unc_path(&canonical_str)
        || trusted_prefixes.iter().any(|prefix| canonical_str.starts_with(prefix));
    if !trusted {
        return Err(format!(
            "신뢰하지 않는 경로 (썸네일 거부): {}\n네트워크/UNC 경로는 지원하지 않습니다.",
            canonical.display(),
        ));
    }

    let px = size.unwrap_or(512).clamp(64, 2048) as i32;

    // COM 은 전용 스레드에서 (apartment 격리). join 으로 결과 수령.
    let handle = std::thread::spawn(move || -> Result<Vec<u8>, String> {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::SIZE;
        use windows::Win32::Graphics::Gdi::{
            CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC,
            BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
        };
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
        use windows::Win32::UI::Shell::{
            SHCreateItemFromParsingName, IShellItemImageFactory, SIIGBF_BIGGERSIZEOK,
        };

        unsafe {
            let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let need_uninit = hr.is_ok();
            let inner = (|| -> Result<Vec<u8>, String> {
                let wide: Vec<u16> = OsStr::new(&stripped).encode_wide().chain(std::iter::once(0)).collect();
                let factory: IShellItemImageFactory =
                    SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None)
                        .map_err(|e| format!("SHCreateItemFromParsingName 실패: {}", e))?;
                let sz = SIZE { cx: px, cy: px };
                let hbitmap: HBITMAP = factory
                    .GetImage(sz, SIIGBF_BIGGERSIZEOK)
                    .map_err(|e| format!("GetImage 실패 (썸네일 없음): {}", e))?;

                let png_res = (|| -> Result<Vec<u8>, String> {
                    let mut bmp = BITMAP::default();
                    let got = GetObjectW(
                        HGDIOBJ(hbitmap.0),
                        std::mem::size_of::<BITMAP>() as i32,
                        Some(&mut bmp as *mut _ as *mut std::ffi::c_void),
                    );
                    if got == 0 {
                        return Err("GetObjectW 실패".into());
                    }
                    let width = bmp.bmWidth;
                    let height = bmp.bmHeight;
                    if width <= 0 || height <= 0 {
                        return Err("비트맵 크기 0".into());
                    }
                    let screen = GetDC(None);
                    let mem_dc: HDC = CreateCompatibleDC(Some(screen));
                    let mut bi = BITMAPINFO {
                        bmiHeader: BITMAPINFOHEADER {
                            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                            biWidth: width,
                            biHeight: -height, // top-down
                            biPlanes: 1,
                            biBitCount: 32,
                            biCompression: 0, // BI_RGB
                            ..Default::default()
                        },
                        ..Default::default()
                    };
                    let mut buf = vec![0u8; (width as usize) * (height as usize) * 4];
                    let scan = GetDIBits(
                        mem_dc,
                        hbitmap,
                        0,
                        height as u32,
                        Some(buf.as_mut_ptr() as *mut std::ffi::c_void),
                        &mut bi,
                        DIB_RGB_COLORS,
                    );
                    let _ = DeleteDC(mem_dc);
                    ReleaseDC(None, screen);
                    if scan == 0 {
                        return Err("GetDIBits 실패".into());
                    }
                    // BGRA → RGBA + 셸 썸네일의 alpha=0 (불투명인데 투명으로 보이는) 함정 보정.
                    let mut any_alpha = false;
                    for px4 in buf.chunks_exact(4) {
                        if px4[3] != 0 {
                            any_alpha = true;
                            break;
                        }
                    }
                    for px4 in buf.chunks_exact_mut(4) {
                        px4.swap(0, 2); // B<->R
                        if !any_alpha {
                            px4[3] = 255;
                        }
                    }
                    let mut out: Vec<u8> = Vec::new();
                    {
                        use image::ImageEncoder;
                        let encoder = image::codecs::png::PngEncoder::new(&mut out);
                        encoder
                            .write_image(&buf, width as u32, height as u32, image::ExtendedColorType::Rgba8)
                            .map_err(|e| format!("PNG 인코딩 실패: {}", e))?;
                    }
                    Ok(out)
                })();

                let _ = DeleteObject(HGDIOBJ(hbitmap.0));
                png_res
            })();
            if need_uninit {
                CoUninitialize();
            }
            inner
        }
    });

    let png = handle
        .join()
        .map_err(|_| "썸네일 스레드 패닉".to_string())??;
    Ok(serde_json::json!({ "dataUrl": format!("data:image/png;base64,{}", base64_encode_std(&png)) }))
}

/// 의존성 없는 표준 base64 인코더 (썸네일 PNG → data URL).
#[cfg(windows)]
fn base64_encode_std(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        out.push(T[(b0 >> 2) as usize] as char);
        out.push(T[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(T[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(T[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// non-Windows 빌드용 스텁 (generate_handler 심볼 유지). 실제 배포는 Windows 전용.
#[cfg(not(windows))]
#[tauri::command]
fn get_shell_thumbnail(_path: String, _size: Option<u32>) -> Result<serde_json::Value, String> {
    Err("shell thumbnail 은 Windows 에서만 지원됩니다.".into())
}

/// Phase 80 (v0.6.24) — Final-Review Gate.
///
/// folder_path 의 같은 폴더에서 `qa-report.json` 을 찾아 parse 후 반환. SidePanel 의
/// loadPreview 직전에 호출 — FINAL_CANDIDATE 외 status 면 차단.
///
/// 안전성: read_preview_file 과 동일한 신뢰 prefix + UNC strip 검증.
/// qa-report.json 형식 (v1):
///   {
///     "version": 1,
///     "files": {
///       "<filename>": { "status": "FINAL_CANDIDATE" | "HOLD" | "FAIL", "reason"?: "...", "qa_at"?: "..." }
///     }
///   }
///
/// 반환:
/// - { "exists": false }                          - qa-report.json 없음 (legacy 폴더 = 통과)
/// - { "exists": true, "content": <json>, "raw": "<text>" } - 정상 parse
/// - { "exists": true, "error": "..." }           - 파일은 있는데 parse 실패
#[tauri::command]
fn read_qa_report(folder_path: String) -> Result<serde_json::Value, String> {
    use std::path::Path;
    let normalized = percent_decode_local_path(&folder_path);
    let folder = Path::new(&normalized);
    let canonical = match folder.canonicalize() {
        Ok(c) => c,
        Err(e) => return Err(format!("folder canonicalize 실패: {} (입력: {} / 정규화: {})", e, folder_path, normalized)),
    };
    let canonical_full = canonical.to_string_lossy().to_string();
    let canonical_str = strip_unc_prefix(&canonical_full).to_lowercase();

    let home = std::env::var("USERPROFILE").unwrap_or_default().to_lowercase();
    let appdata = std::env::var("APPDATA").unwrap_or_default().to_lowercase();
    let localappdata = std::env::var("LOCALAPPDATA").unwrap_or_default().to_lowercase();
    let trusted_prefixes: Vec<String> = vec![home, appdata, localappdata]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect();
    // Phase 114 (v0.6.69) — read_preview_file 과 동일 정책 (로컬 drive-letter 전체 신뢰).
    // 프리뷰가 열리는 폴더의 qa-report 검사도 같이 통과해야 gate 일관성 유지.
    let trusted = is_local_drive_path(&canonical_str)
        || is_wsl_unc_path(&canonical_str)
        || trusted_prefixes.iter().any(|p| canonical_str.starts_with(p));
    if !trusted {
        return Err(format!(
            "신뢰하지 않는 경로 (qa-report 거부): {}\n네트워크/UNC 경로는 보안상 지원하지 않습니다.",
            canonical.display(),
        ));
    }

    let qa_path = canonical.join("qa-report.json");
    if !qa_path.exists() {
        return Ok(serde_json::json!({ "exists": false }));
    }
    let raw = match std::fs::read_to_string(&qa_path) {
        Ok(s) => s,
        Err(e) => {
            return Ok(serde_json::json!({
                "exists": true,
                "error": format!("read 실패: {}", e),
            }));
        }
    };
    // UTF-8 BOM strip (Windows tooling 이 자주 생성)
    let cleaned = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
    match serde_json::from_str::<serde_json::Value>(cleaned) {
        Ok(parsed) => Ok(serde_json::json!({
            "exists": true,
            "content": parsed,
            "raw": cleaned,
        })),
        Err(e) => Ok(serde_json::json!({
            "exists": true,
            "error": format!("JSON parse 실패: {}", e),
            "raw": cleaned,
        })),
    }
}

/// Phase 81 (v0.6.25) — Lee Profile read + 첫 진입 시 example template 자동 생성.
///
/// `~/.kda/lee-profile.md` 파일 read. 없으면 example template 박아 K 가 즉시 편집 가능하게 함.
/// sidecar 의 loadMemoryContext 가 매 turn 시작 시 이 파일 내용을 system prompt 첫머리에 prepend.
///
/// 반환: { path: "...", exists: bool, content: "<markdown>", bytes: N, justCreated: bool }
#[tauri::command]
fn read_lee_profile() -> Result<serde_json::Value, String> {
    let home = std::env::var("USERPROFILE").map_err(|e| format!("USERPROFILE 못 읽음: {}", e))?;
    let kda_dir = std::path::PathBuf::from(&home).join(".kda");
    let profile_path = kda_dir.join("lee-profile.md");

    if profile_path.exists() {
        let raw = std::fs::read_to_string(&profile_path)
            .map_err(|e| format!("lee-profile.md read 실패: {}", e))?;
        let cleaned = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw).to_string();
        let bytes = cleaned.len();
        return Ok(serde_json::json!({
            "path": profile_path.to_string_lossy(),
            "exists": true,
            "content": cleaned,
            "bytes": bytes,
            "justCreated": false,
        }));
    }

    // 첫 진입 — 부모 폴더 보장 + example template 생성. K 가 편집해서 자기 규칙 채울 수 있게.
    if let Err(e) = std::fs::create_dir_all(&kda_dir) {
        return Err(format!("~/.kda 폴더 생성 실패 ({}): {}", kda_dir.display(), e));
    }

    let template = "# K(Lee) 의 개인 응답 규칙\n\
\n\
> 이 파일에 K 본인이 직접 정의한 응답 스타일/규칙을 채우세요.\n\
> 매 turn 시작 시 sidecar 가 system prompt 첫머리에 자동 prepend 합니다.\n\
> Settings → 안전 탭 → \"🪪 Lee Profile\" 섹션에서 토글 OFF 하면 prepend 안 됩니다.\n\
\n\
## 응답 스타일\n\
\n\
- 한국어 우선 (코드/명령어 제외)\n\
- 증거 없는 완료 보고 금지 — 항상 검증 가능한 출력으로 마무리\n\
- 긴 작업은 5분 단위 evidence update 또는 진행 상황 보고\n\
\n\
## 자주 하는 작업의 규칙\n\
\n\
- SIGILFALL: 의도 → 룰 → 콘티 → QA 순서 먼저, 그 다음 생성\n\
- 링크는 K 가 KDA 안에서 미리보기 가능한 로컬 경로 우선 (http URL 보다)\n\
- raw 생성컷은 final-review 통과한 것만 K 에게 노출 (qa-report.json + Phase 80 Gate 활용)\n\
\n\
## 금지 사항\n\
\n\
- 파괴적 작업 (force push / 대량 삭제 / 자동시작 등록 등) 은 사전 명시 승인 없이 실행 금지\n\
- (필요한 항목 추가)\n";

    if let Err(e) = std::fs::write(&profile_path, template.as_bytes()) {
        return Err(format!("lee-profile.md template 쓰기 실패: {}", e));
    }
    Ok(serde_json::json!({
        "path": profile_path.to_string_lossy(),
        "exists": true,
        "content": template,
        "bytes": template.len(),
        "justCreated": true,
    }))
}

/// Phase 81 (v0.6.25) — lee-profile.md 를 OS 기본 텍스트 에디터로 open.
///
/// open_path 와 같은 cmd start 사용 — Windows 의 .md 기본 연결 앱 (메모장 / VS Code 등) 호출.
/// 신뢰 prefix 검증 생략 (~/.kda 안 고정 path 라 안전).
#[tauri::command]
fn open_lee_profile_in_editor() -> Result<(), String> {
    let home = std::env::var("USERPROFILE").map_err(|e| format!("USERPROFILE 못 읽음: {}", e))?;
    let profile_path = std::path::PathBuf::from(home).join(".kda").join("lee-profile.md");
    if !profile_path.exists() {
        // read_lee_profile 가 먼저 호출되어야 — template 생성 path. 안전망으로 빈 파일 박음.
        if let Some(parent) = profile_path.parent() {
            std::fs::create_dir_all(parent).ok();
        }
        std::fs::write(&profile_path, "# K(Lee) 의 개인 응답 규칙\n").ok();
    }
    #[cfg(target_os = "windows")]
    {
        use std::process::Command as StdCommand;
        let path_str = profile_path.to_string_lossy().to_string();
        let mut cmd = StdCommand::new("cmd");
        cmd.args(["/c", "start", "", &path_str]);
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| format!("cmd start spawn 실패: {}", e))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        return Err("open_lee_profile_in_editor 는 Windows 전용".to_string());
    }
    Ok(())
}

/// 회피책: 시스템 기본 브라우저 (Edge/Chrome/Firefox) 로 열기 — Google OAuth 제약 없음 +
/// K 평소 브라우저의 cookie 영속 → 다음에 그 브라우저에서 anthropic 들어갈 때도 자동 로그인.
///
/// frontend 호출 시그니처는 backward compat 위해 유지 (label, title 은 무시).
/// 함수명도 그대로 — frontend invoke 부분 변경 안 해도 됨.
#[tauri::command]
async fn open_external_webview(
    app: AppHandle,
    url: String,
    label: String,
    title: Option<String>,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    // URL validate — 비정상 URL 로 OS 핸들러에 흘리는 거 방지
    let _ = url::Url::parse(&url).map_err(|e| format!("invalid URL: {}", e))?;
    log_lifecycle(
        "runtime.log",
        &format!(
            "open_external_webview → system browser url={} label={} title={:?}",
            url, label, title
        ),
    );
    // 두 번째 인자 None = OS 기본 핸들러 (Edge/Chrome/Firefox 중 K 의 default).
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| format!("system browser open 실패: {}", e))?;
    Ok(())
}

/// Codex CLI 가 PATH 에 있는지.
fn codex_cli_path() -> Option<String> {
    if let Some(cli) = managed_executable("codex") {
        return Some(cli.to_string_lossy().into_owned());
    }
    // Windows: codex.cmd, codex.ps1, codex.exe 순으로 시도.
    // npm 글로벌 install 위치는 보통 %APPDATA%/npm 안에 codex.cmd 가 있음.
    let appdata = std::env::var("APPDATA").ok()?;
    let candidates = [
        format!("{}/npm/codex.cmd", appdata),
        format!("{}/npm/codex.ps1", appdata),
        "codex.cmd".to_string(),
        "codex".to_string(),
    ];
    candidates.into_iter().find(|p| std::path::Path::new(p).exists() || p == "codex.cmd" || p == "codex")
}

/// `codex login` 을 background spawn — 시스템 브라우저가 자동으로 OAuth 페이지 열림.
/// 실행 직후 즉시 반환. 진행 상황은 codex_login_status 로 poll.
#[tauri::command]
async fn codex_login() -> Result<(), String> {
    log_lifecycle("runtime.log", "codex_login spawning");
    // Windows: cmd /c codex.cmd login (npm 글로벌 install 위치).
    // 콘솔 창은 안 보이게 — CREATE_NO_WINDOW (0x08000000) flag.
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let cli = codex_cli_path().ok_or("Codex CLI를 찾을 수 없습니다.")?;
        let mut command = std::process::Command::new("cmd");
        if cli.ends_with(".exe") {
            command = std::process::Command::new(&cli);
        } else {
            command.args(["/c", &cli]);
        }
        command.arg("login")
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|e| format!("codex login spawn 실패: {}", e))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::process::Command::new("codex")
            .arg("login")
            .spawn()
            .map_err(|e| format!("codex login spawn 실패: {}", e))?;
    }
    Ok(())
}

#[derive(Clone, serde::Serialize)]
struct CodexLoginStatus {
    authenticated: bool,
    cli_available: bool,
    auth_path: String,
}

/// Codex 인증 상태 — Settings UI 가 poll 해서 표시.
///
/// Phase 20 (v0.5.6) 강화:
/// 옛 동작은 `auth.exists()` 만 체크 → false positive (예: OneDrive 로 다른 PC 의 auth.json
/// 동기화됐거나, codex CLI 깔지 않았는데도 옛 잔존 파일 있는 경우 "✓ 로그인됨" 표시되어
/// K 가 실제 채팅 보내면 fail).
///
/// 새 동작:
///   1. cli_available = codex_cli_path().is_some() (CLI 자체 없으면 무조건 not authenticated)
///   2. authenticated = cli_available && auth.exists() && (auth.json 안 access_token 추출 가능)
///   3. 둘 중 하나 fail 이어도 false 반환 — UI 가 정확한 상태 표시
#[tauri::command]
async fn codex_login_status() -> Result<CodexLoginStatus, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    let auth = std::path::Path::new(&home).join(".codex").join("auth.json");
    let cli_available = codex_cli_path().is_some();
    // Valid 검증: 파일 있고 + JSON 파싱되고 + access_token 필드 추출 가능해야 진짜 인증됨
    let authenticated = cli_available && auth.exists() && read_codex_access_token().is_ok();
    Ok(CodexLoginStatus {
        authenticated,
        cli_available,
        auth_path: auth.to_string_lossy().to_string(),
    })
}

// ────────── Phase 135 — Gemini CLI 구독 OAuth 내장 로그인 ──────────
//
// gemini CLI 는 codex 와 달리 `login` 서브커맨드가 없어 백그라운드 spawn 으론 못 푼다.
// 실제 OAuth 플로우 (loopback 콜백 서버 + 토큰 교환 + ~/.gemini/oauth_creds.json 캐시) 는
// sidecar (Node) 가 수행 — 여기는 sidecar stdin 으로 트리거를 흘리는 thin wrapper 와
// 상태 조회 (creds 파일 검사) 만 담당. 브라우저는 sidecar 가 시스템 기본 브라우저로 연다
// (pitfall_oauth_embedded_webview — embedded webview 금지).

/// Gemini CLI 가 PATH 에 있는지 (codex_cli_path 와 동일 패턴).
fn gemini_cli_path() -> Option<String> {
    let appdata = std::env::var("APPDATA").ok()?;
    let candidates = [
        format!("{}/npm/gemini.cmd", appdata),
        format!("{}/npm/gemini.ps1", appdata),
    ];
    candidates
        .into_iter()
        .find(|p| std::path::Path::new(p).exists())
}

/// 구독 OAuth 로그인 시작 — sidecar 가 loopback 서버 + 시스템 브라우저 + 토큰 캐시 수행.
/// 즉시 반환. 진행 상황은 gemini_login_status 로 poll.
#[tauri::command]
async fn gemini_login() -> Result<(), String> {
    log_lifecycle("runtime.log", "gemini_login → sidecar gemini_oauth_login");
    send_to_sidecar(serde_json::json!({ "type": "gemini_oauth_login" })).await
}

#[derive(Clone, serde::Serialize)]
struct GeminiLoginStatus {
    authenticated: bool,
    cli_available: bool,
    auth_path: String,
}

/// Gemini 인증 상태 — Settings UI 가 poll 해서 표시.
/// authenticated = CLI 설치됨 + oauth_creds.json 파싱 가능 + refresh_token 또는
/// 미만료 access_token 존재 (codex_login_status 의 false-positive 방지 교훈 동일 적용).
#[tauri::command]
async fn gemini_login_status() -> Result<GeminiLoginStatus, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    let creds = std::path::Path::new(&home).join(".gemini").join("oauth_creds.json");
    let cli_available = gemini_cli_path().is_some();
    let creds_valid = std::fs::read_to_string(&creds)
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .map(|v| {
            let has_refresh = v
                .get("refresh_token")
                .and_then(|t| t.as_str())
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            if has_refresh {
                return true;
            }
            // refresh 없으면 access_token 미만료 여부로 판정
            let has_access = v
                .get("access_token")
                .and_then(|t| t.as_str())
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            let expiry = v.get("expiry_date").and_then(|e| e.as_f64()).unwrap_or(0.0);
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as f64)
                .unwrap_or(f64::MAX);
            has_access && (expiry == 0.0 || expiry > now_ms + 60_000.0)
        })
        .unwrap_or(false);
    Ok(GeminiLoginStatus {
        authenticated: cli_available && creds_valid,
        cli_available,
        auth_path: creds.to_string_lossy().to_string(),
    })
}

// ────────── Phase 15.5 — Codex Usage API ──────────
//
// `https://chatgpt.com/backend-api/codex/usage` 는 ChatGPT 백엔드의 비공식 endpoint.
// `~/.codex/auth.json` 의 OAuth access_token 을 Bearer 로 보내면 5h primary + 7d secondary
// rate limit 을 JSON 으로 받음. Anthropic 의 rate_limit_event 와 동등한 데이터.
//
// 비공식이라 깨질 위험 있음 → 호출 실패는 silently 처리 (UI 가 stale 표시).
// 토큰은 hourly expire — refresh 는 codex CLI 가 별도로 처리하므로 우리는 현재 access_token
// 만 읽어 사용. 401 받으면 K 가 codex login 다시 해야 한다는 신호.

#[derive(serde::Deserialize)]
struct CodexAuthFile {
    tokens: Option<CodexAuthTokens>,
    #[serde(rename = "access_token")]
    access_token_top: Option<String>,
}

#[derive(serde::Deserialize)]
struct CodexAuthTokens {
    access_token: Option<String>,
}

fn read_codex_access_token() -> Result<String, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| "HOME/USERPROFILE 환경변수 없음".to_string())?;
    let path = std::path::Path::new(&home).join(".codex").join("auth.json");
    if !path.exists() {
        return Err(format!("auth.json 없음 ({}). codex login 먼저 필요.", path.display()));
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("auth.json 읽기 실패: {}", e))?;
    let parsed: CodexAuthFile = serde_json::from_str(&raw)
        .map_err(|e| format!("auth.json JSON 파싱 실패: {}", e))?;
    // 형식 변동성: 최상위 access_token 또는 tokens.access_token 둘 다 시도.
    parsed
        .tokens
        .and_then(|t| t.access_token)
        .or(parsed.access_token_top)
        .ok_or_else(|| "auth.json 안 access_token 없음".to_string())
}

/// Codex 의 5h+주간 한도 정보 가져오기.
/// 응답 raw JSON 그대로 반환 — frontend 가 normalize.
/// 실패 (네트워크, 401, parsing) 는 Err 로 — frontend 는 silently swallow.
#[tauri::command]
async fn codex_fetch_usage() -> Result<serde_json::Value, String> {
    let token = read_codex_access_token()?;
    let resp = reqwest::Client::new()
        .get("https://chatgpt.com/backend-api/codex/usage")
        .bearer_auth(&token)
        .header("User-Agent", "K-Desktop-Agent/0.4.6 (codex-usage-poll)")
        .send()
        .await
        .map_err(|e| format!("HTTP 요청 실패: {}", e))?;
    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("응답 읽기 실패: {}", e))?;
    if !status.is_success() {
        let snippet: String = body.chars().take(200).collect();
        return Err(format!(
            "HTTP {} — {} (codex login 만료됐을 수 있음)",
            status.as_u16(),
            snippet
        ));
    }
    let json: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("응답 JSON 파싱 실패: {}", e))?;
    // Phase 31 (v0.5.19): top-level keys + 첫 500자 디버그 로깅 — schema 변경 진단용.
    // K 가 sidecar.log 한 줄 보내주면 normalizeRateLimit 의 schema 정확히 패치 가능.
    let top_keys: Vec<String> = json
        .as_object()
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_else(|| vec!["(not-an-object)".to_string()]);
    let snippet: String = body.chars().take(500).collect();
    log_lifecycle(
        "runtime.log",
        &format!(
            "codex_fetch_usage OK status={} bodyLen={} topKeys=[{}] snippet={}",
            status.as_u16(),
            body.len(),
            top_keys.join(","),
            snippet
        ),
    );
    Ok(json)
}

/// v0.7.53 — 텔레그램 브리지 로그 — `<data_root>/telegram-bridge.log` 에 한 줄 append.
/// 2026-10-29 점검에서 회신 성공/실패 기록이 없어 10/27 회신 도달 여부를 확인할 수 없었다.
/// 프론트가 로컬시각 포함 라인을 만들어 넘기고 토큰은 프론트에서 가린다. 실패해도 앱 안 죽임.
#[tauri::command]
fn telegram_log(line: String) -> Result<(), String> {
    let root = data_root();
    let _ = std::fs::create_dir_all(&root);
    let path = root.join("telegram-bridge.log");
    rotate_log_if_needed(&path, 2 * 1024 * 1024, 3);
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("telegram-bridge.log 열기 실패: {}", e))?;
    writeln!(f, "{}", line).map_err(|e| format!("로그 작성 실패: {}", e))?;
    Ok(())
}

/// Phase 127 (v0.6.82) — 텔레그램 봇 브리지: getUpdates long-polling.
/// offset 이후 새 message 업데이트만 받아옴. 응답 raw JSON 그대로 반환 (frontend 파싱).
/// 토큰은 frontend(Settings localStorage)에서 받아 그때그때 전달 — Rust 측 영속 저장 없음.
/// CORS 회피를 위해 webview fetch 대신 Rust reqwest 로 호출 (api.telegram.org 가 CORS 미보장).
#[tauri::command]
async fn telegram_get_updates(token: String, offset: i64) -> Result<serde_json::Value, String> {
    let token = token.trim();
    if token.is_empty() {
        return Err("봇 토큰이 비어 있음".to_string());
    }
    // bot<token> 경로. token 은 path segment 라 그대로. 35s client timeout > 25s long-poll.
    let url = format!("https://api.telegram.org/bot{}/getUpdates", token);
    let resp = reqwest::Client::new()
        .get(&url)
        .query(&[
            ("offset", offset.to_string()),
            ("timeout", "25".to_string()),
            ("allowed_updates", "[\"message\",\"callback_query\"]".to_string()),
        ])
        .timeout(std::time::Duration::from_secs(35))
        .send()
        .await
        .map_err(|e| format!("HTTP 요청 실패: {}", e.without_url()))?; // v0.7.53 — URL 에 봇 토큰이 들어 있어 오류문에서 제거
    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("응답 읽기 실패: {}", e))?;
    if !status.is_success() {
        let snippet: String = body.chars().take(200).collect();
        return Err(format!("HTTP {} — {}", status.as_u16(), snippet));
    }
    serde_json::from_str(&body).map_err(|e| format!("응답 JSON 파싱 실패: {}", e))
}

/// Phase 127 (v0.6.82) — 텔레그램 sendMessage.
/// text 4096자 초과분은 frontend 가 미리 분할해 여러 번 호출. parse_mode 없음 (plain text — 마크다운 오류 회피).
#[tauri::command]
async fn telegram_send_message(
    token: String,
    chat_id: String,
    text: String,
) -> Result<serde_json::Value, String> {
    let token = token.trim();
    if token.is_empty() {
        return Err("봇 토큰이 비어 있음".to_string());
    }
    let url = format!("https://api.telegram.org/bot{}/sendMessage", token);
    let resp = reqwest::Client::new()
        .post(&url)
        .json(&serde_json::json!({
            "chat_id": chat_id,
            "text": text,
            "disable_web_page_preview": true,
        }))
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("HTTP 요청 실패: {}", e.without_url()))?; // v0.7.53 — URL 에 봇 토큰이 들어 있어 오류문에서 제거
    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("응답 읽기 실패: {}", e))?;
    if !status.is_success() {
        let snippet: String = body.chars().take(300).collect();
        return Err(format!("HTTP {} — {}", status.as_u16(), snippet));
    }
    serde_json::from_str(&body).map_err(|e| format!("응답 JSON 파싱 실패: {}", e))
}

/// v0.7.54 — 텔레그램 Bot API 범용 호출 (버튼·메시지 수정·콜백 응답·파일 조회).
/// 허용 메서드만 통과 — 프론트가 임의 메서드(setWebhook 등)를 부르지 못하게 한다.
const TELEGRAM_ALLOWED_METHODS: &[&str] = &[
    "sendMessage",
    "editMessageText",
    "editMessageReplyMarkup",
    "answerCallbackQuery",
    "deleteMessage",
    "getFile",
    "getMe",
    // v0.7.93 — 입력창 "/" 명령 목록과 메뉴 버튼 (봇 UI 설정만, 메시지 수신 경로는 바꾸지 않음).
    "setMyCommands",
    "setChatMenuButton",
];

#[cfg(test)]
mod telegram_allowlist_tests {
    use super::TELEGRAM_ALLOWED_METHODS;
    #[test]
    fn hub_ui_methods_allowed_and_webhook_blocked() {
        for m in ["sendMessage", "setMyCommands", "setChatMenuButton"] {
            assert!(TELEGRAM_ALLOWED_METHODS.contains(&m), "{m}");
        }
        // 수신 경로를 바꾸거나 토큰을 넘기는 메서드는 계속 차단.
        for m in ["setWebhook", "deleteWebhook", "logOut", "close"] {
            assert!(!TELEGRAM_ALLOWED_METHODS.contains(&m), "{m}");
        }
    }
}

async fn telegram_post_json(token: &str, method: &str, payload: &serde_json::Value) -> Result<serde_json::Value, String> {
    let token = token.trim();
    if token.is_empty() {
        return Err("봇 토큰이 비어 있음".to_string());
    }
    if !TELEGRAM_ALLOWED_METHODS.contains(&method) {
        return Err(format!("허용되지 않은 텔레그램 메서드: {}", method));
    }
    let url = format!("https://api.telegram.org/bot{}/{}", token, method);
    let resp = reqwest::Client::new()
        .post(&url)
        .json(payload)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("HTTP 요청 실패: {}", e.without_url()))?;
    let status = resp.status();
    let body = resp.text().await.map_err(|e| format!("응답 읽기 실패: {}", e))?;
    if !status.is_success() {
        let snippet: String = body.chars().take(300).collect();
        return Err(format!("HTTP {} — {}", status.as_u16(), snippet));
    }
    serde_json::from_str(&body).map_err(|e| format!("응답 JSON 파싱 실패: {}", e))
}

#[tauri::command]
async fn telegram_call(token: String, method: String, payload: serde_json::Value) -> Result<serde_json::Value, String> {
    telegram_post_json(&token, &method, &payload).await
}

const TG_PHOTO_MAX: u64 = 10 * 1024 * 1024;
const TG_DOC_MAX: u64 = 50 * 1024 * 1024;

/// v0.7.54 — 로컬 이미지/파일 전송. 이미지 10MB 이하 = sendPhoto, 그 외 50MB 이하 = sendDocument.
/// 오류문 앞머리는 기계 판독용 코드(`not_found:` / `too_large:` / `not_file:`) — 프론트가 사유를 안내.
#[tauri::command]
async fn telegram_send_file(
    token: String,
    chat_id: String,
    path: String,
    caption: Option<String>,
) -> Result<serde_json::Value, String> {
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("봇 토큰이 비어 있음".to_string());
    }
    let p = PathBuf::from(&path);
    let meta = tokio::fs::metadata(&p).await.map_err(|_| format!("not_found: {}", path))?;
    if !meta.is_file() {
        return Err(format!("not_file: {}", path));
    }
    let size = meta.len();
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let is_image = matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif");
    let as_photo = is_image && size <= TG_PHOTO_MAX && ext != "gif";
    if size > TG_DOC_MAX {
        return Err(format!("too_large: {} bytes", size));
    }
    let bytes = tokio::fs::read(&p).await.map_err(|e| format!("not_found: 읽기 실패 {}", e))?;
    let file_name = p.file_name().and_then(|n| n.to_str()).unwrap_or("file").to_string();
    let field = if as_photo { "photo" } else { "document" };
    let method = if as_photo { "sendPhoto" } else { "sendDocument" };
    let part = reqwest::multipart::Part::bytes(bytes).file_name(file_name);
    let mut form = reqwest::multipart::Form::new().text("chat_id", chat_id).part(field, part);
    if let Some(c) = caption {
        let c: String = c.chars().take(1000).collect(); // caption 1024자 제한
        form = form.text("caption", c);
    }
    let url = format!("https://api.telegram.org/bot{}/{}", token, method);
    let resp = reqwest::Client::new()
        .post(&url)
        .multipart(form)
        .timeout(std::time::Duration::from_secs(120))
        .send()
        .await
        .map_err(|e| format!("HTTP 요청 실패: {}", e.without_url()))?;
    let status = resp.status();
    let body = resp.text().await.map_err(|e| format!("응답 읽기 실패: {}", e))?;
    if !status.is_success() {
        let snippet: String = body.chars().take(300).collect();
        return Err(format!("HTTP {} — {}", status.as_u16(), snippet));
    }
    serde_json::from_str(&body).map_err(|e| format!("응답 JSON 파싱 실패: {}", e))
}

fn sanitize_inbox_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let trimmed = cleaned.trim_matches('.').to_string();
    let base = if trimmed.is_empty() { "file".to_string() } else { trimmed };
    base.chars().take(120).collect()
}

/// v0.7.54 — 폰에서 보낸 사진/파일을 `<data_root>/inbox/YYYYMMDD/` 에 저장하고 경로를 반환.
/// Bot API getFile 상한(20MB)을 그대로 따른다. 같은 이름이면 시각 접두로 덮어쓰기를 피한다.
#[tauri::command]
async fn telegram_download_file(
    token: String,
    file_id: String,
    file_name: Option<String>,
    day: Option<String>,
) -> Result<String, String> {
    let info = telegram_post_json(&token, "getFile", &serde_json::json!({ "file_id": file_id })).await?;
    let file_path = info
        .get("result")
        .and_then(|r| r.get("file_path"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "getFile 응답에 file_path 없음 (20MB 초과일 수 있음)".to_string())?
        .to_string();
    let size = info.get("result").and_then(|r| r.get("file_size")).and_then(|v| v.as_u64()).unwrap_or(0);
    if size > 20 * 1024 * 1024 {
        return Err(format!("too_large: {} bytes", size));
    }
    let url = format!("https://api.telegram.org/file/bot{}/{}", token.trim(), file_path);
    let resp = reqwest::Client::new()
        .get(&url)
        .timeout(std::time::Duration::from_secs(120))
        .send()
        .await
        .map_err(|e| format!("다운로드 실패: {}", e.without_url()))?;
    if !resp.status().is_success() {
        return Err(format!("다운로드 HTTP {}", resp.status().as_u16()));
    }
    let bytes = resp.bytes().await.map_err(|e| format!("다운로드 읽기 실패: {}", e))?;
    // 날짜 폴더는 프론트의 로컬 날짜(YYYYMMDD)를 받는다 — 형식이 다르면 "undated".
    let day = day.filter(|d| d.len() == 8 && d.chars().all(|c| c.is_ascii_digit())).unwrap_or_else(|| "undated".to_string());
    let dir = data_root().join("inbox").join(day);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| format!("inbox 폴더 생성 실패: {}", e))?;
    let fallback = file_path.rsplit('/').next().unwrap_or("file").to_string();
    let name = sanitize_inbox_name(file_name.as_deref().unwrap_or(&fallback));
    let mut target = dir.join(&name);
    if target.exists() {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        target = dir.join(format!("{}_{}", secs, name));
    }
    tokio::fs::write(&target, &bytes).await.map_err(|e| format!("저장 실패: {}", e))?;
    Ok(target.to_string_lossy().replace('\\', "/"))
}

/// v0.7.54 — Codex 단발 호출 (텔레그램 분류·요약용). 도구 없는 짧은 질의 1회, 콘솔 창 숨김,
/// 시간 제한 초과 시 프로세스 종료. 프롬프트는 stdin(`-`)으로 넘겨 cmd 인용 문제를 피하고,
/// 최종 답변은 `--output-last-message` 파일에서 읽는다 (2026-10-29 실측: gpt-6-luna 4.7초 rc=0).
#[tauri::command]
async fn codex_oneshot(prompt: String, model: Option<String>, timeout_secs: Option<u64>) -> Result<String, String> {
    let codex = codex_cli_path().ok_or_else(|| "codex_missing: Codex CLI 를 찾을 수 없음".to_string())?;
    let model = model.unwrap_or_else(|| "gpt-6-luna".to_string());
    if !model.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.' || c == '_') {
        return Err("잘못된 모델 이름".to_string());
    }
    let timeout = Duration::from_secs(timeout_secs.unwrap_or(20).clamp(5, 120));
    let work = std::env::temp_dir().join("kda-codex-oneshot");
    let _ = std::fs::create_dir_all(&work);
    let out_file = work.join(format!("last-{}.txt", uuid::Uuid::new_v4()));
    let mut cmd = if codex.ends_with(".exe") {
        Command::new(&codex)
    } else {
        let mut command = Command::new("cmd");
        command.args(["/c", &codex]);
        command
    };
    cmd.args(["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-m", &model])
        .args(["-c", "model_reasoning_effort=\"low\""])
        .arg("--output-last-message")
        .arg(&out_file)
        .arg("-")
        .current_dir(&work)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.spawn().map_err(|e| format!("codex 실행 실패: {}", e))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(prompt.as_bytes()).await.map_err(|e| format!("codex 입력 실패: {}", e))?;
        drop(stdin);
    }
    let waited = tokio::time::timeout(timeout, child.wait_with_output()).await;
    let output = match waited {
        Ok(r) => r.map_err(|e| format!("codex 대기 실패: {}", e))?,
        Err(_) => {
            let _ = std::fs::remove_file(&out_file);
            return Err(format!("timeout: {}초 초과", timeout.as_secs()));
        }
    };
    let text = std::fs::read_to_string(&out_file).unwrap_or_default();
    let _ = std::fs::remove_file(&out_file);
    if !output.status.success() {
        let err: String = String::from_utf8_lossy(&output.stderr).chars().rev().take(300).collect::<String>().chars().rev().collect();
        return Err(format!("codex_failed: rc={:?} {}", output.status.code(), err.trim()));
    }
    if text.trim().is_empty() {
        return Err("codex_empty: 답변이 비어 있음".to_string());
    }
    Ok(text.trim().to_string())
}

/// `codex mcp add k-personal -- python <K-Personal-MCP/server.py>` 한 번 실행.
/// 이미 등록돼있으면 에러 — 그래도 무시 (idempotent).
#[tauri::command]
async fn codex_register_mcp(name: Option<String>) -> Result<String, String> {
    let mcp_name = name.unwrap_or_else(|| "k-personal".to_string());
    // K-Personal MCP server.py — release/dev 자동 분기 (Phase 19).
    // 옛 패턴: `project_root().parent()/K-Personal-MCP/server.py` 는 release 환경에서
    // project_root() 가 cwd (= C:\WINDOWS\system32) 로 fallback 시 잘못된 경로 만들어냄.
    let mcp_server = resolve_kpersonal_mcp_server()
        .map_err(|e| format!("K-Personal MCP server.py 없음: {}", e))?;
    let mcp_server_str = mcp_server.to_string_lossy().to_string();
    // Phase 23: Windows 콘솔 창 hide.
    let codex = codex_cli_path().ok_or("Codex CLI를 찾을 수 없습니다.")?;
    let mut cmd = if codex.ends_with(".exe") {
        Command::new(&codex)
    } else {
        let mut command = Command::new("cmd");
        command.args(["/c", &codex]);
        command
    };
    cmd.args([
        "mcp",
        "add",
        &mcp_name,
        "--",
        "python",
        &mcp_server_str,
    ]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let output = cmd
        .output()
        .await
        .map_err(|e| format!("codex mcp add spawn 실패: {}", e))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    if output.status.success() {
        Ok(format!("등록 성공: {} → {}", mcp_name, mcp_server_str))
    } else {
        // 이미 등록된 경우도 여기로 옴. stderr 메시지 그대로 반환 (UI 가 표시).
        Err(format!("codex mcp add 실패 (이미 등록됐을 수 있음): {} {}", stdout.trim(), stderr.trim()))
    }
}

// ────────── Resources (파일 감시) ──────────

/// 폴더 감시 시작
#[tauri::command]
async fn watch_folder(app: AppHandle, path: String, label: String) -> Result<String, String> {
    use std::time::{SystemTime, UNIX_EPOCH};

    let folder_id = format!("folder_{}", uuid::Uuid::new_v4().to_string().split('-').next().unwrap_or("unknown"));
    let path_clone = path.clone();

    // 경로 유효성 검사
    let folder_path = PathBuf::from(&path);
    if !folder_path.exists() || !folder_path.is_dir() {
        return Err(format!("폴더가 존재하지 않습니다: {}", path));
    }

    // WatchedFolder 등록
    {
        let folders = get_watched_folders();
        let mut folders_guard = folders.write().await;
        folders_guard.insert(folder_id.clone(), WatchedFolder {
            path: path.clone(),
            label: label.clone(),
            created_count: 0,
            modified_count: 0,
            deleted_count: 0,
            last_event: None,
        });
    }

    // 파일 감시 시작 (별도 스레드)
    let app_handle = app.clone();
    let folder_id_clone = folder_id.clone();

    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel();

        let mut debouncer = match new_debouncer(Duration::from_millis(500), tx) {
            Ok(d) => d,
            Err(e) => {
                eprintln!("[Resources] debouncer 생성 실패: {}", e);
                return;
            }
        };

        if let Err(e) = debouncer.watcher().watch(&folder_path, RecursiveMode::NonRecursive) {
            eprintln!("[Resources] 감시 시작 실패: {}", e);
            return;
        }

        println!("[Resources] 폴더 감시 시작: {}", path_clone);

        // 이벤트 처리 루프
        loop {
            match rx.recv() {
                Ok(Ok(events)) => {
                    for event in events {
                        let kind = match event.kind {
                            DebouncedEventKind::Any => "modified",
                            DebouncedEventKind::AnyContinuous => continue, // 연속 이벤트는 스킵
                            _ => continue, // non_exhaustive 대응: 알 수 없는 종류는 스킵
                        };

                        let timestamp = SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);

                        let file_event = FileChangeEvent {
                            folder_id: folder_id_clone.clone(),
                            path: event.path.to_string_lossy().to_string(),
                            kind: kind.to_string(),
                            timestamp,
                        };

                        // Frontend에 이벤트 전송
                        let _ = app_handle.emit("resource-change", &file_event);
                    }
                }
                Ok(Err(e)) => {
                    eprintln!("[Resources] 감시 에러: {:?}", e);
                }
                Err(_) => {
                    // 채널 닫힘 - 감시 종료
                    break;
                }
            }
        }
    });

    Ok(folder_id)
}

/// 감시 중인 폴더 목록 조회
#[tauri::command]
async fn get_watched_folders_list() -> Result<Vec<WatchedFolder>, String> {
    let folders = get_watched_folders();
    let folders_guard = folders.read().await;
    Ok(folders_guard.values().cloned().collect())
}

/// 폴더 감시 중지
#[tauri::command]
async fn unwatch_folder(folder_id: String) -> Result<(), String> {
    let folders = get_watched_folders();
    let mut folders_guard = folders.write().await;
    folders_guard.remove(&folder_id);
    Ok(())
}

// ────────── Sidecar config (Phase 59 — Anthropic rate polling toggle) ──────────
//
// sidecar 가 시작 시 읽는 ~/.kda/sidecar-config.json 의 한 키만 partial-update.
// 기존 키는 보존 (merge). sidecar 는 시작 시에만 읽으므로 변경 후 즉시 효과 보려면 reload_sidecar.
// 동기: K 의 V3 (안랩) 백신이 ccusage native binary (bun standalone .exe) 의 실행을 차단해
// 매 5분마다 알림 팝업이 뜨는 경우, polling 자체를 끌 수 있어야 함. 끈 상태에서도 KDA 본체
// 동작은 무관 — Anthropic 사용량 표시의 정확한 source 만 비활성화.

fn sidecar_config_path() -> Result<PathBuf, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| "HOME/USERPROFILE 환경변수 없음".to_string())?;
    Ok(PathBuf::from(home).join(".kda").join("sidecar-config.json"))
}

#[tauri::command]
async fn get_sidecar_config() -> Result<serde_json::Value, String> {
    let path = sidecar_config_path()?;
    if !path.exists() {
        // 기본값 — sidecar 의 readSidecarConfig() 와 동기화 유지 필요.
        // Phase 80 (v0.6.24): finalReviewGateEnabled 신규 — default true (안전 우선).
        return Ok(serde_json::json!({
            "anthropicRatePollingEnabled": true,
            "finalReviewGateEnabled": true,
        }));
    }
    let raw =
        std::fs::read_to_string(&path).map_err(|e| format!("config 읽기 실패: {}", e))?;
    let stripped = strip_bom(&raw);
    let v: serde_json::Value = serde_json::from_str(stripped)
        .map_err(|e| format!("config 파싱 실패: {}", e))?;
    Ok(v)
}

#[tauri::command]
async fn set_sidecar_config_flag(
    key: String,
    value: serde_json::Value,
) -> Result<(), String> {
    let path = sidecar_config_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("config 부모 폴더 생성 실패 ({}): {}", parent.display(), e))?;
    }

    // 기존 파일 로드 (없거나 깨진 경우 빈 객체로 시작 — merge 가 의미 있음)
    let mut obj: serde_json::Map<String, serde_json::Value> = if path.exists() {
        match std::fs::read_to_string(&path) {
            Ok(raw) => {
                let stripped = strip_bom(&raw);
                match serde_json::from_str::<serde_json::Value>(stripped) {
                    Ok(serde_json::Value::Object(m)) => m,
                    _ => serde_json::Map::new(),
                }
            }
            Err(_) => serde_json::Map::new(),
        }
    } else {
        serde_json::Map::new()
    };
    obj.insert(key, value);

    // BOM 없는 UTF-8 으로 write (pitfall_powershell_secret_bom 함정 회피).
    // Rust 의 std::fs::write 는 raw bytes 라 BOM 자동 주입 없음 — 그대로 안전.
    let json = serde_json::to_string_pretty(&serde_json::Value::Object(obj))
        .map_err(|e| format!("config 직렬화 실패: {}", e))?;
    std::fs::write(&path, json).map_err(|e| format!("config 쓰기 실패: {}", e))?;
    log_lifecycle(
        "runtime.log",
        &format!("[config] sidecar-config.json updated: {}", path.display()),
    );
    Ok(())
}

// ────────── Agent feature flags (v0.7.1 — 실험 기능 토글 UI) ──────────
//
// sidecar 가 turn spawn 시 읽는 ~/.kda/agent-flags.json 의 한 키만 partial-update.
// 7개 키: nudge / failureCapture / memoryWrite / schedule / skillRegistry / projectMode / reaMcp (전부 기본 false).
// 효과는 다음 turn 부터 — sidecar 의 loadAgentFlags() 가 메시지마다 mtime 캐시로 재로드.
// BOM 없는 UTF-8 write (Rust std::fs::write 는 raw bytes — pitfall_powershell_secret_bom 무관).

const AGENT_FLAG_KEYS: [&str; 7] = [
    "nudge",
    "failureCapture",
    "memoryWrite",
    "schedule",
    "skillRegistry",
    "projectMode",
    // v0.7.48 — REA MCP 선택적 연동 (프로젝트 프로필 mcpServers 에 rea 필요).
    "reaMcp",
];

fn agent_flags_path() -> Result<PathBuf, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| "HOME/USERPROFILE 환경변수 없음".to_string())?;
    Ok(PathBuf::from(home).join(".kda").join("agent-flags.json"))
}

#[tauri::command]
async fn get_agent_flags() -> Result<serde_json::Value, String> {
    let path = agent_flags_path()?;
    // 기본값 — sidecar 의 AGENT_FLAGS_DEFAULT 와 동기화 (전부 false).
    let mut out = serde_json::Map::new();
    for k in AGENT_FLAG_KEYS.iter() {
        out.insert((*k).to_string(), serde_json::Value::Bool(false));
    }
    if path.exists() {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            let stripped = strip_bom(&raw);
            if let Ok(serde_json::Value::Object(m)) =
                serde_json::from_str::<serde_json::Value>(stripped)
            {
                for k in AGENT_FLAG_KEYS.iter() {
                    if let Some(serde_json::Value::Bool(b)) = m.get(*k) {
                        out.insert((*k).to_string(), serde_json::Value::Bool(*b));
                    }
                }
            }
        }
    }
    Ok(serde_json::Value::Object(out))
}

#[tauri::command]
async fn set_agent_flag(key: String, value: bool) -> Result<(), String> {
    if !AGENT_FLAG_KEYS.contains(&key.as_str()) {
        return Err(format!("허용되지 않은 agent flag 키: {}", key));
    }
    let path = agent_flags_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            format!("agent-flags 부모 폴더 생성 실패 ({}): {}", parent.display(), e)
        })?;
    }

    // 기존 파일 로드 (없거나 깨진 경우 빈 객체로 시작 — merge 가 의미 있음)
    let mut obj: serde_json::Map<String, serde_json::Value> = if path.exists() {
        match std::fs::read_to_string(&path) {
            Ok(raw) => {
                let stripped = strip_bom(&raw);
                match serde_json::from_str::<serde_json::Value>(stripped) {
                    Ok(serde_json::Value::Object(m)) => m,
                    _ => serde_json::Map::new(),
                }
            }
            Err(_) => serde_json::Map::new(),
        }
    } else {
        serde_json::Map::new()
    };
    obj.insert(key, serde_json::Value::Bool(value));

    let json = serde_json::to_string_pretty(&serde_json::Value::Object(obj))
        .map_err(|e| format!("agent-flags 직렬화 실패: {}", e))?;
    std::fs::write(&path, json).map_err(|e| format!("agent-flags 쓰기 실패: {}", e))?;
    log_lifecycle(
        "runtime.log",
        &format!("[config] agent-flags.json updated: {}", path.display()),
    );
    Ok(())
}

#[tauri::command]
async fn agent_soul_status() -> Result<serde_json::Value, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| "HOME/USERPROFILE 환경변수 없음".to_string())?;
    let path = PathBuf::from(home).join(".kda").join("soul.md");
    let (exists, bytes) = match std::fs::metadata(&path) {
        Ok(m) => (true, m.len()),
        Err(_) => (false, 0u64),
    };
    Ok(serde_json::json!({
        "exists": exists,
        "bytes": bytes,
        "path": path.display().to_string(),
    }))
}

// v0.7.48 — REA 고정 설치 상태 (Settings 표시용, 읽기 전용).
// sidecar/src/rea-mcp.mjs 의 REA_PINNED_VERSION 과 동기화 — test-rea-mcp.mjs 가 일치를 검사.
const REA_PINNED_VERSION: &str = "6.5.0";

#[tauri::command]
async fn rea_install_status() -> Result<serde_json::Value, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| "HOME/USERPROFILE 환경변수 없음".to_string())?;
    let root = PathBuf::from(home).join(".kda").join("tools").join("rea");
    let pkg = root.join("node_modules").join("rea-agents").join("package.json");
    let entry = root.join("node_modules").join("rea-agents").join("scripts").join("rea.mjs");
    let version: Option<String> = std::fs::read_to_string(&pkg)
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(strip_bom(&raw)).ok())
        .and_then(|v| v.get("version").and_then(|x| x.as_str()).map(|s| s.to_string()));
    let installed = version.is_some() && entry.exists();
    Ok(serde_json::json!({
        "installed": installed,
        "version": version,
        "pinned": REA_PINNED_VERSION,
        "root": root.display().to_string(),
    }))
}

// ────────── Sidecar spawning ──────────

async fn spawn_sidecar(app: AppHandle) -> Result<(), String> {
    // 새 spawn 이 시작되었다는 건 이전의 의도적 종료가 완료되었다는 뜻.
    INTENTIONAL_SHUTDOWN.store(false, Ordering::SeqCst);
    let spawn_started_at = epoch_secs();
    LAST_SIDECAR_SPAWN_SECS.store(spawn_started_at, Ordering::SeqCst);
    LAST_SIDECAR_EVENT_SECS.store(0, Ordering::SeqCst);

    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_path_buf()));

    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;

    let sidecar_dir = find_sidecar_dir(&cwd, exe_dir.as_deref())
        .ok_or("sidecar 디렉터리를 찾을 수 없습니다")?;

    let dev_entry = sidecar_dir.join("src").join("index.ts");
    let prod_entry = sidecar_dir.join("dist").join("index.js");

    // 빌드 모드에 따라 우선순위 반대로.
    // - debug 빌드(dev): dev_entry 우선 (tsx 로 소스 바로 실행 → 재시작 없이 수정 반영)
    // - release 빌드:    prod_entry 우선 (node 로 dist/index.js 직접 실행 → 빠르고 cmd 창 안 뜸)
    let prefer_prod = !cfg!(debug_assertions);
    let chosen = if prefer_prod {
        if prod_entry.exists() {
            Some((true, prod_entry.clone()))
        } else if dev_entry.exists() {
            Some((false, dev_entry.clone()))
        } else {
            None
        }
    } else {
        if dev_entry.exists() {
            Some((false, dev_entry.clone()))
        } else if prod_entry.exists() {
            Some((true, prod_entry.clone()))
        } else {
            None
        }
    };

    // 번들된 Node.js 경로 찾기 (release 모드에서 사용)
    let bundled_node = exe_dir.as_ref().and_then(|exe| {
        // 1) exe 옆에 node-bundle/node.exe
        let node1 = exe.join("node-bundle").join("node.exe");
        if node1.exists() {
            return Some(node1);
        }
        // 2) _up_/node-bundle/node.exe (Tauri 리소스 배치)
        let node2 = exe.join("_up_").join("node-bundle").join("node.exe");
        if node2.exists() {
            return Some(node2);
        }
        // 3) 부모 폴더에서 찾기
        if let Some(parent) = exe.parent() {
            let node3 = parent.join("node-bundle").join("node.exe");
            if node3.exists() {
                return Some(node3);
            }
        }
        None
    });

    let (cmd_name, args): (String, Vec<String>) = match chosen {
        Some((true, path)) => {
            // release 모드: 번들된 Node.js 우선 사용
            let node_cmd = if cfg!(windows) {
                bundled_node
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_else(|| "node.exe".to_string())
            } else {
                "node".to_string()
            };
            (node_cmd, vec![path.to_string_lossy().to_string()])
        },
        Some((false, path)) => (
            if cfg!(windows) { "npx.cmd".to_string() } else { "npx".to_string() },
            vec![
                "--yes".to_string(),
                "tsx".to_string(),
                path.to_string_lossy().to_string(),
            ],
        ),
        None => {
            return Err(format!(
                "sidecar 엔트리 없음: {} 또는 {}",
                dev_entry.display(),
                prod_entry.display()
            ));
        }
    };

    let spawn_msg = format!(
        "[sidecar] spawn cmd={} args={:?} cwd={}",
        cmd_name,
        args,
        sidecar_dir.display()
    );
    eprintln!("{}", spawn_msg);
    log_lifecycle("runtime.log", &spawn_msg);

    // Claude CLI 의 transcript 저장소는 cwd 기반으로 ~/.claude/projects/<encoded-cwd>/<session-id>.jsonl
    // 처럼 sharded 된다. 인앱 업데이트가 sidecar 의 설치 경로를 _up_/sidecar 로 옮기면 sharded
    // 폴더가 바뀌어 옛 session ID 의 --resume 이 "No conversation found" 로 즉사하는 사고가
    // v0.5.0→0.5.1 사이클에 발생 (pitfall_claude_cli_session_sharding.md). 사용자 홈 안에
    // 안정된 cwd 를 박아 어떤 버전이든 같은 sharded 폴더로 모이게 한다.
    // Phase 25 (v0.5.11): data_root() 로 일원화. 옛 fallback 도 ~/.kda 라 기존 K 의 session 그대로 회복.
    let claude_cwd: Option<PathBuf> = Some(data_root().join("cwd"));
    let final_cwd: PathBuf = if let Some(p) = claude_cwd.as_ref() {
        match std::fs::create_dir_all(p) {
            Ok(_) => p.clone(),
            Err(e) => {
                log_lifecycle(
                    "runtime.log",
                    &format!("warn: claude_cwd 생성 실패 ({}) — sidecar_dir 폴백", e),
                );
                sidecar_dir.clone()
            }
        }
    } else {
        sidecar_dir.clone()
    };
    log_lifecycle(
        "runtime.log",
        &format!("[sidecar] claude_cwd (transcript shard) = {}", final_cwd.display()),
    );

    let mut command = Command::new(&cmd_name);
    command
        .args(&args)
        .current_dir(&final_cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    // Windows: 콘솔 창 숨기기 (CREATE_NO_WINDOW = 0x08000000).
    // 기본 spawn 은 npx.cmd/node.exe 실행 시 cmd 창이 깜빡이거나 남는다.
    #[cfg(target_os = "windows")]
    {
        #[allow(unused_imports)]
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|e| format!("사이드카 기동 실패: {}", e))?;

    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;

    let (tx, mut rx) = mpsc::channel::<String>(64);

    tokio::spawn(async move {
        while let Some(line) = rx.recv().await {
            if let Err(e) = stdin.write_all(line.as_bytes()).await {
                let m = format!("[sidecar] stdin write 실패: {}", e);
                eprintln!("{}", m);
                log_lifecycle("runtime.log", &m);
                break;
            }
            if let Err(e) = stdin.flush().await {
                let m = format!("[sidecar] stdin flush 실패: {}", e);
                eprintln!("{}", m);
                log_lifecycle("runtime.log", &m);
                break;
            }
        }
    });

    // stdout → Tauri 이벤트. 루프 종료 시 의도적 종료가 아니면 자동 재시작 시도.
    let app_for_stdout = app.clone();
    let browser_reply_tx = tx.clone();
    let sidecar_browser_host = browser_host::BrowserHost::default();
    tokio::spawn(async move {
        let reader = BufReader::new(stdout);
        let mut lines = reader.lines();
        let mut received_any = false;
        let exit_reason: String;
        loop {
            match lines.next_line().await {
                Ok(Some(line)) => match serde_json::from_str::<serde_json::Value>(&line) {
                    Ok(v) => {
                        LAST_SIDECAR_EVENT_SECS.store(epoch_secs(), Ordering::SeqCst);
                        if !received_any {
                            // 첫 메시지 수신 = sidecar 정상 기동 신호. 재시작 카운터 리셋.
                            received_any = true;
                            RESTART_ATTEMPTS.store(0, Ordering::SeqCst);
                            log_lifecycle("sidecar.log", "sidecar first message received (healthy)");
                        }
                        if !browser_host_bridge::route(&sidecar_browser_host, &app_for_stdout, &browser_reply_tx, &v) {
                            let _ = app_for_stdout.emit("sidecar-event", v);
                        }
                    }
                    Err(e) => {
                        let m = format!("[sidecar] stdout JSON parse 실패: {} line={}", e, line);
                        eprintln!("{}", m);
                        log_lifecycle("runtime.log", &m);
                    }
                },
                Ok(None) => {
                    eprintln!("[sidecar] stdout EOF");
                    exit_reason = "stdout EOF".to_string();
                    break;
                }
                Err(e) => {
                    eprintln!("[sidecar] stdout read 실패: {}", e);
                    exit_reason = format!("stdout read error: {}", e);
                    break;
                }
            }
        }

        sidecar_browser_host.shutdown(&app_for_stdout).await;
        // 여기까지 왔다 = sidecar 프로세스 종료. 의도적 종료면 아무것도 안 함.
        if INTENTIONAL_SHUTDOWN.load(Ordering::SeqCst) {
            log_lifecycle("sidecar.log", &format!("sidecar stopped intentionally ({})", exit_reason));
            return;
        }

        // 비정상 종료 → 프론트에 알림 + 재시작 시도
        let attempt = RESTART_ATTEMPTS.fetch_add(1, Ordering::SeqCst) + 1;
        log_lifecycle(
            "sidecar.log",
            &format!("sidecar died ({}) — attempt #{}/{}", exit_reason, attempt, MAX_RESTART_ATTEMPTS),
        );
        let _ = app_for_stdout.emit(
            "sidecar-event",
            serde_json::json!({
                "type": "sidecar_died",
                "reason": exit_reason,
                "attempt": attempt,
                "max_attempts": MAX_RESTART_ATTEMPTS,
            }),
        );

        if attempt > MAX_RESTART_ATTEMPTS {
            log_lifecycle("sidecar.log", "max restart attempts exceeded — giving up");
            let _ = app_for_stdout.emit(
                "sidecar-event",
                serde_json::json!({
                    "type": "sidecar_permanent_failure",
                    "reason": "max restart attempts exceeded",
                    "attempts": attempt - 1,
                }),
            );
            return;
        }

        // Exponential backoff: 1s, 2s, 4s
        let delay_secs = 1u64 << (attempt - 1).min(5);
        log_lifecycle(
            "sidecar.log",
            &format!("requesting respawn in {}s (attempt #{})", delay_secs, attempt),
        );

        // supervisor 태스크에 요청만 전송 (재귀 회피 — spawn_sidecar 를 직접 await 하지 않음).
        if let Some(tx) = RESPAWN_TX.get() {
            let _ = tx.send(RespawnRequest { delay_secs, attempt, generation: SIDECAR_GENERATION.load(Ordering::SeqCst) });
        } else {
            log_lifecycle("sidecar.log", "respawn supervisor not initialized — cannot recover");
        }
    });

    // stderr → 콘솔 + logs/runtime.log (release 모드는 콘솔이 없어서 파일이 유일한 단서)
    tokio::spawn(async move {
        let reader = BufReader::new(stderr);
        let mut lines = reader.lines();
        while let Ok(Some(line)) = lines.next_line().await {
            eprintln!("[sidecar:stderr] {}", line);
            log_lifecycle("runtime.log", &format!("[sidecar:stderr] {}", line));
        }
    });

    // 저장
    {
        // 동기 종료 경로(RunEvent::Exit)용 PID 별도 보관 — child 를 move 하기 전에 캡처.
        if let Some(pid) = child.id() {
            SIDECAR_PID.store(pid, Ordering::SeqCst);
        }
        let child_holder = get_child_holder().clone();
        let mut guard = child_holder.lock().await;
        *guard = Some(child);
    }
    {
        let tx_holder = get_tx_holder().clone();
        let mut guard = tx_holder.lock().await;
        *guard = Some(tx);
    }

    // 1회성 자동 마이그레이션: 옛 sharded 폴더 (이전 버전의 sidecar cwd 들) 에 박힌 transcript
    // 들을 새 cwd 의 sharded 폴더로 머지. v0.5.1→0.5.2 사이클의 K 케이스 + 향후 어느 버전에서
    // 들어와도 한 번만 이주하면 끝나도록 sentinel 파일로 idempotent. background task — 첫 query
    // 가 sharded 폴더를 만들 시간을 주고 1.5초 후 실행.
    let migration_cwd = final_cwd.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(1)).await;
        match migrate_legacy_claude_sessions(&migration_cwd).await {
            Ok(0) => {
                // nothing to do (이미 이주 완료 또는 옛 폴더 없음)
            }
            Ok(n) => {
                log_lifecycle(
                    "runtime.log",
                    &format!("[migration] claude session 이주 완료: {} files merged", n),
                );
            }
            Err(e) => {
                log_lifecycle(
                    "runtime.log",
                    &format!("[migration] claude session 이주 실패 (무시 가능): {}", e),
                );
            }
        }
    });

    Ok(())
}

/// 옛 ~/.claude/projects/<old-shard>/ 의 *.jsonl 들을 새 <new-shard>/ 로 1회성 머지.
///
/// `new_cwd` 는 sidecar 의 새 cwd (예: `~/.kda/cwd`). Claude CLI 가 한번 spawn 되면
/// `~/.claude/projects/<encoded-new-cwd>/` 폴더를 자동 생성한다. mtime 가장 최근 폴더를
/// 새 sharded 라고 추정하고, 같은 부모 디렉터리 안의 다른 `*K-Desktop-Agent*sidecar*` 패턴
/// 폴더들에서 jsonl 만 머지 (덮어쓰기 X — 같은 session ID 면 skip).
///
/// idempotent: 새 폴더에 `.kda-migrated` sentinel 박아 두 번 안 돈다.
async fn migrate_legacy_claude_sessions(new_cwd: &std::path::Path) -> Result<usize, String> {
    let home = std::env::var("USERPROFILE")
        .ok()
        .or_else(|| std::env::var("HOME").ok())
        .ok_or("HOME/USERPROFILE 환경변수 없음")?;
    let projects_dir = std::path::PathBuf::from(home).join(".claude").join("projects");
    if !projects_dir.exists() {
        return Ok(0); // claude CLI 미사용 환경 — 이주할 것 없음
    }

    // new_cwd 의 expected sharded 폴더명 추측. Claude CLI 의 인코딩 룰을 정확히 모르므로
    // mtime 가장 최근 + new_cwd path 의 일부 토큰 포함 폴더로 fuzzy 매칭.
    let new_cwd_str = new_cwd.to_string_lossy().to_lowercase();
    let new_cwd_tokens: Vec<String> = new_cwd_str
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty() && s.len() >= 3)
        .map(|s| s.to_string())
        .collect();

    let mut entries: Vec<(std::path::PathBuf, std::time::SystemTime)> = Vec::new();
    for entry in std::fs::read_dir(&projects_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.path().is_dir() {
            continue;
        }
        let mtime = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        entries.push((entry.path(), mtime));
    }
    entries.sort_by(|a, b| b.1.cmp(&a.1)); // 최신 순

    // 새 sharded 폴더 후보: new_cwd_tokens 중 ".kda" 또는 "cwd" 같은 토큰 모두 포함하면서
    // 가장 최근에 수정된 폴더. fallback: 그냥 가장 최근 폴더.
    let new_shard = entries.iter().find(|(p, _)| {
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        new_cwd_tokens.iter().all(|tok| name.contains(tok))
    });
    let new_shard = match new_shard {
        Some((p, _)) => p.clone(),
        None => {
            // 새 폴더 아직 안 만들어짐 — 다음 spawn 까지 대기 (이번 round 는 skip)
            return Ok(0);
        }
    };

    let sentinel = new_shard.join(".kda-migrated");
    if sentinel.exists() {
        return Ok(0); // 이미 이주 완료
    }

    // 옛 sharded 폴더 후보: K-Desktop-Agent + sidecar 토큰 포함하는 다른 폴더들.
    let mut migrated = 0usize;
    for (old_path, _) in &entries {
        if *old_path == new_shard {
            continue;
        }
        let name = old_path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        if !name.contains("k-desktop-agent") || !name.contains("sidecar") {
            continue;
        }
        // *.jsonl 머지 — 같은 파일명 있으면 skip (같은 session ID 라 의미적으로 동일)
        let read_iter = match std::fs::read_dir(old_path) {
            Ok(it) => it,
            Err(_) => continue,
        };
        for f in read_iter.flatten() {
            let p = f.path();
            if p.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let dst = new_shard.join(p.file_name().unwrap_or_default());
            if dst.exists() {
                continue;
            }
            if std::fs::copy(&p, &dst).is_ok() {
                migrated += 1;
            }
        }
    }

    // sentinel
    let _ = std::fs::write(&sentinel, b"migrated\n");
    Ok(migrated)
}

fn find_sidecar_dir(
    cwd: &std::path::Path,
    exe_dir: Option<&std::path::Path>,
) -> Option<std::path::PathBuf> {
    let mut current = Some(cwd);
    while let Some(p) = current {
        let candidate = p.join("sidecar");
        if candidate.join("src").join("index.ts").exists()
            || candidate.join("dist").join("index.js").exists()
        {
            return Some(candidate);
        }
        current = p.parent();
    }

    if let Some(exe) = exe_dir {
        // 1) exe 옆에 sidecar 폴더 (새 빌드)
        let candidate = exe.join("sidecar");
        if candidate.join("dist").join("index.js").exists()
            || candidate.join("src").join("index.ts").exists()
        {
            return Some(candidate);
        }
        // 2) exe 부모 폴더에 sidecar (이전 방식)
        if let Some(parent) = exe.parent() {
            let candidate2 = parent.join("sidecar");
            if candidate2.join("dist").join("index.js").exists()
                || candidate2.join("src").join("index.ts").exists()
            {
                return Some(candidate2);
            }
        }
        // 3) _up_/sidecar (Tauri 리소스 기본 배치)
        let candidate3 = exe.join("_up_").join("sidecar");
        if candidate3.join("dist").join("index.js").exists() {
            return Some(candidate3);
        }
    }

    None
}

// ────────── Tray setup ──────────

fn setup_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let show_i = MenuItem::with_id(app, "show", "Show", true, None::<&str>)?;
    let reload_i = MenuItem::with_id(app, "reload", "Reload Sidecar", true, None::<&str>)?;
    let settings_i = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&show_i, &reload_i, &settings_i, &sep, &quit_i])?;

    let _tray = TrayIconBuilder::with_id("main-tray")
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .tooltip("O2 Agent")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            }
            "reload" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = reload_sidecar(app_handle.clone()).await {
                        eprintln!("reload failed: {}", e);
                    }
                });
            }
            "settings" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                    let _ = w.emit("open-settings", ());
                }
            }
            "quit" => {
                log_lifecycle("shutdown.log", "tray Quit menu clicked");
                INTENTIONAL_SHUTDOWN.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button,
                button_state,
                ..
            } = event
            {
                if button == MouseButton::Left && button_state == MouseButtonState::Up {
                    let app = tray.app_handle();
                    if let Some(w) = app.get_webview_window("main") {
                        if w.is_visible().unwrap_or(false) {
                            let _ = w.hide();
                        } else {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                }
            }
        })
        .build(app)?;

    Ok(())
}

// ────────── Run ──────────

pub fn run() {
    run_with_options(false)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run_with_options(start_minimized: bool) {
    // Phase 129 (v0.6.84) — VM/원격 호환 모드. flag 파일이 있으면 WebView2 GPU 가속 끄기.
    // env 는 Tauri 가 webview 환경을 만들기 전에 읽혀야 하므로 Builder 보다 먼저 set.
    // --disable-gpu + --disable-gpu-compositing 로 software 렌더 강제 → VM 에서 이미지/영상
    // 미리보기가 빈칸으로 안 그려지던 문제 해소.
    if webview_gpu_off_flag_path().exists() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--disable-gpu --disable-gpu-compositing",
        );
        log_lifecycle("shutdown.log", "WebView2 GPU 가속 OFF (VM/원격 호환 모드)");
    }

    // 패닉 → logs/crash.log 에 기록. 기존 hook 도 유지해서 stderr 로도 계속 출력되게.
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            format!("{:?}", info.payload())
        };
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let backtrace = std::backtrace::Backtrace::force_capture();
        log_lifecycle(
            "crash.log",
            &format!("PANIC at {}\n  payload: {}\n  backtrace:\n{}", loc, payload, backtrace),
        );
        prev_hook(info);
    }));

    log_lifecycle("shutdown.log", "app starting");

    tauri::Builder::default()
        .manage(browser_host::BrowserHost::default())
        // v0.7.51 — 미리보기 미디어 스트리밍 (메인 창 전용, 토큰 기반). media_preview.rs 참조.
        .register_asynchronous_uri_scheme_protocol(media_preview::SCHEME, |ctx, request, responder| {
            let label = ctx.webview_label().to_string();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(media_preview::handle(&label, &request));
            });
        })
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // 이미 실행 중일 때 다시 실행되면 기존 창을 포커스
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .setup(move |app| {
            let handle = app.handle().clone();

            // Phase 25 (v0.5.11): 옛 K 의 데이터 (%APPDATA%\com.k.desktop-agent\conversations.db)
            // 가 새 data_root() 에 없으면 자동 한 번 복사 — v0.5.10→v0.5.11 update 시 K 의
            // 대화 손실 방지. idempotent — 이미 새 위치에 있으면 skip.
            migrate_legacy_db_if_needed();

            // Phase 26 (v0.5.13): 새 PC 에 setup.exe 깐 직후 K-Personal-MCP 가 없으면
            // install_dir 의 bundled-mcp 를 ~/Documents/K-Personal-MCP/ 로 자동 복사.
            // K 의 본 PC 에선 폴더 이미 있어 skip — 옛 todos/notes/habits 보존.
            deploy_bundled_mcp_if_needed();
            // v0.7.82: 이미 설치된 PC 의 k-personal 도 번들 버전으로 맞춘다 (KPM_VERSION 비교).
            spawn_kpersonal_upgrade(handle.clone());
            // v0.7.84: 설치가 끝까지 됐는지 검사 (설치 완료 표시 vs 실행 파일 버전).
            run_install_integrity_check(&handle);

            // Tray
            if let Err(e) = setup_tray(&handle) {
                eprintln!("tray setup failed: {}", e);
            }

            // 창 X 버튼 → 숨김으로 변경
            if let Some(main_window) = app.get_webview_window("main") {
                let win_handle = main_window.clone();
                main_window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        log_lifecycle("shutdown.log", "window X clicked — hiding to tray (not exiting)");
                        api.prevent_close();
                        let _ = win_handle.hide();
                    }
                });

                // --minimized 플래그 시 시작부터 숨김
                if start_minimized {
                    let _ = main_window.hide();
                }
            }

            // Phase 70 — prod build 에서도 KDA_OPEN_DEVTOOLS=1 환경변수 있으면 DevTools 자동 오픈.
            // tauri.conf.json 의 "devtools": true 와 짝 — 진단 가능성을 영구히 열어둠.
            // 우클릭→검사 / Ctrl+Shift+I 도 prod 에서 작동 (devtools: true 덕분).
            if std::env::var("KDA_OPEN_DEVTOOLS").is_ok() {
                if let Some(window) = app.get_webview_window("main") {
                    window.open_devtools();
                }
            }

            // Supervisor 태스크: 재시작 요청을 받아 spawn_sidecar 를 호출.
            // 이 태스크가 중앙화된 재시작 경로라서 spawn_sidecar 내부가 자기 자신을 재귀 호출하지 않아도 됨.
            let (respawn_tx, mut respawn_rx) = mpsc::unbounded_channel::<RespawnRequest>();
            if RESPAWN_TX.set(respawn_tx).is_err() {
                eprintln!("RESPAWN_TX 이미 설정됨 (중복 초기화?)");
            }
            let sup_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                while let Some(req) = respawn_rx.recv().await {
                    if INTENTIONAL_SHUTDOWN.load(Ordering::SeqCst) {
                        log_lifecycle("sidecar.log", "supervisor: intentional shutdown — skip respawn");
                        continue;
                    }
                    tokio::time::sleep(Duration::from_secs(req.delay_secs)).await;
                    if EXECUTION_RECOVERY.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
                        continue;
                    }
                    let _recovery_guard = ExecutionRecoveryGuard;
                    if INTENTIONAL_SHUTDOWN.load(Ordering::SeqCst) ||
                        req.generation != SIDECAR_GENERATION.load(Ordering::SeqCst) {
                        log_lifecycle("sidecar.log", "supervisor: obsolete respawn skipped after engine recovery");
                        continue;
                    }
                    log_lifecycle(
                        "sidecar.log",
                        &format!("supervisor respawning (attempt #{})", req.attempt),
                    );
                    if let Err(e) = spawn_sidecar(sup_handle.clone()).await {
                        log_lifecycle("sidecar.log", &format!("supervisor respawn failed: {}", e));
                        let _ = sup_handle.emit(
                            "sidecar-event",
                            serde_json::json!({
                                "type": "sidecar_died",
                                "reason": format!("respawn failed: {}", e),
                                "attempt": req.attempt,
                                "max_attempts": MAX_RESTART_ATTEMPTS,
                            }),
                        );
                    }
                }
            });

            // Heartbeat watchdog: if the Node sidecar stops emitting stdout events
            // while the app still expects it to be alive, kill it and let the
            // existing stdout-EOF respawn path recover. This catches hangs where
            // the process has not exited but the LLM/sidecar stream is wedged.
            let watchdog_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(SIDECAR_WATCHDOG_INTERVAL_SECS)).await;
                    if INTENTIONAL_SHUTDOWN.load(Ordering::SeqCst) {
                        continue;
                    }

                    let now = epoch_secs();
                    let last = LAST_SIDECAR_EVENT_SECS.load(Ordering::SeqCst);
                    if last == 0 {
                        let spawn_started_at = LAST_SIDECAR_SPAWN_SECS.load(Ordering::SeqCst);
                        if spawn_started_at == 0 {
                            continue;
                        }

                        let startup_age = now.saturating_sub(spawn_started_at);
                        if startup_age <= SIDECAR_STARTUP_GRACE_SECS {
                            continue;
                        }

                        log_lifecycle(
                            "sidecar.log",
                            &format!(
                                "sidecar startup timeout: no first stdout event for {}s threshold={}s - killing child for respawn",
                                startup_age, SIDECAR_STARTUP_GRACE_SECS
                            ),
                        );
                        let _ = watchdog_handle.emit(
                            "sidecar-event",
                            serde_json::json!({
                                "type": "sidecar_startup_timeout",
                                "startup_age_secs": startup_age,
                                "threshold_secs": SIDECAR_STARTUP_GRACE_SECS,
                            }),
                        );
                        LAST_SIDECAR_SPAWN_SECS.store(now, Ordering::SeqCst);

                        let child_holder = get_child_holder().clone();
                        let mut guard = child_holder.lock().await;
                        if let Some(child) = guard.as_mut() {
                            if let Some(pid) = child.id() {
                                tree_kill_sidecar_pid(pid);
                            }
                            let _ = child.start_kill();
                        } else if let Some(tx) = RESPAWN_TX.get() {
                            let attempt = RESTART_ATTEMPTS.fetch_add(1, Ordering::SeqCst) + 1;
                            let _ = tx.send(RespawnRequest { delay_secs: 1, attempt, generation: SIDECAR_GENERATION.load(Ordering::SeqCst) });
                        }
                        continue;
                    }

                    let age = now.saturating_sub(last);
                    if age <= SIDECAR_HEARTBEAT_TIMEOUT_SECS {
                        continue;
                    }

                    log_lifecycle(
                        "sidecar.log",
                        &format!(
                            "sidecar heartbeat timeout: last_event_age={}s threshold={}s - killing child for respawn",
                            age, SIDECAR_HEARTBEAT_TIMEOUT_SECS
                        ),
                    );
                    let _ = watchdog_handle.emit(
                        "sidecar-event",
                        serde_json::json!({
                            "type": "sidecar_watchdog_timeout",
                            "last_event_age_secs": age,
                            "threshold_secs": SIDECAR_HEARTBEAT_TIMEOUT_SECS,
                        }),
                    );
                    LAST_SIDECAR_EVENT_SECS.store(now, Ordering::SeqCst);

                    let child_holder = get_child_holder().clone();
                    let mut guard = child_holder.lock().await;
                    if let Some(child) = guard.as_mut() {
                        if let Some(pid) = child.id() {
                            tree_kill_sidecar_pid(pid);
                        }
                        let _ = child.start_kill();
                    } else if let Some(tx) = RESPAWN_TX.get() {
                        let attempt = RESTART_ATTEMPTS.fetch_add(1, Ordering::SeqCst) + 1;
                        let _ = tx.send(RespawnRequest { delay_secs: 1, attempt, generation: SIDECAR_GENERATION.load(Ordering::SeqCst) });
                    }
                }
            });

            // 초기 sidecar 기동
            tauri::async_runtime::spawn(async move {
                if let Err(e) = spawn_sidecar(handle.clone()).await {
                    let _ = handle.emit(
                        "sidecar-event",
                        serde_json::json!({
                            "type": "error",
                            "message": format!("sidecar 기동 실패: {}", e),
                        }),
                    );
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            dot_bridge::dot_bridge_info,
            dot_bridge::dot_bridge_pair,
            dot_bridge::dot_bridge_poll,
            dot_bridge::dot_bridge_reply,
            browser_host::browser_host_request,
            send_message,
            codex_approval_response,
            codex_elicitation_response,
            interrupt,
            reload_sidecar,
            recover_execution,
            ping_sidecar,
            get_system_memory_status,
            // Phase 69 (v0.6.13) — frontend → sidecar.log echo bridge
            frontend_log,
            elicitation_response,
            // Phase 87 (v0.6.30) — Git Memory Sync commands
            git_sync_store_credential,
            git_sync_config_update,
            git_sync_now,
            git_sync_resolve_conflict,
            git_sync_status_request,
            // Phase 91 — Memory Sync history viewer
            git_sync_log_request,
            // Phase 90 — SafeMode 주간 통계
            safety_stats_request,
            safety_stats_reset,
            show_main_window,
            hide_main_window,
            quit_app,
            run_claude_login,
            // Safety net (백업/복구) — Settings UI 의 안전장치 섹션이 사용
            get_latest_backup,
            list_backups,
            backup_now,
            rollback_now,
            // Phase 15 — 외부 webview 창 + Codex 통합
            open_external_webview,
            // Phase 74 (v0.6.17) — SidePanel 미리보기/외부 열기 — capabilities scope 우회
            open_path,
            read_preview_file,
            grant_media_preview,
            get_shell_thumbnail,
            codex_login,
            codex_login_status,
            update_cli_and_models,
            check_cli_update,
            codex_register_mcp,
            codex_fetch_usage,
            // Phase 135 — Gemini CLI 구독 OAuth 내장 로그인
            gemini_login,
            gemini_login_status,
            // Phase 127 (v0.6.82) — 텔레그램 봇 브리지 (폰에서 KDA 원격)
            telegram_get_updates,
            telegram_send_message,
            telegram_log,
            telegram_call,
            telegram_send_file,
            telegram_download_file,
            codex_oneshot,
            // Phase 129 (v0.6.84) — VM/원격 호환 모드 (WebView2 GPU 가속 OFF)
            get_webview_gpu_off,
            set_webview_gpu_off,
            // Phase 18 — 의존성 자동 셋업 + First-run 마법사
            is_first_run,
            mark_first_run_complete,
            check_dependencies,
            run_install_deps,
            // Phase 66 (v0.6.1) — K-Personal MCP 자동 설치
            check_kpersonal_mcp,
            get_kpersonal_update_status,
            get_install_integrity,
            repair_install,
            install_kpersonal_mcp,
            // Phase 67 (v0.6.2) — MCP 도구 인스펙터 + 카탈로그 + 커스텀 도구 plugin 빌더
            list_mcp_tools,
            voice_control,
            mobile_control,
            list_kda_plugins,
            read_kda_plugin,
            save_kda_plugin,
            delete_kda_plugin,
            // Phase 25 — Portable data dir
            get_data_dir_info,
            change_data_dir,
            // X-4 스케줄러 하트비트 — personal.db (schedules 테이블) 경로
            get_personal_db_path,
            append_schedule_log,
            append_auto_continue_log,
            auto_update_request_read,
            auto_update_finish,
            auto_update_log,
            // v0.7.17 — task-watch (장기 분리작업 완료 자동 이어가기)
            task_watch_scan,
            task_watch_clear,
            task_watch_log,
            task_watch_claim,
            task_watch_ack,
            task_watch_release,
            task_watch_record_result,
            task_watch_resolve,
            task_watch_resolve_turn,
            // Resources (파일 감시)
            watch_folder,
            get_watched_folders_list,
            unwatch_folder,
            // Phase 59 — Sidecar config (Anthropic rate polling toggle)
            get_sidecar_config,
            set_sidecar_config_flag,
            // v0.7.1 — Agent feature flags (실험 기능 토글 UI)
            get_agent_flags,
            set_agent_flag,
            agent_soul_status,
            rea_install_status,
            // Phase 75 (v0.6.18) — Codex 좀비 process detect + 안전 정리
            list_stale_codex_processes,
            kill_process_tree,
            // Phase 80 (v0.6.24) — Final-Review Gate
            read_qa_report,
            // Phase 81 (v0.6.25) — Lee Profile + Memory Auto-Loader
            read_lee_profile,
            open_lee_profile_in_editor
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, event| match event {
            RunEvent::ExitRequested { .. } => {
                log_lifecycle("shutdown.log", "RunEvent::ExitRequested");
            }
            RunEvent::Exit => {
                log_lifecycle("shutdown.log", "RunEvent::Exit (process terminating)");
                // 앱 종료 시 sidecar 트리(node.exe + claude.exe 손자)를 통째 회수.
                // 기존엔 kill 자체가 없어 종료 중이던 claude 가 고아로 남았다
                // (pitfall kda_claude_subagent_tree_orphan_happy_path).
                let pid = SIDECAR_PID.load(Ordering::SeqCst);
                if pid != 0 {
                    tree_kill_sidecar_pid(pid);
                }
            }
            _ => {}
        });
}
