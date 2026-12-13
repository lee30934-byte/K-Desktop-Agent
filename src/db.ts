// ═══════════════════════════════════════════════════════════════
// SQLite Database Helper for K Desktop Agent
// Phase 4: 대화 히스토리 영구 저장
// Phase 25 (v0.5.11): Portable data dir — DB path 는 lib.rs 의 data_root()
// 가 결정. invoke('get_data_dir_info') 로 절대 경로 받아 sqlite:<abs> 형식 사용.
// ═══════════════════════════════════════════════════════════════

import Database from "@tauri-apps/plugin-sql";
import { MESSAGE_UPSERT_SQL } from "./messagePersistence";
import {
  HISTORY_MIN_TEXT_MESSAGES,
  countTextMessages,
  prependOlder,
  VIEW_PAGE_ROWS,
  buildPreservingUpdateSql,
  buildViewPageQuery,
  decodeToolInputPreview,
  decodeToolOutputPreview,
  pageCursor,
  preservingUpdateParams,
  toolPayloadPreservation,
  type ViewCursor,
} from "./messageView.mjs";
import { invoke } from "@tauri-apps/api/core";
import type { ChatMessage, Conversation, ToolMessage } from "./types";
import logger from "./utils/logger";

// 싱글톤 DB 인스턴스
let db: Database | null = null;

interface DataDirInfo {
  data_root: string;
  db_path: string;
  db_exists: boolean;
}

/**
 * DB 초기화 및 스키마 마이그레이션
 * data_root()/conversations.db 에 저장됨 (Phase 25 — K 가 Settings 에서 변경 가능)
 */
