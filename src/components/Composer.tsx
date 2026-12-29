import { useState, useRef, useEffect, memo, type ReactNode, FormEvent, KeyboardEvent, DragEvent, ChangeEvent, ClipboardEvent } from "react";
import type { FileAttachment, PromptTemplate } from "../types";
import PromptPicker from "./PromptPicker";
import type { SendMode } from "../conversationControl";
import { useUiLayout } from "../utils/useUiLayout";
import { Icon } from "../ui/icons";
const attachmentDrafts = new Map<string, FileAttachment[]>();

interface ComposerProps {
  conversationId: string;
  isStopping?: boolean;
  /** 정지 마무리가 실패·지연된 상태: 보관된 지시를 다시 반영할 수 있다. */
  canRetryStop?: boolean;
  queuedCount?: number;
  queuePaused?: boolean;
  onResumeQueue?: () => void;
  disabled?: boolean;
  isStreaming: boolean;
  onSubmit: (text: string, files?: FileAttachment[], mode?: SendMode) => Promise<void>;
  onInterrupt: () => void;
  // Phase 46 (v0.5.34) — "모두 중단" 강한 stop (현재 turn + 큐 + 자동 갱신 abort)
  onHardStop?: () => void;
  placeholder?: string;
  // Phase 34 (v0.5.22) — 큐 미리보기 + 취소
  queuedSend?: { text: string; fileCount: number; queuedAt: number } | null;
  onCancelQueuedSend?: () => void;
  // Phase 49 (v0.5.37) — 큐 즉시 전송 (작업 중단 + 새 turn)
  onFlushQueueNow?: () => void;
  // v0.7.86 UI 5단계 (o2 전용) — 카드 안 컨텍스트 링 / 카드 위 70% 넛지. classic 은 넘기지 않는다.
  contextSlot?: ReactNode;
  contextNudge?: ReactNode;
  /** dzA (o2) — 첨부 옆 실행 확인 방식 칩 (헤더 칩과 중복 정리) */
  modeSlot?: ReactNode;
}

// v0.7.86 UI 7단계 (o2) — 기본 안내 문구 (스펙 4.4 C2). classic 은 예전 문구 그대로.
// dzA — 단축키 안내는 입력창 아래 한 줄(.composer-hint)로 옮겨 자리표시는 짧게
const O2_PLACEHOLDER = "무엇이든 요청하세요";

// 파일 타입별 아이콘
function getFileIcon(type: string): string {
  if (type.startsWith("image/")) return "🖼️";
  if (type.startsWith("video/")) return "🎬";
  if (type.startsWith("audio/")) return "🎵";
  if (type.includes("pdf")) return "📕";
  if (type.includes("zip") || type.includes("rar") || type.includes("7z") || type.includes("tar")) return "📦";
  if (type.includes("word") || type.includes("document")) return "📄";
  if (type.includes("sheet") || type.includes("excel") || type.includes("csv")) return "📊";
  if (type.includes("json") || type.includes("xml") || type.includes("yaml")) return "📋";
  if (type.includes("text") || type.includes("javascript") || type.includes("typescript")) return "📝";
  return "📎";
}

