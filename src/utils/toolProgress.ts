/**
 * 진행 표시 문구. "도구 이름 + 실행 중"으로 이어 붙이지 않는다
 * (예전에는 "명령어 실행 실행 중"이 됐다). 도구마다 완성된 문구를 두고,
 * 모르는 도구는 영어 이름을 보여 주는 대신 "작업 중"으로 표시한다.
 */
const DEFAULT_LABEL = "작업 중";

const LABELS: Record<string, string> = {
  Bash: "명령 실행 중",
  PowerShell: "명령 실행 중",
  Monitor: "작업 상태 지켜보는 중",
  Read: "파일 읽는 중",
  Write: "파일 작성 중",
  Edit: "파일 수정 중",
  MultiEdit: "파일 수정 중",
  FileEdit: "파일 수정 중",
  NotebookEdit: "노트북 수정 중",
  Glob: "파일 찾는 중",
  Grep: "파일 내용 찾는 중",
  WebFetch: "웹 페이지 읽는 중",
  WebSearch: "웹 검색 중",
  Task: "보조 작업 진행 중",
  Agent: "보조 작업 진행 중",
  Workflow: "여러 작업 함께 진행 중",
  TaskOutput: "작업 결과 확인하는 중",
  TaskStop: "작업 중단하는 중",
  TaskCreate: "할 일 정리하는 중",
  TaskUpdate: "할 일 정리하는 중",
  TaskList: "할 일 확인하는 중",
  TaskGet: "할 일 확인하는 중",
  TodoWrite: "할 일 정리하는 중",
  ToolSearch: "필요한 도구 찾는 중",
  Skill: "작업 지침 불러오는 중",
  EnterPlanMode: "계획 세우는 중",
  ExitPlanMode: "계획 정리하는 중",
  ScheduleWakeup: "다음 확인 예약하는 중",
  CronCreate: "예약 작업 등록하는 중",
  CronDelete: "예약 작업 삭제하는 중",
  CronList: "예약 작업 확인하는 중",
  AskUserQuestion: "질문 준비하는 중",
  PushNotification: "알림 보내는 중",
  // K-Personal
  web_open: "웹 페이지 여는 중",
  web_snapshot: "웹 페이지 읽는 중",
  web_get_text: "웹 페이지 읽는 중",
  web_screenshot: "웹 화면 확인하는 중",
  web_fill: "웹 페이지에 입력하는 중",
  ui_list_windows: "열린 창 확인하는 중",
  cc_list_windows: "열린 창 확인하는 중",
  ui_dump_tree: "앱 화면 읽는 중",
  ui_find: "앱 화면에서 찾는 중",
  ui_get_text: "앱 화면 읽는 중",
  ui_set_text: "앱에 입력하는 중",
  cc_screenshot: "화면 확인하는 중",
  cc_screenshot_region: "화면 확인하는 중",
  cc_screen_size: "화면 확인하는 중",
  cc_keyboard_type: "글자 입력하는 중",
  cc_keyboard_hotkey: "단축키 누르는 중",
  cc_focus_window: "창 전환하는 중",
  app_launch: "앱 여는 중",
  app_launch_preset: "앱 여는 중",
  app_open_url: "웹 주소 여는 중",
  app_kill: "앱 종료하는 중",
  app_list_running: "열린 앱 확인하는 중",
  fm_list_directory: "폴더 확인하는 중",
  fm_search_files: "파일 찾는 중",
  fm_recent_files: "최근 파일 찾는 중",
  fm_move_file: "파일 옮기는 중",
  fm_copy_file: "파일 복사하는 중",
  db_convo_search: "지난 대화 찾는 중",
  db_memory_write: "기억할 내용 저장하는 중",
};

// 하나하나 적지 않은 K-Personal 도구는 종류별 문구를 쓴다.
const GROUPS: Array<[prefix: string, label: string]> = [
  ["web_", "웹 페이지 다루는 중"],
  ["ui_", "앱 화면 다루는 중"],
  ["cc_", "화면 조작하는 중"],
  ["fm_", "파일 정리하는 중"],
  ["app_", "앱 다루는 중"],
  ["clip_", "클립보드 다루는 중"],
  ["db_todo_", "할 일 정리하는 중"],
  ["db_schedule_", "일정 정리하는 중"],
  ["db_", "저장된 기록 다루는 중"],
];

const lookup = (name: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(LABELS, name) ? LABELS[name] : undefined;

export function toolProgressLabel(name: string | null | undefined): string {
  if (!name) return DEFAULT_LABEL;
  const mcp = name.startsWith("mcp__");
  const parts = name.split("__");
  const tool = mcp ? parts[parts.length - 1] : name;
  // 다른 MCP 서버의 도구가 우연히 같은 접두사를 써도 K-Personal 문구를 붙이지 않는다.
  if (mcp && !parts.slice(1, -1).some((server) => server.includes("k-personal"))) return DEFAULT_LABEL;
  return lookup(tool) ?? GROUPS.find(([prefix]) => tool.startsWith(prefix))?.[1] ?? DEFAULT_LABEL;
}

export const TOOL_PROGRESS_LABELS: readonly string[] =
  [DEFAULT_LABEL, ...Object.values(LABELS), ...GROUPS.map(([, label]) => label)];
