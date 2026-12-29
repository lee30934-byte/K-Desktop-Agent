// App.tsx 의 실제 정지·추가 지시 코드를 AST 로 꺼내 실행한다 (IPC·DB 만 대체).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { ConversationControl, type PendingSend } from "../src/conversationControl.ts";

const file = process.env.KDA_TEST_APP_SOURCE ?? new URL("../src/App.tsx", import.meta.url);
const source = ts.createSourceFile("App.tsx", readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const NAMES = ["rejectStopWaiters", "holdStoppedTurn", "finishStoppedTurn", "requestConversationStop", "applySteering", "recoverExecution", "handleSidecarEvent"];
const found = new Map<string, string>();
(function find(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && node.initializer && NAMES.includes(node.name.getText(source))) found.set(node.name.getText(source), node.initializer.getText(source));
  ts.forEachChild(node, find);
})(source);
const body = [...found].map(([name, code]) => `const ${name} = ${code};`).join("\n") + `\nreturn { ${[...found.keys()].join(", ")} };`;
const compiled = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
const CONV = "chat", TURN = "watch-turn";

function fixture(options: { release?: () => Promise<unknown>; finalize?: () => Promise<void>; flush?: () => Promise<void> } = {}) {
  const control = new ConversationControl();
  control.claim(CONV, TURN);
  const notices: string[] = [], sent: string[] = [], interrupts: string[] = [];
  const ref = <T,>(current: T) => ({ current });
  const io = { release: options.release ?? (async () => ({ state: "gone" })), finalize: options.finalize ?? (async () => {}), flush: options.flush ?? (async () => {}) };
  const deps: Record<string, any> = {
    useStableCallback: (f: unknown) => f,
    conversationTurnGateRef: ref(control), stopWaitersRef: ref(new Map()), endedTurnsRef: ref(new Map()), steeringBusyRef: ref(new Set()),
    stopGenerationRef: ref(new Map()), allStopGenerationRef: ref(0), dispatchedTurnIdsRef: ref(new Set([TURN])), dotStoppedAtRef: ref(new Map()),
    autoResumeTaskQueueRef: ref([]), autoResumeManualStoppedRef: ref(false), recoveringExecutionRef: ref(false), workspaceWritesRef: ref(Promise.resolve()),
    messageCacheRef: ref(new Map()), sessionIdsRef: ref(new Map()), turnProviderMap: ref(new Map()), turnToConvMap: ref(new Map([[TURN, CONV]])),
    taskWatchTurnsRef: ref(new Map([[TURN, { watchFile: "game" }]])), telegramTurnsRef: ref({ touch() {}, delete: () => false }), telegramLogRef: ref(() => {}),
    drainTelegramQueueRef: ref(() => {}), scheduleTurnsRef: ref(new Map()), activeConversationIdRef: ref(CONV), autoContinueTextRef: ref(new Map()),
    remoteApprovalRef: ref({ resolvedTurn() {} }), lastControlPaintRef: ref(0),
    setCodexElicitations() {}, setMessages() {}, setPendingResume() {}, setPendingLongTaskAutoResume() {}, setRecoveringExecution() {}, setControlVersion() {}, syncControl() {}, queueMessageSave() {},
    pushSystem: (text: string) => notices.push(text), saveControlNotice: (_: string, text: string) => notices.push(text),
    logger: { log() {}, warn() {}, error() {} }, LS_AUTO_RESUME_MANUAL_STOPPED: "x", localStorage: { setItem() {} },
    window: { setTimeout: () => 1, clearTimeout() {} }, toolProgressLabel: () => "",
    flushMessageSaves: () => io.flush(), updateConversationAgentIdFor: async () => {}, finalizeLongTask: () => io.finalize(),
    invoke: async (command: string, args: any) => {
      if (command === "task_watch_release") return io.release();
      if (command === "interrupt") { interrupts.push(args.id); return; }
      if (command === "recover_execution") return;
      assert.fail("unexpected " + command);
    },
    handleSendMessage: async (text: string, _files: unknown, o: { fromQueue: string }) => { assert.ok(!control.isActive(CONV)); control.remove(CONV, o.fromQueue); sent.push(text); },
  };
  const app = new Function(...Object.keys(deps), compiled)(...Object.values(deps));
  const steer = (id = "s1"): PendingSend => { const item: PendingSend = { id, conversationId: CONV, text: "추가 지시", queuedAt: 1, mode: "steer" }; control.enqueue(item); void app.applySteering(item); return item; };
  const stopped = () => app.handleSidecarEvent({ type: "turn_stopped", id: TURN, conversation_id: CONV, agentId: "session" });
  return { app, control, io, notices, sent, interrupts, steer, stopped };
}