// 파일 크기 포맷
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// 고유 ID 생성
function generateId(): string {
  return `file-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

function Composer({
  conversationId,
  isStopping = false,
  canRetryStop = false,
  queuedCount = 0,
  queuePaused = false,
  onResumeQueue,
  disabled = false,
  isStreaming,
  onSubmit,
  onInterrupt,
  onHardStop,
  placeholder,
  queuedSend,
  onCancelQueuedSend,
  onFlushQueueNow,
  contextSlot,
  contextNudge,
  modeSlot,
}: ComposerProps) {
  // v0.7.86 UI 7단계 — o2: 카드형 입력창, '>' 없음, ↑ 보내기, [■ 정지 ▾] + [↑ 지금 반영/예약]. classic 은 예전 그대로.
  const { isO2 } = useUiLayout();
  const basePlaceholder = placeholder ?? (isO2 ? O2_PLACEHOLDER : "메시지를 입력하세요. Enter로 전송, Shift+Enter로 줄바꿈.");
  const [stopMenuOpen, setStopMenuOpen] = useState(false);
  const stopMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!isStreaming) setStopMenuOpen(false); }, [isStreaming]);
  useEffect(() => {
    if (!stopMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (stopMenuRef.current && !stopMenuRef.current.contains(e.target as Node)) setStopMenuOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setStopMenuOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [stopMenuOpen]);
  const [input, setInput] = useState(() => { try { return sessionStorage.getItem("kda_draft_" + conversationId) ?? ""; } catch { return ""; } });
  const [sendMode, setSendMode] = useState<SendMode>("steer");
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => { try { sessionStorage.setItem("kda_draft_" + conversationId, input); } catch {} }, [input, conversationId]);
  const [files, setFiles] = useState<FileAttachment[]>(() => attachmentDrafts.get(conversationId) ?? []);
  useEffect(() => { attachmentDrafts.set(conversationId, files); }, [files, conversationId]);
  const [isDragging, setIsDragging] = useState(false);
  const [showPromptPicker, setShowPromptPicker] = useState(false);
  const [promptQuery, setPromptQuery] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Phase 40 (v0.5.28): Composer 높이 조절 — 상단 grip bar drag.
  // localStorage 에 저장 (기본 4 lines = 약 100px).
  const [composerHeight, setComposerHeight] = useState<number>(() => {
    try {
      const saved = parseInt(localStorage.getItem("kda_composer_height") || "", 10);
      if (!Number.isNaN(saved) && saved >= 60 && saved <= 600) return saved;
    } catch {}
    // fidA — o2 는 목업처럼 낮은 카드(약 2줄)로 시작. 손잡이로 늘린 값은 위에서 그대로 쓴다. classic 은 예전 100px.
    return isO2 ? 60 : 100;
  });
  const heightDragRef = useRef<{ startY: number; startH: number } | null>(null);
  const [resizingHeight, setResizingHeight] = useState(false);

  useEffect(() => {
    if (!resizingHeight) return;
    const onMove = (e: MouseEvent) => {
      if (!heightDragRef.current) return;
      const dy = heightDragRef.current.startY - e.clientY; // 위로 끌수록 +
      const next = Math.max(60, Math.min(600, heightDragRef.current.startH + dy));
      setComposerHeight(next);
    };
    const onUp = () => {
      setResizingHeight(false);
      heightDragRef.current = null;
      try {
        localStorage.setItem("kda_composer_height", String(composerHeight));
      } catch {}
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.body.style.cursor = "ns-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [resizingHeight, composerHeight]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Phase 67c (v0.6.2) — Settings 의 "메인 채팅에 prompt 보내기" 가 발행하는 이벤트 수신.
  // detail.prompt 가 input 에 박힘 + textarea focus. 자동 전송은 안 함 (K 가 검토 후 직접 Enter).
  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ prompt: string }>).detail;
      if (!detail?.prompt) return;
      setInput(detail.prompt);
      setTimeout(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.selectionStart = textareaRef.current.selectionEnd = detail.prompt.length;
        }
      }, 50);
    };
    window.addEventListener("kda-builder-prompt", handler);
    return () => window.removeEventListener("kda-builder-prompt", handler);
  }, []);

  // 파일을 FileAttachment로 변환
  async function processFile(file: File): Promise<FileAttachment> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => {
        const base64 = reader.result as string;
        const attachment: FileAttachment = {
          id: generateId(),
          name: file.name,
          type: file.type || "application/octet-stream",
          size: file.size,
          base64: base64.split(",")[1], // data:...;base64, 제거
        };

        // 이미지/비디오/오디오 모두 미리보기 URL 생성
        // — 비디오는 첫 프레임, 오디오는 미니 플레이어로 렌더링됨
        // Phase 61 (v0.5.49): blob URL 이 Tauri webview CSP 에 막혀 "이미지 깨진 아이콘"
        // 표시되는 회귀 (K 다른 PC 보고). 이미 base64 가 있으므로 data URL 로 통일 — 메시지
        // 본문 path (Message.tsx) 와 같은 렌더링 방식이라 일관성 + CSP 안전.
        if (
          file.type.startsWith("image/") ||
          file.type.startsWith("video/") ||
          file.type.startsWith("audio/")
        ) {
          attachment.preview = `data:${attachment.type};base64,${attachment.base64}`;
        }

        resolve(attachment);
      };

      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  // 파일 추가
  async function addFiles(fileList: FileList | File[]) {
    const newFiles: FileAttachment[] = [];

    for (const file of Array.from(fileList)) {
      // 50MB 제한
      if (file.size > 50 * 1024 * 1024) {
        alert(`${file.name}은(는) 50MB를 초과합니다.`);
        continue;
      }

      try {
        const attachment = await processFile(file);
        newFiles.push(attachment);
      } catch (err) {
        console.error("파일 처리 실패:", file.name, err);
      }
    }

    setFiles((prev) => [...prev, ...newFiles]);
  }

  // 파일 제거
  function removeFile(id: string) {
    setFiles((prev) => {
      const file = prev.find((f) => f.id === id);
      // Phase 61: preview 가 data URL 이면 revokeObjectURL 무관 (no-op + warning 가능)
      // 안전하게 blob: 접두사만 시도
      if (file?.preview && file.preview.startsWith("blob:")) {
        URL.revokeObjectURL(file.preview);
      }
      return prev.filter((f) => f.id !== id);
    });
  }

  // 드래그 앤 드롭 핸들러
  // ─── 파일 드래그 오버레이 (2026-09-16 깜빡임 수정) ────────────────────────
  //
  // 증상: 컴포저에 파일을 끌어오면 "파일을 여기에 놓으세요" 표시가 빠르게 점멸했다.
  // 원인 두 가지가 겹쳐 있었다 (둘 다 고쳐야 멈춘다).
  //  ① 오버레이가 drag 대상을 가로챘다. `.drag-overlay` 에 pointer-events 가 없어서
  //     isDragging=true 로 오버레이가 뜨는 순간 그게 새 drag 타깃이 된다 → wrapper 에
  //     dragleave 발생 → false → 오버레이 제거 → 다시 dragover → true … 무한 진동.
  //     (CSS 에서 pointer-events:none 으로 차단)
  //  ② dragleave 가 자식으로 이동할 때도 발생한다. textarea·버튼 위를 지날 때마다
  //     wrapper 의 dragleave 가 떠서 표시가 꺼졌다. → enter/leave 깊이를 세서
  //     실제로 wrapper 밖으로 나갔을 때(0)만 끈다.
  //
  // 부수 효과 방지: 파일이 아닌 드래그(예: 입력창 안의 텍스트 선택 끌기)에는 반응하지 않는다.
  const dragDepth = useRef(0);

  /** 이 드래그가 "파일" 드래그인가. 텍스트 드래그에 오버레이를 띄우지 않는다. */
  function isFileDrag(e: DragEvent): boolean {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes("Files");
  }

  function endDrag() {
    dragDepth.current = 0;
    setIsDragging(false);
  }

  function handleDragEnter(e: DragEvent) {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current += 1;
    setIsDragging(true);
  }

  function handleDragOver(e: DragEvent) {
    if (!isFileDrag(e)) return;
    // preventDefault 를 해야 브라우저가 이 영역을 드롭 대상으로 인정한다(안 하면 드롭 자체가 안 됨).
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    // dragenter 를 놓친 경우(창 밖에서 바로 진입 등)에도 표시는 유지한다.
    if (dragDepth.current === 0) dragDepth.current = 1;
    setIsDragging(true);
  }

  function handleDragLeave(e: DragEvent) {
    // 이미 표시 중이면 types 를 못 읽는 경우에도 leave 를 반드시 처리한다.
    // (여기서 빠져나가면 depth 가 안 줄어 오버레이가 영영 남는다.)
    if (!isDragging && !isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current -= 1;
    // 자식으로 들어가며 난 leave 면 depth 가 아직 남아 있다 — 그때는 끄지 않는다.
    if (dragDepth.current <= 0) endDrag();
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    endDrag();

    if (e.dataTransfer.files.length > 0) {
      addFiles(e.dataTransfer.files);
    }
  }

  // 드래그가 컴포저 밖(창 밖, ESC 취소, 다른 영역 드롭)에서 끝나면 wrapper 는
  // dragleave 를 못 받아 오버레이가 남는다. 문서 레벨에서 확실히 끈다.
  useEffect(() => {
    if (!isDragging) return;
    const reset = () => endDrag();
    window.addEventListener("dragend", reset);
    window.addEventListener("drop", reset);
    return () => {
      window.removeEventListener("dragend", reset);
      window.removeEventListener("drop", reset);
    };
  }, [isDragging]);

  // 파일 선택 핸들러
  function handleFileSelect(e: ChangeEvent<HTMLInputElement>) {
    if (e.target.files && e.target.files.length > 0) {
      addFiles(e.target.files);
      e.target.value = ""; // 같은 파일 다시 선택 가능하도록
    }
  }

  // 제출 핸들러
  // Phase 30 (v0.5.18): isStreaming 중에도 onSubmit 호출 — App 이 큐로 처리.
  // K 가 답변 받는 동안 Enter 치면 streaming 끝난 직후 자동 전송.
  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if ((!input.trim() && files.length === 0) || disabled) return;

    if (submitting || isStopping) return;
    const submittedText = input;
    const submittedIds = new Set(files.map((file) => file.id));
    setSubmitting(true);
    try {
      await onSubmit(input.trim(), files.length > 0 ? files : undefined, isStreaming ? sendMode : "queue");
    } catch { setSubmitting(false); return; }
    setSubmitting(false);
    setInput((current) => current === submittedText ? "" : current);

    // 미리보기 URL 해제 — Phase 61: data URL 인 경우 skip
    files.forEach((f) => {
      if (f.preview && f.preview.startsWith("blob:")) URL.revokeObjectURL(f.preview);
    });
    setFiles((current) => current.filter((file) => !submittedIds.has(file.id)));
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // PromptPicker가 열려있으면 키 이벤트를 PromptPicker가 처리
    if (showPromptPicker) {
      // Enter, Tab, ArrowUp, ArrowDown, Escape는 PromptPicker에서 처리
      if (["Enter", "Tab", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) {
        return; // 기본 동작 막지 않음 - PromptPicker의 전역 리스너가 처리
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e as unknown as FormEvent);
    }
  }

  // 입력 변경 시 슬래시 명령어 감지
  function handleInputChange(e: ChangeEvent<HTMLTextAreaElement>) {
    const value = e.target.value;
    setInput(value);

    // "/" 로 시작하고 줄바꿈이 없으면 프롬프트 피커 표시
    if (value.startsWith("/") && !value.includes("\n")) {
      const query = value.slice(1); // "/" 제거
      setPromptQuery(query);
      setShowPromptPicker(true);
    } else {
      setShowPromptPicker(false);
      setPromptQuery("");
    }
  }

  // 프롬프트 선택 핸들러
  function handlePromptSelect(prompt: PromptTemplate) {
    setInput(prompt.template);
    setShowPromptPicker(false);
    setPromptQuery("");

    // 커서를 끝으로 이동
    setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.selectionStart = prompt.template.length;
        textareaRef.current.selectionEnd = prompt.template.length;
      }
    }, 0);
  }

  // 프롬프트 피커 닫기
  function handlePromptPickerClose() {
    setShowPromptPicker(false);
    setPromptQuery("");
  }

  // 클립보드 붙여넣기 핸들러 (Ctrl+V로 이미지/파일 붙여넣기)
  async function handlePaste(e: ClipboardEvent) {
    const clipboardItems = e.clipboardData?.items;
    if (!clipboardItems) return;

    const filesToAdd: File[] = [];

    for (const item of Array.from(clipboardItems)) {
      // 이미지 또는 파일인 경우
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) {
          // 스크린샷인 경우 파일명 생성
          const fileName = file.name === "image.png"
            ? `screenshot-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.png`
            : file.name;

          // 파일명 변경을 위해 새 File 객체 생성
          const renamedFile = new File([file], fileName, { type: file.type });
          filesToAdd.push(renamedFile);
        }
      }
    }

    if (filesToAdd.length > 0) {
      // 파일이 있으면 기본 붙여넣기 방지 (텍스트 붙여넣기 유지를 위해 파일만 있을 때)
      const hasOnlyFiles = Array.from(clipboardItems).every(
        (item) => item.kind === "file" || (item.kind === "string" && item.type === "text/plain")
      );

      if (hasOnlyFiles && filesToAdd.length > 0) {
        // 이미지만 있으면 텍스트 붙여넣기 방지
        const hasText = Array.from(clipboardItems).some(
          (item) => item.kind === "string" && item.type === "text/plain"
        );
        if (!hasText) {
          e.preventDefault();
        }
      }

      await addFiles(filesToAdd);
    }
  }

  return (
    <div
      className={`composer-wrapper ${isDragging ? "dragging" : ""}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 드래그 오버레이 */}
      {isDragging && (
        <div className="drag-overlay">
          <div className="drag-overlay-content">
            <span className="drag-icon">📁</span>
            <span>파일을 여기에 놓으세요</span>
          </div>
        </div>
      )}

      {/* Phase 34 (v0.5.22) — 작업 중 다음 메시지 예약 미리보기 + 취소 */}
      {queuedSend && (
        <div className="queue-chip" role="status" aria-live="polite">
          <span className="queue-chip-icon">📨</span>
          <div className="queue-chip-body">
            <div className="queue-chip-label mono">{queuePaused ? "예약 보류" : "완료 후 예약"} · {queuedCount}개</div>
            <div className="queue-chip-text">
              {queuedSend.text.slice(0, 200)}
              {queuedSend.text.length > 200 ? "…" : ""}
              {queuedSend.fileCount > 0 && (
                <span className="queue-chip-files"> · 📎 첨부 {queuedSend.fileCount}개</span>
              )}
            </div>
          </div>
          {queuePaused && !isStreaming && <button type="button" className="queue-chip-flush-now" onClick={onResumeQueue}>이어서 전송</button>}
          {onFlushQueueNow && isStreaming && (
            <button
              type="button"
              className="queue-chip-flush-now"
              onClick={onFlushQueueNow}
              disabled={isStopping && !canRetryStop}
              title="현재 실행의 종료를 확인한 뒤 기존 맥락에 추가 지시를 전달합니다"
              aria-label="큐 즉시 전송"
            >
              지금 반영
            </button>
          )}
          {onCancelQueuedSend && (
            <button
              type="button"
              className="queue-chip-cancel"
              onClick={onCancelQueuedSend}
              title="예약 메시지 취소"
              aria-label="예약 메시지 취소"
            >
              ✕ 취소
            </button>
          )}
        </div>
      )}

      {/* 첨부된 파일 미리보기 */}
      {files.length > 0 && (
        <div className="file-preview-list">
          {files.map((file) => (
            <div key={file.id} className="file-preview-item">
              {file.preview && file.type.startsWith("image/") ? (
                <img src={file.preview} alt={file.name} className="file-thumbnail" />
              ) : file.preview && file.type.startsWith("video/") ? (
                <video
                  src={file.preview}
                  className="file-thumbnail file-thumbnail-video"
                  muted
                  preload="metadata"
                  controls
                  // 첫 프레임 강제로 보이게 (Chromium 은 #t=0.1 으로 metadata 시점 프레임 표시)
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    if (v.currentTime === 0) v.currentTime = 0.1;
                  }}
                />
              ) : file.preview && file.type.startsWith("audio/") ? (
                <audio
                  src={file.preview}
                  className="file-audio-preview"
                  controls
                  preload="metadata"
                />
              ) : (
                <span className="file-icon">{getFileIcon(file.type)}</span>
              )}
              <div className="file-info">
                <span className="file-name">{file.name}</span>
                <span className="file-size">{formatFileSize(file.size)}</span>
              </div>
              <button
                type="button"
                className="file-remove-btn"
                onClick={() => removeFile(file.id)}
                aria-label="파일 제거"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Phase 40 (v0.5.28): Composer 높이 조절 grip — 상단 가로 bar */}
      <div
        className={`composer-height-grip ${resizingHeight ? "dragging" : ""}`}
        onMouseDown={(e) => {
          e.preventDefault();
          heightDragRef.current = { startY: e.clientY, startH: composerHeight };
          setResizingHeight(true);
        }}
        onDoubleClick={() => setComposerHeight(100)}
        title="위아래 드래그로 입력창 높이 조절 · 더블클릭 = 기본 (100px)"
        role="separator"
        aria-label="Composer 높이 조절"
      >
        <div className="composer-height-grip-bar" />
      </div>

      {contextNudge}
      {isStreaming && <div className="composer-steering-bar">
        <div className="composer-send-modes" role="group" aria-label="작업 중 메시지 전송 방식">
          <button type="button" aria-pressed={sendMode === "steer"} onClick={() => setSendMode("steer")}>추가 지시 · 질문</button>
          <button type="button" aria-pressed={sendMode === "queue"} onClick={() => setSendMode("queue")}>완료 후 예약</button>
        </div>
        <span role="status">{isStopping ? "실제 종료를 확인하고 있습니다. 추가 지시는 보관됩니다." : sendMode === "steer" ? "종료 확인 후 기존 맥락을 이어서 반영합니다." : "이 대화의 작업이 완료되면 순서대로 전송합니다."}</span>
      </div>}
      <form className="composer" onSubmit={handleSubmit}>
        <div className="composer-corner composer-corner-tl" />
        <div className="composer-corner composer-corner-tr" />
        <div className="composer-corner composer-corner-bl" />
        <div className="composer-corner composer-corner-br" />

        {/* 파일 첨부 버튼 */}
        <button
          type="button"
          className="composer-attach-btn"
          onClick={() => fileInputRef.current?.click()}
          disabled={disabled || submitting || isStopping}
          title="파일 첨부 (이미지, 비디오, 오디오, 문서, 압축파일 등)"
          aria-label="파일 첨부"
        >
          {isO2 ? <Icon name="paperclip" size={18} /> : "📎"}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          onChange={handleFileSelect}
          style={{ display: "none" }}
          accept="image/*,video/*,audio/*,application/pdf,.doc,.docx,.txt,.md,.json,.xml,.csv,.zip,.rar,.7z,.tar,.gz,.js,.ts,.py,.java,.c,.cpp,.html,.css"
        />

        {modeSlot && <div className="composer-mode">{modeSlot}</div>}

        {!isO2 && <div className="composer-prefix mono">{">"}</div>}

        <textarea
          ref={textareaRef}
          value={input}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={
            disabled
              ? "연결 대기 중..."
              : isStreaming
                ? sendMode === "steer" ? "추가 상황, 방향 변경 또는 질문을 입력하세요." : "완료 후 실행할 메시지를 입력하세요."
                : basePlaceholder
          }
          disabled={disabled}
          style={{ height: `${composerHeight}px`, resize: "none" }}
        />

        {/* 프롬프트 피커 */}
        <PromptPicker
          isOpen={showPromptPicker}
          query={promptQuery}
          onSelect={handlePromptSelect}
          onClose={handlePromptPickerClose}
        />

        {contextSlot}

        {isO2 ? (
          <div className="composer-actions">
            {isStreaming && (
              <div className="composer-stop-split" ref={stopMenuRef}>
                <button
                  type="button"
                  onClick={onInterrupt}
                  className="composer-btn composer-btn-stop"
                  title="현재 대화의 실행을 정지하고 예약·자동 이어가기를 보류합니다"
                >
                  <span className="stop-icon">■</span>
                  {isStopping ? "정지 재요청" : "정지"}
                </button>
                {onHardStop && (
                  <button
                    type="button"
                    className="composer-btn composer-stop-more"
                    aria-label="정지 옵션"
                    aria-haspopup="menu"
                    aria-expanded={stopMenuOpen}
                    title="정지 옵션"
                    onClick={() => setStopMenuOpen((v) => !v)}
                  >
                    <Icon name="chevronDown" size={14} />
                  </button>
                )}
                {onHardStop && stopMenuOpen && (
                  <div className="composer-stop-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="composer-btn-hardstop"
                      onClick={() => { setStopMenuOpen(false); onHardStop(); }}
                      title="모든 대화의 실행을 정지하고 자동 실행을 보류합니다"
                    >
                      전체 작업 정지
                    </button>
                  </div>
                )}
              </div>
            )}
            {isStreaming ? (
              <button
                type="submit"
                className="composer-btn composer-btn-send composer-btn-send--steer"
                disabled={disabled || submitting || isStopping || (!input.trim() && !files.length)}
                title={sendMode === "steer" ? "추가 지시를 지금 반영합니다" : "완료 후 순서대로 보냅니다"}
              >
                <Icon name="arrowUp" size={14} /> {sendMode === "steer" ? "지금 반영" : "예약"}
              </button>
            ) : (
              <button
                type="submit"
                disabled={disabled || (!input.trim() && files.length === 0)}
                className="composer-btn composer-btn-send composer-btn-send--icon"
                aria-label="보내기"
                title="보내기 (Enter)"
              >
                <Icon name="arrowUp" />
              </button>
            )}
          </div>
        ) : (<>
          {isStreaming ? (
            <div className="composer-stop-group">
              <button
                type="button"
                onClick={onInterrupt}
                className="composer-btn composer-btn-stop"
                title="현재 대화의 실행을 정지하고 예약·자동 이어가기를 보류합니다"
              >
                <span className="stop-icon">■</span>
                {isStopping ? "정지 재요청" : "정지"}
              </button>
              {onHardStop && (
                <button
                  type="button"
                  onClick={onHardStop}
                  className="composer-btn composer-btn-hardstop"
                  title="모든 대화의 실행을 정지하고 자동 실행을 보류합니다"
                >
                  전체 정지
                </button>
              )}
            </div>
          ) : (
            <button
              type="submit"
              disabled={disabled || (!input.trim() && files.length === 0)}
              className="composer-btn composer-btn-send"
            >
              SEND
              <span className="send-arrow">→</span>
            </button>
          )}
          {isStreaming && <button type="submit" className="composer-btn composer-btn-send" disabled={disabled || submitting || isStopping || (!input.trim() && !files.length)}>
            {sendMode === "steer" ? "지금 반영" : "예약"}
          </button>}
        </>)}
      </form>
      {isO2 && <div className="composer-hint" aria-hidden="true">Enter 전송 · Shift+Enter 줄바꿈 · Ctrl+K 명령</div>}
    </div>
  );
}

// Phase 102 (v0.6.48) — Composer 를 memo 박기. 부모 (App.tsx) 가 status/isStreaming/messages
// 등으로 자주 re-render 되어도 Composer 의 props 가 ref-stable 이면 skip. K 의 keystroke 마다
// 자식 트리 (PromptPicker, file chips 등) 재렌더 누적 lag 차단.
// App.tsx 의 모든 callback 은 useStableCallback 박혀있으므로 ref 안 변함 → memo 효과적.
export default memo(Composer);