export async function initDB(): Promise<Database> {
  if (db) return db;

  // Phase 25: data_root() 의 절대 경로 사용. invoke fail 시 옛 default 폴백.
  let dbUrl = "sqlite:conversations.db"; // legacy fallback
  try {
    const info = await invoke<DataDirInfo>("get_data_dir_info");
    if (info?.db_path) {
      // Windows path 의 backslash 는 SQLite URI 에서도 허용 (Tauri plugin 이 처리)
      dbUrl = `sqlite:${info.db_path}`;
      logger.log(`[db] using portable DB path: ${info.db_path}`);
    }
  } catch (e) {
    logger.warn(`[db] get_data_dir_info 실패 — legacy default 사용: ${String(e)}`);
  }
  db = await Database.load(dbUrl);

  // 스키마 마이그레이션 (테이블이 없으면 생성)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      agent_id TEXT,
      total_input_tokens INTEGER DEFAULT 0,
      total_output_tokens INTEGER DEFAULT 0,
      turn_count INTEGER DEFAULT 0,
      tool_call_count INTEGER DEFAULT 0
    )
  `);

  // 기존 테이블에 컬럼 추가 (마이그레이션)
  try {
    await db.execute(`ALTER TABLE conversations ADD COLUMN total_input_tokens INTEGER DEFAULT 0`);
  } catch { /* 이미 존재하면 무시 */ }
  try {
    await db.execute(`ALTER TABLE conversations ADD COLUMN total_output_tokens INTEGER DEFAULT 0`);
  } catch { /* 이미 존재하면 무시 */ }
  try {
    await db.execute(`ALTER TABLE conversations ADD COLUMN turn_count INTEGER DEFAULT 0`);
  } catch { /* 이미 존재하면 무시 */ }
  try {
    await db.execute(`ALTER TABLE conversations ADD COLUMN tool_call_count INTEGER DEFAULT 0`);
  } catch { /* 이미 존재하면 무시 */ }

  // Phase 32 (v0.5.20) — 폴더 트리 + 즐겨찾기 + 색상/아이콘
  // folders: 폴더 자체 테이블. parent_id 가 null = root 폴더, 아니면 다른 folder.id 참조 (N단계 중첩)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      parent_id TEXT,
      color TEXT,
      icon TEXT,
      position INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (parent_id) REFERENCES folders(id) ON DELETE SET NULL
    )
  `);
  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id)
  `);
  // conversations 에 folder_id / position / is_favorite / color / icon 컬럼 추가
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN folder_id TEXT`); } catch {}
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN position INTEGER DEFAULT 0`); } catch {}
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN is_favorite INTEGER DEFAULT 0`); } catch {}
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN color TEXT`); } catch {}
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN icon TEXT`); } catch {}
  // Phase 107 (v0.6.56) — 폴더별 프로젝트 지침 (system prompt) + 첨부파일 reference.
  // 새 대화 첫 message 송신 시 sidecar 가 시스템 프롬프트에 prepend + attachments 흡수.
  // attachments_json = FolderAttachment[] 의 JSON. 빈 array 면 null 또는 "[]" 저장 가능.
  try { await db.execute(`ALTER TABLE folders ADD COLUMN system_prompt TEXT`); } catch {}
  try { await db.execute(`ALTER TABLE folders ADD COLUMN attachments_json TEXT`); } catch {}
  // Phase 138 (v0.7.10) — #3 대화별 프로젝트 모드: 폴더(프로젝트)별 격리 프로필 JSON.
  // ProjectProfile { name?, forbiddenTools?[], memoryTags?[], defaultPath? } 직렬화.
  // agent-flags.json 의 projectMode 가 ON 일 때만 sidecar 가 enforce (OFF 면 무시 → 종전 동작).
  try { await db.execute(`ALTER TABLE folders ADD COLUMN project_profile_json TEXT`); } catch {}
  // Phase 109 (v0.6.58) — conv 별 "마지막으로 폴더 첨부 박은 폴더 ID" 추적.
  // send 시점에 last_attached_folder_id !== 현재 folder_id 이면 attach 다시 박음.
  // - 새 대화 (null vs X) → attach
  // - 폴더 이동 (A → B, last=A vs current=B) → attach
  // - 같은 conv 재 send (last=B vs current=B) → skip (모델이 history 로 기억)
  // - 폴더에서 빼기 (last=B vs current=null) → skip (빠진 거니까 첨부 불필요)
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN last_attached_folder_id TEXT`); } catch {}
  // Phase 144 (v0.7.20) — W1 대화별 provider/model.
  // 종전엔 provider 가 localStorage("kda_active_provider") 의 앱 전역 단일값이라
  // Claude 대화와 Codex 대화를 동시에 굴릴 수 없었다(대화를 옮길 때마다 전역 토글 필요).
  // 마이그레이션 방침: 기존 대화는 provider = NULL → 전역 localStorage 값으로 폴백.
  //   → 이 변경으로 기존 대화의 동작은 하나도 바뀌지 않는다. 명시 지정한 대화만 달라진다.
  //   (폴백을 빼고 기본값을 하드코딩하면 기존 대화가 전부 claude 로 끌려간다 — 금지.)
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN provider TEXT`); } catch {}
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN model TEXT`); } catch {}
  // Phase 144 (v0.7.20) — W2 provider 별 세션 id 분리.
  // 종전 agent_id 단일 컬럼에 Claude session id 와 Codex thread id 가 섞여 들어갔다.
  // 대화별 provider 가 켜지면 provider 혼재가 일상이 되므로, 다른 provider 의 세션 id 를
  // 넘겨 `codex exec resume` 가 exit 1 로 죽는 사고(codex_resume_orphan_thread_crash)가
  // 정식 경로가 된다. 컬럼을 provider 별로 쪼개되 기존 agent_id 는 남겨 claude 폴백으로만
  // 읽어 마이그레이션 리스크를 0 으로 둔다.
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN agent_id_claude TEXT`); } catch {}
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN agent_id_codex TEXT`); } catch {}
  try { await db.execute(`ALTER TABLE conversations ADD COLUMN agent_id_gemini TEXT`); } catch {}
  // Phase 92 (v0.6.34) — ToolMessage 의 risk 메타 (Phase 85 Connector/Tool Safety Layer) 영속화.
  // 종전엔 in-memory 만 박혀 KDA 재시작 또는 다른 PC 에서 history 불러올 때 위험도 배지 사라짐.
  // 컬럼 추가 후 messageToDbParams + dbRowToMessage 양방향 JSON 직렬화.
  try { await db.execute(`ALTER TABLE messages ADD COLUMN tool_risk TEXT`); } catch {}
  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_conversations_folder ON conversations(folder_id)
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      streaming INTEGER DEFAULT 0,
      level TEXT,
      tool_id TEXT,
      tool_name TEXT,
      tool_input TEXT,
      tool_output TEXT,
      tool_status TEXT,
      tool_risk TEXT,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    )
  `);

  // 인덱스 (조회 성능 개선)
  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_messages_conversation
    ON messages(conversation_id)
  `);

  // v0.7.50 — 대화 화면 페이지 조회(최근 N행). 최대 대화(41k행) 실측 827ms → 17ms.
  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_messages_conv_ts
    ON messages(conversation_id, timestamp)
  `);

  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_conversations_updated
    ON conversations(updated_at DESC)
  `);

  // Phase 79 (v0.6.22) — Task State Manager: 장기 작업 (Codex spawn, 큰 tool call 등) 의
  // lifecycle 을 DB 에 atomic 기록. KDA 재시작 / disconnect / reconnect 시 "복구 가능한 작업"
  // 으로 K 에게 알려줘 작업 중단 → 끊김으로 이어지지 않게 함 (Lee 의 7개 큰 그림 중 #3).
  //
  // 컬럼:
  // - id           : UUID. sidecar 가 emit 시 발급
  // - kind         : "codex" | "claude" | "tool_call" 등 (작업 종류)
  // - conversation_id : 그 작업이 속한 대화 ID (null 가능 — 대화 밖 작업 케이스 위함)
  // - title        : K 가 알아볼 한 줄 (예: "Codex: 사이드 패널 fix push", first user message 일부)
  // - status       : "running" | "completed" | "failed" | "abandoned"
  // - started_at   : epoch ms
  // - updated_at   : epoch ms (마지막 갱신 시각 — evidence 마다 갱신)
  // - last_evidence_at : 마지막 token_count 또는 progress event 시각 — recovery 후보 판정용
  // - handoff_md   : K 가 작업 재개할 때 참고할 마크다운 (v1 엔 sidecar 가 안 채움 — K 가 직접 또는 다음 phase)
  // - manifest_json: 자유로운 metadata JSON (예: 모델, 토큰 합계, child PID 등)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS long_tasks (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      conversation_id TEXT,
      title TEXT,
      status TEXT NOT NULL DEFAULT 'running',
      started_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_evidence_at INTEGER,
      handoff_md TEXT,
      manifest_json TEXT
    )
  `);
  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_long_tasks_status_updated
    ON long_tasks(status, updated_at DESC)
  `);
  await db.execute(`
    CREATE INDEX IF NOT EXISTS idx_long_tasks_conversation
    ON long_tasks(conversation_id)
  `);

  logger.log("[DB] 초기화 완료");
  return db;
}

// ─────────────────────────────────────────────────────────────────
// Long Tasks CRUD (Phase 79 / v0.6.22)
// ─────────────────────────────────────────────────────────────────

export interface DBLongTask {
  id: string;
  kind: string;
  conversation_id: string | null;
  title: string | null;
  status: "running" | "completed" | "failed" | "abandoned";
  started_at: number;
  updated_at: number;
  last_evidence_at: number | null;
  handoff_md: string | null;
  manifest_json: string | null;
}

/**
 * 새 long task 시작 — sidecar 가 emit 한 long_task_started event 의 listener 에서 호출.
 * upsert 패턴: 같은 id 가 있으면 status='running' 으로 reset (재시작 케이스).
 */
export async function insertLongTask(input: {
  id: string;
  kind: string;
  conversationId?: string | null;
  title?: string | null;
  manifest?: Record<string, unknown> | null;
}): Promise<void> {
  const db = await initDB();
  const now = Date.now();
  await db.execute(
    `INSERT OR REPLACE INTO long_tasks
       (id, kind, conversation_id, title, status, started_at, updated_at, last_evidence_at, handoff_md, manifest_json)
     VALUES (?, ?, ?, ?, 'running', ?, ?, NULL, NULL, ?)`,
    [
      input.id,
      input.kind,
      input.conversationId ?? null,
      input.title ?? null,
      now,
      now,
      input.manifest ? JSON.stringify(input.manifest) : null,
    ]
  );
}

/**
 * 진행 evidence 갱신 — token_count 같은 event 마다 호출. updated_at + last_evidence_at 둘 다 갱신.
 * manifest 가 있으면 merge (전체 교체).
 */
export async function updateLongTaskEvidence(
  id: string,
  manifest?: Record<string, unknown> | null
): Promise<void> {
  const db = await initDB();
  const now = Date.now();
  if (manifest) {
    await db.execute(
      `UPDATE long_tasks SET updated_at = ?, last_evidence_at = ?, manifest_json = ? WHERE id = ?`,
      [now, now, JSON.stringify(manifest), id]
    );
  } else {
    await db.execute(
      `UPDATE long_tasks SET updated_at = ?, last_evidence_at = ? WHERE id = ?`,
      [now, now, id]
    );
  }
}

/**
 * 종결 — turn.completed (성공) / error (실패) / K manual (abandoned) 시 호출.
 */
export async function finalizeLongTask(
  id: string,
  status: "completed" | "failed" | "abandoned",
  handoffMd?: string | null
): Promise<void> {
  const db = await initDB();
  const now = Date.now();
  await db.execute(
    `UPDATE long_tasks SET status = ?, updated_at = ?, handoff_md = COALESCE(?, handoff_md) WHERE id = ?`,
    [status, now, handoffMd ?? null, id]
  );
}

/**
 * 복구 후보 = status='running' 이고 updated_at 이 staleMs 이상 지난 row.
 * KDA 가 startup 시 호출 — sidecar 가 정상 종결한 작업은 이미 completed/failed 로 update 됐을 것이므로
 * 여기 안 잡힘. 끊긴 (KDA 강제 종료 / OS reboot / sidecar crash) 작업만 남음.
 *
 * 기본 staleMs = 30초 — sidecar 의 normal completion 이 그 안에 안 들어오면 끊겼다고 판정.
 */
export async function listRecoverableLongTasks(staleMs = 30_000): Promise<DBLongTask[]> {
  const db = await initDB();
  const threshold = Date.now() - staleMs;
  const rows = await db.select<DBLongTask[]>(
    `SELECT * FROM long_tasks
     WHERE status = 'running' AND updated_at < ?
     ORDER BY updated_at DESC
     LIMIT 20`,
    [threshold]
  );
  return rows;
}

// Queue attachments can exceed localStorage's quota. Keep the full workspace in SQLite.
export async function loadConversationWorkspace(): Promise<string | null> {
  const db = await initDB();
  await db.execute("CREATE TABLE IF NOT EXISTS conversation_workspace (id INTEGER PRIMARY KEY CHECK (id = 1), snapshot TEXT NOT NULL)");
  const rows = await db.select<Array<{ snapshot: string }>>("SELECT snapshot FROM conversation_workspace WHERE id = 1");
  return rows[0]?.snapshot ?? null;
}

export async function getLongTask(id: string): Promise<DBLongTask | null> {
  const db = await initDB();
  const rows = await db.select<DBLongTask[]>("SELECT * FROM long_tasks WHERE id = ?", [id]);
  return rows[0] ?? null;
}

export async function saveConversationWorkspace(snapshot: string): Promise<void> {
  const db = await initDB();
  await db.execute("INSERT OR REPLACE INTO conversation_workspace (id, snapshot) VALUES (1, ?)", [snapshot]);
}

/**
 * K 가 UI 에서 "버림" 선택 — status='abandoned' 로 mark.
 */
export async function discardLongTask(id: string): Promise<void> {
  await finalizeLongTask(id, "abandoned");
}

/**
 * (옵션) 오래된 long_tasks 정리 — status != 'running' 이고 N일 지난 것 삭제.
 * 호출자가 명시적으로 부를 때만 (자동 prune 안 함, 데이터 보존 우선).
 */
export async function pruneOldLongTasks(olderThanDays = 30): Promise<number> {
  const db = await initDB();
  const threshold = Date.now() - olderThanDays * 24 * 60 * 60 * 1000;
  const result = await db.execute(
    `DELETE FROM long_tasks WHERE status != 'running' AND updated_at < ?`,
    [threshold]
  );
  return result.rowsAffected ?? 0;
}

// ─────────────────────────────────────────────────────────────────
// Conversations CRUD
// ─────────────────────────────────────────────────────────────────

export interface DBConversation {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  agent_id: string | null;
  total_input_tokens: number;
  total_output_tokens: number;
  turn_count: number;
  tool_call_count: number;
  // Phase 32
  folder_id?: string | null;
  position?: number;
  is_favorite?: number;
  color?: string | null;
  icon?: string | null;
  // Phase 109 (v0.6.58) — 폴더 첨부 invalidation 추적
  last_attached_folder_id?: string | null;
  // Phase 144 (v0.7.20) — W1 대화별 provider/model. NULL = 전역 설정 따름.
  provider?: string | null;
  model?: string | null;
  // Phase 144 (v0.7.20) — W2 provider 별 세션 id.
  agent_id_claude?: string | null;
  agent_id_codex?: string | null;
  agent_id_gemini?: string | null;
}

/**
 * 모든 대화 목록 가져오기 (최신순)
 */
export async function getAllConversations(): Promise<Conversation[]> {
  const database = await initDB();

  const rows = await database.select<DBConversation[]>(`
    SELECT c.*,
           (SELECT COUNT(*) FROM messages WHERE conversation_id = c.id) as message_count
    FROM conversations c
    ORDER BY c.updated_at DESC
  `);

  return rows.map((row: any) => ({
    id: row.id,
    title: row.title,
    lastActive: row.updated_at,
    messageCount: row.message_count ?? 0,
    agentId: row.agent_id,
    totalInputTokens: row.total_input_tokens ?? 0,
    totalOutputTokens: row.total_output_tokens ?? 0,
    turnCount: row.turn_count ?? 0,
    toolCallCount: row.tool_call_count ?? 0,
    // Phase 32
    folderId: row.folder_id ?? null,
    position: row.position ?? 0,
    isFavorite: row.is_favorite === 1,
    color: row.color ?? null,
    icon: row.icon ?? null,
    // Phase 109 (v0.6.58)
    lastAttachedFolderId: row.last_attached_folder_id ?? null,
    // Phase 144 (v0.7.20) — null 이면 전역 설정 따름 ("전역 따름" 으로 표시)
    provider: row.provider ?? null,
    model: row.model ?? null,
  }));
}

// Phase 109 (v0.6.58) — 폴더 첨부를 박은 직후 호출. 다음 send 부터 같은 폴더면 skip.
export async function updateConversationLastAttachedFolder(
  convId: string,
  folderId: string | null,
): Promise<void> {
  const database = await initDB();
  await database.execute(
    `UPDATE conversations SET last_attached_folder_id = ? WHERE id = ?`,
    [folderId, convId],
  );
}

/**
 * Phase 145 (v0.7.22) — 대화의 폴더 소속 상태만 DB 에서 직접 읽는다.
 *
 * 왜 in-memory conversations state 를 안 쓰는가:
 *   자동 주입 경로(task-watch/텔레그램/예약)는 지금 화면에 없는 대화를 대상으로 돌 수 있고,
 *   그 대화가 state 배열에 없으면 폴더 지침이 조용히 빠진다. 지침 누락은 권한 경계 누락이라
 *   "없으면 그냥 없는 대로" 가 허용되지 않는다 → 항상 DB 를 1회 조회한다.
 */
export async function getConversationFolderState(
  id: string,
): Promise<{ folderId: string | null; lastAttachedFolderId: string | null } | null> {
  const database = await initDB();
  const rows = await database.select<
    { folder_id: string | null; last_attached_folder_id: string | null }[]
  >(
    `SELECT folder_id, last_attached_folder_id FROM conversations WHERE id = ?`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    folderId: row.folder_id ?? null,
    lastAttachedFolderId: row.last_attached_folder_id ?? null,
  };
}

// Phase 110 (v0.6.59) — 폴더 지침 저장 시 호출. 그 폴더 안의 모든 conv 의
// last_attached_folder_id 를 null 로 reset → 다음 send 에 새 첨부 박힘.
// K 의 함정 #3 회피: "지침 첨부 수정해도 옛 conv 는 옛 첨부만 기억" 문제 해결.
// systemPrompt 만 바꿔도 reset 되지만 (시스템 프롬프트는 매 turn 박혀서 무관), 추가 토큰
// 비용은 K 가 명시적으로 저장 누른 직후 1회만 — acceptable trade-off.
export async function resetFolderConvAttachmentSentinel(
  folderId: string,
): Promise<number> {
  const database = await initDB();
  const result = await database.execute(
    `UPDATE conversations SET last_attached_folder_id = NULL WHERE folder_id = ?`,
    [folderId],
  );
  // rowsAffected — 로깅용. 그 폴더 안 conv 수.
  return result.rowsAffected ?? 0;
}

// ─────────────────────────────────────────────────────────────────
// Phase 32 — Folders + Tree + Drag&Drop + Favorites + Color/Icon
// ─────────────────────────────────────────────────────────────────

export interface DBFolder {
  id: string;
  name: string;
  parent_id: string | null;
  color: string | null;
  icon: string | null;
  position: number;
  created_at: number;
  // Phase 107 (v0.6.56) — 프로젝트 지침 + 첨부 reference
  system_prompt: string | null;
  attachments_json: string | null;
  // Phase 138 (v0.7.10) — #3 프로젝트 모드 프로필 JSON (없으면 null)
  project_profile_json: string | null;
}

// Phase 138 (v0.7.10) — #3 대화별 프로젝트 모드.
// 폴더(프로젝트)에 부여하는 스코프 격리 규칙. 모든 필드 optional.
//   - name:           프로젝트 표시 이름 (sidecar 시스템 텍스트에 명시)
//   - forbiddenTools: 이 프로젝트에서 금지할 도구 풀네임 (sidecar 가 disallowed 병합)
//   - memoryTags:     로딩 허용 메모리 태그 (memory/*.md 의 `projects:` 와 교집합만 로딩)
//   - defaultPath:    기본 작업 경로 안내
export interface ProjectProfile {
  name?: string;
  forbiddenTools?: string[];
  memoryTags?: string[];
  defaultPath?: string;
  allowParallelWorkspace?: boolean;
  // v0.7.48 — 이 프로젝트에서만 주입할 외부 MCP 서버 (현재 "rea" 만 인식).
  mcpServers?: string[];
  // v0.7.48 — REA 런타임/계측/기기 제어 도구 허용 (기본 false).
  allowReaRuntime?: boolean;
}

// Phase 107 — 폴더에 등록된 reference 파일 (절대 경로 + display name + meta).
// sidecar 가 새 대화 첫 message 송신 시 자동 attach.
export interface FolderAttachment {
  name: string;        // display name (basename)
  path: string;        // 절대 경로 — sidecar 가 읽음
  size?: number;       // bytes (UI 표시용, optional)
  mimeType?: string;   // 추정 mime (UI tooltip 용, optional)
  addedAt: number;     // epoch ms
}

export interface FolderRecord {
  id: string;
  name: string;
  parentId: string | null;
  color: string | null;
  icon: string | null;
  position: number;
  createdAt: number;
  // Phase 107
  systemPrompt: string | null;
  attachments: FolderAttachment[];
  // Phase 138 (v0.7.10) — #3 프로젝트 모드 프로필 (없으면 null)
  projectProfile: ProjectProfile | null;
}

function parseFolderAttachments(raw: string | null | undefined): FolderAttachment[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // 방어적 normalize — 잘못된 row 는 skip (pitfall_js_arg_type_silent_throw 회피)
    return parsed
      .filter((a) => a && typeof a === "object" && typeof a.path === "string")
      .map((a) => ({
        name: typeof a.name === "string" ? a.name : a.path,
        path: a.path,
        size: typeof a.size === "number" ? a.size : undefined,
        mimeType: typeof a.mimeType === "string" ? a.mimeType : undefined,
        addedAt: typeof a.addedAt === "number" ? a.addedAt : Date.now(),
      }));
  } catch {
    return [];
  }
}

// Phase 138 (v0.7.10) — project_profile_json 파싱 (방어적 normalize).
// 잘못된 형태면 null 반환 (pitfall_js_arg_type_silent_throw 회피 — throw 안 함).
function parseProjectProfile(raw: string | null | undefined): ProjectProfile | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== "object") return null;
    const strArr = (v: unknown): string[] | undefined =>
      Array.isArray(v)
        ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
        : undefined;
    const out: ProjectProfile = {};
    if (typeof p.name === "string" && p.name.trim()) out.name = p.name.trim();
    if (typeof p.defaultPath === "string" && p.defaultPath.trim()) out.defaultPath = p.defaultPath.trim();
    if (p.allowParallelWorkspace === true) out.allowParallelWorkspace = true;
    const ft = strArr(p.forbiddenTools);
    if (ft && ft.length > 0) out.forbiddenTools = ft;
    const mt = strArr(p.memoryTags);
    if (mt && mt.length > 0) out.memoryTags = mt;
    const ms = strArr(p.mcpServers);
    if (ms && ms.length > 0) out.mcpServers = ms;
    if (p.allowReaRuntime === true) out.allowReaRuntime = true;
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

function rowToFolder(row: DBFolder): FolderRecord {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parent_id ?? null,
    color: row.color ?? null,
    icon: row.icon ?? null,
    position: row.position ?? 0,
    createdAt: row.created_at,
    systemPrompt: row.system_prompt ?? null,
    attachments: parseFolderAttachments(row.attachments_json),
    projectProfile: parseProjectProfile(row.project_profile_json),
  };
}

export async function getAllFolders(): Promise<FolderRecord[]> {
  const database = await initDB();
  const rows = await database.select<DBFolder[]>(
    `SELECT * FROM folders ORDER BY parent_id, position ASC, created_at ASC`,
  );
  return rows.map(rowToFolder);
}

export async function createFolder(
  name: string,
  parentId: string | null = null,
  color: string | null = null,
  icon: string | null = null,
): Promise<FolderRecord> {
  const database = await initDB();
  const id = crypto.randomUUID();
  const now = Date.now();
  // 같은 부모의 마지막 position +1 로 append
  const rows = await database.select<{ max_pos: number | null }[]>(
    `SELECT MAX(position) as max_pos FROM folders WHERE ${parentId === null ? "parent_id IS NULL" : "parent_id = ?"}`,
    parentId === null ? [] : [parentId],
  );
  const nextPos = (rows[0]?.max_pos ?? -1) + 1;
  await database.execute(
    `INSERT INTO folders (id, name, parent_id, color, icon, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, name, parentId, color, icon, nextPos, now],
  );
  // Phase 107 (v0.6.56) — 신규 폴더는 지침/첨부 없이 시작 (K 가 우클릭 메뉴에서 박음)
  return {
    id,
    name,
    parentId,
    color,
    icon,
    position: nextPos,
    createdAt: now,
    systemPrompt: null,
    attachments: [],
    projectProfile: null,
  };
}

