## [0.7.100] - 2026-12-29

### Added
- Check once a day whether a newer Codex or Claude Code CLI exists and show "새 버전 있음 (현재 → 최신)" next to the update button. Installing still happens only when the button is pressed. A failed check keeps the previous information and never claims to be up to date.
- After pressing the update button, say plainly whether each CLI was updated (from → to) or was already the latest version.

### Changed
- The CLI and model update control in Settings is a clearly styled button in its own card, with visible updating and new-version states.

### Fixed
- Sending extra instructions to a task started by a watch could lock the conversation when the task had already renamed its own watch file. Stopping now always finishes once the engine has ended, and the extra instructions are delivered.
- If saving the conversation really fails while stopping, the message shows the actual reason, the instructions stay queued and "지금 반영" retries. Engine recovery no longer discards queued instructions.
- Progress text no longer reads "명령어 실행 실행 중". Each tool has its own Korean wording, and unknown tools show "작업 중" instead of an English name.

## [0.7.99] - 2026-12-13

- Add separately authorized screen-free control for conversations outside project folders.
- Keep requests bound to exact folderless conversations; moved conversations fail closed.
- Preserve the existing interrupted-turn recovery and explicit stop behavior.

## [0.7.98] - 2026-12-13

- Add screen-free daily and weekly O2 schedules with an explicit count and bounded UTC window.
- Preserve existing one-off jobs, cancel only exact pending series occurrences, and prevent duplicate dispatch.
- Add regression coverage for exact project start/stop receipts and approval scope.

## [0.7.97] - 2026-12-13

- Add explicit screen-free O2 project and conversation inventory, labels, pins, creation and moves.
- Add conversation-scoped queue inspection, pause, resume and selected cancellation.
- Add one-time project-bound jobs with UTC times, durable non-replaying claims and separate local opt-in.
- Preserve existing permissions, task state, Telegram, user-data paths and signed updating. Desktop UI control remains separate.

## [0.7.96] - 2026-12-13

### Added
- Add an optional all-project Dot connection with project-scoped status, start and stop. Enable it separately on each PC. Existing single-conversation pairing still ends on restart.
- Restore opted-in all-project connections when O2 starts. Turning the connection off stays off after restart. Each restart creates a new local session and never replays commands from the previous one.
- Keep Dot commands local to the connected PC. Project commands require an exact project and conversation; stopping also requires the current turn. No change to Telegram delivery.

## [0.7.95] - 2026-12-12

### Added
- Update the Codex and Claude Code CLIs and refresh their model lists with one button. KDA checks the official package versions, installs into its own versioned folders, and starts using each new CLI after its model list loads successfully.
- Use current CLI model lists in Settings and conversation menus. Keep existing model selections and retain the last working CLI and model list if an update fails. New requests use the validated CLI and running requests keep their current process.

### Fixed
- Keep more relevant memory summaries within the existing prompt budget when long pitfall bodies compete for space.

## [0.7.94] - 2026-12-03

### Changed
- Phone voice call keeps the screen on while a call is active (Screen Wake Lock, iOS 16.4+), re-requested whenever the page becomes visible again. iOS still stops a web page and its microphone when the screen is locked manually; a native app would be needed for locked-screen calls.
- Phone link stays paired through a screen lock: idle expiry is 5 minutes instead of 90 seconds and the session is kept in the phone's local storage, so returning to the page does not need a new /폰연결 link. The 8-hour limit is unchanged.

## [0.7.93] - 2026-12-03

### Fixed
- Telegram "/" command list was not registered in 0.7.92: the app's Telegram method allowlist rejected setMyCommands. setMyCommands and setChatMenuButton are now allowed; webhook and logout methods stay blocked (Rust unit test).
- Phone voice call played the AI voice twice on iPhone: the silent decode element relied on volume=0, which iOS Safari ignores, so the raw stream played alongside the processed output. It is now muted.
- Phone voice call could not reconnect after hanging up: when the phone switched apps or locked, the stop request never reached the PC and the old call blocked new ones for up to 10 minutes. Stop now goes straight to the voice engine, a new call from the same phone ends its previous call, and a call from another link takes over only if the old one stopped polling for 10 seconds (mobile-host tests 20/20).

## [0.7.92] - 2026-12-03

### Added
- Telegram menu keyboard: a button panel (음성비서 / 상태 / 현황 / 방 선택 / 분배 / 도움) stays under the chat input. It appears once automatically after this update and again with /start or /menu. Tapping a button runs the command without starting a conversation turn.
- /폰연결 (/phone): turns on the phone companion with the saved address if it is off, or issues a new one-time code if it is on, and replies with a link plus an open button. The code travels in the URL fragment so it is not sent to servers or proxy logs.
- Phone page: opening a /폰연결 link pairs automatically, removes the code from the address bar and remembers the last selected conversation. Expired links tell the user to send /폰연결 again.
- Typing "/" in Telegram lists the bot commands (menu, phone, status, jobs, room, route, help). Korean commands keep working.
- Telegram dispatch: the 'AI 게임' room is target 6 (@6, @ai게임).

## [0.7.91] - 2026-11-24

### Added
- Folder instructions now offer an opt-in setting to run conversations in parallel in the same workspace. Three or more Claude or Codex conversations can run concurrently when each has its own session. Requests in the same conversation or sharing an engine session still run in order.

## [0.7.90] - 2026-11-19

### Added
- Per-engine default model: choosing a model for Claude, Codex or any engine is remembered as that engine's default. Switching engines restores it instead of resetting to the first list entry, and changing the model in an inactive engine tab stores the default without switching engines.
- Conversations pinned to an engine other than the global one now use that engine's saved default model when they have no model of their own (previously the engine's CLI default). Corrupt or empty storage falls back to the previous behavior.
- Per-conversation model: right-click a conversation → engine picker now also lists that engine's models ("엔진 기본 모델 따름" + the model list). Only offered for conversations pinned to an engine; the pinned engine is kept when the model changes. The sidebar badge shows the conversation model. Codex auto mode still ignores per-conversation models.

## [0.7.89] - 2026-11-19

### Added
- Codex models **GPT-6.2 Sol** (`gpt-6.2-sol`, 500K context) and **GPT-6.2 Astra** (`gpt-6.2-astra`, 272K) in the model list. Both slugs were read from the Codex CLI 0.170.0 model catalog and confirmed with real calls (`MODEL_OK`); a made-up slug was rejected, so the check is meaningful. Codex CLI 0.164.0 did not list them, so older CLIs may reject these models. Auto model selection is unchanged.
- Codex reasoning effort now offers every level the chosen model supports: low, medium, high, **xhigh, max, ultra** (GPT-6/5.6 Luna stops at max). Levels come from the Codex 0.170 model catalog; ultra, max and xhigh were confirmed with real calls. Before, the app, the Rust bridge and the sidecar each passed only minimal/low/medium/high, so higher levels could not be used.
- The effort sent with each turn is matched to the model actually used (auto choice, conversation pin or global model). A level the model does not support is lowered to its highest supported level, and older models outside the catalog get low/medium/high only. The dropdown lists only the selected model's levels and shows its default.

### Changed
- The window title, page title and tray tooltip now read "O2 Agent". Product name, identifier, install folder and updater are unchanged.

### Fixed
- `minimal` reasoning effort is gone from the dropdown: current Codex models reject it (`Unsupported value: 'minimal'`), which failed the turn. A saved `minimal` is treated as low.
- The "working" dots no longer look switched off when Windows animation effects are off (reduced motion, for example in a Remote Desktop session). They keep a slower brightness-only pulse instead of freezing at their dimmest level.

## [0.7.88] - 2026-11-16

### Added
- New screen tool `cc_mouse_drag`: press, move and release the mouse button, for example to drag a file from Explorer onto an app window. Before, the screen tools could only click and move, and the shell-input guard (correctly) blocks scripts that press the button, so real drag-and-drop could not be done at all.
- It uses the same input lock and target-window check as `cc_mouse_click`. Off-screen coordinates, a wrong button or a missing coordinate are refused before any input. The button is always released, even if the move fails. The result is reported as unverified, with the foreground window before and after.
- It sits under "System control" in Settings and is marked destructive, because dragging in Explorer can move files. The guard's advice now names it.
- Bundled k-personal pin moves to K-Personal-MCP `bf0877bc` (KPM_VERSION 3), so existing installs upgrade their k-personal copy on start.
- Tests: k-personal `test_mouse_drag.py` 11/11 (mocked, no real input) and `test_input_guard.py` 15/15 (refused drags leave the mouse still); KDA `cc-mouse-drag-registration.test.ts` 5/5 (0/5 on v0.7.87), desktop-stall 9/9, kpersonal-lock 23/23, perm-gate 11/11, tsc exit 0 for app and sidecar.

## [0.7.87] - 2026-11-12

### Changed
- O₂ layout breathes more: Pretendard Variable is now bundled (npm `pretendard`, SIL OFL 1.1, dynamic subset, no network). Before, the font was only named in CSS, so Korean text fell back to Malgun Gothic and looked dense. Classic keeps its previous fonts.
- O₂ type scale is one step larger (body 16px, line height 1.75; UI 14.5px; page titles 26px) with more generous spacing: wider fluid message column (74% of the chat area, 720–1040px; narrow 760px, wide up to 1200px), 40px side gutters, 28px between turns, larger composer, 280px sidebar with 38px rows, 420px right slide-over, 60px header.
- O₂ Settings page uses the width: content up to 1040px with 48px gutters, 56px rows, larger titles and controls, Korean words no longer break mid-word; command palette and ⋯ menu spacing enlarged. Classic layout is unchanged.
- O₂ design refinement, following the approved mockup v2.1. One token set: four surface levels, three border levels, four text levels, radii 6/10/14, shadows only on floating layers (menus, palette, slide-over, dialogs), and motion of 120–180ms that turns off with reduced motion. Every readable text level measures at least 4.5:1 contrast. The faintest grey is used only for disabled items, and a test enforces this.
- Consistent control states: hover, pressed, selected, a 2px keyboard focus ring and disabled look the same on buttons, chips, tabs, segmented controls, toggles, inputs, sidebar rows and menu items. Thin scrollbars appear on hover. An empty composer's send button is now a neutral grey.
- Sidebar groups are now Pinned / Folders / Recent; the separate "conversations + root › work" header is gone, and the folder tools sit on the Folders header. Hovering a row (or reaching it by keyboard) shows Pin, Rename and ⋯; otherwise the row shows a relative time. The running/scheduled task count moved from the header to the sidebar Tasks badge. Common conversation and folder emoji are drawn as line icons.
- Less duplication: the header safety chip appears only while "run without confirmation" is on, and the permission mode lives in the composer. The context strip above the composer appears only at 80% or more. Context usage colour is neutral below 80%, amber at 80–89% and red at 90% or more, the same in the slide-over, the composer ring and the strip. The task-result notice strip is neutral, so amber is kept for real warnings. Text scrolling under the strip fades out.
- Messages: prose is limited to 840px per line, while tables, code and cards use the full column. Tables have a frame and aligned numbers. Code blocks have a header with the language and a copy button, plus line numbers. File chips show the file type. Tool cards have line-icon status (done / failed / running); a failure reason shows without opening the card, and consecutive cards are grouped. Error and warning cards are reworked, as are the typing cursor and progress line, and the empty state now has suggestion cards.
- Settings: the 01–04 flow cards look the same as each other (none looks selected), permission rows carry a risk tag (low / medium / high), and the Allow / Ask / Block choice is a neutral control with a coloured dot. Locked tools appear as chips. Inputs, selects and buttons are restyled, and about 90 emoji labels become line icons in O₂.
- Command palette has scope chips (All / Actions / Conversations / Settings, `Tab` to switch), match highlighting, line icons and keycaps. The ⋯ menu has icons, a status badge, dividers and a Panels group. Dialogs use the floating-layer style without the cyan glow. Classic keeps its look, including emoji and ⌘.

## [0.7.86] - 2026-11-11

### Added
- New look, **O₂ AGENT**. The assistant is now called O₂ (sidebar logo, app/tray/installer icon from a new O₂ symbol, avatar label). Product name, identifier, install folder, updater endpoint and autostart entry are unchanged, so updates keep working.
- Screen style switch in Settings: **O₂** (new, default) or **Classic** (the previous layout: top bar with the approval toggle, bottom metrics strip, old sidebar, composer and modal settings). Stored in `kda_ui_layout`.
- O₂ layout: quiet header with engine/folder/safety chips and a ⋯ menu (run-without-confirmation switch, per-conversation engine, folder instructions), right slide-over for preview / tasks / session / assistant, context ring in the composer, simplified sidebar with a collapsed rail, centered message column with a card composer, line icons and neutral surfaces.
- Command palette (`Ctrl+K`) with grouped actions and settings anchors; old names still match. `Ctrl+,` opens Settings.
- Settings regrouped into 9 groups with search (full page in O₂, modal in Classic). All 40 existing sections are kept.

### Changed
- Clearer names: "auto approve" → "Run without confirmation"; permission levels → Allow / Ask before running / Block; "session reset" → "Continue in a new session"; "project instructions" → "Folder instructions".
- Banners (recovery, stall, notices) use one notice strip at the top of the chat instead of floating overlays. The 90-second stall notice has a ■ Stop button.
- Codex approval notices that were handled normally (`accept_forwarded`, `decline_forwarded`, `cancel_forwarded`, `turn_finished`) no longer appear in chat; they are still logged.
- KDA no longer lets Codex use its built-in screen and browser control. Every Codex app-server KDA starts (chat turns and voice) now turns off `computer_use`, `browser_use`, `browser_use_external` and `in_app_browser` with `-c features.<name>=false`; the list lives in one place, `sidecar/src/codex-features.mjs`. These features need the Codex desktop app's native helper or built-in browser, which the npm Codex CLI that KDA runs does not ship. The model could still pick them, so turns spun with nothing happening (seen on another PC running v0.7.83, even after being told not to use them). With the tools removed from Codex's tool list, screen and web work goes to KDA's own k-personal tools (`web_` / `ui_` / `cc_`), which carry the input lock, window checks, honest failure results and stall watch. Shell and file editing, image generation, plugins/apps, voice and skills are unchanged.

## [0.7.85] - 2026-11-11

