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
async function scheduleDb() {
  const db = await initDB();
  await db.execute(`CREATE TABLE IF NOT EXISTS dot_timed_jobs (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
    grant TEXT NOT NULL, due_at INTEGER NOT NULL, text TEXT NOT NULL,
    created_at INTEGER NOT NULL, state TEXT NOT NULL, turn_id TEXT, updated_at INTEGER NOT NULL
  )`);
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
export async function listDotTimedJobs(projectId: string, conversationId: string, page: number) {
  const db=await scheduleDb();
  const rows=await db.select(`SELECT id,due_at AS dueAt,state,turn_id AS turnId,updated_at AS updatedAt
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