export async function createDotOrganizationTarget(kind: "folder" | "conversation", id: string, projectId: string, label: string) {
  const db = await initDB();
  const now = Date.now();
  const parent = projectId || null;
  const result = kind === "folder"
    ? await db.execute(
        `INSERT INTO folders (id,name,parent_id,position,created_at)
         SELECT ?,?,?,COALESCE((SELECT MAX(position) FROM folders WHERE parent_id IS ?),-1)+1,?
         WHERE ? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id = ?)`,
        [id, label, parent, parent, now, parent, parent],
      )
    : await db.execute(
        `INSERT INTO conversations (id,title,folder_id,position,created_at,updated_at)
         SELECT ?,?,?,COALESCE((SELECT MAX(position) FROM conversations WHERE folder_id = ?),-1)+1,?,?
         WHERE EXISTS (SELECT 1 FROM folders WHERE id = ?)`,
        [id, label, projectId, projectId, now, now, projectId],
      );
  if (result.rowsAffected !== 1) throw Error("Target project does not exist");
}

export async function moveDotOrganizationTarget(kind: "folder" | "conversation", id: string, expected: string, destination: string) {
  const db = await initDB();
  const dest = destination || null;
  const result = kind === "folder"
    ? await db.execute(
        `WITH RECURSIVE family(id) AS (
           SELECT id FROM folders WHERE id = ? UNION SELECT f.id FROM folders f JOIN family ON f.parent_id = family.id
         )
         UPDATE folders SET parent_id = ?, position = COALESCE((SELECT MAX(position) FROM folders WHERE parent_id IS ?),-1)+1
         WHERE id = ? AND parent_id IS ? AND (? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id = ?))
           AND NOT EXISTS (SELECT 1 FROM family WHERE id = ?)`,
        [id, dest, dest, id, expected || null, dest, dest, dest],
      )
    : await db.execute(
        `UPDATE conversations SET folder_id = ?, last_attached_folder_id = NULL,
          position = COALESCE((SELECT MAX(position) FROM conversations WHERE folder_id IS ?),-1)+1
         WHERE id = ? AND folder_id IS ? AND (? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id = ?))`,
        [dest, dest, id, expected || null, dest, dest],
      );
  if (result.rowsAffected !== 1) throw Error("Target changed, destination missing, or the move would form a cycle");
}

