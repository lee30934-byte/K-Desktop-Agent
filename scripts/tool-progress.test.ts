import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toolProgressLabel, TOOL_PROGRESS_LABELS } from "../src/utils/toolProgress.ts";

test("모든 진행 문구가 자연스러운 한국어: '실행' 중복·영어 이름 없음, '중'으로 끝남", () => {
  for (const label of TOOL_PROGRESS_LABELS) {
    assert.doesNotMatch(label, /실행\s*실행/, label);
    assert.doesNotMatch(label, /[A-Za-z_]/, label);
    assert.match(label, / 중$/, label);
  }
});
test("K 가 지적한 문구와 자주 쓰는 도구", () => {
  assert.equal(toolProgressLabel("Bash"), "명령 실행 중");
  assert.equal(toolProgressLabel("PowerShell"), "명령 실행 중");
  assert.equal(toolProgressLabel("Read"), "파일 읽는 중");
  assert.equal(toolProgressLabel("FileEdit"), "파일 수정 중"); // Codex
  assert.equal(toolProgressLabel("TaskStop"), "작업 중단하는 중");
  assert.equal(toolProgressLabel("mcp__k-personal__ui_dump_tree"), "앱 화면 읽는 중");
  assert.equal(toolProgressLabel("ui_dump_tree"), "앱 화면 읽는 중"); // Codex 는 접두사 없이 보낸다
  assert.equal(toolProgressLabel("mcp__plugin_k-personal-automation_k-personal__web_close"), "웹 페이지 다루는 중");
});
test("모르는 도구는 영어 이름 대신 '작업 중'", () => {
  for (const name of ["", null, undefined, "SomethingNew", "google_drive.list_folder", "mcp__other__web_open", "constructor", "__proto__"]) {
    assert.equal(toolProgressLabel(name), "작업 중", String(name));
  }
});
test("화면 두 곳이 같은 함수를 쓰고 '이름 + 실행 중' 조합이 남아 있지 않음", () => {
  for (const file of ["../src/App.tsx", "../src/components/MainChat.tsx"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(source, /toolProgressLabel\(/);
    assert.doesNotMatch(source, /formatToolName|\.name \+ " 실행 중"|toolName\)\} 실행 중/);
  }
});
