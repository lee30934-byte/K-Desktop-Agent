import { initDB } from "./db";
export const DOT_SCHEDULE_GRANT = "kda_dot_schedule_grant_v1";
export const DOT_SCHEDULE_GRACE_MS = 10 * 60_000;
export function dotScheduleGrant(): string | null {
  try { return localStorage.getItem(DOT_SCHEDULE_GRANT); } catch { return null; }
}
export type DotScheduleStatus = "pending" | "claimed" | "submitted" | "cancelled" | "missed" | "blocked" | "unknown";
export interface DotScheduleRow {
  id: string; projectId: string; conversationId: string;
  grant: string; dueAt: number; text: string; createdAt: number;
}
export function validDotDueTime(dueAt: number, now = Date.now()): boolean {
  return Number.isSafeInteger(dueAt) && dueAt >= now + 1000 && dueAt <= now + 366 * 86_400_000;
}
export type DotRepeat = "daily" | "weekly";
export function dotRepeatStep(cadence: unknown): number {
  return cadence === "daily" ? 86_400_000 : cadence === "weekly" ? 604_800_000 : 0;
}
export function validDotRepeat(dueAt: number,cadence: unknown,count: number,now=Date.now()): boolean {
  const step=dotRepeatStep(cadence);
  return step > 0 && Number.isSafeInteger(count) && count >= 2 && count <= 366 &&
    validDotDueTime(dueAt,now) && validDotDueTime(dueAt+(count-1)*step,now);
}
let scheduleSchema: Promise<void> | undefined;
async function scheduleDb() {
  const db = await initDB();
  scheduleSchema ??= (async () => {
  await db.execute(`CREATE TABLE IF NOT EXISTS dot_timed_jobs (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
    grant TEXT NOT NULL, due_at INTEGER NOT NULL, text TEXT NOT NULL,
    created_at INTEGER NOT NULL, state TEXT NOT NULL, turn_id TEXT, updated_at INTEGER NOT NULL, series_id TEXT
  )`);
    const cols = await db.select<Array<{name:string}>>("PRAGMA table_info(dot_timed_jobs)");
    if (!cols.some(c => c.name === "series_id")) await db.execute("ALTER TABLE dot_timed_jobs ADD COLUMN series_id TEXT");
    await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS dot_jobs_series_due ON dot_timed_jobs(series_id,due_at)");
  })().catch(error => { scheduleSchema=undefined; throw error; });
  await scheduleSchema;
  return db;
}
export async function createDotTimedJob(row: DotScheduleRow) {
  const db = await scheduleDb();
  const result = await db.execute(
    `INSERT INTO dot_timed_jobs(id,project_id,conversation_id,grant,due_at,text,created_at,state,updated_at)
     SELECT ?,?,?,?,?,?,?,'pending',?
     WHERE EXISTS (SELECT 1 FROM conversations c JOIN folders f ON c.folder_id=f.id WHERE c.id=? AND f.id=?)`,
    [row.id,row.projectId,row.conversationId,row.grant,row.dueAt,row.text,row.createdAt,row.createdAt,row.conversationId,row.projectId],
  );
  if (result.rowsAffected !== 1) throw Error("The conversation no longer belongs to the requested project");
}
export async function createDotRepeatingJobs(row: DotScheduleRow,cadence:DotRepeat,count:number) {
  const now=Date.now();
  if (!validDotRepeat(row.dueAt,cadence,count,now)) throw Error("Invalid recurrence window");
  const db=await scheduleDb();
  const ids=JSON.stringify(Array.from({length:count},()=>crypto.randomUUID()));
  const r=await db.execute(`INSERT INTO dot_timed_jobs
    (id,project_id,conversation_id,grant,due_at,text,created_at,state,updated_at,series_id)
    SELECT slots.value,?,?,?,?+CAST(slots.key AS INTEGER)*?,?,?,'pending',?,?
    FROM json_each(?) AS slots WHERE EXISTS (
      SELECT 1 FROM conversations c JOIN folders f ON c.folder_id=f.id WHERE c.id=? AND f.id=?
    )`, [row.projectId,row.conversationId,row.grant,row.dueAt,dotRepeatStep(cadence),row.text,row.createdAt,now,
      row.id,ids,row.conversationId,row.projectId]);
  if (r.rowsAffected !== count) throw Error("Series target changed; no schedule in that scope");
}
export async function cancelDotRepeatingJobs(seriesId:string,projectId:string,conversationId:string) {
  const db=await scheduleDb();
  const r=await db.execute(`UPDATE dot_timed_jobs SET state='cancelled',updated_at=?,text=''
    WHERE series_id=? AND project_id=? AND conversation_id=? AND state='pending'`,
    [Date.now(),seriesId,projectId,conversationId]);
  return r.rowsAffected;
}
export async function listDotTimedJobs(projectId: string, conversationId: string, page: number) {
  const db=await scheduleDb();
  const rows=await db.select(`SELECT id,series_id AS seriesId,due_at AS dueAt,state,turn_id AS turnId,updated_at AS updatedAt
     FROM dot_timed_jobs WHERE project_id=? AND conversation_id=? ORDER BY due_at DESC,id LIMIT 51 OFFSET ?`,
    [projectId,conversationId,page*50]) as Array<Record<string,unknown>>;
  return { jobs: rows.slice(0,50), nextPage: rows.length > 50 ? page+1 : null };
}
export async function cancelDotTimedJob(id: string, projectId: string, conversationId: string) {
  const db=await scheduleDb();
  const r=await db.execute(`UPDATE dot_timed_jobs SET state='cancelled',updated_at=?,text='' WHERE id=? AND project_id=? AND conversation_id=? AND state='pending'`,
    [Date.now(),id,projectId,conversationId]);
  if (r.rowsAffected !== 1) throw Error("Job does not exist in this scope or was already claimed");
}
export async function dotTimedJobsDue(grant: string, now: number) {
  const db=await scheduleDb();
  // Old permissions cannot be revived after opt-out/re-enable. Unacknowledged
  // claims are never put back into pending after an interrupted submission.
  await db.execute(`UPDATE dot_timed_jobs SET state='unknown',updated_at=? WHERE state='claimed' AND updated_at<?`, [now,now-120000]);
  await db.execute(`UPDATE dot_timed_jobs SET state='blocked',updated_at=?,text='' WHERE state='pending' AND grant<>?`, [now,grant]);
  await db.execute(`UPDATE dot_timed_jobs SET state='missed',updated_at=?,text='' WHERE state='pending' AND due_at<?`, [now,now-DOT_SCHEDULE_GRACE_MS]);
  return db.select<DotScheduleRow[]>(`SELECT id,project_id AS projectId,conversation_id AS conversationId,grant,due_at AS dueAt,text,created_at AS createdAt
    FROM dot_timed_jobs WHERE state='pending' AND grant=? AND due_at<=? ORDER BY due_at,id LIMIT 50`, [grant,now]);
}
export async function claimDotTimedJob(row: DotScheduleRow, now: number) {
  const db=await scheduleDb();
  const r=await db.execute(`UPDATE dot_timed_jobs SET state='claimed',updated_at=?,text=''
    WHERE id=? AND project_id=? AND conversation_id=? AND grant=? AND state='pending' AND due_at<=? AND due_at>=?
    AND EXISTS (SELECT 1 FROM conversations c JOIN folders f ON c.folder_id=f.id WHERE c.id=? AND f.id=?)`,
    [now,row.id,row.projectId,row.conversationId,row.grant,now,now-DOT_SCHEDULE_GRACE_MS,row.conversationId,row.projectId]);
  return r.rowsAffected === 1;
}
export async function finishDotTimedJob(id: string,state: "submitted" | "unknown" | "blocked",turnId?:string) {
  const db=await scheduleDb();
  await db.execute(`UPDATE dot_timed_jobs SET state=?,turn_id=?,updated_at=? WHERE id=? AND state='claimed'`,
    [state,turnId ?? null,Date.now(),id]);
}