export async function listDotRootConversations(page: number) {
  const database = await initDB();
  const limit = 100;
  const rows = await database.select<{ id: string; title: string; pinned: number }[]>(
    `SELECT id,title,is_favorite AS pinned FROM conversations
      WHERE folder_id IS NULL ORDER BY id LIMIT ? OFFSET ?`, [limit + 1, page * limit],
  );
  return { conversations: rows.slice(0, limit).map(row => ({ ...row, pinned: row.pinned === 1 })),
    nextPage: rows.length > limit ? page + 1 : null };
}

export async function renameDotRootConversation(id: string, expected: string, name: string) {
  const database = await initDB();
  const r = await database.execute(
    `UPDATE conversations SET title = ? WHERE id = ? AND folder_id IS NULL AND title = ?`, [name, id, expected],
  );
  if (r.rowsAffected !== 1) throw new Error("Root conversation moved, missing, or its label changed");
}

export async function listDotProjectLabels(projectId: string, page: number) {
  const database = await initDB();
  const limit = 100;
  const offset = page * limit;
  if (!projectId) {
    const rows = await database.select<{ id: string; name: string; parentId: string | null }[]>(
      `SELECT id, name, parent_id AS parentId FROM folders ORDER BY id LIMIT ? OFFSET ?`, [limit + 1, offset],
    );
    return { projects: rows.slice(0, limit), nextPage: rows.length > limit ? page + 1 : null };
  }
  const projects = await database.select<{ id: string }[]>(`SELECT id FROM folders WHERE id = ?`, [projectId]);
  if (!projects.length) throw new Error("Unknown project");
  const rows = await database.select<{ id: string; title: string; pinned: number }[]>(
    `SELECT id, title, is_favorite AS pinned FROM conversations WHERE folder_id = ? ORDER BY id LIMIT ? OFFSET ?`,
    [projectId, limit + 1, offset],
  );
  return { conversations: rows.slice(0, limit).map(row => ({ ...row, pinned: row.pinned === 1 })),
    nextPage: rows.length > limit ? page + 1 : null };
}

export async function setDotConversationPin(projectId: string, id: string, expected: boolean, pinned: boolean) {
  const database = await initDB();
  const result = await database.execute(
    `UPDATE conversations SET is_favorite = ? WHERE id = ? AND folder_id = ?
      AND COALESCE(is_favorite, 0) = ? AND EXISTS (SELECT 1 FROM folders WHERE id = ?)`,
    [Number(pinned), id, projectId, Number(expected), projectId],
  );
  if (result.rowsAffected !== 1) throw new Error("Conversation moved, is missing, or its pin changed");
}

/** Compare-and-set on the app connection; never rename a moved conversation or stale label. */
export async function renameProjectLabel(
  target: { projectId: string; conversationId?: string },
  expected: string,
  name: string,
): Promise<void> {
  const database = await initDB();
  const result = target.conversationId
    ? await database.execute(
        `UPDATE conversations SET title = ? WHERE id = ? AND folder_id = ? AND title = ?
          AND EXISTS (SELECT 1 FROM folders WHERE id = ?)`,
        [name, target.conversationId, target.projectId, expected, target.projectId],
      )
    : await database.execute(
        `UPDATE folders SET name = ? WHERE id = ? AND name = ?`,
        [name, target.projectId, expected],
      );
  if (result.rowsAffected !== 1) throw new Error("Target moved, missing, or its label changed; inspect before retrying");
}

export async function renameFolder(id: string, name: string): Promise<void> {
  const database = await initDB();
  await database.execute(`UPDATE folders SET name = ? WHERE id = ?`, [name, id]);
}

export async function setFolderColor(id: string, color: string | null): Promise<void> {
  const database = await initDB();
  await database.execute(`UPDATE folders SET color = ? WHERE id = ?`, [color, id]);
}

export async function setFolderIcon(id: string, icon: string | null): Promise<void> {
  const database = await initDB();
  await database.execute(`UPDATE folders SET icon = ? WHERE id = ?`, [icon, id]);
}

// Phase 107 (v0.6.56) — 폴더 프로젝트 지침 + 첨부 조회/갱신
export async function getFolderById(id: string): Promise<FolderRecord | null> {
  const database = await initDB();
  const rows = await database.select<DBFolder[]>(
    `SELECT * FROM folders WHERE id = ?`,
    [id],
  );
  return rows.length > 0 ? rowToFolder(rows[0]) : null;
}