First published build of the v0.7.84 changes below (the v0.7.84 tag's CI stopped before building, so no v0.7.84 release exists).

### Fixed
- Release CI installs Pillow and numpy before the release gate. The new avatar antenna check (`scripts/check-companion-antenna.py`) needs them to decode the head sheets; the v0.7.84 CI run failed with `No module named 'numpy'` while every local check passed.

## [0.7.84] - 2026-11-09

### Fixed
- Incomplete installs are detected. The installer now deletes `install-complete.txt` when it starts and writes the version into it as its very last step (after all files, registry and shortcuts). On startup KDA compares that marker with the running version and records `complete` / `incomplete` / `dev` in `install-integrity.json`. Previously a cancelled v0.7.83 install left the new executable with old `sidecar/hooks`, and the auto-update record still said "installed" because only the executable version was checked.
- An incomplete install shows a warning with a **Reinstall** button. Reinstall downloads the installer and its `.sig` from the GitHub release (direct download URL first, GitHub API asset URL if that fails), verifies the signature with the same minisign public key as the updater, and only then runs it in passive mode (`/P /R`), which restarts KDA when done. A failed verification never runs the file.
- Auto-update no longer reports "installed" for an incomplete install: it reinstalls automatically (at most 2 attempts per version), otherwise records `incomplete` and leaves the warning on screen.
- Review hardening (same release):
  - Incomplete-install detection also reads the Windows installed-apps entry (HKCU Uninstall `DisplayVersion`, written after all files are copied). Missing/old marker **and** old registry version = incomplete; a missing marker with a matching registry version (e.g. cancelled at the installer's "app is running" prompt before any file changed) is no longer reported.
  - The update banner and the Settings update button now try the signed alternate download automatically when the updater fails; the banner button remains as a retry.
  - Reinstall refuses to run twice at once, deletes older KDA installers it downloaded earlier (about 49 MB each), and exits the app 0.4 s after launching the installer (was 1.5 s), so the installer's running-app check does not have to force-close it.
- Fewer mis-click aborts during updates. Once the installer starts copying files its Cancel button (and the window close button) is disabled, so a stray click can no longer leave a half-installed app. The in-app updater is pinned to passive mode, and the app's own reinstall/fallback runs the installer with `/P /R /UPDATE`, so no reinstall/uninstall choice page or finish page is shown — only a progress bar, then KDA restarts. Cancelling is still possible on the choice pages before any file changes.
- Updater failures have a fallback. If the in-app updater cannot download or install (for example the GitHub download server returning 504, seen on 2026-11-09), the auto-update path retries through the signed direct/API download. The update banner gains an **Install another way** button for the same fallback.

- Codex's built-in `computer_use` (screenshots plus direct mouse/keyboard control) is disabled on every Codex app-server KDA starts (chat turns and voice: `-c features.computer_use=false`). The `--disable computer_use` form was rejected in review: a Codex CLI that does not know the feature name refuses to start (`Unknown feature flag`), which would have broken every Codex turn on PCs with an older CLI; the `-c` form is ignored there. It bypassed KDA's input lock, target-window check, honest failure results and stall watch, and its availability differed per PC (used on another PC on 2026-11-10; unavailable on this one). Screen control now goes only through the k-personal tools (`ui_` / `cc_` / `web_`). Other Codex features such as `browser_use` are unchanged.

- Companion avatar: the antenna ball was cut flat in poses 3-8, most visibly while working. In the source sheet those poses' ball crosses into the bottom of the cell above, and the atlas build discarded that strip as neighbour bleed. The build now recovers the strip (green ball/glow pixels connected across the boundary only, so the feet of the figure above never come along) and puts it on the head layer; head sheets for all tones and tiers are regenerated. `scripts/check-companion-antenna.py` fails any head cell whose ball has no glow above its opaque top: on the old assets it fails 30 of 45 checked cells (frames 3-8), on the new ones it passes all 108.

### Validation and limits
- Rust unit tests 7/7; the real v0.7.83 installer verifies against the updater key and a one-byte tampered copy is rejected; a live download through both the direct URL and the GitHub API route verified. Install-integrity regression tests 6/6 and layout check 16/16.
- Not yet verified: the marker written by a real installed build (first confirmed on this PC when v0.7.84 installs), and a real cancelled-install run of the new installer. Cancelling at the installer's "app is running" prompt also removes the marker and can produce a harmless reinstall prompt.

## [0.7.83] - 2026-11-09

### Fixed
- Shell screen-input guard false positive: v0.7.82 looked only at the first word of the whole command, so a read-only search such as `cd x && for f in ...; do grep "SendKeys" $f; done` was blocked as a key-input attempt. The command is now split into segments at unquoted `&&`, `||`, `;`, `|`, `&` and newlines, and a segment whose command is a search/read command (grep, rg, git, Select-String, cat ...) is not checked for its search terms. Wrapped commands (`powershell -Command "..."`, `bash -c "..."`, `cmd /c "..."`) are analyzed by their inner command.
- Bypass protection kept: a search segment that contains command substitution (`$(...)`, `<(...)`, backticks) is still checked, and any execution segment chained after a search (`;`, `|`, `&&`) is still blocked.

### Validation and limits
- desktopGuard hook tests 26/26 (10 new: the real blocked command from the v0.7.82 installed build, spaced cd paths, Select-String, Codex-style `powershell -Command` wrapper, `2>&1` redirection, and five bypass cases that must stay blocked).
- Still pattern-based: `-EncodedCommand`, prepared script files and compiled executables are not inspected.

## [0.7.82] - 2026-11-09

### Fixed
- Screen control for Claude and Codex. Desktop-turn stall states: once a turn uses `ui_`/`cc_`/`web_` tools, KDA shows "waiting for approval", "no progress" (90s) or "stalled" (180s) as a notice. It never stops the turn automatically.
- Claude now reaches k-personal through the same per-turn tool bridge as Codex/Gemini (turn deny policy at discovery and dispatch). Screen tools are time-bounded: `cc_` 15s, `ui_` 20s, `web_` 45s. `KDA_CLAUDE_DIRECT_MCP=1` restores the direct connection.
- Shell screen-input bypass (SendKeys, user32 input APIs, pyautogui, AutoHotkey, shell UIAutomationClient) is blocked before execution for Claude. For Codex it is detected and shown, but it cannot be pre-blocked under danger-full-access.
- Installer now bundles `sidecar/hooks`. Previously the hooks were missing from installed builds, so the overwrite and pitfall guards never ran there.
- k-personal (MCP tools) now reaches every PC with the app. The release build bundles the exact K-Personal-MCP commit pinned in `kpersonal.lock.json` (previously the main HEAD at build time) and verifies its `KPM_VERSION`. On startup KDA upgrades an installed k-personal whose `KPM_VERSION` is lower: fast-forward for a clean git checkout, otherwise copy the bundled files after backing up overwritten ones to `~/.kda/backups/kpersonal-<time>`. It then runs `pip install -r requirements.txt` (`uiautomation` pinned to 2.0.29). A checkout with uncommitted edits is left untouched and reported. `data/`, databases and user plugins are never touched. Failures show as a notice and are retried on the next start.
- The installer's k-personal file list was hand-written and would have left out the new `tool_errors.py`/`input_guard.py` modules, so the tool server would fail to start on a new PC. It is now a glob.

### Validation and limits
- Desktop stall unit and wiring tests 9/9; desktopGuard hook tests 16/16. Real Claude CLI 2.1.293 through the bridge: k-personal connected, success `isError=false`, missing-window click `is_error=true`, denied tool not discoverable. Full release gate 11 PASS.
- The k-personal fixes (honest `isError` failures, `uiautomation` 2.x PatternId fix, Unicode typing readback, input lock and target-window check) are bundled through the pinned commit (KPM_VERSION 2).
- k-personal upgrade: Rust unit tests 4/4 and a lock/wiring regression test 23/23. Simulated old installs: a plain copy and an old git checkout both upgraded to KPM_VERSION 2, with data and plugins kept and the second run a no-op. A git checkout with a local edit was left unchanged. Real Korean typing into a test-owned window matched exactly and was `verified`. A wrong target window was refused and the value stayed unchanged.
- Not yet verified: installed-app notices, the upgrade run on a real second PC, and a live Codex stall reproduction.

## [0.7.81] - 2026-11-08

### Fixed
- Task-watch waiting banner: a delivery held for review (interrupted by an app restart, stopped by the user, or retry budget spent) now shows its real reason instead of "대화 작업 진행 중" while the conversation is busy. The label no longer flips, so dismissing with ✕ stays dismissed.
- Held deliveries get a "확인 완료" button that archives the marker to `task-watch/archive/resolved` (never deleted). Live, ready or currently claimed deliveries are refused.
- When auto-resume takes over an interrupted task-watch turn, that turn's review-held marker is archived automatically, so it no longer stays in the banner.

### Validation and limits
- Task-watch recovery integration 15/15 with the real Rust ledger (new: held-reason precedence fails on the pre-fix ordering; archive refuses live deliveries; auto-resume archives only the matching turn). Full release gate 11 PASS.
- Installed-app banner appearance and the button click in the installed app remain unverified. Installation remains manual.

## [0.7.80] - 2026-11-07

### Fixed
- Load the voice catalog when the companion menu is opened from the minimized companion; previously no request was sent and only the engine default voice appeared.
- Keep the companion animating while its in-app motion switch is on, even when Windows "Animation effects" is off (OS reduced motion). Turning the switch off still stops all motion.

### Validation and limits
- New regression check opens the menu from the minimized companion and requires a catalog request; the pre-fix build fails at that step. Reduced-motion checks updated to the new contract. The shimmer gate now measures a non-reacting state with a median of three windows (idle reaction poses were read as shimmer).
- Companion rig, voice, motion state, single companion, articulation and phone checks PASS; full release gate 11 PASS. Installed-app appearance, physical speaker audibility and speech naturalness remain unverified. Installation remains manual.

## [0.7.79] - 2026-11-07

### Fixed
- Load the full voice catalog when a call starts before the customization panel was opened; the voice dropdown no longer shows only the default.
- Stop the companion image from shimmering while it moves: no CSS filter in the animated rig, composited moving layers, and 500/340/230/160 px atlas tiers chosen from the drawn device size before first paint.
- Keep the antenna orb and its glow inside the frame by rebuilding every pose cell with transparent padding; remove neighbouring-cell bleed.
- Serve the companion's WebP layers from the phone host.

### Improved
- Split the companion into body, head, eyes, mouth and front-hand layers so head turns no longer break raised arms; tone finishes recolour only the shell (rose is pink, pearl near-neutral).
- Move the head in working, thinking and connecting states; add blinking, idle gaze, 0.16 s pose crossfades, irregular 7-14 s reactions, doze only after 3 minutes idle (click wakes) and an open-eyed muted pose with a mic-off badge.
- Drive the mouth and voice bars from real output loudness, with a synthetic fallback only when no output is measured.
- Shift chat messages and the composer clear of the floating companion, hide the duplicate bubble while the panel is open, move quick controls below the figure and require a second press within 4 s for the call screen's stop-all action.

### Validation and limits
- Companion rig 13/13 (including sharpness CV < 3% at 112 px; measured 5.89% -> 1.48%), single companion, motion state, articulation, voice UI and phone checks PASS; full release gate 11 PASS.
- Measured in a development browser at 100% scaling. Installed-app, high-DPI screen and physical phone appearance, real-voice lip sync and speech naturalness remain unverified. Installation remains manual.

## [0.7.78] - 2026-11-06

### Fixed
- Restore companion voice previews for the installed Codex v3 engine by providing an exact-zero synthetic input stream and a fixed developer sample request. Never open the microphone or dispatch work from preview; regular call feedback retains its existing speech-append behavior.
- Release preview sources, tracks, audio contexts and peers on stop, cancellation and connection failure. Report a preview that generates no speech instead of silently showing normal completion.

### Validation and limits
- Real subscription previews passed with Juniper and Haetsal, measuring nonzero unmuted audio after the gain graph, zero microphone requests and zero work dispatch. Voice tests 39/39, companion UI 7/7 and full release gate passed; versioned release validation is recorded separately.
- Physical speaker audibility and voice naturalness remain unverified. Installation remains manual.

## [0.7.77] - 2026-11-06

### Added
- Add a phone companion web screen with the animated ceramic avatar, conversation selection, voice/text commands, recent results and current-conversation stop. Reuse the desktop model, project, approval and stop handlers.
- Add an opt-in loopback mobile host, private HTTPS support, one-time ten-minute pairing codes, bounded device sessions and desktop revocation. Deduplicate commands and enforce voice-session ownership; credentials remain on the PC.

### Improved
- Animate the companion head and torso independently with tilts, nods, breathing, pointer following and click greetings. Preserve saved motion and reduced-motion preferences.
- Build the phone bundle and voice worklet into the sidecar resources for release packaging.

### Validation and limits
- Candidate checks: 21 browser checks, 18 loopback HTTP tests, 17 avatar UI/motion checks and full release gate PASS. Versioned release validation is recorded in the release evidence.
- Phone and PC must use the same private Tailscale network. Enable phone access in the PC settings and pair from the phone browser. The server starts disabled after app restart. Physical phone calls, microphone/output behavior and speech naturalness remain unverified.

## [0.7.76] - 2026-11-06

### Improved
- Replace the assistant selector with one ceramic robot companion, nine state/reaction poses, mint/pearl/rose finishes, torso-centered controls, saved motion preferences and a refined slate/mint menu. Keep drag, minimize, reduced-motion support and ongoing calls.
- Select and save a voice from the installed Codex engine catalog. Preview a fixed Korean sample without microphone access; voice changes apply to the next call.
- Add six local voice effect presets: natural, warm, bright, small robot, deep and radio. Save strength, preview effects and adjust them during a call without reconnecting. Fall back to original audio if processing fails; keep the existing gain/limiter and remote WebRTC decoding path.

### Validation and limits
- Previous candidate validation: 21 UI checks, 39 voice-session tests, 6 DSP tests and the full local release gate passed. Release validation is recorded separately in the release evidence.
- Effects use streaming pitch shift, EQ, ring modulation and saturation. Neural voice conversion, independent formant preservation, real-device call audibility, speech naturalness and measured end-to-end latency remain unverified. This release does not add phone access or additional character designs.

## [0.7.75] - 2026-11-06

### Improved
- Raise the KDA voice output gain limit from 300% to 500%, with one shared limit for playback and the slider. Preserve the default 150%, saved volume, and limiter.
- Add four original SVG assistant avatars (robot, cat, sprout, cloud), distinct idle motion, click reactions and expressions driven by voice/task state. Persist avatar and motion preferences; respect reduced motion and pause in hidden documents.
- Show remaining call time and allow acknowledged five-minute extensions without restarting media or resubmitting work. Keep frontend/backend expiry guards, reject cross-session renewals, and deduplicate renewal tokens.

## [0.7.74] - 2026-11-06

### Fixed
- Restore received WebRTC voice playback through the KDA gain graph. A silent source media consumer activates Chromium remote-track decoding while only the amplified stream reaches the speaker; source playback is released with the call.
- Release temporary interruption mute when the user's final transcript or the local quiet interval arrives, including output transcripts that precede the user's final transcript. Explicit speech-stop remains muted until a new utterance.
- Voice playback checks now measure signal after the gain graph and an unmuted playing output, exercise a local WebRTC pair, and fail native subscription probes when only transcripts or packets arrive.

## [0.7.73] - 2026-11-06

### Added
- Voice commands follow the conversation visible at speech onset, with spoken conversation-name selection, explicit pinning, a manual target selector, and a return to follow-selection mode. Requests use the existing conversation history, queue and approval paths; changing views never moves submitted work.
- Voice progress, completion and approval feedback retains previously addressed conversations and identifies their names. Ambiguous or missing names require clarification; deleted targets, replayed tokens and expired commands cannot execute against a fallback conversation.
- KDA-only voice output gain from 0 to 300 percent (default 150 percent) with a limiter. System and other application volume remain unchanged.

### Improved
- Simplified assistant, chat and sidebar controls: frequent actions remain visible; activity, connections, backup, tools, device settings and captions expand on demand.

### Validation and limits
- Voice routing and existing controls covered by executable regression tests and isolated actual-component UI checks. Synthetic media/native stubs do not prove real microphone, acoustic latency, installed WebView2 or production subscription speech routing. Installation remains manual.

### Fixed
- Voice startup explains missing default/selected microphones, RDP microphone redirection, permission denial, busy input and missing speakers. Device refresh and plug/unplug updates preserve explicit selections without opening a microphone or silently switching inputs.

## [0.7.72] - 2026-11-06

### Added
- Embedded voice call from the assistant card using the installed Codex subscription login and WebRTC v3, without a separate OpenAI API key. Includes Korean captions, mute, speech stop, call end, device selection and a five-minute session limit.
- Voice commands enter the existing KDA queue and approval paths. Progress questions preserve running work; confirmed stop receipts are distinct from a request or an unverified stop. Explicit final stop utterances use the same command gate and coalesce later native delegation.
- Bound voice feedback for confirmed task progress, completion and approval waiting. Ending the call releases microphone tracks and audio resources; task lifetime remains separate.

### Validation and limits
- Source implementation validated with the full local release gate, 16 voice tests, 14 actual App control tests and 14 isolated UI checks. Real Codex subscription probes used synthetic Korean media and fixture work handlers.
- Real microphone/speaker echo, acoustic interruption latency, installed WebView2 permissions and voice control of actual desktop work remain unverified. This release does not claim full DOT parity.
- Installation is manual for this release at K's request; no automatic installation request is created.

## [0.7.71] - 2026-11-05

### Added
- Floating assistant card in the upper-right corner, with drag movement, compact minimize/restore shortcut and saved position. Keyboard movement and viewport bounds keep the card reachable.
- Call shortcut opens ChatGPT; Telegram opens its existing conversation or settings. The card shows computer-tool connectivity, recent conversations and the current conversation's latest completed answer.
- Opt-in DOT bridge to one explicitly paired KDA conversation, with status, instruction, receipt and acknowledged stop requests. Pairing survives tab switches and minimization; app restart requires re-pairing. Existing task ownership and approval paths remain in force.

### Fixed
- Keep the memory injection within its existing budget when four long full records alone exceed the cap. Demote the last full record to a summary so useful related-memory summaries remain available; retain the live recall and budget release gates.
- Preserve Codex command/MCP failures and exit status through sidecar events, message persistence and tool badges. Distinguish successful control actions whose follow-up screen observation failed, without repeating the action.

### Validation and limits
- Full local release gate: 11 PASS, 317 regression assertions and 218 Node tests. Assistant UI: 14 checks in an isolated headless browser; native DOT bridge: 5 tests from the preserved prior validation.
- Actual ChatGPT DOT registration, voice round trip and measured stop latency remain unverified. The call button opens ChatGPT and does not embed a voice session. The external K-Personal-MCP snapshot fix is not included in this release.

## [0.7.70] - 2026-11-01

### Fixed
- Telegram queue no longer stalls behind a busy room. The queue drain only knew about Telegram turns, so a room busy with a desktop or follow-up turn was taken again every 30 seconds, failed to start and went back to the front, and messages for other rooms behind it never started (found in phone test: `#2`/`#4` for the music room waited while CAE GUI worked). The drain now also skips rooms claimed by any turn.
- `@0` now means the default Telegram room, matching the 0 button of `/방`. Before, `@0` was not an alias and the message went through AI classification. `/분배` shows `0. (기본) … — @0`.

## [0.7.69] - 2026-11-01

### Added
- Telegram command ledger (command center step 2). Each command received from Telegram gets a number (`#n`) and the acknowledgement shows it.
  - A split command keeps one state per room: sent, running, decision waiting, done or error.
  - States change only from what actually happened: the turn started or failed to start, or the room replied (classified by the existing digest tier).
  - Replies and short follow-ups continue the same `#n` instead of opening a new line. Choice buttons mark the room as running.
  - Stored with the other hub data, so `/현황` survives a KDA restart. Lines older than 48 hours are dropped; at most 40 are kept.
- Bundled reports for split commands, command center step 4.
  - When a command was split across rooms, ordinary results are collected and sent as one message, `📦 #n 결과 묶음`, once every room has finished.
  - If 20 minutes pass after the first result while some rooms are still working, the collected results are sent and the unfinished rooms are named.
  - Decision requests and errors are still sent immediately and separately. If such a message finishes the last room, the collected results follow right away.
  - The bundle goes through the normal delivery path (summary, quiet hours, resend queue) and is stored, so a restart keeps it. Absence mode keeps its own digest. Single-room commands reply as before.
- Command center dispatch, step 5. The Telegram room's agent can now hand an instruction to another project conversation instead of refusing it.
  - A task-watch marker whose id starts with `cc-dispatch-` (written by `~/.kda/remote/cc-dispatch.py`) is injected into the target conversation as a forwarded instruction, not as a "completed watch" notice.
  - The hub registers that conversation for Telegram follow-up, opens a ledger line `#n` and sends `→ [room]로 전달 #n (텔레그램 방에서 넘김)`, so its results come back to Telegram and appear in `/현황`.
  - A deferred and retried marker is recorded once. If Telegram was never used, nothing is recorded.
- `/현황` (also `/board`, `/jobs`), command center step 3. One message lists recent commands with each room's state, how long ago it changed and the start of its last reply, plus the number of decisions waiting. `/도움` lists it.

### Validation and limits
- Tests: ledger 6/6, hub 37/37, router 21/21. Dispatch covered: follow-up registration, `#n` acknowledgement, retry recorded once, no-chat returns null, result reflected in `/현황`, and App wiring. Bundles: both rooms finished → one message, decision immediate then bundle, 20-minute partial bundle naming the unfinished room, error not bundled, single-room unchanged. Covered: split command updated by real replies to done and decision waiting, reply continuation keeps the same `#n`, start failure recorded as error and persisted, 48-hour pruning, restore keeps numbering, corrupt storage ignored.
- Mutations: not updating on replies fails 1 test. Opening a new line for replies fails 1 test. Disabling bundling fails 3, removing the flush after a final decision fails 1, removing the 20-minute timer fails 1.
- A room's reply updates that room's most recent command line, so a reply to an unrelated desktop-started turn in the same room can also update it. Real phone round trip is unverified until installed.

## [0.7.68] - 2026-11-01

### Added
- Telegram multi-target routing. A message carrying instructions for several work sessions (for example "CAE는 … 음악공유방은 … Treblo는 …") is split per session. Each session receives only its part plus the original as reference. One combined acknowledgement lists every target.
  - Before: the classifier could pick only one session, so such messages fell to the default Telegram conversation (2026-10-31 log: 5 compound messages routed `by=default note=ai-picked-general`).
  - General or low-confidence parts are grouped into the default conversation. If splitting yields one target, that target gets the whole original message. Reply-to, @alias and short follow-ups behave as before.
  - A start failure in one target does not block the others. `/이동` still resends the whole original to one conversation.
- `/도움` mentions compound commands.
- Quick room selection without typing room names:
  - Number aliases: every routing target gets `@1`, `@2`, … in `/분배` order, alongside its configured aliases. `/분배` now shows the numbers.
  - `/방` shows the rooms as buttons (0 = default conversation). Tapping one sends the next message only to that room, valid for 10 minutes. `/방 2` selects by number. Reply-to still wins, the selection is used once, and a stale button from a changed list is ignored.

### Validation and limits
- Router and hub tests 49/49 (room selection: number alias, `/방` buttons, one-shot, 10-minute expiry, reply priority, stale button), including the real 2026-10-31 compound messages and live `gpt-6-luna` classifier replies.
  - Live check on 2026-11-01: both compound messages split into CAE GUI, 음악공유방 and Treblo (confidence 0.98–0.99). "UI 가 너무 어둡다" still returned the single-pick format. "5080 상태 알려줘" went to General.
- Mutations: ignoring split replies fails 4 tests. Disabling the selected room fails 2. Dropping number aliases fails 1.
- Real phone round trip is unverified until installed. Split quality depends on the classifier model. Command tracking and `/현황` are planned for later releases.

## [0.7.67] - 2026-10-31

### Fixed
- Continue explicitly subscribed absence work through the bounded continuation policy even when general self-nudge is OFF; preserve user/global stops, newer turns, subscription expiry and OFF.
- Deliver required absence decisions immediately, once, outside the ten-minute completion digest and quiet hours. Notify K when bounded continuation is exhausted.
- Persist incoming Telegram update claims before dispatch and completion before advancing the offset; never reroute failed requests into another conversation or replay ambiguous commands after restart.
- Preserve unresolved receive records on storage failure/capacity pressure and keep existing absence connections when no new active targets exist.

### Validation
- Production App callback tests, Hub/ledger fault tests, browser storage/reload/button tests and the normal release gate. Real phone callbacks and a continuous 24-hour soak are separate checks.

## [0.7.66] - 2026-10-31

### Added
- Batch subscribed absence completion notices into a Telegram digest every 10 minutes; decisions and failures stay immediate.

## [0.7.65] - 2026-10-31

### Added
- Add explicit Telegram absence subscriptions for existing desktop work with a 36-hour default and 48-hour maximum. `/부재 종료` turns the subscription off without stopping work.
- Add `/부재검증` for a harmless, expiring phone-button challenge and show whole-app active/queued work and unsent results in `/상태`.

### Fixed
- Preserve follow-up bindings and unsent results across restart; expire subscriptions and invalidate old execution approvals safely.
- Route desktop and Telegram decisions through the same dispatcher with exact conversation/turn ownership, deadline and duplicate checks.
- Retain v0.7.64 empty-confirmation handling and task-list close-only behavior.

### Validation
- Source regression tests and isolated browser storage/reload/button tests cover simulated 30-hour restoration. Installed phone transport and 24-hour uptime remain separate verification steps.

## [0.7.64] - 2026-10-31

### Fixed
- Remove permanent conversation deletion from the task activity list, including its callback and confirmation route. Closing an inactive row preserves the conversation.
- Automatically accept valid empty tool confirmation forms when automatic approval is ON. Preserve manual handling when OFF or when actual input is required; reject invalid, expired, mismatched and replayed requests.

## [0.7.63] - 2026-10-31

### Added
- Add new/existing conversations to the task list; close inactive rows without deleting chats, with separate confirmed permanent deletion.
- Restore the last conversation, task panel, task statuses and queued requests with attachments; resume eligible interrupted work from its stored request and durable evidence.
- Recover an unresponsive execution engine from inside the app after confirmation. Stop the managed process tree, verify exit, preserve chats/reservations and pause automatic execution.

### Fixed
- Bound interrupt delivery waits and retain ownership when stop acknowledgement is missing. Prevent stale supervisor restarts from racing manual engine recovery.
- Ignore duplicate MCP confirmation requests arriving after a manual reply, timeout or server resolution.

## [0.7.62] - 2026-10-31

### Added
- A persistent automatic approval switch in the chat header, settings and approval forms; Ctrl+Alt+A toggles it in the app. New installations default to OFF.
- ON answers supported tool confirmation forms and Codex command/file requests across live conversations without opening a dialog. OFF restores manual review; existing narrow confirmed-read reuse remains active.

### Fixed
- Replace the blocking native command confirmation with a per-conversation dialog. Failed delivery returns to manual review, and stale, expired or stopped requests cannot acquire approval.
- Input questions, authentication, SafeMode and individual tool restrictions keep their existing behavior. Arbitrary form values are never guessed.

## [0.7.61] - 2026-10-31

### Fixed
- Treat a task instruction as authorization for its necessary, recoverable steps across supported KDA providers. Reuse exact existing and standing approvals instead of repeatedly asking for general permission to continue.
- Suppress a redundant Codex MCP read-confirmation form only for an explicitly confirmed, allowlisted read call in the current thread and turn. Unknown, stale, ambiguous, write and additional-input requests retain their confirmation flow. Existing command approvals and tool restrictions remain in place.
- Set `KDA_ESSENTIAL_APPROVALS=0` before sidecar startup to disable redundant-read reuse.

### Validation and limits
- Offline protocol tests cover 12 request scenarios with reuse enabled and disabled, including duplicate responses and risky or unrelated requests. Existing approval, elicitation lifecycle and shared autonomy-policy tests remain required.
- Live interaction and installed-bundle verification are recorded separately in the release evidence; source tests alone do not establish installed behavior.

## [0.7.60] - 2026-10-30

### Fixed
- Auto-continue no longer stops on questions that do not need K's confirmation. On 2026-10-30, 0.7.59 held 12 of 16 question endings; 7 of those were false holds.
  - Quoted phrases (e.g. a quoted "기록할까요?") are not treated as questions.
  - Report sentences ("push/tag/release는 하지 않았습니다", "이미 공개 완료됐고", timestamped log lines) no longer count as confirmation reasons.
  - Power-control detection requires a power target: "PowerShell" and "강제 종료하는 실행기" no longer match.
  - CAE build/install slot cleanup questions inside standing approval 1 continue with a prompt that makes the model re-check the rule's conditions (dry-run exit 0, exact targets, protected builds excluded). Mixed with another reason, they still wait.
  - Questions asking permission to record pitfalls continue, because pitfall recording is append-without-asking.
- The auto-continue log records the standing rule used for CONTINUE.

### Validation and limits
- Auto-continue tests 13/13, including 16 real endings from 2026-10-30. The 5 genuine holds stay held: link and security change for listeners, A/B listening, and restart, deploy or test timing during a live broadcast.
- Two mutations (bare `power` pattern, report-sentence filter removed) each fail 1 test.
- Behaviour in live conversations is unverified until installed. The classifier still uses keywords; unfamiliar wording can still be misjudged.

## [0.7.59] - 2026-10-30

### Added
- Connect K-Personal MCP to Codex and Gemini CLI per turn, using the same tool restrictions, safe mode and project policy as other KDA providers. Existing Codex consent and REA settings remain in effect.
- Enable Anthropic API tool calls and tool-result rounds, preserving content blocks and rejecting truncated tool calls. OpenAI, OpenRouter and Gemini API paths keep their existing shared tool catalog.
- Report MCP connection failure explicitly for REST providers. Gemini user settings are preserved; generated turn settings retain system restrictions.

### Validation and limits
- Common tool bridge checks: 13/13, including denied discovery/dispatch, Unicode arguments, Anthropic mock responses and Gemini settings preservation.
- Claude CLI completed a real read-only window-list call. Codex discovered the tool but awaited individual consent; completed invocation remains unverified. Gemini live invocation remains unverified due to authentication and folder trust requirements. Paid REST model calls were not run.
- Applies to supported CLI/API tool-calling paths; browser-based providers and models without tool calling are not covered. Anthropic API text is delivered after each complete response rather than streamed token by token.

## [0.7.58] - 2026-10-29

Same features as 0.7.57 (auto-continue, failure capture without asking, standing approvals, install after approved release). 0.7.57 was tagged but never released: its CI release gate failed on the Windows runner.

### Fixed
- `sidecar/test-autonomy-policy.mjs` used a line-boundary pattern (newline, `}`, newline) that matched the LF working copy but not the CRLF checkout on `windows-latest` (run 40876089719, step "Release gate (fast)"). The test now normalizes CRLF to LF before matching. Verified with a CRLF checkout: fast gate 8 PASS / 0 FAIL.

## [0.7.57] - 2026-10-29

### Added
- **Auto-continue (turn-ending question check).** On 2026-10-29, 17 of 51 replies after 16:00 ended by asking K to choose, several of them without any of the six confirmation reasons (power / irreversible / release / money-security / human-eye check / blocked). The autonomy policy was prompt-only, so nothing caught it. Now, when a turn ends with a question (`할까요?`, `골라 주세요`, trailing `?` + numbered list …) and the question paragraph (plus the option list right before it) has no confirmation-reason cue, KDA injects `[자동 이어가기] … 추천안으로 정하고 이어서 진행` into the same conversation. The injected text tells the model to stop and name the reason if it really is one of the six. Max 2 consecutive injections per conversation; a real message from K (desktop or Telegram) resets the count. Engine-independent (runs in the app on the final text). Gated by the existing "턴경계 self-nudge" toggle. Decisions are logged to `~/.kda/auto-continue.log` (`CONTINUE` / `WAIT reason=…` / `LIMIT`). 13 real reply endings from that day are kept as test fixtures.
- **Standing approvals** (`~/.kda/standing-approvals.md`). Rules K approved once (e.g. CAE build/install slot rotation, which asked for the same deletion approval four times on 2026-10-29) are injected into every engine's guidance; work inside a rule proceeds without asking, anything outside it still asks. No file → no change. Capped at 6000 chars.
- **Install after an approved release.** The agent writes `~/.kda/auto-update-request.json` (`version`, `requestedAt`). KDA polls every 30 s and, once no turn has been running for 90 s, installs exactly that version through the signed in-app updater and relaunches; a different version found by the updater is not installed, and nothing is ever downgraded. After relaunch KDA writes `~/.kda/auto-update.done.json` (`installed` / `mismatch` / `expired` (3 h) / `invalid` / `error`) for task-watch, and logs to `~/.kda/auto-update.log`.

### Changed
- **Failure capture no longer asks "기록할까요?".** With self-editing memory on, the agent appends to an existing pitfall file or creates a new one and reports the path; overwriting still needs confirmation. With memory writing off it only reports the cause and workaround.

## [0.7.56] - 2026-10-29

### Fixed
- Telegram choice buttons came from the wrong numbered list. A CAE reply had section headings "1. 점검 결과 / 2. 측정 결함 수정" before the real options "1. 설치본 a89 제거… (approve deletion) / 2. 미루기 / 3. 보류"; the buttons showed the headings, so the button labelled "1. 점검 결과" actually sent "1" = approve deletion. Choices now come only from the last contiguous numbered list, bold section headings are never options, and "decision needed" requires the request wording right next to that list.
- A progress report with bold numbered headings and the word "승인대로" was flagged as a question (❓). A bare "승인" no longer counts; only request forms (승인 필요/요청/해 주세요…) do. Both real messages are kept as test fixtures.
- Telegram hub now logs successful deliveries to `telegram-bridge.log`: `HUB SENT` (conversation, message id, part, buttons), `HUB SUMMARY ok`, `HUB PHOTO ok` / `HUB PHOTO failed`. In the first real 0.7.54 round trip (2026-10-29 16:08) routing and the turn were logged but there was no proof in the log that the summary and the two images reached the phone.

## [0.7.55] - 2026-10-29

- Correlate MCP consent dialogs and metadata-only diagnostics with request IDs.
- Distinguish response validation, expiry, cancellation, disconnect, and forwarded acceptance while preserving permission enforcement.
- Add diagnostic lifecycle and privacy regression coverage. Actual native app authorization remains subject to post-install verification.

# Changelog

모든 주요 변경사항을 여기에 기록합니다.
형식: [Keep a Changelog](https://keepachangelog.com/ko/1.0.0/)

## [0.7.54] - 2026-10-29

### Added
- Telegram messages are routed to the matching work conversation. Order: reply to a bot message → `@alias` → short follow-up answer (number/yes/no) to the last replying conversation within 10 minutes → one hidden `gpt-6-luna` classification (confidence ≥ 0.6) → 📱 텔레그램. A failed or uncertain classification falls back to 📱 텔레그램 and says why; no message is dropped. Default targets are found live from folders (CAE GUI, CAE Solver, KDA 개발, 쇼츠, SIGILFALL; the trading bot is excluded).
- Replies from routed conversations come back labelled `[대화명]`, including later results of task-watch follow-ups for 6 hours.
- Digest replies: questions and errors are sent at once (rule-based, so an AI mistake cannot drop a question), results are summarised to 3–5 lines by `gpt-6-luna`, progress chatter is not sent. Reply `자세히` to get the full text. If summarising fails, the first 800 characters are sent instead.
- Numbered choices get inline buttons; a press is sent to the right conversation. Up to 5 local images in a result are sent as photos/documents; missing or VM/WSL paths are reported.
- One progress message per long task (after 5 minutes), edited in place.
- `/이동 별칭` re-sends the last message to another conversation and keeps it as a classifier example. `/상태`, `/분배`, `/도움` commands.
- Photos and files sent from the phone are saved under `~/.kda/inbox/YYYYMMDD/` and the path is passed on.
- Quiet hours (default 23–7): only questions and errors are sent; results are sent together when quiet hours end, retried until delivered.
- Remote approval: a Codex approval request from a Telegram-started turn is asked with one-time Approve/Decline buttons (5 minutes without an answer = decline, no "approve all").
- Settings: per-feature toggles (all on), quiet hours, route targets, live status card. Turning everything off restores 0.7.53 behaviour.

### Changed
- Every engine (Claude CLI, Codex, Gemini CLI, REST APIs, ChatGPT web) now gets the same autonomy rule: continue approved work to the end and decide clear defaults; ask only for power actions, irreversible changes, releases, money/security, human-eye checks or real contradictions. The turn-end nudge now continues approved work instead of stopping to suggest.
- 📱 텔레그램 conversation is pinned to Codex `gpt-6-luna` (only if it had no pin) with low reasoning effort, overriding Codex auto mode for that conversation only.
- Telegram turns run one per conversation instead of one in total; the queue keeps per-conversation order.

## [0.7.53] - 2026-10-29

### Fixed
- Retry a Telegram message once in a new session when its previous Claude session is gone (`resume_session_missing`). Before, KDA cleared the session id but dropped the message; a request on 2026-10-27 was lost this way. The retry does not save the message twice, removes it from the history it resends, and is attempted only once.
- Release a Telegram turn that has sent no sidecar event for 20 minutes. If `done`/`error` never arrived, every later Telegram message was answered "⏳ 이전 작업을 처리 중" until KDA restarted. Live turns are not affected, because the sidecar sends a heartbeat every 30 seconds. On release, KDA interrupts the turn, unlocks the conversation and tells the phone.
- Hide the bot token in Telegram network errors. reqwest errors include the request URL, which contains the token.

### Changed
- Queue up to 3 Telegram messages that arrive while a turn is running, instead of asking K to send them again. The queue is processed after `done`, `error` or stop, and is also checked every 30 seconds. A paused conversation still refuses new messages.
- Retry each Telegram reply part once after 3 seconds. If a part still fails, the remaining parts are not sent.

### Added
- Write Telegram bridge events to `~/.kda/telegram-bridge.log`: received, turn start, done, error, retry, queue, stale release, reply ok/failed and polling errors. Repeated polling errors are logged only when the message changes. The log rotates at 2 MB. Before, these events only went to the WebView console, so it was not possible to confirm whether the 2026-10-27 failure reply was delivered.

### Tests
- Add `scripts/telegram-bridge.test.ts` (7 tests) and run it in `release:gate`. When two defects were injected on purpose (retrying without the once-only check, and timing out from the start time instead of the last event), 2 tests failed.

## [0.7.52] - 2026-10-29

### Added
- Add GPT-6.1 Sol and GPT-6.1 Terra to the Codex model picker. Both models were verified with Codex CLI 0.165.0 using ChatGPT authentication.
- Use the CLI catalog's 500K default context window for these models until a runtime context limit is reported; runtime measurements retain priority.
- Extend the model picker regression check to cover both GPT-6.1 models and preserve model forwarding through the Codex app-server bridge.

## [0.7.51] - 2026-10-26

### Fixed
- Play video and audio in the preview panel. The app's CSP had no `media-src` or `frame-src`, so `<video>`, `<audio>` and the PDF frame blocked the data URLs the preview used (images worked only because `img-src` allowed `data:`). PDFs showed an error page for the same reason.
- Use `audio/mp4` for `.m4a` files. They were labeled `audio/m4a`, which can stop playback.
- Show a visible error card with "Open externally" when the built-in player cannot play a file. Before, only a black player was left.

### Changed
- Stream preview media instead of loading the whole file. The panel used to read the full file into a JSON number array and convert it to base64, so large videos were slow and files over 100 MB were refused. A new `kdamedia://` protocol serves only the byte ranges the player requests. In the live test, a 598 MB / 1 h 43 min video reached metadata in 169 ms and seeked to 5 seconds before the end in 132 ms.
- Load images, video, audio and PDFs in the preview panel, and inline images in chat, through the same protocol. If streaming fails, the panel falls back once to the previous data URL method.
- Restrict the protocol for safety. A file gets a random token only after it passes the existing preview path check (local drive, WSL, or trusted folders; network UNC paths are refused). Only the main window can use a token, and URLs contain the token but not the file path. Tauri's built-in asset protocol is not enabled, because it applies to every webview and cannot revoke access to a file.

### Added
- Play video and audio links in chat without opening the panel. A "▶ Play" button appears next to media links (and `![title](clip.mp4)` media). The file is opened only after the button is clicked. Files that fail the Final-Review Gate are not played; a warning chip points to the panel.

### Tests
- Add `sidecar/test-media-preview-stream.mjs` (48 checks): CSP directives, protocol and token wiring, the shared path check, streaming-first loading with fallback, inline player gating, and the MIME table. With the v0.7.50 CSP, 5 checks fail.
- Add 5 Rust unit tests (`media_preview_tests`): MIME, Range parsing, 206/416 responses, refusing other windows, unknown tokens and raw paths in the URL, and the token limit.
- Live test in an isolated debug build (separate profile, user folder and identifier) with WebView2: 27.8 MB MP4, MP3 (Korean name with spaces), WAV and a 598 MB MP4 played in the panel and in chat. The PDF showed in the panel (checked with an OS window capture, because CDP screenshots show the PDF frame incorrectly). A HOLD file was blocked, and there were 0 CSP violations (`evidence/media-preview-20261026`).

## [0.7.50] - 2026-10-23

### Changed
- Switch conversations faster. Opening a conversation used to read every message with full tool input and output. Now it reads only the latest 1,500 rows, and only the first 900/1,600 characters of tool input/output. On the largest local conversation (41,067 rows), the query dropped from 410 MB / 2.8 s to 2.3 MB / 21 ms. A `(conversation_id, timestamp)` index is added on startup.
- Load older messages when scrolling to the top, or with "Load older messages". The current reading position stays in place; measured shifts were 7 px, 0 px and 0 px over three loads.
- Clear the previous conversation immediately on switch and show a loading message, instead of leaving the old messages on screen until the new ones load.
- Build prompt history for queued, background, Telegram, schedule and task-watch turns from recent pages instead of reading the whole conversation. Reading stops once 40 user/assistant messages are collected.

### Fixed
- Never write truncated tool payloads back to the database. Saving a message whose input or output is still the loaded preview keeps the stored original, and a message with a truncated payload is never inserted as a new row. Tool cards show "Load full" to read the original.
- Detect missing Telegram and schedule conversations correctly. The old existence check read the whole conversation and always succeeded, even for deleted conversations.
- Copy the full conversation even when only recent messages are loaded.
- Enforce the 24 KB pitfall-injection budget. The selector used to cap only the count (4 bodies and 45 one-line entries), so memory growth pushed it to 24.1 KB (849 memory files). It now drops the lowest-ranked one-line entries until the injection fits; the 4 bodies are unchanged. Golden-set recall stays at 92.3%.

### Tests
- Add `sidecar/test-message-view.mjs` (24 checks). It covers preview decoding, save protection, page queries and merging, wiring, and identical prompt history for previews versus originals.
- Verify against a read-only snapshot of the real database: paging matched a full read for all 27 conversations, and prompt history was identical for 78,336 tool rows. The save-protection SQL was also run against SQLite (`evidence/conv-switch-20261023`).

## [0.7.49] - 2026-10-15

### Fixed
- Keep the chat window at full height when the "waiting for task result" or "response stalled" banner appears. These banners were direct children of the app grid with no grid area, so they created an extra row under the sidebar (bottom-left) and shrank the chat by about 82 px. They now render inside the chat window, above the composer, with a height cap.
- Make "scroll to bottom" reliable in long conversations. It used a smooth scroll that kept chasing growing content while a response streamed; with 6x CPU throttling it did not reach the bottom within 30 seconds. It now jumps immediately and corrects once after measurement (353 ms in the same test). Auto-follow during streaming also jumps instead of animating.
- Stop re-rendering the whole message list when unrelated header state changes. The list is now a memoized component with stable Virtuoso callbacks and components. Measured idle re-render work dropped from 65 ms to 3 ms per 5 seconds on a 33,161-message conversation.

### Tests
- Add `sidecar/test-chat-layout-scroll.mjs`. It requires every direct child of the app grid to have a grid area or fixed position, keeps the banners inside the chat, and guards the list structure against smooth scrolling. It fails on v0.7.48 source (3/16) and passes on this release (16/16).

## [0.7.48] - 2026-10-15

### Added
- Connect the REA (Reverse Engineer Anything) MCP server only to opted-in project conversations. It needs all of the following: the new "REA reverse-engineering tools" toggle, project mode, "Use REA" in the folder profile, and the pinned rea-agents 6.5.0 install under `~/.kda/tools/rea`. Other conversations get no REA tools and pay no context cost.
- Inject REA per turn through the Claude CLI `--mcp-config` and per thread through the Codex app-server `thread/start`/`thread/resume` config. REA's global setup, which edits `~/.claude.json`, `~/.codex/config.toml` and Gemini settings, is not used. Gemini CLI is not supported.
- Use REA's compact input and disabled output schema profiles. In a local measurement, tool schema size dropped from 3.09 MB to 215 KB.
- Block the 59 runtime, instrumentation, device-control and annotation-writing REA tools by default. They are opened per folder with "Allow runtime tools".
- Show the REA install and pinned-version status in Settings.

### Tests
- Add `sidecar/test-rea-mcp.mjs`, which checks the activation conditions, version and Node checks, the runtime-tool block, injection formats, source wiring, and bridge config pass-through with a mock app-server.

## [0.7.47] - 2026-10-14

### Fixed
- Show task-watch waiting notices only in their own conversation, so unrelated projects no longer fill the current chat.
- Let the user dismiss the current notice without changing or deleting the watched job. The same item stays hidden after restart; a new waiting reason is shown again.

### Tests
- Cover conversation filtering, dismissal, and new-reason visibility. Frontend build and full release gate pass.

## [0.7.46] - 2026-10-13

### Fixed
- Recover task-watch turns from transient capacity or connection failures with a bounded retry schedule. Preserve explicit user stops and approvals, and hold uncertain interrupted turns for review.
- Recheck completion files and producer processes before retrying. Replay a saved final response after a restart without calling the model again.
- Show why a watched conversation is waiting or held, including missing completion, active producer, and retry backoff.
- Improve memory recall for technical filenames while requiring a matching document body. The local golden set improved from 9/13 to 12/13.

### Tests
- Cover retry decisions, marker and conversation state, final-response replay, and live producer checks. Full release gate: 11 PASS, 0 FAIL.

## [0.7.45] - 2026-10-07

### Added
- Launch long-running jobs from task-watch markers. A `run` block (`exe`/`args[]`/`cwd`/`env`/`stdoutLog`/`startAt`) makes KDA spawn the job itself with `DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW`, record `pid`/`startedAt`/`spawnMode`, then hand off to the existing watch logic. Trigger, launch and completion now live in one marker, replacing the Windows Task Scheduler dependency. Arguments are passed as an array — never interpolated into a shell string.
- Fall back to a non-breakaway spawn when the job forbids breakaway, and record which path was used in the marker and the log.

### Fixed
- Accept markers that carry a UTF-8 BOM. `serde_json::from_str` rejected them, so 9 of 12 stale markers were skipped in silence for 43–78 days. Applied on both the scan and the claim/ack paths.
- Quarantine unparseable markers into `~/.kda/task-watch/invalid/` and log `MARKER-INVALID` instead of skipping them forever.
- Measure `timeoutMs` from `run.startedAt` when a run exists. With `createdAt` as the base, a scheduled `startAt` burned the timeout before the job ever started.
- Refuse to launch when the watched `.done` already exists, and carry the warning into the injected turn; otherwise an unexecuted job reports as complete.
- Rotate `schedule-heartbeat.log` and `task-watch.log` at 5 MB, keeping 3 generations. The former had no rotation and reached 7 MB / 76,902 lines. Existing logs are rolled to `.1`, never deleted.
- Guard against duplicate launches with an atomic `launch.lock`, a `run.startedAt` precondition, and quarantine on write-back failure. Report `RUN-ORPHAN` when the pid is gone without a `.done` instead of relaunching.

### Tests
- Cover BOM tolerance (with a positive control proving the stock parser fails), future `startAt`, timeout base switching, pre-existing `.done`, relaunch refusal, shell-oneliner rejection, and log rotation.
- Spawn a real process and assert the child's artifact and captured stdout. This positive control found that console-less `cmd` builtins write no stdout, so stdout capture is verified with a real executable.

### Verification notes
- Child survival across a job-wide kill was measured outside the app: a `KILL_ON_JOB_CLOSE` job with breakaway denied kills the child (negative control), while the same job with breakaway allowed leaves it running and still producing output.
- Not yet measured: survival when the shipped app itself is force-closed, and whether breakaway succeeds when the spawn originates in KDA's own process rather than a descendant. `spawnMode` in the marker reports which path was taken.

## [0.7.44] - 2026-10-07

### Added
- Show a per-request MCP consent form in the originating Codex conversation. Support flat typed inputs, enums and explicit accept/decline/cancel responses; never submit server defaults automatically.

### Fixed
- Bind elicitation responses to their single-use request token and thread/turn. Reject invalid, expired, resolved or cross-conversation approvals. Keep unsupported URL/nested forms fail-closed while the conversation continues.

### Tests
- Validate schema constraints, token replay, stale context, timeout, command/file approval coexistence, and consecutive offline sidecar turns. Verify rendered form interactions separately from installed GUI validation.

## [0.7.43] - 2026-10-03

### Fixed
- Decline unsupported Codex MCP form/URL elicitation with the protocol's `action`/`content` response instead of terminating the turn. Show a notice in the originating conversation; never infer consent or submit form defaults.

### Tests
- Cover form, URL, extended form, missing/stale context, malformed input, numeric/string request IDs, and concurrent command/file approvals. Run offline built-sidecar continuation and conversation-routing checks in the post-build release gate.

## [0.7.42] - 2026-10-02

### Fixed
- Keep live Codex protocol probes outside the automated release regression gate; retain them for manual checks.
- Verify GPT-6 model forwarding through the app-server bridge in the static regression test.

## [0.7.41] - 2026-10-02

### Fixed
- Route Codex app-server approval requests to the active KDA conversation. Accept or decline applies to one thread, turn, item, and token; timeout declines.
- Make PowerShell 5.1 preflight interpret Cargo warnings without a false failure.

### Tests
- Mock accept/decline/stale-item checks; real Codex isolated WhatIf accept and decline; frontend, sidecar, and Rust preflight.

## [0.7.40] - 2026-10-02

### Added
- Codex 모델 자동/수동 선택 모드. 자동 모드는 요청마다 GPT-6 Luna, Sol, Astra와 추론 강도를 골라 전송하며, 대화에 저장된 이전 모델도 고정하지 않는다.

### Tests
- 자동 선택 규칙과 직접 입력, 텔레그램, 예약, 작업 감시, 재시도 전송 경로를 검증한다.

## [0.7.39] - 2026-09-28

### Fixed
- Task-watch runs ready work from separate conversations concurrently (up to three), while keeping one active turn per conversation. Deferred markers retry after the owner turn finishes.

### Tests
- Installed-app diagnostic: two conversations fired together; a second marker for one conversation deferred, then retried and ACKed.

## [0.7.38] - 2026-09-28

### Fixed
- task-watch에서 앞선 완료 요청이 `conversation-busy`로 보류되면 뒤의 준비된 요청까지 막히던 문제를 수정했다. 보류된 요청을 건너뛰어 다음 요청을 찾되, 한 주기에는 한 건만 예약한다.

## [0.7.37] - 2026-09-23

### Fixed
- **"관련 함정 자동 주입"이 사실상 작동하지 않던 문제를 고쳤다.** 지금까지 매 턴 붙던 함정들은 지금 하는 일과 관련된 것이 아니라 우연히 걸린 것들이었다. 골든셋 8가지 상황(13항목)으로 재보니 **적중 0%** 였다.
  - 원인은 매칭 대상이었다. 함정 540개 중 키워드가 따로 적힌 것은 **8개(1.5%)** 뿐이고 나머지는 파일 이름의 영문 토막만으로 찾고 있었다. K는 한국어로 지시하므로("5080 꺼줘", "릴리즈 진행하자") 영문 토막과는 영원히 겹치지 않는다.
  - 이제 **함정 본문 전체**를 찾기 대상으로 삼는다. 모든 함정은 증상과 회피책이 한국어로 적혀 있어서, 파일 540개를 손으로 고치지 않고도 한국어로 찾을 수 있게 됐다. 같은 골든셋에서 **92.3%** 로 올라갔다.

### Added
- **직전에 무슨 작업을 했는지도 근거로 쓴다.** "추천대로", "진행해" 처럼 내용어가 없는 짧은 지시에는 찾을 단서가 없었다. 이제 바로 앞 턴의 도구 호출과 그 인자(예: `git commit`, `npm run build`)를 함께 보고 관련 함정을 찾는다. 도구의 **출력**은 쓰지 않는다 — 로그가 길고 잡음이 많아 오히려 엉뚱한 함정을 끌어올린다.
- **관련 함정을 2단으로 보여준다.** 회피책 본문은 상위 4건만 넣고, 그다음 45건은 `이름 — 한 줄` 목록으로 넓게 알린다. 본문 개수만 늘리는 것보다 같은 분량에서 훨씬 적게 놓친다. 목록에 뜬 항목은 실제로 그 작업을 하기 전에 해당 파일을 직접 열어보도록 안내한다.

### Changed
- 관련 함정으로 이미 보여준 항목은 아래 전체 함정 목록에서 **중복 제거**한다. 빠진 개수와 "위에 이미 나와 있어 뺐다"는 사실을 함께 표시해, 목록에 없다고 없어진 것으로 오해하지 않게 했다.
- 모델 선택의 Claude Opus 5.5(0.7.36에서 추가)가 이번 릴리즈로 처음 배포된다.

### Added (모델)
- Codex(ChatGPT 구독) 모델 선택에 **GPT-6 Sol**과 **GPT-6 Luna**를 추가했다. Sol은 복잡한 코딩·에이전트 작업, Luna는 가볍고 양 많은 작업용이다.
  - 슬러그는 추측하지 않고 실제 호출로 확정했다. `gpt-6-sol`·`gpt-6-luna` 모두 응답 정상(종료코드 0), 존재하지 않는 모델을 넣은 대조군은 거부되는 것까지 확인했다.
  - ⚠ **Codex CLI 0.156.0 이상**에서만 쓸 수 있다. 그보다 낮으면 서버가 거부하는데, 그 에러 문구가 **존재하지 않는 모델을 넣었을 때와 글자까지 똑같다** — 그래서 "없는 모델"로 오판하기 쉽다. 목록 라벨에 필요 버전을 적어 뒀다.
  - 이 PC의 Codex CLI는 0.154.0 → **0.157.1**로 올려 실제 호출까지 확인했다. 다른 PC에서 쓰려면 그쪽 CLI 버전도 0.156 이상인지 확인해야 한다.
  - 별도 유료 API 키를 쓰는 OpenAI REST 경로에는 **넣지 않았다.** 그 경로는 확인할 키가 없어 실호출로 검증하지 못했고, 확인 못 한 걸 목록에 올리면 골랐을 때 원인 모를 오류만 보게 된다.

### Tests
- 관련도 회상 회귀 테스트를 새로 만들었다. 테스트가 로직을 **다시 구현하지 않고 앱이 쓰는 코드를 그대로 가져다 쓴다** — 앱만 고치고 테스트 사본을 방치해 서로 다른 값을 재던 사고(0.7.36에서 실제로 발생)를 구조적으로 막는다.
- 이 테스트가 헛돌지 않는다는 증거로 **음성 대조**를 넣었다. 옛 방식으로 채점하면 기준에 **미달해야** 통과이고, 목록 개수를 45→5로 줄이면 검사가 **실제로 실패**한다.

## [0.7.36] - 2026-09-16

### Added
- 모델 선택에 **Claude Opus 5.5**를 추가했다. Claude Code(Max 구독)와 Claude API(직접) 양쪽 목록 맨 위에 나온다.
  - ⚠ Max 구독 경로는 **Claude Code CLI 2.1.280 이상**이 필요하다. 그보다 낮으면 이 모델을 고를 때 서버가 "이 버전은 해당 모델을 지원하지 않는다"는 오류를 돌려준다(현재 이 PC는 2.1.206). 터미널에서 `claude update` 로 올린 뒤 쓰면 된다.
  - Claude API(직접 호출) 목록의 Opus 5.5는 아직 실제 호출로 확인하지 않았다. 키가 있어야 확인할 수 있어 이번에는 확인하지 못했다.

### Fixed
- 컨텍스트 사용률 표시의 분모를 검사하는 테스트가 **실제 앱과 다른 값을 재고 있던 문제**를 고쳤다. Opus 5와 Opus 4.8을 앱에만 추가하고 테스트 쪽 사본을 함께 고치지 않아, 테스트는 두 모델을 200K로 계산하고 앱은 1M으로 계산하고 있었다. 이제 같은 목록을 보며, 모델이 늘어날 때 한쪽만 고치면 테스트가 실패해 바로 드러난다.

## [0.7.35] - 2026-09-15

### Added
- ChatGPT를 브라우저 창으로 직접 쓰는 `chatgpt-web` provider를 추가했다. API 키도 CLI도 쓰지 않고 KDA가 소유한 WebView2 창의 ChatGPT 로그인 세션만 사용한다. 대화별로 창 하나를 쓰고, 전송 뒤에는 창을 숨긴 채 응답을 받아오며, 턴이 끝나면 창을 닫아 자리를 돌려준다. 동시 창은 5개까지이고 초과 요청은 창을 만들지 않고 거부한다.
- Settings의 provider 목록과 대화별 provider 고정 목록에 "ChatGPT (브라우저)"를 넣었다. 키 입력란이 없고, 이 provider에서는 API 키를 조회조차 하지 않는다.

### Changed
- 텍스트 전용 경로다. 도구(MCP)·첨부·모델 선택·추론 강도는 아직 지원하지 않으며, 지원하지 않는 요청은 조용히 무시하지 않고 창을 열기 전에 거부한다. 대화는 매번 임시 대화로 열려 ChatGPT 기록에 남지 않고 이어붙지도 않는다.
- 도구 권한이 열려 있는 대화에서 이 provider로 보내면, 이번 턴의 도구 호출이 0회라는 사실과 적용되지 않는 권한 목록을 채팅에 한 번 알린다. 열려 있다고 거부하지는 않으며 텍스트 대화는 그대로 진행한다. 열린 권한이 없으면 아무 안내도 띄우지 않는다.
- ChatGPT가 도구 호출처럼 생긴 텍스트를 답해도 KDA는 그것을 도구 실행으로 해석하지 않는다. 이 경로가 만들 수 있는 이벤트를 본문·안내·완료·오류 네 가지로 못 박아 도구 실행으로 빠지는 길 자체를 없앴다.
- WebView2 창 제어에 필요한 API 때문에 tauri 의존성을 2.11.5로 고정했다.

### Fixed
- 창을 연 직후의 "아직 확인 못 함" 상태를 로그인 만료로 단정하던 문제를 고쳤다. 쓸 수 있는 상태가 될 때까지 기다린 뒤에만 판정하고, 끝내 측정하지 못하면 만료로 단정하지 않고 그 사실을 그대로 알린다.
- 응답 본문에 "생각 중..." 같은 임시 문구나 내부 안내가 섞이던 문제를 고쳤다. 다음 관측에서 이어지는 것이 확인된 부분만 내보내고, 최종본과 어긋나면 본문에 덧붙이지 않고 실패로 알린다.
- release gate가 `sidecar/test-*.mjs`만 모아 실행해 node:test 형식 테스트가 통째로 빠져 있던 구멍을 막았다. 이제 BrowserHost·provider 테스트도 게이트에서 실제로 실행되고, 실행할 수 없으면 건너뛰지 않고 실패로 막는다.
- 입력창에 파일을 끌어다 놓을 때 "파일을 여기에 놓으세요" 표시가 빠르게 점멸하던 문제를 고쳤다. 안내 오버레이가 스스로 드래그 대상이 되어 표시를 껐다 켰다 반복하던 것과, 입력창·버튼 위를 지날 때마다 표시가 꺼지던 것 두 가지가 원인이었다. 이제 파일이 실제로 영역을 벗어날 때만 사라지고, 창 밖에서 드래그를 놓거나 취소해도 안내가 남지 않는다. 텍스트를 끌 때는 안내가 뜨지 않는다.

## [0.7.34] - 2026-09-10

### Fixed
- 0.7.33 CI가 새 실행 종료 규약과 맞지 않는 검사로 중단되어 설치 asset을 게시하지 못했다. 실패 실행은 `error` 한 번으로 종결되므로 중복 `done`을 요구하던 런타임 검사를 수정했다. 대화 스탬프와 terminal 단일성을 실제 프로세스로 검증하며 테스트 홈을 격리한다.
- 전체 로컬 release gate도 sidecar를 먼저 빌드한 뒤 회귀 검사를 수행한다. 빌드 전 런타임 검사 SKIP이 전체 검증 성공처럼 보이던 순서를 바로잡고 실패 검사 내용을 CI 로그에 출력한다.
- 아래 0.7.33의 대화별 실행 제어·정지·추가 지시·예약 UI를 포함한다. 기존 태그는 유지한다.

## [0.7.33] - 2026-09-10

### Added
- 작업 중 입력을 `추가 지시 · 질문`과 `완료 후 예약`으로 구분하고, 대화별 작업 현황·정지·재개 UI를 추가했다. 추가 지시는 기존 프로세스 종료와 메시지 저장을 확인한 뒤 맥락을 이어받아 실행한다.
- 대화별 FIFO 예약, 입력·첨부 초안 분리, 현재 대화 정지와 전체 정지, 자동 실행 보류를 지원한다.

### Fixed
- CLI의 조기 완료 이벤트나 정지 요청만으로 실행 잠금을 해제하지 않는다. 프로세스·하위 실행 종료를 기다리고, 종료 리스너를 spawn 직후 등록한다.
- 대화·실행 소유권이 다른 이벤트와 메시지 DB 소속 변경을 거부한다. 같은 작업 폴더·엔진 세션의 실행을 직렬화하고, 안전 모드도 실행별로 격리한다.
- 최신 대화별 provider·세션·폴더 지침을 유지하며, 정지 후 세션 저장도 원래 provider에 귀속한다. 무응답·메모리 압력만으로 살아 있는 실행의 잠금을 풀지 않는다.

### Tests
- 실행 제어·메시지 저장 회귀, 실제 Windows 프로세스를 사용하는 모의 CLI 정지 검사, 헤드리스 정적 UI 검사, 기존 provider·폴더 지침·라우팅 회귀를 포함한다.
- 구현 범위와 한계는 [대화별 실행 제어 기록](docs/CONVERSATION-CONTROL-20260910.md)에 기록했다. 프로세스 트리 밖 원격 작업 취소와 재시작 후 예약 복원은 이번 범위에 포함되지 않는다.

## [0.7.32] - 2026-09-10

### Added
- **Codex GPT-6 Astra 지원**: Codex(ChatGPT Plus/Pro OAuth) 모델 선택기에 공식 모델 ID `gpt-6-astra`를 추가했다. Codex CLI를 최신 `0.154.0`으로 갱신했으며, K 계정에서 실제 비대화형 호출이 `ASTRA_OK`로 완료되는 것을 확인했다.

### Tests
- 모델 ID가 Codex 선택기에 존재하고 OpenAI REST 선택기에 잘못 노출되지 않으며, sidecar의 기존 model passthrough가 그대로 적용되는 회귀 검사를 추가했다.
- Clean checkout의 release gate에서 아직 생성 전인 `sidecar/dist/index.js`를 선행 요구하지 않도록 수정했다. source 불변식은 회귀 단계에서, dist 생성과 TypeScript 컴파일은 뒤의 sidecar build 단계에서 각각 검증한다.

## [0.7.31] - 2026-09-08

### Changed
- **pitfall summary 인덱스 렌더링 재설계 — 매 항목 오버헤드 44 → ~14 bytes (Phase 148, `memory_injection_cap_dilutes_pitfall_recall` 근본 대책)**: 기존 `- **[slug]** desc` × N 형식이 항목당 44 bytes 오버헤드였고, 369 항목이 예산 32KB 를 넘겨 매 세션 51개 항목명이 뒤에서부터 잘려나갔다. 이번 세션에서 pitfall summary 인덱스에 슬러그는 있었지만 뒤로 잘려 회피책이 로드되지 않은 함정(`git_archive_autocrlf_changes_frozen_source_hash`) 을 실제로 재발생시켜 20-30분을 낭비한 사례로 문제가 드러났다. 세 가지 재설계: ① prefix 그룹핑 — `cae_*`, `powershell_*` 등 공통 접두사 반복 제거, 그룹 한 줄에 tail 콤마 나열. ② bare slug — markdown bullet/bold/bracket 제거, LLM 은 헤더 문맥으로 인식(시각용 markdown 불필요). ③ mtime 기반 정렬 — 최근 수정된 파일 우선(그룹은 max mtime desc, 그룹 안은 mtime desc), 재발한 함정이 append 되면 자동으로 상단. 예산 fitting 은 desc 축약 단계 후 bare 형식 → misc/그룹 tail 삭제 순으로 개선. 결과 실측(current memory/, 369개): 담김 369/369 (0 잘림), descLimit 40자 유지, 렌더 22,299/22,528 bytes. 매 턴 토큰 ~7,000 → ~5,600 (-20%). 함께 `MEMORY_CONTEXT_HARD_CAP_BYTES = 32 * 1024` → `40 * 1024`, `PITFALL_INDEX_MAX_CHARS = 14 * 1024` → `22 * 1024` 로 앞으로 100+개 함정이 더 늘어도 여유 확보(`sidecar/src/index.ts`).

### Added
- **`sidecar/preview-pitfall-index.mjs` — pitfall 인덱스 렌더 dry-run 도구**: 사이드카를 재시작하지 않고 현재 memory/ 를 실 renderer 와 동일한 로직으로 스캔해 grouped/misc 개수, descLimit, rendered bytes, top preview 를 출력한다. 렌더 최적화 실측 및 미래 인덱스 예산 튜닝 시 재사용(`sidecar/preview-pitfall-index.mjs`).

### Fixed
- **회귀 테스트 재작성 — 새 렌더 형식 검증**: `test-memory-budget.mjs` 의 "② 축약 시 slug 목록은 보존" 검사가 `- **[slug]**` 정규식으로 old 형식만 강제하던 것을 `descLimit = 0; lines = render(0, groups, misc)` 로 갱신. 축약 fallback 시에도 slug 목록이 보존되는지(desc 만 버림) 확인한다. 상수 파싱 (SSOT) 은 그대로라 40KB / 22KB 승격은 산술 불변식으로 자동 재검증됨. 22/22 pass, 실제 인덱스 크기 warn 2건(디스크 정리 유도 목적) 유지(`sidecar/test-memory-budget.mjs`).

## [0.7.30] - 2026-08-31

### Fixed
- **턴이 끝날 때마다 화면에 떠 있던 옛 메시지들의 소속 대화가 통째로 덮어써지던 결함 (Phase 146)**: Phase 145(0.7.27)로 "새 오염"은 막혔지만, 그 뒤 v0.7.29 로 올려 실측하니 **외부에서 원래 대화로 되돌려 놓은 214행 중 27행이 다시 틀어져 있었다**. 되돌아간 27행은 예외 없이 "그 시점에 KDA 에서 열려 있던 대화에서 빼낸" 행이었고, 반대로 그 대화로 **넣은** 행은 한 건도 틀어지지 않았다 — 이 비대칭이 원인을 지목했다. `App.tsx` 의 `done` 핸들러가 턴 종료 시 `setMessages` 콜백 안에서 `const toSave = updated.filter(m => m.role === "assistant" || m.role === "tool")` 로 **이번 턴이 아니라 화면에 렌더된 대화의 스크롤백 전체**를 골라 `queueMessageSave(m)` 를 `convId` 인자 **없이** 불렀다. 인자가 없으면 `activeConversationIdRef.current` 로 폴백하고(Phase 145 가 다른 6곳에서 제거한 바로 그 폴백), `db.ts` 의 `saveMessage` 는 `INSERT OR REPLACE INTO messages (id, conversation_id, …)` 라 **행의 `conversation_id` 를 통째로 다시 쓴다**. 결과적으로 턴이 하나 끝날 때마다 그 화면의 모든 옛 행이 현재 대화 소유로 재선언됐다 — 오래 열어둔 대화창이 다른 대화의 행을 계속 흡수하는 구조였다. 세 가지를 고쳤다. ⓐ 저장 대상을 **이번 턴이 소유한 메시지**로 한정한다(`{turnId}` / `{turnId}-tool-*` / `{turnId}-orch-*` / `{turnId}#*`). 스트리밍 경로가 이미 `convForTurn` 을 명시해 저장하므로 이 블록은 안전망일 뿐, 좁혀도 손실이 없다. ⓑ 그 저장이 `queueMessageSave(m, convForTurn)` 으로 턴의 대화를 **명시**한다. ⓒ 남아 있던 폴백 2곳(`ask_user_question` placeholder 저장, K 답을 ToolMessage 에 박는 `patchAskToolMessageOutput`)도 정리했다 — 후자는 K 가 답할 때쯤이면 그 턴이 이미 `done` 이라 매핑이 지워져 있으므로, **질문이 뜬 시점의 대화 id 를 `askUserQuestionStateRef` 에 굳혀** 두고 넘긴다(`src/App.tsx`).

### Added
- **`test-conv-routing.mjs` F그룹 7건 — "턴 종료 후 남의 대화 행이 재기록되지 않음"**: `queueMessageSave` 호출 중 대화 id 를 넘기지 않는 곳이 **0곳**인지 세는 구조적 불변식(한 곳만 빠져도 그 경로로 오염이 재발한다), `done` 저장 대상이 턴 소유로 한정됐는지, ask 경로가 대화 id 를 보관·전달하는지를 못박는다. F⑦ 은 정적 검사에 그치지 않고 `App.tsx` 소스에서 **실제 소유 판정식을 추출해 실행**한다 — 내 턴 4종(앵커·tool·orch·sub-turn)을 채택하고 남의 턴 4종(다른 UUID, 접두사만 겹치는 짧은 id 등)을 거부하는지 확인. 수정을 되돌리면 F① ~ F⑦ 7건이 전부 실패하는 것으로 탐지력을 확인했다(변이 검증). 회귀 총계 269/269, 게이트 9 PASS/0 FAIL.

## [0.7.29] - 2026-08-31

### Fixed
- **v0.7.28 릴리스 빌드가 CI 에서 실패하던 문제 — 게이트 스텝 배치 오류**: 0.7.28 에서 새로 넣은 `Release gate (post-build)` 단계가 실패해(run 33349195969) 서명 빌드 이하가 전부 skipped 됐다. 0.7.28 의 수정 자체는 의도대로 동작했다 — 빌드 전 게이트는 A그룹을 SKIP 하고 0.08초, 빌드 후 게이트는 sidecar 를 실제 spawn 해 10.0초가 걸렸다. 문제는 **다른 테스트**였다: `test-single-flight.mjs` 는 `sidecar/node_modules/tsx/dist/cli.mjs`(devDependency)를 spawn 하는데, 새 게이트를 `Build sidecar` 스텝 **뒤**에 붙이는 바람에 그 스텝 마지막의 `npm prune --omit=dev` 가 tsx 를 지운 뒤에 실행돼 `MODULE_NOT_FOUND` 로 죽었다. 즉 이 게이트는 "dist 있음(빌드 후) **그리고** dev 의존성 있음(prune 전)" 구간에서만 성립하는데 그 구간 밖에 배치했다. `Build sidecar` 를 **빌드 / 게이트 / prune 3개 스텝으로 분리**해 게이트를 prune 앞으로 옮겼다. 커버리지 손실 0, 번들 다이어트(Phase 120)도 그대로 유지된다. 스텝이 쪼개져 `npm ci` 실패가 pwsh 블록 안에서 묻히던 위험도 줄었다(`.github/workflows/release.yml`).

### Changed
- **`test-conv-routing.mjs` 결과 출력을 `결과: N/N 통과` 형식으로 변경**: `release-gate.mjs` 는 이 형식일 때만 로그에 건수를 찍고 아니면 "통과"로만 접는다. 그 탓에 0.7.28 CI 로그만 봐서는 A그룹이 SKIP 됐는지 실측됐는지 숫자로 확인할 수 없었다(수행 시간 10.0초로 간접 추정해야 했다). 이제 SKIP 이면 23/23, 런타임 실측이면 29/29 가 로그에 그대로 남는다(`sidecar/test-conv-routing.mjs`).

## [0.7.28] - 2026-08-31

### Fixed
- **v0.7.27 릴리스 빌드가 CI 에서 실패하던 문제**: 0.7.27 태그의 GitHub Actions Release 워크플로가 `Release gate (fast)` 단계에서 53초 만에 중단돼 서명 빌드와 릴리스 에셋이 전혀 생성되지 않았다. 원인은 0.7.27 에서 추가한 `sidecar/test-conv-routing.mjs` 였다. 이 테스트의 A그룹 6건은 **빌드된 `sidecar/dist/index.js` 를 실제로 spawn** 해 `conversation_id` 스탬프를 왕복 측정하는 환경 의존 검사인데, 워크플로에서 fast 게이트는 `Build sidecar` 보다 **먼저** 돌기 때문에 깨끗한 체크아웃에는 dist 가 없어 하드 FAIL 이 됐다(로컬은 dist 가 이미 있어 29/29 통과했으므로 드러나지 않았다). `release-gate.mjs` 는 이미 같은 함정을 `ENV_DEPENDENT_TESTS`(test-headless-mcp.mjs)로 다루고 있었는데, 새 테스트가 그 분류를 선언하지 않은 것이 실수였다. dist 가 없으면 A그룹만 **SKIP** 하도록 바꿔 정적 검사 23건은 CI 에서 그대로 유지한다(`sidecar/test-conv-routing.mjs`).

### Changed
- **CI 에서 런타임 검사 그룹도 실제로 측정하도록 게이트를 2회 실행**: SKIP 만 하면 A그룹이 CI 에서 영영 돌지 않아 "통과했지만 아무것도 재지 않은" 게이트가 된다(`pitfall_vacuous_gates_and_substring_state_checks` 계열). `Build sidecar` 직후에 `release:gate:fast` 를 한 번 더 실행해, 빌드 전에는 정적 검사로 빠르게 실패하고 빌드 후에는 런타임 왕복까지 실측한다. `--fast` 라 cargo/프론트 빌드는 여전히 tauri-action 이 담당한다(`.github/workflows/release.yml`).

## [0.7.27] - 2026-08-31

### Fixed
- **대화창 오염 — 긴 턴의 응답이 다른 대화창에 저장되던 결함 (Phase 145)**: 대화창 2개를 번갈아 쓰면 한쪽에서 시작한 턴의 답변이 다른 쪽에 나타났다. `conversations.db` 3,679턴 전수 스캔에서 **11건**을 확인했고 **전부 12분 이상 걸린 턴**이었다(81/68/63/62/61/42/40/17/15/14/12분, 최근 사례 2026-08-31). 인과는 3단이었다. ① 라우팅 진실이 프론트엔드 휘발성 메모리(`App.tsx` 의 `turnToConvMap` useRef)에만 있었다 — sidecar 는 `msg.conversation_id` 를 알고 자식 프로세스 env 로 넘기기까지 하면서 정작 되돌아오는 이벤트에는 싣지 않았다. ② dead-stream 워치독이 `turnToConvMap.current.clear()` 로 매핑을 **통째로** 지웠다. 판단 기준인 `idleMs` 는 "sidecar 이벤트가 없던 시간"이라, 도구 하나에 12분 넘게 머문 **정상 턴**(영상 렌더링 21분 32초, CAE 빌드, OCR 등)도 무이벤트로 보여 살아 있는 턴의 매핑까지 삭제됐다. ③ 맵 miss 시 7곳이 `?? activeConversationIdRef.current` 로 폴백했고, `queueMessageSave(msg, convForTurn)` 이 **K 가 그때 보고 있던 대화에 영구 저장**했다 — 화면만의 문제가 아니라 재시작 후에도 남는 DB 오염이었다. 세 고리를 각각 끊었다. ⓐ sidecar 의 `rawEmit()` 단일 지점에서 **모든 이벤트에 `conversation_id` 를 스탬프**한다(등록은 `handleUserMessage`/`handleOrchestrateMessage` 초입, 해제는 provider 4경로 `finally` 에서 5분 유예 — 늦게 도착하는 이벤트를 보호하고 타이머는 `unref`). 오케스트레이션 sub-turn(`{mainId}#{engine}`)은 main turn 의 대화로 귀속한다. 추가 필드라 프로토콜 호환은 유지된다. ⓑ 프론트는 `resolveEventConv(ev)` = `ev.conversation_id` → `turnToConvMap` → **null** 순으로 해석하고, **활성 대화 폴백을 전부 제거**했다 — 귀속을 모르면 저장하지 않고 경고 후 drop 한다(done/error 는 입력 잠금만 해제해 안전한 방향으로 실패). ⓒ 워치독 2곳의 일괄 `clear()` 를 삭제하고 500개 상한으로 증가만 억제했다(12분 강제 잠금해제 기능 자체는 유지). (`sidecar/src/index.ts`, `src/App.tsx`, `src/types.ts`)

### Added
- **`sidecar/test-conv-routing.mjs` 회귀 테스트 (29건)**: 소스 패턴 검사만으로는 "코드가 있다"까지만 증명되므로, 스탬프 검증 6건은 **실제로 sidecar 프로세스를 띄워 stdin/stdout 을 왕복**시켜 측정한다(API 키 없는 REST provider 로 턴을 보내면 외부 CLI 없이 즉시 error+done 이 나오는 성질을 이용). 턴의 모든 이벤트에 스탬프가 찍히는지, `done`/`error` 에도 찍히는지, `conversation_id` 가 없는 턴에는 **지어내지 않는지**, 턴 간 누수가 없는지를 확인한다. 나머지는 폴백 잔존 0곳·워치독 `clear()` 잔존 0곳 등 회귀 불변식.
- **`scripts/detect-conv-contamination.mjs` 상시 탐지기**: 한 turn 에서 나온 행(`{turnId}`, `{turnId}-tool-*`, `{turnId}-orch-*`)이 2개 이상 대화에 걸쳐 있으면 오염으로 판정한다. 정상 동작에서는 나올 수 없는 신호라 오탐이 거의 없다. **읽기 전용** — 원본 DB 를 열지 않고 임시 사본을 떠서 조회하며 절대 수정하지 않는다. `--days N` / `--all` / `--json`, 종료 코드 0=정상 / 3=검출 / 1=실패. 이 PC 에 `sqlite3` CLI 가 없어 Node 22 내장 `node:sqlite` 를 쓴다. 이미 오염된 과거 행의 재귀속은 자동으로 하지 않는다.

## [0.7.26] - 2026-08-24

### Fixed
- **같은 대화의 작업창이 두 개씩 실행되던 race condition**: React state 갱신 전에 연속 입력·자동 주입이 겹치면 동일 `conversationId`에서 root turn 두 개가 시작될 수 있던 문제를 수정했다. frontend에 동기식 `conversationId → turnId owner` gate를 두고 직접 입력, 텔레그램, 예약, task-watch, 중단 재시도, 대화 압축 경로를 모두 통과시키며, 늦게 도착한 이전 turn의 `done/error`가 새 owner를 해제하지 못하게 했다.
- **sidecar 방어 계층 추가**: frontend race가 다시 생겨도 sidecar가 동일 대화의 두 번째 root turn 자식 프로세스를 생성하지 않도록 차단한다. `done`, `error`, `interrupt`에서 정확한 turn owner만 해제한다.

### Added
- **single-flight 회귀 테스트**: 같은 대화 중복 차단, 다른 대화 병렬 허용, stale completion owner 보존, frontend 6개 진입 경로 및 sidecar root dispatch 배선을 검증한다.

## [0.7.25] - 2026-08-20

### Fixed
- **메모리 주입 예산 버그 — 매 턴 33~37개 메모리 섹션이 통째로 생략되던 결함**: `<memory_context>` 는 32KB(`MEMORY_CONTEXT_HARD_CAP_BYTES`) 안에서 조립되는데, `lee-profile` 과 `pitfall summary` 인덱스는 "절대 drop 되지 않는 fixed 블록"이면서 길이 제한이 없었다. `pitfall_*.md` 가 177개로 늘자 인덱스만 26,507자를 먹고 lee-profile(3,999자)과 합쳐 cap 의 93%를 점유했고, 나머지 droppable 섹션 전부가 쓸 수 있는 예산은 **1,562자**뿐이었다. 그 결과 Phase 142 가 도입한 "현재 메시지와 매치된 함정의 **본문(회피책)** 주입"(본문 하나가 2~16KB)이 **구조적으로 단 한 번도 발동하지 못했다** — 회상을 강화하려고 만든 기능이, 기록이 늘어날수록 더 확실히 죽는 역설이었다. 네 가지로 막았다. ① pitfall 요약 트림을 200자 → 110자로 줄이고, 예산 초과 시 90/70/55/40/30 단계로 자동 축약한다(축약해도 slug 목록은 끝까지 보존 — LLM 이 해당 파일을 직접 read 할 수 있어야 하므로). ② pitfall 인덱스에 자체 예산(`PITFALL_INDEX_MAX_CHARS`)을 주고, 그 값을 `MEMORY_ENTRIES_MIN_BUDGET`(12KB)에서 역산해 droppable 섹션 몫을 구조적으로 보장한다. ③ greedy 배분 루프가 `MEMORY_TRIGGERED_RESERVE_MAX`(10KB)만큼 TRIGGERED 몫을 선점해, CORE 섹션이 커져도 관련 함정 본문이 밀려나지 않는다. ④ triggered 본문에 6,000자 상한을 둬, 43KB 짜리 통합 MASTER 가 매치돼도 통째 drop 되는 대신 잘려서라도 주입되고 꼬리에 원문 read 안내가 붙는다. (`sidecar/src/index.ts`)

### Added
- **`sidecar/test-memory-budget.mjs` 회귀 테스트**: 예산 상수를 `src/index.ts` 에서 파싱해(중복 정의 없음) 산술 불변식을 검증하고, 실제 `~/.kda/memory` 데이터로 fixed 블록 이후 남는 예산이 최소치 이상인지 확인한다. fixed 블록이 다시 cap 을 잠식하면 FAIL 로 릴리즈를 막는다. `release-gate.mjs` 가 자동 수집한다.

### Notes
- 코드 수정과 별개로 데이터도 정리했다. 기존 MASTER 를 보유한 9개 family 의 개별 pitfall 67개를 MASTER 인덱스로 흡수하고 원문은 `~/.kda/memory/archive/` 로 옮겼다(파일 177 → 110개). description 이 없어 안내문만 차지하던 5개 파일에도 요약을 채웠다. 결과적으로 fixed 블록 30,506자 → 18,785자, 나머지 섹션 예산 1,562자 → 13,322자.

## [0.7.24] - 2026-08-20

### Fixed
- **업데이트 버튼이 두 번째 설치본을 만들고 관리자 권한을 요구하던 결함**: `bundle.targets` 가 `["msi","nsis"]` 라 릴리즈마다 설치본이 두 종류 나왔다. MSI 는 항상 per-machine(`C:\Program Files`), NSIS 는 `installMode=currentUser`(`%LOCALAPPDATA%`) 라 설치 위치 자체가 다르다. 그런데 tauri-action 이 만드는 `latest.json` 의 기본 플랫폼 키 `windows-x86_64` 는 MSI 를 가리키고, `Settings.tsx` / `UpdateChecker.tsx` 는 `check()` 를 타깃 인자 없이 호출한다. 그 결과 `setup.exe` 로 설치한 PC 에서 업데이트를 누르면 기존 per-user 설치본은 구버전 그대로 남고, `C:\Program Files` 에 두 번째 설치본이 새로 깔리며, per-machine 이라 UAC 까지 떴다(2026-08-20 실제 재현). `bundle.targets` 에서 `"msi"` 를 제거해 `windows-x86_64` 가 `setup.exe` 로 해석되게 했다 — per-user 제자리 갱신, 관리자 권한 불필요. `windows.wix` 블록은 향후 복구 대비로 남겨뒀다(targets 에 없으면 미사용). (`src-tauri/tauri.conf.json`)

### Notes
- 설치본이 갈라졌던 PC 는 이번 버전으로 올린 뒤 `C:\Program Files` 쪽 MSI 설치본을 제거하면 된다. 대화 DB 는 설치 경로가 아니라 `data-pointer.txt`(없으면 `~/.kda`)가 결정하므로 설치본 정리로 유실되지 않는다.

---

## [0.7.23] - 2026-08-20

### Fixed
- **Claude Code 로그인 버튼이 OAuth 브라우저를 열지 못하던 결함**: 구 서브커맨드 `claude login` 은 최신 CLI 에서 브라우저를 띄우지 않는다 → `claude auth login` 으로 교정. 또한 `claude` 가 PATH 에 없는 실제 환경이 존재해, `%APPDATA%\npm\claude.cmd` 와 `@anthropic-ai/claude-code/bin/claude.exe` 를 절대경로로 먼저 해석한 뒤 PATH 로 폴백하도록 했다. 경로에 공백이 있으면 `cmd` 인자가 쪼개지므로 `raw_arg` 로 커맨드라인을 직접 구성한다. (`src-tauri/src/lib.rs`, `src/components/Settings.tsx`)
- **task-watch 가 sidecar 재시작 뒤 영구히 멈추던 결함**: sidecar node 가 turn 도중 재시작하면 `done`/`error` 이벤트가 유실되고, `taskWatchTurnsRef` 에 남은 좀비 항목이 하트비트를 영구히 busy 로 만들어 이후 모든 마커가 로그조차 남기지 않고 발화하지 않았다. turn 별 `lastActivityAt` 을 기록하고 완전 무음이 15분을 넘긴 항목만 좀비로 판정해 `task_watch_release` 로 마커를 반환한다(다음 틱에 재시도). 경과시간이 아닌 **무음 지속시간** 기준이라 정상적인 장기 turn 은 회수되지 않는다. (`src/App.tsx`)

---

## [0.7.22] - 2026-08-18

### Fixed
- **자동 주입 turn 이 폴더 프로젝트 지침(권한 경계)을 통째로 못 받던 결함**: 폴더 지침(`folderSystemPrompt`)·프로젝트 프로필·폴더 첨부 결정 로직이 `handleSendMessage` 안에만 인라인으로 있었다. 그래서 **사람이 직접 입력한 turn 만** 지침을 받았고, 자동 주입 4경로(task-watch·텔레그램·예약/remote trigger·resume 재시도)는 지침 없이 실행됐다 — 에러도 경고도 없이 조용히. 실제 피해(2026-08-18, cae-automation): task-watch 로 주입한 실행자 turn 이 폴더의 권한 경계(수정 금지 경로, git 금지 목록, 판정 권한 없음)를 못 받아 그 turn 이 무권한 상태로 굴러갔다. 회피책은 "프롬프트에 경계를 손으로 매번 동봉" 이었고 한 번만 빠뜨려도 재발하는 구조였다. 이제 결정 로직을 DOM/React/Tauri/DB 비의존 순수 모듈 `src/folderContext.ts` 한 곳으로 모으고, 5개 send 경로가 전부 `buildFolderContext(convId)` 를 거치게 배선했다. 지침과 프로필은 **경로를 가리지 않고 매 turn** 실린다.
- **주입 turn 이 화면에 없는 대화를 겨냥해도 지침을 찾는다**: 폴더 상태를 in-memory `conversations` state 가 아니라 DB(`getConversationFolderState`)에서 읽는다. 자동 주입은 열려 있지 않은 대화로도 나가므로 state 조회로는 폴더를 못 찾는 경우가 있었다.
- **지침 로드 실패가 turn 자체를 죽이지 않는다**: 폴더/DB 조회가 어떤 이유로 실패해도 빈 컨텍스트로 폴백하고 turn 은 계속 나간다(경고 로그만). 첨부는 파일 읽기라 비용·실패 위험이 있어, sentinel 을 갱신할 수 없는 자동 주입 경로는 지침만 싣고 첨부는 싣지 않는다(토큰 절약, 기존 동작 보존).

### Changed
- task-watch FIRE 로그에 `folderInstructions=yes|no` 를 기록한다. 같은 결함이 재발하면 증상이 아니라 로그 한 줄로 즉시 판별된다.

### Tests
- `sidecar/test-folder-instructions.mjs` 추가 (48 assertions). 정적 배선 검사에 더해 **행위 테스트**(`sidecar/folderContextBehavior.mjs`, 21 assertions)를 spawn 해 `src/folderContext.ts` 를 실제 import 하고, 사고를 그대로 재현한 픽스처(지침 안에 권한 경계 문구)로 **첨부 비허용(=자동 주입) 옵션에서도 권한 경계가 실리는지**를 확인한다. 5개 send 경로 개별 확인, `getFolderById` 인라인 재유입 감시, `[A0]` 로더 런타임 비의존 잠금(node 20 CI 대응)을 포함한다. 실제로 task-watch 경로에서 `folderSystemPrompt` 한 줄을 빼는 뮤테이션으로 ❌ 가 뜨는 것을 확인했다(47/48).

## [0.7.21] - 2026-08-18

### Added
- **대화별 엔진(provider) 고정 — Claude 와 Codex 동시 사용**: 종전엔 provider 가 전역 토글(`localStorage.kda_active_provider`) 하나뿐이라 "대화 A 는 Claude, 대화 B 는 Codex" 가 원천적으로 불가능했다. 동시에 두 대화를 돌리려면 매 turn 마다 토글을 바꿔야 했고, 텔레그램·예약·task-watch 처럼 **사람이 없는 시점에 나가는 turn** 은 "그 순간 전역에 켜져 있던" 엔진으로 실행되는 오배송이 났다. 이제 `conversations` 테이블에 `provider`/`model` 컬럼을 두고, 대화 목록의 컨텍스트 메뉴 `🤖 엔진: …` 에서 대화별로 엔진을 고정한다. **NULL 은 "전역 따름"** 으로 기존 동작을 100% 보존하며, 고정된 대화에만 배지가 표시돼 폴백 상태가 눈에 보인다. 결정 로직은 DOM/React 비의존 순수 모듈 `src/providerResolve.ts` 한 곳으로 모아, 5개 send 경로(직접 입력·텔레그램·예약·task-watch·resume 재시도)가 전부 `buildSendSettings(convId)` 를 거치게 배선했다. 확정 provider 와 전역 provider 가 다르면 전역 model 을 상속하지 않는다(Claude 모델명이 Codex turn 에 실려 죽는 것을 차단). API 키도 전역이 아니라 **확정된 provider** 기준으로 읽는다.

### Fixed
- **provider 별 세션 id 분리 (`agent_id` 혼선)**: 세션 id 가 `conversations.agent_id` 한 칸에 저장돼, 한 대화를 Claude 로 쓰다 Codex 로 바꾸면 Claude session id 가 Codex resume 에 그대로 넘어가 고아 thread 크래시로 이어졌다. `agent_id_claude`/`agent_id_codex`/`agent_id_gemini` 컬럼을 추가하고, 레거시 `agent_id` 는 **claude 일 때만** 폴백으로 읽는다(마이그레이션 무손실). sidecar 의 done 이벤트는 provider 를 싣지 않으므로 프론트에 `turnProviderMap`(turn id → provider) 을 둬 어느 엔진이 만든 세션인지 확정한 뒤 저장한다.
- **`resume_session_missing` 회복이 백그라운드 turn 에도 적용**: 종전엔 활성 대화가 아니면 에러 핸들러가 조기 return 해, 텔레그램·예약·task-watch 대화는 세션이 깨져도 영원히 자가회복하지 못했다. 이제 회복(해당 provider 컬럼만 NULL 로 비움)이 조기 return 보다 먼저 실행된다.
- **task-watch 오배송 가드 (W3)**: 마커의 `conversationId` 가 지정한 대화의 provider 로 turn 이 나가도록 잠갔다. 라우팅은 이미 대화별이었는데 provider 만 전역이던 불일치를 닫은 것.

### Tests
- **행위 테스트를 런타임 비의존으로 (CI 전용 실패 근본 수정)**: 행위 테스트가 `src/providerResolve.ts` 를 정적 import 했는데, TS 직접 import(타입 스트리핑)는 Node ≥22.6 에만 있다. 로컬(22.x)은 59/59 통과인데 CI(Node 20.18)에선 이 테스트만 죽어 36/37 이 되고 릴리스가 게이트에서 차단됐다. 이제 로더가 2단계다 — ①타입 스트리핑을 지원하면 `.ts` 를 그대로 import, ②미지원 런타임이면 `typescript` 로 transpile 후 import. 어느 쪽이든 검사 대상은 원본 `.ts` 하나뿐이라 사본이 생기지 않으며, Node 20/22 양쪽에서 행위 22개가 **실제로 실행**된다(SKIP 아님). `[A0]` 잠금 검사가 이 폴백 제거와 정적 import 재유입을 차단한다.
- `sidecar/test-conversation-provider.mjs` 추가 (61 assertions). 정적 배선 검사뿐 아니라 **행위 테스트**를 포함한다 — `providerResolveBehavior.mjs` 를 `node --experimental-strip-types` 로 spawn 해 `src/providerResolve.ts` 를 실제 import 하고, **전역 provider 를 대화별 값과 정반대로 세팅한 상태**에서 대화별 값이 이기는지 확인한다(둘이 같으면 no-op 테스트가 되므로). 인자 없는 `buildSendSettings()` 호출 0건, send 경로별 개별 확인, 전역 localStorage 직접 읽기 재유입 감시로 "한 경로만 조용히 전역으로 되돌아가는" 회귀를 잠근다.
## [0.7.20] - 2026-07-27

### Added
- **Claude Opus 5 모델 선택 추가**: 신규 공개된 Opus 5 를 KDA 에이전트 모델로 선택 가능하게 했다. 모델 slug `claude-opus-5` 는 추측하지 않고 실제 Claude Code CLI 호출(`claude --model claude-opus-5 -p` → OK/EXIT 0)로 유효성을 검증했다(`codex_gpt56_model_slug_cli_version` 함정 회피). Claude(Max OAuth) provider 와 Claude API(직접) provider 양쪽 model picker 최상단에 추가하고, context 미터 분모(1M)·상태바 표시명("Opus 5")도 함께 반영. sidecar 는 `--model` 로 값을 그대로 전달(화이트리스트 없음)하므로 별도 변경 불필요. 기본 선택 모델은 기존(Fable 5) 유지 — K 가 Settings 에서 직접 선택.

## [0.7.19] - 2026-07-21

### Fixed
- **task-watch 완료 전달 보장 근본 수정**: v0.7.18은 `KDA_CONVERSATION_ID`를 Claude CLI에만 주입해 Codex/Gemini가 만든 마커는 대상 대화 ID가 비었고, 완료 마커를 turn 주입 전에 삭제해 전송·DB 저장 실패 시 복구할 수 없었다. 이제 conversation ID를 Claude/Codex/Gemini 세 CLI 모두에 전달한다. 발화 마커는 주입 전 durable claim으로 소유권을 기록하고, 사용자 메시지와 최종 assistant 응답이 DB에 저장된 뒤 일치하는 turn만 ACK 삭제한다. 실패는 30초부터 최대 8분까지 exponential backoff로 재시도하며, 앱 중단으로 남은 claim은 10분 뒤 회수한다. 마커의 최초 라우팅 대화 ID도 claim에 보존해 자동 후속 턴에서 다른 대화로 바뀌지 않는다.
- **존재하지 않는 대화 ID 검증 수정**: `getMessages()`는 없는 대화에도 빈 배열을 반환하므로 기존 검사가 모든 ID를 유효하다고 오판했다. 실제 conversations row를 확인하는 `getConversationMetrics()` 기반 검증으로 교체했다.

### Tests
- task-watch wiring 회귀를 35개 불변식으로 확장하고, 실제 `claim → release/backoff → reclaim → ACK` 파일 상태 전이 Rust 테스트를 추가했다.

## [0.7.18] - 2026-07-20

### Fixed
- **task-watch 완료 turn 오배송 수정 (`taskwatch_no_conversationid_misroute`)**: v0.7.17 의 task-watch 가 장기작업 완료 시 turn 을 항상 전용 `⏳ 작업감시` conv 로만 떨궈, 작업을 시작했던 원래 대화창으로 돌아오지 않았다. 감지→발화→주입→완료 메커니즘은 정상이었고(로그 FIRE→DONE 확인), 원인은 설계 갭이었다 — `claude -p` 에이전트는 자기 KDA conversationId 를 알 방법이 없어(turn 요청에 conv id 필드가 없고 conv id 는 프론트에만 존재) 마커의 `conversationId` 를 항상 생략 → 항상 ⏳ 폴백. 이제 프론트가 아는 conversationId 를 turn 파이프라인(App.tsx `send_message` invoke → Rust `send_message` `conversation_id` 파라미터 → sidecar payload)으로 흘려 claude 프로세스에 `KDA_CONVERSATION_ID` env 로 노출한다. 에이전트가 마커에 그 값을 넣으면 완료 turn 이 **원래 대화창으로 정확히 라우팅**된다. conversationId 없는 구형 마커는 여전히 ⏳ 폴백(하위호환). 회귀테스트 `test-task-watch.mjs` 에 라우팅 체인 불변식 5건 추가.

## [0.7.17] - 2026-07-20

### Added
- **장기 분리작업 완료 자동 이어가기 — task-watch (전 대화창 공통)**: KDA 는 Claude 를 `claude -p`(단발성)로 spawn 하므로 에이전트가 턴 안에서 띄운 감시자가 세션 경계에서 죽어(`background_killed_on_session_boundary`), "빌드·OCR 같은 장기 분리작업이 끝나면 에이전트가 혼자 이어가기"가 신뢰성 있게 안 됐다. 이를 조건 기반 하트비트로 해결 — 스케줄러 하트비트(X-4, 시간 기반)의 조건 기반 쌍둥이. 에이전트가 `~/.kda/task-watch/<id>.json` 마커(감시 대상 `.done` 파일 또는 PID, `timeoutMs` 안전망, 깨울 때 주입할 `prompt`, 대상 `conversationId`)를 남기고 턴을 끝내면, KDA 상주 프로세스가 `claude -p` 프로세스와 무관하게 20초 주기로 폴링해 조건 충족 시 해당 대화창에 새 턴을 자동 주입해 에이전트를 깨운다. Rust `task_watch_scan`/`task_watch_clear`/`task_watch_log`(PID 생존은 `OpenProcess`+`WaitForSingleObject`, ISO→epoch 파서는 외부 크레이트 없이 구현), 프론트 하트비트는 마커 삭제→주입 순서로 재발화 폭주를 막고 `taskWatchTurnsRef`/`taskWatchTickBusyRef` 로 동시 1턴·틱 중첩을 차단한다. SYSTEM_PROMPT 에 등록법을 심어 전 대화창에서 사용 가능. 회귀테스트 `sidecar/test-task-watch.mjs` 추가.

## [0.7.16] - 2026-07-10

### Added
- **스트림 끊김/401 자동 회복 (Phase 143)**: 2026-07-10 K 실사고 — 긴 turn 도중 "Reconnecting... 5/5 (stream disconnected before completion: websocket closed by server before response.completed)" 로 turn 이 통째 유실되고 직후 "Failed to authenticate. API Error: 401" 이 여러 turn 연쇄. Claude/Codex CLI 경로 공통으로 stderr 에서 두 패턴을 감지해 **같은 세션 그대로 1회 자동 재시도** (스트림 끊김 3초 / 401 5초 대기 — 토큰 갱신 여유). 구 Phase 61 의 blocklist 방식(멀쩡한 세션까지 영구 차단, v0.7.0 에서 비활성)과 달리 세션을 차단하지 않아 대화 맥락이 그대로 유지된다. 재시도 후에도 401 이면 raw 에러 dump 대신 `codex login`/`claude /login` 재로그인 안내로 변환해 표시. `_streamRetried`/`_authRetried` 가드로 무한 재귀 방지, 재시도 턴은 long_task 중복 등록 안 함. 회귀테스트 `test-stream-auth-retry.mjs` (실사고 문자열 + 오탐 방지 + 구조 불변식 15건) 추가.

## [0.7.15] - 2026-07-10

### Added
- OpenAI GPT-5.6 model picker support: `gpt-5.6`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`.
- Codex model picker support for the GPT-5.6 family.

### Changed
- OpenAI REST default model updated to `gpt-5.6`.
- Context meter fallback updated for GPT-5.6's 1.05M context window.

## [0.7.14] - 2026-06-29

### Added
- **검색증강 함정 주입 (`memory_injection_cap_dilutes_pitfall_recall` 근본 수정)**: 누적 메모리의 `pitfall_*.md` 본문 전체를 32KB cap 에 욱여넣다 대부분 잘려 회피책이 LLM 에 도달하지 못하던 문제(기록이 늘수록 회상이 약해지는 역설)를 구조적으로 해결. 매 턴 메시지와 관련된 함정만 trigger/태그/한글 토큰 매칭으로 골라 상위 N개(기본 8개) 본문 전체를 우선순위 주입한다(`buildTriggeredPitfallEntries`). 나머지는 기존대로 한 줄 요약. 한국어 메시지가 영어 슬러그와 매칭되지 않던 간극도 `extractHangulTokens` 로 description/triggers 의 한글 토큰을 대조해 메움. 함정 개수가 늘어도 회상 품질이 희석되지 않는 구조.

### Fixed
- **고아 claude 프로세스 누적 차단 (`kda_claude_subagent_tree_orphan_happy_path` 근본 수정)**: per-turn 종료 경로엔 이미 tree-kill 이 있었으나, sidecar(node.exe) 자체가 reload·기동타임아웃·heartbeat타임아웃·앱종료(`RunEvent::Exit`)·broken stdout pipe 로 죽을 때는 node.exe 만 죽고 손자 claude.exe 들이 고아로 남아 호스트 메모리가 단조 증가했다. Rust 4개 사이트에서 `SIDECAR_PID` 기반 `taskkill /F /T` 트리킬을 추가하고, sidecar 에 `reapActiveTurns()` 셀프-리퍼(broken pipe·SIGTERM/SIGINT/SIGHUP·process exit)를 더해 어느 경로로 sidecar 가 죽든 claude 손자가 함께 회수되도록 했다. 주기적 청소(KDA-MemReaper) 없이 고아가 구조적으로 불가능.

## [0.7.12] - 2026-06-11

### Added
- Windows system memory watchdog using `GlobalMemoryStatusEx`, exposed through the Tauri command `get_system_memory_status`.

### Fixed
- Block new turns immediately when system memory is at or above 92%, including while another stream is active, so queued input is not silently dropped later.
- Clear all stale streaming conversation state after a 12-minute no-event stall or 95% critical memory recovery, preventing other conversations from staying permanently locked as "responding".
- Harden Hard Stop cleanup when a turn-to-conversation map entry is missing by falling back to the active conversation before clearing streaming state.

## [0.7.11] - 2026-06-10

### Added
- **사이드바 대량 정리 (Phase 140)**: 기존 대화 여러 개를 선택해 한 번에 폴더로 이동할 수 있는 `대량 정리` 모드를 추가. 보이는 항목 전체 선택/해제와 기존 폴더 피커 기반 일괄 이동을 지원하고, 단일 우클릭 이동도 같은 다중 이동 경로를 재사용한다.

## [0.7.10] - 2026-06-10

### Added
- **대화별 프로젝트 모드 (#3, Phase 138)**: 폴더(프로젝트)마다 "프로젝트 프로필"을 붙여 스코프를 격리한다 — 금지 도구, 메모리 범위 태그, 기본 작업 경로, 프로젝트 이름. `설정 → 실험 기능 → 프로젝트 모드(#3)` 토글이 ON일 때만 작동(기본 OFF = 종전 동작 100% 동일, zero-regression). ① 금지 도구는 해당 대화에서만 Claude/REST `--disallowed-tools`로 하드 차단(Codex/Gemini는 시스템 텍스트로 명시 금지) ② 메모리는 `memory/*.md`의 `projects:` frontmatter와 교집합 있는 파일 + 공용(태그 없는) 파일만 로딩하고 타 프로젝트 메모리는 stub 처리 ③ 이름/경로는 `[프로젝트 모드]` 블록으로 시스템 텍스트에 주입. `workproject_bleeds_into_kda_core`(회사 작업이 KDA 코어로 새어 릴리스에 동봉된 v0.7.7 사건)를 사람 주의력이 아니라 시스템으로 차단. 배선: FolderInstructionsDialog → db(`project_profile_json` 마이그레이션) → App → Rust → sidecar.
- **릴리스 전 자동 게이트 (#8, Phase 139)**: `npm run release:gate` (빌드 생략 `release:gate:fast`)로 릴리스 직전 6단계를 한 번에 강제 — ① 버전 파일 동기화(기존 `release-version-guard` 재사용) ② webview2 캐시 stale 방지 메타 ③ 금지 의존성/삭제 기능(pdf2json·pdfText 등) 재유입 차단 ④ `sidecar/test-*.mjs` 회귀테스트 일괄 실행+집계 ⑤ CHANGELOG 현재 버전 엔트리 ⑥ sidecar tsc/frontend build/cargo check. CI(release.yml)도 빌드 전 fast 게이트를 돌린다. v0.7.7~0.7.9 세 번 연속 릴리스 사고(package-lock 불일치·secret BOM·webview 캐시 stale·PDF 재유입)가 전부 "사람이 체크리스트를 까먹어서"였던 것을 스크립트로 박았다.

## [0.7.9] - 2026-06-10

### Added
- **Gemini CLI 서드 엔진 + 구독 OAuth 내장 로그인 (Phase 134+135)**: provider `gemini-cli` 추가 (v1 stateless — 매 턴 bootstrap history 재주입). Settings → Gemini CLI 카드의 [🔑 Google 계정으로 로그인] 버튼으로 API 키 없이 구독 OAuth 인증 — 사이드카가 Google installed-app OAuth 플로우(loopback 서버 + 시스템 브라우저 + state CSRF 검증)를 직접 수행해 `~/.gemini/oauth_creds.json` 캐시를 생성한다 (Gemini CLI 에 `login` 서브커맨드가 없어 자체 구현). 인증 체인: API 키 → OAuth 캐시 → spawn 전 fail-fast 안내. Gemini REST provider 도 현행 모델로 갱신.
- **멀티 에이전트 오케스트레이션 v1 (Phase 137)**: Settings → "🤝 멀티 엔진 오케스트레이션" 토글 ON + 엔진 2개 이상(Claude/GPT(Codex)/Gemini) 선택 시, 매 메시지를 모든 엔진에 병렬 질의(fan-out)하고 메인 엔진(Claude 우선)이 답변들을 비교·종합(fan-in)해 최종 답변을 만든다. 엔진별 의견이 별도 카드로 스트리밍되고 종합이 마지막에 표시. sub-turn 은 `{turnId}#{engine}` id 로 격리 + 도구 호출 금지(동시 도구 충돌 방지) + 5분 타임아웃 + partial fan-in (일부 실패해도 성공한 답변만으로 종합). interrupt 시 모든 sub-turn process tree-kill. 기본 OFF — 명시적 opt-in.

### Fixed
- **GPT(Codex)/Gemini 모델이 KDA·헤르메스 룰을 안 따르던 근본 원인 (Phase 136)**: v0.7.0 헤르메스 기능(soul.md 정체성, 실험 기능 가이던스, agent-flags 도구 게이트)과 KDA 기본 응답 규칙(SYSTEM_PROMPT — 한국어/번호 선택지/파괴작업 확인)이 전부 Claude 경로의 `--system-prompt`/`--disallowed-tools`/hook 에만 배선돼 있었다. Codex CLI / Gemini CLI 는 해당 인자가 없어 시스템 지침을 한 글자도 못 받았고(메모리 블록만 수신, Codex resume 턴은 그조차 누락), flag OFF 도구도 게이트 없이 노출됐다. 수정: `buildEngineSystemText()` 가 동일 구성 요소를 stdin 프롬프트 최상단 `<kda_system>` 블록으로 주입 (Codex resume 턴은 context 보호를 위해 compact 리마인더만). REST 경로는 featureGuidance 주입 + flag OFF 도구를 카탈로그에서 하드 제거.

## [0.7.8] - 2026-06-10

### Removed
- **PDF 첨부 텍스트 추출 기능 전체 제거 (K 요청)**. 이 기능은 K님 회사 업무용 스캔-PDF OCR 작업(별도 프로젝트)을 KDA로 검증하던 과정에서 곁가지로 파생돼 v0.7.7에 동봉됐으나, K님이 원치 않아 다시 떼어냄.
  - 삭제: `sidecar/src/pdfText.ts`, `sidecar/src/pdf-extract-cli.ts`, `scripts/extract-pdf-text.ps1`, `scripts/smoke-pdf-extraction.ps1`.
  - 사이드카 `materializeAttachments`에서 PDF 텍스트 추출/프롬프트 주입 경로 제거 — 첨부 파일은 이전처럼 temp 경로 전달만(이미지 vision·텍스트 본문은 그대로). `pdf2json` 의존성 제거.
  - CI: release.yml / smoke.yml 의 PDF 스모크 스텝과 release-confidence 파이프라인(`full-rebuild-and-verify.ps1`)의 PDF 스모크 단계 제거. v0.7.5~v0.7.7을 괴롭힌 PDF 스모크 CI hang 이슈도 함께 소멸.
- Fable 5 모델 지원(v0.7.7) 및 그 외 기능은 그대로 유지.

## [0.7.7] - 2026-06-10

### Added
- Claude Fable 5 (`claude-fable-5`) is now available in both Claude Code (Max OAuth) and Anthropic API provider model pickers.
- Existing Claude Max default/Opus 4.8 selections are migrated once to Fable 5 so the new release uses the latest model immediately; Opus 4.8 and Claude CLI auto remain selectable.
- Context meter handling now treats Fable 5 as a 1M-token model, matching Anthropic's current model documentation.
- PDF attachments are now text-extracted in the sidecar before Claude/Codex launch. Extracted text is appended to the prompt while the original file path remains available for manual Read checks.
- Added `scripts/extract-pdf-text.ps1` and `sidecar/src/pdf-extract-cli.ts` for standalone PDF text extraction.
- Added `scripts/smoke-pdf-extraction.ps1`, covering two different PDF layouts and verifying extracted prompt text plus temp attachment cleanup. The release confidence pipeline now runs this smoke.

### Fixed
- **PDF smoke가 CI에서만(특히 release.yml) 멈춰 릴리스를 차단하던 근본 버그**: 스모크 하니스가 사이드카 stdout/stderr를 redirect만 해두고 턴이 끝날 때까지 읽지 않았다. Windows에서 redirect된 자식 stdout 파이프는 **동기(synchronous)** 라, 부모가 비워주지 않으면 OS 파이프 버퍼가 차는 순간 사이드카의 `process.stdout.write`가 이벤트 루프를 통째로 블록한다. 그러면 stdin에 이미 도착한 라인의 `rl.on("line")`조차 못 돌려 PDF 처리가 멈췄다(진단 라인·프롬프트 마커 0, 20초 타임아웃). 시작 시점에 나가는 stdout 양(MCP 리스팅·rate-limit polling·statusline)이 타이밍에 따라 버퍼를 채우기 전후로 갈려 CI-only flaky로 보였다. 하니스가 `BeginOutputReadLine`/`BeginErrorReadLine`으로 stdout/stderr를 시작 즉시 백그라운드에서 계속 drain하도록 수정 → 파이프가 절대 차지 않아 사이드카가 블록되지 않는다. v0.7.5/v0.7.6 릴리스 빌드 실패의 진짜 근본 원인이었다.

---

## [0.7.4] - 2026-06-09

사이드바 헤더의 버전 표기가 실제 앱 버전을 따라가도록 고친 패치 + 누적된 사이드카/UI 수정 묶음. KDA 자체 스케줄러 하트비트(실험)도 함께 포함.

### Fixed
- **사이드바 헤더 버전이 릴리스해도 안 바뀌던 버그**: `Sidebar.tsx` 의 `PERSONAL CONSOLE // V0.1.0` 이 하드코딩이라 업데이트해도 그대로였다. `@tauri-apps/api/app` 의 `getVersion()` 으로 런타임 주입하도록 변경 → 이제 `tauri.conf.json` 버전을 자동으로 따라간다(Settings 의 "현재 버전" 표기와 동일 소스).
- **턴마다 CMD 콘솔 창이 깜빡이던 문제**: 사이드카의 `spawn(..., { shell: true })` 5곳(CLAUDE_CLI 턴 실행, CODEX_CLI 턴 실행, python/claude/codex `--version` 탐지)에 `windowsHide: true` 누락 → `cmd.exe /c` 콘솔이 매번 노출. 전부 `windowsHide: true` 추가로 해소.
- **WSL 경로 매핑 기본값 버그**: 환경설정 "openclaw 기본값 채우기" 가 distro 를 `Ubuntu` 로 넣어 접근 불가였던 것을 `Ubuntu-22.04` 로 교정.

### Added
- **X-4 — KDA 자체 스케줄러 하트비트(실험)**: harness 의 ScheduleWakeup 을 대체해, `personal.db` 의 schedules 테이블을 60s 주기로 직접 폴링 → 도래분을 ⏰ 예약 conv 로 turn 주입. 영속화(personal.db) + 시작 직후 catch-up + `schedule-heartbeat.log` 로깅 + busy gate/쿨다운으로 폭주 방지. Tauri 명령 `get_personal_db_path`/`append_schedule_log` 추가.

---

## [0.7.3] - 2026-06-09

Long-running Claude/Codex turns can now keep producing sidecar heartbeat evidence while tools are active, preventing the 480s idle watchdog from aborting legitimate work such as builds, smoke tests, or long MCP calls.

### Fixed
- Raised the default per-turn idle watchdog from 8 minutes to 1 hour, while keeping env overrides available.
- Added active tool tracking for Claude `tool_use/tool_result` and Codex `item.started/item.completed` events.
- Added `turn_heartbeat` and `long_task_evidence` events so the frontend and logs can distinguish active work from a stalled child process.
- Extended release preflight checks to require the new heartbeat/watchdog markers.

---

## [0.7.2] - 2026-06-06

환경설정 안전장치 탭의 상태 표시 배선 버그를 잡은 패치. 기능 자체는 정상 동작했고 표시만 어긋났던 문제입니다.

### Fixed
- **Memory Sync 칩이 항상 "비활성"으로 표시되던 버그**: `Settings.tsx` 의 sidecar 이벤트 listener 가 `sidecar_event`(언더스코어)로 구독하고 있었으나 Rust(`lib.rs:3158`)·`App.tsx` 는 `sidecar-event`(하이픈)으로 emit/listen — 한 글자 오타로 `git_sync_status`/`safety_stats_response`/`git_sync_log_response` 3개 이벤트가 Settings 에 전혀 도달하지 못했다. 실제 Git Memory Sync 는 정상 동작(주기적 자동 커밋 확인)했고 **상태 표시만** 초기값에 멈춰 있던 것. 이벤트 이름을 `sidecar-event` 로 교정 → Memory Sync 상태·안전 통계·커밋 히스토리 뷰어가 함께 정상화. 회귀 방지 주석 추가.

### Verified (no change needed)
- v0.7.1 신규 기능 전수 점검: 전체 listen↔emit 이벤트 이름 매칭(어긋난 건 위 1건뿐), 새 Tauri 명령 3종(get_agent_flags/set_agent_flag/agent_soul_status) 구현·등록·인자 매핑, 실험기능 토글 round-trip(optimistic+롤백), 상태 칩 직접 invoke 로딩 — 모두 정상 확인.

---

## [0.7.1] - 2026-06-06

v0.7.0 의 실험 기능 토글(`~/.kda/agent-flags.json`)을 환경설정 UI 에서 직접 켜고 끌 수 있게 한 패치. JSON 수동 편집이 더 이상 필요 없습니다.

### Added
- **실험 기능 토글 UI**: 환경설정 → 🛡️ 에이전트 탭에 "🧪 실험 기능 (에이전트)" 섹션 신설. 5개 기능(턴경계 nudge / 실패 자동포착 / 자기수정 메모리 / 일정·리마인더 / 스킬 import)을 토글로 on/off. 각 토글에 설명·위험도 표시, 효과는 다음 turn 부터 적용(시스템 프롬프트/도구 게이트가 turn 시작 시 고정되는 기존 설계 그대로).
- **안전 상태 요약 칩**: 🆘 안전장치 탭 상단 요약 카드에 "🧪 실험 기능 (n/5 ON)"·"🪪 soul.md (존재/크기)" 상태 칩 추가.
- **Tauri 명령 3종** (`get_sidecar_config`/`set_sidecar_config_flag` 패턴 미러링): `get_agent_flags`(기본 전부 false), `set_agent_flag`(키 화이트리스트 검증 + merge-write, BOM 없는 UTF-8), `agent_soul_status`(soul.md 존재/크기/경로).

### Changed
- 토글은 optimistic update + 실패 시 자동 롤백. agent-flags.json 은 기존 키를 보존(merge)하며 허용된 5개 키만 수정.
- 프론트엔드 변경이 포함되지만 `index.html` 의 cache-busting meta(Phase 98.3)가 이미 있어 webview2 캐시 stale 함정은 자동 회피됩니다.

---

## [0.7.0] - 2026-06-06

Hermes 에이전트 연구 성과를 KDA 에 이식한 대형 패치 — 3계층 메모리(프롬프트 선택 로딩 / 에피소드 검색 / 스킬 메모리) + 함정 가드 데이터화. 백엔드/사이드카 전용이며 프론트엔드 UI 변경은 없습니다.

### Added
- **Phase 106 — 메모리 선택 로딩 일반화**: `~/.kda/memory/*.md` frontmatter 의 `triggers`/`always`/우선순위를 해석해 현재 메시지와 관련된 메모만 프롬프트에 주입. 32KB 초과 시 우선순위가 낮은 항목부터 한 줄 요약으로 축약하고 드롭 목록을 명시. mtime 캐시로 파일 재파싱 최소화.
- **Phase 107 — 스킬 메모리**: `skill_*.md`(agentskills.io 호환 frontmatter: name/description/triggers/allowed-tools/success_count 등) 를 트리거 매칭으로 선택 로딩. 90일 미사용 후보를 Curator 가 정리 후보로 표시.
- **Phase 108 — 에피소드 검색**: `db_convo_search` MCP 도구 추가. 과거 대화를 FTS5(external-content + trigram, 한글 부분검색 지원)로 검색하고, FTS5 미가용/짧은 질의 시 LIKE 폴백. bm25 + 최근성 정렬, 멱등 재인덱싱(rebuild 시그니처 게이트).
- **X-1 — 함정 가드 데이터화**: `preToolUse-pitfallGuard.mjs` 가 `pitfall_*.md` frontmatter 의 `guard_pattern`/`guard_tool`/`guard_field`/`guard_flags`/`guard_remedy` 를 자동 로드. 코드 수정 없이 .md 추가만으로 위험 명령을 차단 가능. 핵심 2개(powershell-secret-bom, tauri-key-rotation)는 하드코딩 fallback 으로 항상 보장.
- **X-2 — soul.md 외부화**: `~/.kda/soul.md`(에이전트 자신의 정체성/가치관, K 의 lee-profile.md 와 별개)가 있으면 시스템 프롬프트 최상단에 주입. 파일 존재만으로 게이트(플래그 불필요), 없으면 종전과 동일. Claude/외부 API 경로 모두 적용.
- **X-6 — 자기수정 메모리**: `db_memory_write` MCP 도구. `~/.kda/memory/*.md` 를 append/overwrite. 경로 traversal 차단(정규식 + parent-dir 검사), overwrite 시 `.bak` 자동 백업.
- **X-4 — 자연어 Cron-lite**: `db_schedule_add/list/due/done/delete` MCP 도구. 일정을 DB 에 저장하고 도래분을 `db_schedule_due` 로 조회(백그라운드 자동 실행 없음 — 재귀/AV 위험 회피). daily/weekly/monthly recur 시 완료 시 next_run 자동 전진.
- **X-7 — 실패 자동 포착(Reflexion)**: 도구 실패/K 지적 시 원인·회피책을 정리해 pitfall 기록을 제안하는 가이던스(자동 기록 금지, 승인 후에만).
- **X-9 — 스킬 레지스트리 import + 5겹 검증**: `db_skill_scan`/`db_skill_import` MCP 도구. ①소스 신뢰 ②정적 스캔(frontmatter 화이트리스트 + 위험 패턴 + allowed-tools 거부목록) ③에이전트 의미 검토 ④K 승인(번호 텍스트) ⑤provenance(sha256/source/date/verdict) + 재import 시 해시 diff. BLOCK 판정은 승인해도 설치 거부, 위험 권한은 설치 시 자동 제거. 네트워크 fetch 는 에이전트 web 도구가 담당(MCP 는 네트워크-free 유지).
- **Phase 109 — 턴경계 self-nudge**: 작업 미완 시 다음 행동을 한 줄로 스스로 제안(자동 실행 X, 제안만).

### Changed
- 모든 자동화 신규 동작은 기존 권한/토글 모델을 그대로 따르며 기본 안전값 유지. SYSTEM_PROMPT 에 `db_convo_search` 사용 안내 추가.
- **실험 기능 토글**: Phase 109/X-4/X-6/X-7/X-9 는 `~/.kda/agent-flags.json`(nudge/failureCapture/memoryWrite/schedule/skillRegistry, 전부 기본 false)로 게이트. 플래그 OFF 면 해당 MCP 도구가 `--disallowed-tools` 에 박히고 가이던스도 미주입 → 종전 동작과 100% 동일(zero-regression).

### Tests
- `sidecar/test-hook-pitfallGuard.mjs` 추가(8 케이스: fallback/동적 로드/비활성/잘못된 정규식 무시), check.ps1 게이트에 편입.
- K-Personal-MCP `test_phase_x.py` 추가(21 케이스: X-6 생성/append/.bak/traversal 차단, X-4 등록/거부/도래/전진/삭제, X-9 PASS/BLOCK/WARN/승인게이트/provenance/위험권한제거).

---

## [0.6.53] - 2026-05-30

### Added
- Added Settings toggles for long-task auto-resume and "continue until manual Stop".

### Changed
- Auto-resume now respects the Settings toggle and suppresses retries after the user presses hard Stop until the next user message starts a new turn.
- The previous three-attempt auto-resume cap now applies only when "continue until manual Stop" is disabled.

---

## [0.6.51] - 2026-05-29

### Fixed
- Hardened sidecar broken stdout pipe recovery: EPIPE/ERR_STREAM_DESTROYED now exits the Node sidecar so the Tauri parent can respawn it.
- Added startup timeout guard for cases where the sidecar never emits its first stdout event after spawn.
- Extended preflight markers so missing EPIPE/startup-timeout guards fail before release.

---

## [0.6.50] - 2026-05-29

### 추가
- sidecar heartbeat 이벤트와 Rust watchdog을 추가해 stdout/LLM stream 정지 시 sidecar를 자동 kill/respawn하도록 보강.

### 변경
- 릴리즈 기준을 원격 최신 v0.6.49 다음 버전인 v0.6.50으로 고정.

---

## [0.1.0] - 2025-01-XX

### 추가
- 기본 채팅 인터페이스
- Claude Agent SDK 통합 (대화 재개 지원)
- MCP 서버 연동 (k-personal)
- 대화 백업/복원 (JSON)
- 컨텍스트 압축 기능
- 다중 AI 프로바이더 설정 (Claude, GPT, Gemini)
- 에이전트 권한 토글 (자동/확인/수동)
- 6가지 UI 테마
- 한국어 UI

### 기술 스택
- Tauri 2.0 + React + TypeScript
- SQLite (대화 저장)
- Node.js Sidecar (Claude Agent SDK)

---