test("정상: 감시로 시작된 작업에 추가 지시 → 정지 확인 → 지시 전달", async () => {
  const t = fixture(); t.steer(); await settle(); assert.deepEqual(t.interrupts, [TURN]); assert.equal(t.sent.length, 0);
  t.stopped(); await settle();
  assert.deepEqual(t.sent, ["추가 지시"]); assert.equal(t.control.isActive(CONV), false);
});
test("재현 12/29: 감시 파일이 사라져 해제가 실패해도 잠금이 풀리고 지시가 전달됨", async () => {
  const t = fixture({ release: async () => { throw "The system cannot find the file specified. (os error 2)"; } });
  t.steer(); await settle(); t.stopped(); await settle();
  assert.equal(t.control.isActive(CONV), false, "대화 잠금 해제"); assert.deepEqual(t.sent, ["추가 지시"]);
  assert.ok(!t.notices.some((n) => n.includes("실패")), t.notices.join("\n"));
});
test("작업 기록 마감 실패도 대화를 잠그지 않음", async () => {
  const t = fixture({ finalize: async () => { throw new Error("database is locked"); } });
  t.steer(); await settle(); t.stopped(); await settle(); assert.deepEqual(t.sent, ["추가 지시"]);
});
test("대화 저장 실패는 지시를 보관하고 실제 이유를 알리며, '지금 반영'으로 다시 됨", async () => {
  const t = fixture({ flush: async () => { throw new Error("disk full"); } });
  const item = t.steer(); await settle(); t.stopped(); await settle();
  assert.equal(t.sent.length, 0); assert.equal(t.control.peek(CONV)?.id, item.id, "지시 보관");
  assert.ok(t.control.runs.get(CONV)?.stopError, "재시도 버튼 활성 조건");
  assert.ok(t.notices.some((n) => n.includes("disk full") && n.includes("지금 반영")), t.notices.join("\n"));
  t.io.flush = async () => {};
  void t.app.applySteering(item); await settle();
  assert.deepEqual(t.sent, ["추가 지시"]); assert.deepEqual(t.interrupts, [TURN], "끝난 엔진에 정지를 다시 보내지 않음");
});
test("실행 엔진 복구가 보관된 추가 지시를 지우지 않고, 저절로 보내지도 않음", async () => {
  const t = fixture(); t.control.enqueue({ id: "keep", conversationId: CONV, text: "보관", queuedAt: 1, mode: "steer" });
  await t.app.recoverExecution(); await settle();
  assert.equal(t.control.isActive(CONV), false); assert.equal(t.control.peek(CONV)?.text, "보관");
  assert.equal(t.control.canAutoRun(CONV), false); assert.equal(t.sent.length, 0);
});
test("이미 끝난 턴의 늦은 정지 신호는 새 작업을 건드리지 않음", async () => {
  const t = fixture(); t.stopped(); await settle(); t.control.resume(CONV); assert.ok(t.control.claim(CONV, "next"));
  await t.app.finishStoppedTurn(CONV, TURN); assert.equal(t.control.owner(CONV), "next");
});