export async function updateFolderInstructions(
  id: string,
  systemPrompt: string | null,
  attachments: FolderAttachment[],
): Promise<void> {
  const database = await initDB();
  // empty 면 null 로 저장 (UI 표시 단순화 — null 이면 "지침 없음" 명확)
  const normalizedPrompt = systemPrompt && systemPrompt.trim() ? systemPrompt : null;
  const normalizedAttachments = Array.isArray(attachments) ? attachments : [];
  const attachmentsJson =
    normalizedAttachments.length > 0 ? JSON.stringify(normalizedAttachments) : null;
  await database.execute(
    `UPDATE folders SET system_prompt = ?, attachments_json = ? WHERE id = ?`,
    [normalizedPrompt, attachmentsJson, id],
  );
}

// Phase 138 (v0.7.10) — #3 프로젝트 모드 프로필 갱신.
// null/빈 프로필이면 column 을 null 로 저장 (UI 표시 단순화).
export async function updateFolderProjectProfile(
  id: string,
  profile: ProjectProfile | null,
): Promise<void> {
  const database = await initDB();
  // 빈 필드 제거 후 남는 게 없으면 null 저장
  let json: string | null = null;
  if (profile) {
    const cleaned: ProjectProfile = {};
    if (profile.name && profile.name.trim()) cleaned.name = profile.name.trim();
    if (profile.defaultPath && profile.defaultPath.trim()) cleaned.defaultPath = profile.defaultPath.trim();
    if (profile.allowParallelWorkspace === true) cleaned.allowParallelWorkspace = true;
    const ft = Array.isArray(profile.forbiddenTools)
      ? profile.forbiddenTools.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim())
      : [];
    if (ft.length > 0) cleaned.forbiddenTools = ft;
    const mt = Array.isArray(profile.memoryTags)
      ? profile.memoryTags.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim())
      : [];
    if (mt.length > 0) cleaned.memoryTags = mt;
    const ms = Array.isArray(profile.mcpServers)
      ? profile.mcpServers.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim())
      : [];
    if (ms.length > 0) cleaned.mcpServers = ms;
    // 런타임 허용은 REA 를 쓸 때만 의미 — 단독 저장 안 함.
    if (profile.allowReaRuntime === true && ms.some((m) => m.toLowerCase() === "rea")) {
      cleaned.allowReaRuntime = true;
    }
    if (Object.keys(cleaned).length > 0) json = JSON.stringify(cleaned);
  }
  await database.execute(
    `UPDATE folders SET project_profile_json = ? WHERE id = ?`,
    [json, id],
  );
}

/**
 * 폴더 삭제. 기본 동작: 안 든 대화/하위폴더는 부모(또는 root)로 옮긴 뒤 폴더만 제거.
 * mode === "deleteAll" 이면 안에 있는 대화도 같이 삭제 (cascade — messages 까지).
 */
export async function deleteFolder(
  id: string,
  mode: "moveToParent" | "deleteAll" = "moveToParent",
): Promise<void> {
  const database = await initDB();

  // 자기 자신의 parent_id 알아내기
  const rows = await database.select<DBFolder[]>(
    `SELECT * FROM folders WHERE id = ?`,
    [id],
  );
  if (rows.length === 0) return;
  const parentId = rows[0].parent_id ?? null;

  if (mode === "deleteAll") {
    // 재귀적으로 자손 폴더 다 모은 뒤 그 폴더들의 conversation 다 삭제
    const allFolders = await getAllFolders();
    const descendants: string[] = [];
    const stack = [id];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      descendants.push(cur);
      for (const f of allFolders) {
        if (f.parentId === cur) stack.push(f.id);
      }
    }
    // 그 폴더들에 든 대화 ID 모음 → CASCADE 삭제
    for (const fid of descendants) {
      const convRows = await database.select<{ id: string }[]>(
        `SELECT id FROM conversations WHERE folder_id = ?`,
        [fid],
      );
      for (const cr of convRows) {
        await database.execute(`DELETE FROM messages WHERE conversation_id = ?`, [cr.id]);
        await database.execute(`DELETE FROM conversations WHERE id = ?`, [cr.id]);
      }
      await database.execute(`DELETE FROM folders WHERE id = ?`, [fid]);
    }
  } else {
    // 자식 폴더의 parent_id 를 내 parent 로 승격
    await database.execute(
      `UPDATE folders SET parent_id = ? WHERE parent_id = ?`,
      [parentId, id],
    );
    // 안의 대화는 내 parent 로 이동
    await database.execute(
      `UPDATE conversations SET folder_id = ? WHERE folder_id = ?`,
      [parentId, id],
    );
    // 폴더 자체 삭제
    await database.execute(`DELETE FROM folders WHERE id = ?`, [id]);
  }
}

/**
 * 폴더 이동 — 새 부모 + 새 position 으로.
 * 사이클 방지: newParentId 가 자기 자신 또는 자손이면 reject (sidebar 가 호출 전 검증해도, 여기서도 안전망).
 */
export async function moveFolder(
  id: string,
  newParentId: string | null,
  newPosition: number,
): Promise<void> {
  const database = await initDB();

  // 사이클 방지
  if (newParentId === id) throw new Error("폴더를 자기 자신 안에 넣을 수 없습니다");
  if (newParentId !== null) {
    const allFolders = await getAllFolders();
    const descendants = new Set<string>();
    const stack = [id];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      descendants.add(cur);
      for (const f of allFolders) {
        if (f.parentId === cur) stack.push(f.id);
      }
    }
    if (descendants.has(newParentId)) {
      throw new Error("폴더를 자기 자손 폴더 안에 넣을 수 없습니다");
    }
  }

  await database.execute(
    `UPDATE folders SET parent_id = ?, position = ? WHERE id = ?`,
    [newParentId, newPosition, id],
  );
}

/**
 * 대화 → 폴더 이동 (folderId = null 이면 root)
 */
export async function moveConversationToFolder(
  conversationId: string,
  folderId: string | null,
  position: number = 0,
): Promise<void> {
  const database = await initDB();
  await database.execute(
    `UPDATE conversations SET folder_id = ?, position = ? WHERE id = ?`,
    [folderId, position, conversationId],
  );
}

export async function toggleConversationFavorite(id: string): Promise<boolean> {
  const database = await initDB();
  const rows = await database.select<{ is_favorite: number }[]>(
    `SELECT is_favorite FROM conversations WHERE id = ?`,
    [id],
  );
  if (rows.length === 0) return false;
  const next = rows[0].is_favorite === 1 ? 0 : 1;
  await database.execute(
    `UPDATE conversations SET is_favorite = ? WHERE id = ?`,
    [next, id],
  );
  return next === 1;
}

export async function setConversationColor(id: string, color: string | null): Promise<void> {
  const database = await initDB();
  await database.execute(`UPDATE conversations SET color = ? WHERE id = ?`, [color, id]);
}

export async function setConversationIcon(id: string, icon: string | null): Promise<void> {
  const database = await initDB();
  await database.execute(`UPDATE conversations SET icon = ? WHERE id = ?`, [icon, id]);
}

/**
 * 대화 검색 — 제목 + 메시지 본문 매칭. SQLite LIKE 기반 (case-insensitive).
 * 결과: 일치한 대화의 id 셋 (sidebar 에서 필터링 시 사용).
 */
export async function searchConversations(query: string): Promise<Set<string>> {
  const database = await initDB();
  const trimmed = query.trim();
  if (!trimmed) return new Set();
  const pat = `%${trimmed.replace(/[%_]/g, (m) => `\\${m}`)}%`;
  // 제목 매칭
  const titleRows = await database.select<{ id: string }[]>(
    `SELECT id FROM conversations WHERE title LIKE ? ESCAPE '\\'`,
    [pat],
  );
  // 메시지 본문 매칭 (distinct conversation_id)
  const msgRows = await database.select<{ conversation_id: string }[]>(
    `SELECT DISTINCT conversation_id FROM messages WHERE content LIKE ? ESCAPE '\\'`,
    [pat],
  );
  const set = new Set<string>();
  for (const r of titleRows) set.add(r.id);
  for (const r of msgRows) set.add(r.conversation_id);
  return set;
}

/**
 * 새 대화 생성
 */
export async function createConversation(
  id: string,
  title: string = "New Conversation"
): Promise<Conversation> {
  const database = await initDB();
  const now = Date.now();

  await database.execute(
    `INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)`,
    [id, title, now, now]
  );

  return {
    id,
    title,
    lastActive: now,
    messageCount: 0,
  };
}

/**
 * 대화 제목 업데이트
 */
export async function updateConversationTitle(
  id: string,
  title: string
): Promise<void> {
  const database = await initDB();
  await database.execute(
    `UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?`,
    [title, Date.now(), id]
  );
}

/**
 * 대화의 agent_id 업데이트 (resume 지원용)
 * agentId가 null이면 agent_id를 초기화 (세션 갱신 시 사용)
 */
export async function updateConversationAgentId(
  id: string,
  agentId: string | null
): Promise<void> {
  const database = await initDB();
  await database.execute(
    `UPDATE conversations SET agent_id = ?, updated_at = ? WHERE id = ?`,
    [agentId, Date.now(), id]
  );
}

/**
 * 대화 삭제 (CASCADE로 메시지도 삭제)
 */
export async function deleteConversation(id: string): Promise<void> {
  const database = await initDB();
  // SQLite에서 외래 키 CASCADE가 기본적으로 비활성화되어 있으므로 수동 삭제
  await database.execute(`DELETE FROM messages WHERE conversation_id = ?`, [id]);
  await database.execute(`DELETE FROM conversations WHERE id = ?`, [id]);
}

/**
 * 대화의 updated_at 갱신
 */
export async function touchConversation(id: string): Promise<void> {
  const database = await initDB();
  await database.execute(
    `UPDATE conversations SET updated_at = ? WHERE id = ?`,
    [Date.now(), id]
  );
}

/**
 * 대화의 agent_id 가져오기
 */
export async function getConversationAgentId(id: string): Promise<string | null> {
  const database = await initDB();
  const rows = await database.select<{ agent_id: string | null }[]>(
    `SELECT agent_id FROM conversations WHERE id = ?`,
    [id]
  );
  return rows[0]?.agent_id ?? null;
}

// ─────────────────────────────────────────────────────────────────
// Phase 144 (v0.7.20) — W1 대화별 provider / W2 provider 별 agent_id
// ─────────────────────────────────────────────────────────────────

/**
 * 대화에 고정된 provider/model 조회.
 * NULL(미지정) 이면 { provider: null } 을 돌려주고, 호출부가 전역 localStorage 로 폴백한다.
 * 폴백 판단을 여기서 하지 않는 이유: DB 계층은 "저장된 사실" 만 말하고,
 * 전역값 해석은 resolveProviderSettings (src/providerResolve.ts) 한 곳에서만 한다.
 */
export async function getConversationProvider(
  id: string,
): Promise<{ provider: string | null; model: string | null }> {
  const database = await initDB();
  const rows = await database.select<{ provider: string | null; model: string | null }[]>(
    `SELECT provider, model FROM conversations WHERE id = ?`,
    [id],
  );
  return {
    provider: rows[0]?.provider ?? null,
    model: rows[0]?.model ?? null,
  };
}

/**
 * 대화의 provider/model 고정. provider = null 이면 "전역 따름" 으로 되돌린다.
 */
export async function updateConversationProvider(
  id: string,
  provider: string | null,
  model: string | null,
): Promise<void> {
  const database = await initDB();
  await database.execute(
    `UPDATE conversations SET provider = ?, model = ?, updated_at = ? WHERE id = ?`,
    [provider, model, Date.now(), id],
  );
}

// provider → agent_id 컬럼. gemini/gemini-cli 는 같은 세션 저장소를 공유한다.
// 알 수 없는 provider 는 null → 호출부가 세션 id 없이(신규 세션) 진행.
export function agentIdColumnFor(provider: string | null | undefined): string | null {
  switch ((provider || "claude").trim()) {
    case "claude": return "agent_id_claude";
    case "codex": return "agent_id_codex";
    case "gemini":
    case "gemini-cli": return "agent_id_gemini";
    // chatgpt-web 은 매 턴 임시 대화(temporary-chat)로 열려 이어갈 세션 id 가 없다.
    // 컬럼을 두면 "이어붙는다"는 잘못된 기대를 만들므로 명시적으로 null 로 둔다.
    case "chatgpt-web": return null;
    default: return null;
  }
}

/**
 * provider 별 세션 id 조회.
 * claude 는 전용 컬럼이 비어 있으면 레거시 agent_id 로 폴백한다 (v0.7.19 이전 대화 보존).
 * codex/gemini 는 폴백하지 않는다 — 레거시 agent_id 에 Claude session id 가 들어 있을 수
 * 있고, 그걸 `codex exec resume` 에 넘기면 exit 1 로 죽는다(codex_resume_orphan_thread_crash).
 */
export async function getConversationAgentIdFor(
  id: string,
  provider: string | null | undefined,
): Promise<string | null> {
  const col = agentIdColumnFor(provider);
  if (!col) return null;
  const database = await initDB();
  const rows = await database.select<Record<string, string | null>[]>(
    `SELECT ${col} AS aid, agent_id AS legacy FROM conversations WHERE id = ?`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.aid) return row.aid;
  if (col === "agent_id_claude") return row.legacy ?? null;
  return null;
}

/**
 * provider 별 세션 id 저장. null 이면 클리어(다음 턴은 새 세션).
 * claude 는 레거시 agent_id 도 함께 갱신해 구경로(getConversationAgentId)와 어긋나지 않게 한다.
 */
export async function updateConversationAgentIdFor(
  id: string,
  provider: string | null | undefined,
  agentId: string | null,
): Promise<void> {
  const col = agentIdColumnFor(provider);
  if (!col) return;
  const database = await initDB();
  await database.execute(
    `UPDATE conversations SET ${col} = ?, updated_at = ? WHERE id = ?`,
    [agentId, Date.now(), id],
  );
  if (col === "agent_id_claude") {
    await database.execute(
      `UPDATE conversations SET agent_id = ? WHERE id = ?`,
      [agentId, id],
    );
  }
}

/**
 * 대화의 메트릭 업데이트 (컨텍스트 추적용)
 */
export async function updateConversationMetrics(
  id: string,
  metrics: {
    totalInputTokens: number;
    totalOutputTokens: number;
    turnCount: number;
    toolCallCount: number;
  }
): Promise<void> {
  const database = await initDB();
  await database.execute(
    `UPDATE conversations SET
      total_input_tokens = ?,
      total_output_tokens = ?,
      turn_count = ?,
      tool_call_count = ?,
      updated_at = ?
     WHERE id = ?`,
    [
      metrics.totalInputTokens,
      metrics.totalOutputTokens,
      metrics.turnCount,
      metrics.toolCallCount,
      Date.now(),
      id,
    ]
  );
}

/**
 * 대화의 메트릭 가져오기
 */
export async function getConversationMetrics(id: string): Promise<{
  totalInputTokens: number;
  totalOutputTokens: number;
  turnCount: number;
  toolCallCount: number;
} | null> {
  const database = await initDB();
  const rows = await database.select<DBConversation[]>(
    `SELECT total_input_tokens, total_output_tokens, turn_count, tool_call_count
     FROM conversations WHERE id = ?`,
    [id]
  );

  if (rows.length === 0) return null;

  const row = rows[0];
  return {
    totalInputTokens: row.total_input_tokens ?? 0,
    totalOutputTokens: row.total_output_tokens ?? 0,
    turnCount: row.turn_count ?? 0,
    toolCallCount: row.tool_call_count ?? 0,
  };
}

// ─────────────────────────────────────────────────────────────────
// Messages CRUD
// ─────────────────────────────────────────────────────────────────

interface DBMessage {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  timestamp: number;
  streaming: number;
  level: string | null;
  tool_id: string | null;
  tool_name: string | null;
  tool_input: string | null;
  tool_output: string | null;
  tool_status: string | null;
  // Phase 92 (v0.6.34) — JSON 직렬화된 risk 메타 ({level, categoryId, summary}). 없으면 null.
  tool_risk: string | null;
}

/**
 * 특정 대화의 모든 메시지 가져오기
 */
export async function getMessages(conversationId: string): Promise<ChatMessage[]> {
  const database = await initDB();

  const rows = await database.select<DBMessage[]>(
    `SELECT * FROM messages WHERE conversation_id = ? ORDER BY timestamp ASC`,
    [conversationId]
  );

  return rows.map(dbRowToMessage);
}

/**
 * v0.7.50 — 대화 화면용 메시지 페이지 (최근 VIEW_PAGE_ROWS 행, before 가 있으면 그 이전 페이지).
 * 도구 원문은 앞부분만 읽는다(messageView.mjs). 내보내기·백업·분기에는 쓰지 말 것 — getMessages 사용.
 */
export async function getMessagesForView(
  conversationId: string,
  before?: ViewCursor | null,
  limit: number = VIEW_PAGE_ROWS,
): Promise<{ messages: ChatMessage[]; hasOlder: boolean; before: ViewCursor | null }> {
  const database = await initDB();
  const { sql, cursorParams } = buildViewPageQuery(before ?? null);
  const rows = await database.select<DBMessage[]>(sql, [conversationId, ...cursorParams, limit]);
  const cursor = pageCursor(rows, limit);
  return { messages: rows.map(dbViewRowToMessage), ...cursor };
}

/**
 * v0.7.50 — 프롬프트 이력용 최근 메시지. 본문(user/assistant)이 minText 개 모일 때까지만 최근 페이지를 거슬러 읽는다.
 * 종전엔 텔레그램/예약/작업감시/대기열 전송마다 대화 전체(최대 410MB)를 읽었다. 도구 항목은 미리보기 —
 * sidecar summarizeToolItem 절단(입력 800·출력 1500자)보다 길게 읽으므로 이력 텍스트는 원문과 같다.
 */
export async function getRecentMessagesForHistory(
  conversationId: string,
  minText: number = HISTORY_MIN_TEXT_MESSAGES,
): Promise<ChatMessage[]> {
  let page = await getMessagesForView(conversationId);
  let collected = page.messages;
  while (page.hasOlder && page.before && countTextMessages(collected) < minText) {
    page = await getMessagesForView(conversationId, page.before);
    collected = prependOlder(collected, page.messages);
  }
  return collected;
}

/** v0.7.50 — 잘려서 표시된 도구 메시지의 원문 (도구 카드의 "전체 불러오기"). */
export async function getToolMessagePayload(
  id: string,
): Promise<{ toolInput: unknown; toolOutput: string | undefined } | null> {
  const database = await initDB();
  const rows = await database.select<{ tool_input: string | null; tool_output: string | null }[]>(
    `SELECT tool_input, tool_output FROM messages WHERE id = ?`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  let toolInput: unknown = undefined;
  if (row.tool_input) {
    try { toolInput = JSON.parse(row.tool_input); } catch { toolInput = row.tool_input; }
  }
  return { toolInput, toolOutput: row.tool_output ?? undefined };
}

/** v0.7.50 — 대화 복사용: 도구를 제외한 본문 전체 (페이지로 일부만 불러온 대화에서도 복사가 완전하도록). */
export async function getConversationTextMessages(conversationId: string): Promise<ChatMessage[]> {
  const database = await initDB();
  const rows = await database.select<DBMessage[]>(
    `SELECT id, conversation_id, role, content, timestamp, streaming, level,
       NULL AS tool_id, NULL AS tool_name, NULL AS tool_input, NULL AS tool_output, NULL AS tool_status, NULL AS tool_risk
     FROM messages WHERE conversation_id = ? AND role != 'tool' ORDER BY timestamp ASC, id ASC`,
    [conversationId],
  );
  return rows.map(dbRowToMessage);
}

/**
 * 메시지 저장 (upsert)
 */
export async function saveMessage(
  conversationId: string,
  message: ChatMessage
): Promise<void> {
  const database = await initDB();

  const params = messageToDbParams(conversationId, message);

  // v0.7.50 — 화면용으로 잘라 읽은 도구 원문이 그대로면 그 컬럼은 DB 값을 보존한다.
  // 잘린 값으로 INSERT 하지 않도록 UPDATE 만 쓴다 (행이 없으면 저장하지 않고 경고).
  const keep = toolPayloadPreservation(message);
  if (keep.keepInput || keep.keepOutput) {
    const updated = await database.execute(buildPreservingUpdateSql(keep), preservingUpdateParams(params, keep));
    if (updated.rowsAffected !== 1) {
      logger.warn(`[DB] 잘린 도구 원문을 가진 메시지 ${message.id} 저장 건너뜀 — 기존 행 없음 (잘린 값으로 새 행을 만들지 않음)`);
      return;
    }
    await touchConversation(conversationId);
    return;
  }

  const result = await database.execute(
    MESSAGE_UPSERT_SQL,
    params
  );
  if (result.rowsAffected !== 1) throw new Error("메시지의 원래 대화와 저장 대상이 달라 저장을 차단했습니다.");

  // 대화 updated_at 갱신
  await touchConversation(conversationId);
}

/**
 * 여러 메시지 한번에 저장 (배치)
 */
export async function saveMessages(
  conversationId: string,
  messages: ChatMessage[]
): Promise<void> {
  for (const message of messages) await saveMessage(conversationId, message);
}

/**
 * 메시지 업데이트 (스트리밍 완료 등)
 */
export async function updateMessage(
  conversationId: string,
  message: ChatMessage
): Promise<void> {
  await saveMessage(conversationId, message);
}

// ─────────────────────────────────────────────────────────────────
// Helper Functions
// ─────────────────────────────────────────────────────────────────

/** v0.7.50 — 화면용 행 변환: 도구 원문은 미리보기(잘림 표시 포함)로 해석. */
function dbViewRowToMessage(row: DBMessage): ChatMessage {
  if (row.role !== "tool") return dbRowToMessage(row);
  const full = dbRowToMessage({ ...row, tool_input: null, tool_output: null }) as ToolMessage;
  const input = decodeToolInputPreview(row.tool_input);
  const output = decodeToolOutputPreview(row.tool_output);
  return {
    ...full,
    toolInput: input.toolInput,
    toolOutput: output.toolOutput,
    ...(input.inputPreview !== undefined ? { inputPreview: input.inputPreview } : {}),
    ...(output.outputPreview !== undefined ? { outputPreview: output.outputPreview } : {}),
  };
}

function dbRowToMessage(row: DBMessage): ChatMessage {
  const base = {
    id: row.id,
    content: row.content,
    timestamp: row.timestamp,
  };

  switch (row.role) {
    case "user":
      return { ...base, role: "user" };

    case "assistant":
      return {
        ...base,
        role: "assistant",
        streaming: row.streaming === 1,
      };

    case "system":
      return {
        ...base,
        role: "system",
        level: (row.level as "info" | "warn" | "error") ?? "info",
      };

    case "tool": {
      // Phase 92 (v0.6.34) — risk 메타 역직렬화. 구버전 DB row 는 tool_risk 컬럼 자체가 없거나
      // null — 그 케이스는 risk undefined 로 graceful (UI 배지 안 뜸).
      let risk: ToolMessage["risk"] | undefined;
      try {
        if (row.tool_risk) {
          const parsed = JSON.parse(row.tool_risk);
          if (
            parsed &&
            typeof parsed === "object" &&
            (parsed.level === "low" ||
              parsed.level === "medium" ||
              parsed.level === "high" ||
              parsed.level === "critical")
          ) {
            risk = {
              level: parsed.level,
              categoryId: typeof parsed.categoryId === "string" ? parsed.categoryId : null,
              summary: typeof parsed.summary === "string" ? parsed.summary : "",
            };
          }
        }
      } catch {
        /* malformed JSON — 안전하게 무시 */
      }
      return {
        ...base,
        role: "tool",
        toolId: row.tool_id ?? "",
        toolName: row.tool_name ?? "",
        toolInput: row.tool_input ? JSON.parse(row.tool_input) : undefined,
        toolOutput: row.tool_output ?? undefined,
        status: (row.tool_status as "pending" | "success" | "error") ?? "pending",
        ...(risk ? { risk } : {}),
      };
    }

    default:
      return { ...base, role: "system" };
  }
}

function messageToDbParams(
  conversationId: string,
  message: ChatMessage
): (string | number | null)[] {
  const base = [
    message.id,
    conversationId,
    message.role,
    message.content,
    message.timestamp,
  ];

  if (message.role === "assistant") {
    return [
      ...base,
      message.streaming ? 1 : 0,
      null, // level
      null, // tool_id
      null, // tool_name
      null, // tool_input
      null, // tool_output
      null, // tool_status
      null, // tool_risk (Phase 92)
    ];
  }

  if (message.role === "system") {
    return [
      ...base,
      0, // streaming
      message.level ?? "info",
      null,
      null,
      null,
      null,
      null,
      null, // tool_risk (Phase 92)
    ];
  }

  if (message.role === "tool") {
    return [
      ...base,
      0,
      null,
      message.toolId,
      message.toolName,
      message.toolInput ? JSON.stringify(message.toolInput) : null,
      message.toolOutput ?? null,
      message.status,
      // Phase 92 (v0.6.34) — Phase 85 의 risk 메타를 영속화. 없으면 null.
      message.risk ? JSON.stringify(message.risk) : null,
    ];
  }

  // user
  return [...base, 0, null, null, null, null, null, null, null];
}

/**
 * 첫 번째 user 메시지에서 대화 제목 자동 생성
 */
export function generateTitleFromMessage(content: string): string {
  // 첫 50자 또는 첫 줄만 사용
  const firstLine = content.split("\n")[0].trim();
  const truncated = firstLine.length > 40
    ? firstLine.slice(0, 37) + "..."
    : firstLine;
  return truncated || "New Conversation";
}

// ─────────────────────────────────────────────────────────────────
// Export / Import (백업 & 복구)
// ─────────────────────────────────────────────────────────────────

export interface ExportedConversation {
  version: "1.0";
  exportedAt: string;
  conversation: {
    id: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    agentId: string | null;
  };
  messages: ChatMessage[];
}

export interface ExportedBackup {
  version: "1.0";
  exportedAt: string;
  conversations: ExportedConversation[];
}

/**
 * 단일 대화 내보내기용 데이터 생성
 */
export async function exportConversation(conversationId: string): Promise<ExportedConversation | null> {
  const database = await initDB();

  // 대화 정보 가져오기
  const convRows = await database.select<DBConversation[]>(
    `SELECT * FROM conversations WHERE id = ?`,
    [conversationId]
  );

  if (convRows.length === 0) {
    return null;
  }

  const conv = convRows[0];
  const messages = await getMessages(conversationId);

  return {
    version: "1.0",
    exportedAt: new Date().toISOString(),
    conversation: {
      id: conv.id,
      title: conv.title,
      createdAt: conv.created_at,
      updatedAt: conv.updated_at,
      agentId: conv.agent_id,
    },
    messages,
  };
}

/**
 * 모든 대화 내보내기용 데이터 생성
 */
export async function exportAllConversations(): Promise<ExportedBackup> {
  const database = await initDB();

  const convRows = await database.select<DBConversation[]>(
    `SELECT * FROM conversations ORDER BY updated_at DESC`
  );

  const conversations: ExportedConversation[] = [];

  for (const conv of convRows) {
    const messages = await getMessages(conv.id);
    conversations.push({
      version: "1.0",
      exportedAt: new Date().toISOString(),
      conversation: {
        id: conv.id,
        title: conv.title,
        createdAt: conv.created_at,
        updatedAt: conv.updated_at,
        agentId: conv.agent_id,
      },
      messages,
    });
  }

  return {
    version: "1.0",
    exportedAt: new Date().toISOString(),
    conversations,
  };
}

/**
 * 단일 대화 가져오기
 * @param data 내보낸 대화 데이터
 * @param newId 새 ID 사용 여부 (true면 새 ID 생성, false면 기존 ID 유지)
 */
export async function importConversation(
  data: ExportedConversation,
  newId: boolean = true
): Promise<string> {
  const database = await initDB();

  const convId = newId ? crypto.randomUUID() : data.conversation.id;
  const now = Date.now();

  // 기존 대화가 있으면 삭제 (newId가 false일 때만 해당)
  if (!newId) {
    await database.execute(`DELETE FROM messages WHERE conversation_id = ?`, [convId]);
    await database.execute(`DELETE FROM conversations WHERE id = ?`, [convId]);
  }

  // 대화 생성
  await database.execute(
    `INSERT INTO conversations (id, title, created_at, updated_at, agent_id) VALUES (?, ?, ?, ?, ?)`,
    [
      convId,
      data.conversation.title + (newId ? " (imported)" : ""),
      newId ? now : data.conversation.createdAt,
      now,
      null, // agentId는 복구 시 초기화 (세션 만료됨)
    ]
  );

  // 메시지 삽입 (ID도 새로 생성)
  for (const msg of data.messages) {
    const newMsg = { ...msg, id: newId ? crypto.randomUUID() : msg.id };
    const params = messageToDbParams(convId, newMsg);
    await database.execute(
      `INSERT INTO messages
       (id, conversation_id, role, content, timestamp, streaming, level,
        tool_id, tool_name, tool_input, tool_output, tool_status, tool_risk)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params
    );
  }

  logger.log(`[DB] 대화 가져오기 완료: ${convId} (${data.messages.length}개 메시지)`);
  return convId;
}

/**
 * 전체 백업 가져오기
 */
export async function importAllConversations(data: ExportedBackup): Promise<number> {
  let imported = 0;

  for (const conv of data.conversations) {
    try {
      await importConversation(conv, true);
      imported++;
    } catch (e) {
      logger.error(`[DB] 대화 가져오기 실패:`, e);
    }
  }

  logger.log(`[DB] 전체 백업 가져오기 완료: ${imported}/${data.conversations.length}개`);
  return imported;
}

// ─────────────────────────────────────────────────────────────────
// Context Compression (대화 압축)
// ─────────────────────────────────────────────────────────────────

/**
 * 대화를 요약 형식으로 압축
 * 실제 요약은 Claude에게 요청하므로, 여기서는 요약 요청용 프롬프트 생성
 */
export function generateSummaryPrompt(messages: ChatMessage[]): string {
  // user/assistant 메시지만 추출
  const relevantMessages = messages.filter(
    (m) => m.role === "user" || m.role === "assistant"
  );

  // 메시지를 텍스트로 변환
  const transcript = relevantMessages
    .map((m) => `[${m.role.toUpperCase()}]: ${m.content.slice(0, 500)}${m.content.length > 500 ? "..." : ""}`)
    .join("\n\n");

  return `다음은 이전 대화 내용입니다. 핵심 내용을 3-5문장으로 요약해주세요:

---
${transcript}
---

요약:`;
}

/**
 * 압축된 대화로 새 세션 시작을 위한 시스템 메시지 생성
 */
export function createCompressedSessionMessage(
  summary: string,
  originalMessageCount: number,
  originalTurnCount: number
): ChatMessage {
  return {
    id: crypto.randomUUID(),
    role: "system",
    content: `[이전 대화 요약 - ${originalMessageCount}개 메시지, ${originalTurnCount}턴]\n\n${summary}\n\n---\n위 내용은 이전 대화의 요약입니다. 이 맥락을 참고하여 대화를 이어가세요.`,
    timestamp: Date.now(),
    level: "info",
  };
}

/**
 * 대화 압축 후 새 대화 생성
 * @param originalConvId 원본 대화 ID
 * @param summary 요약 내용
 * @returns 새 대화 ID
 */
export async function createCompressedConversation(
  originalConvId: string,
  summary: string,
  originalTitle: string
): Promise<string> {
  const database = await initDB();
  const originalMessages = await getMessages(originalConvId);

  // 원본 대화 정보
  const userMessages = originalMessages.filter((m) => m.role === "user");
  const turnCount = userMessages.length;

  // 새 대화 생성
  const newConvId = crypto.randomUUID();
  const now = Date.now();

  await database.execute(
    `INSERT INTO conversations (id, title, created_at, updated_at, agent_id) VALUES (?, ?, ?, ?, ?)`,
    [
      newConvId,
      `${originalTitle} (continued)`,
      now,
      now,
      null, // 새 세션이므로 agentId 초기화
    ]
  );

  // 요약 시스템 메시지 저장
  const summaryMessage = createCompressedSessionMessage(
    summary,
    originalMessages.length,
    turnCount
  );

  await saveMessage(newConvId, summaryMessage);

  logger.log(`[DB] 압축 대화 생성: ${newConvId} (원본: ${originalConvId}, ${originalMessages.length}개 → 1개 요약)`);

  return newConvId;
}

/**
 * 대화 통계 계산 (압축 필요 여부 판단용)
 */
export async function getConversationStats(conversationId: string): Promise<{
  messageCount: number;
  turnCount: number;
  estimatedTokens: number;
  needsCompression: boolean;
}> {
  const messages = await getMessages(conversationId);

  const userMessages = messages.filter((m) => m.role === "user");
  const turnCount = userMessages.length;

  // 토큰 추정 (대략 4자 = 1토큰)
  const totalChars = messages.reduce((sum, m) => sum + m.content.length, 0);
  const estimatedTokens = Math.ceil(totalChars / 4);

  // 200k 컨텍스트 기준, 80% (160k) 넘으면 압축 권장
  const COMPRESSION_THRESHOLD = 160000;

  return {
    messageCount: messages.length,
    turnCount,
    estimatedTokens,
    needsCompression: estimatedTokens > COMPRESSION_THRESHOLD,
  };
}
