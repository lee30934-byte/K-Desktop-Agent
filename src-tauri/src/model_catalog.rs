use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::Mutex;

const CLAUDE_INIT: &str = "{\"type\":\"control_request\",\"request_id\":\"kda-model-catalog\",\"request\":{\"subtype\":\"initialize\"}}\n";
const REGISTRY: &str = "https://registry.npmjs.org/";
static UPDATE: Mutex<()> = Mutex::const_new(());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelEntry {
    id: String,
    label: String,
    context_window: Option<u64>,
    reasoning_levels: Vec<String>,
    default_reasoning_level: Option<String>,
}

fn parse_catalog(provider: &str, text: &str) -> Result<Vec<ModelEntry>, String> {
    let catalog: Value = if provider == "codex" {
        serde_json::from_str(text).map_err(|_| "Codex 모델 목록 형식을 읽을 수 없습니다.")?
    } else {
        text.lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .find(|line| {
                line["type"] == "control_response"
                    && line["response"]["request_id"] == "kda-model-catalog"
                    && line["response"]["subtype"] == "success"
            })
            .map(|mut line| line["response"]["response"].take())
            .ok_or("Claude Code 모델 목록 응답을 읽을 수 없습니다.")?
    };
    let rows = catalog["models"]
        .as_array()
        .ok_or("모델 목록이 없습니다.")?;
    let mut seen = std::collections::HashSet::new();
    let entries: Vec<_> = rows
        .iter()
        .filter_map(|row| {
            let codex = provider == "codex";
            if (codex && row["visibility"] != "list") || (!codex && row["value"] == "default") {
                return None;
            }
            // Claude's value may be a rolling alias. Keep a concrete ID where the
            // CLI resolves one, so a selected model does not silently change.
            let id = if codex {
                row["slug"].as_str()
            } else {
                row["resolvedModel"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .or_else(|| row["value"].as_str())
            }?;
            if !id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                || id == "default"
                || id.len() > 128
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.:[]/".contains(&c))
                || !seen.insert(id)
            {
                return None;
            }
            let label_key = if codex { "display_name" } else { "displayName" };
            let label = row[label_key]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(id);
            let reasoning_levels = row["supported_reasoning_levels"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|entry| entry["effort"].as_str().map(str::to_owned))
                .collect();
            Some(ModelEntry {
                id: id.to_owned(),
                label: label
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(120)
                    .collect(),
                context_window: row["context_window"].as_u64().filter(|n| *n > 0),
                reasoning_levels,
                default_reasoning_level: row["default_reasoning_level"].as_str().map(str::to_owned),
            })
        })
        .take(200)
        .collect();
    if entries.is_empty() {
        return Err("선택할 수 있는 모델이 없습니다.".into());
    }
    Ok(entries)
}

fn package(provider: &str) -> Option<&'static str> {
    match provider {
        "codex" => Some("@openai/codex"),
        "claude" => Some("@anthropic-ai/claude-code"),
        _ => None,
    }
}

fn cli_root() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(PathBuf::from(home).join(".kda").join("engine-cli"))
}

fn arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    }
}

fn native_binary(prefix: &Path, provider: &str) -> Option<PathBuf> {
    let modules = prefix.join("node_modules");
    let arch = arch();
    let paths = if provider == "codex" {
        let triple = if arch == "arm64" {
            "aarch64-pc-windows-msvc"
        } else {
            "x86_64-pc-windows-msvc"
        };
        let relative = format!("@openai/codex-win32-{arch}/vendor/{triple}/bin/codex.exe");
        vec![
            modules.join(&relative),
            modules.join("@openai/codex/node_modules").join(relative),
        ]
    } else {
        let relative = format!("@anthropic-ai/claude-code-win32-{arch}/claude.exe");
        vec![
            modules.join(&relative),
            modules
                .join("@anthropic-ai/claude-code/node_modules")
                .join(relative),
            modules.join("@anthropic-ai/claude-code/bin/claude.exe"),
        ]
    };
    paths.into_iter().find(|path| path.is_file())
}

#[derive(Clone, Deserialize, Serialize)]
struct ActiveCli {
    version: String,
    slot: String,
}

fn version_key(version: &str) -> Option<[u32; 3]> {
    let mut parts = version.split('.');
    let result = [
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    ];
    parts.next().is_none().then_some(result)
}

fn active_cli(root: &Path, provider: &str) -> Option<(ActiveCli, PathBuf)> {
    package(provider)?;
    let dir = root.join(provider);
    let state: ActiveCli =
        serde_json::from_slice(&std::fs::read(dir.join("active.json")).ok()?).ok()?;
    version_key(&state.version)?;
    if state.slot.len() != 32 || !state.slot.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let executable = native_binary(&dir.join(&state.slot), provider)?;
    Some((state, executable))
}

pub(crate) fn managed_executable(provider: &str) -> Option<PathBuf> {
    active_cli(&cli_root()?, provider).map(|(_, path)| path)
}

fn executable(provider: &str) -> PathBuf {
    if let Some(path) = managed_executable(provider) {
        return path;
    }
    let var = if provider == "codex" {
        "CODEX_CLI"
    } else {
        "CLAUDE_CLI"
    };
    if let Some(value) = std::env::var_os(var).filter(|v| !v.is_empty()) {
        return PathBuf::from(value);
    }
    #[cfg(windows)]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let npm = PathBuf::from(appdata).join("npm");
        if let Some(path) = native_binary(&npm, provider) {
            return path;
        }
        let shim = npm.join(format!("{provider}.cmd"));
        if shim.is_file() {
            return shim;
        }
    }
    PathBuf::from(provider)
}

async fn query_catalog(
    provider: &str,
    cli: &Path,
    workdir: &Path,
) -> Result<Vec<ModelEntry>, String> {
    let args: &[&str] = match provider {
        "codex" => &["debug", "models"],
        "claude" => &[
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--tools",
            "",
            "--strict-mcp-config",
            "--no-session-persistence",
            "--setting-sources",
            "user",
            "--settings",
            r#"{"disableAllHooks":true}"#,
        ],
        _ => return Err("이 엔진은 모델 목록 갱신을 지원하지 않습니다.".into()),
    };
    let task = async {
        let mut command = Command::new(cli);
        command
            .current_dir(workdir)
            .args(args)
            .kill_on_drop(true)
            .stdin(if provider == "claude" {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let mut child = command
            .spawn()
            .map_err(|_| "CLI를 실행할 수 없습니다. 설치 상태를 확인하세요.")?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(CLAUDE_INIT.as_bytes())
                .await
                .map_err(|_| "Claude Code에 목록을 요청할 수 없습니다.")?;
        }
        let output = child
            .wait_with_output()
            .await
            .map_err(|_| "CLI 모델 목록을 받을 수 없습니다.")?;
        if !output.status.success() {
            return Err("CLI 목록 조회 실패. CLI 버전과 로그인 상태를 확인하세요.".into());
        }
        parse_catalog(provider, &String::from_utf8_lossy(&output.stdout))
    };
    tokio::time::timeout(Duration::from_secs(15), task)
        .await
        .map_err(|_| "모델 목록 조회 시간이 초과됐습니다.".to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdatedCatalog {
    version: String,
    previous_version: Option<String>,
    updated: bool,
    models: Vec<ModelEntry>,
}

#[derive(Serialize)]
pub(crate) struct CliVersionCheck {
    current: Option<String>,
    latest: String,
}

fn npm_runtime() -> Option<(PathBuf, PathBuf)> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .chain(std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("nodejs")))
        .find_map(|dir| {
            let node = dir.join("node.exe");
            let npm = dir.join("node_modules/npm/bin/npm-cli.js");
            (dir.is_absolute() && node.is_file() && npm.is_file()).then_some((node, npm))
        })
}

async fn run_command(mut command: Command, seconds: u64, step: &str) -> Result<String, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = tokio::time::timeout(Duration::from_secs(seconds), command.output())
        .await
        .map_err(|_| format!("{step} 시간 초과"))?
        .map_err(|_| format!("{step} 실행 실패"))?;
    if !output.status.success() {
        return Err(format!(
            "{step} 실패 (종료 코드 {:?})",
            output.status.code()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn npm_command(dir: &Path) -> Result<Command, String> {
    let (node, npm) = npm_runtime().ok_or("Node.js와 npm을 설치한 뒤 다시 시도하세요.")?;
    let mut cmd = Command::new(node);
    cmd.arg(npm)
        .current_dir(dir)
        .env("npm_config_registry", REGISTRY)
        .env("npm_config_@openai:registry", REGISTRY)
        .env("npm_config_@anthropic-ai:registry", REGISTRY);
    Ok(cmd)
}

async fn latest_version(package: &str, dir: &Path) -> Result<(String, [u32; 3]), String> {
    let mut lookup = npm_command(dir)?;
    lookup.args([
        "view",
        &format!("{package}@latest"),
        "version",
        "--json",
        "--registry",
        REGISTRY,
    ]);
    let latest: String =
        serde_json::from_str(&run_command(lookup, 30, "최신 CLI 버전 확인").await?)
            .map_err(|_| "npm에서 버전을 확인할 수 없습니다.")?;
    let key = version_key(&latest).ok_or("지원하지 않는 CLI 버전 형식입니다.")?;
    Ok((latest, key))
}

async fn current_version(cli: &Path) -> Option<(String, [u32; 3])> {
    let mut command = Command::new(cli);
    command.arg("--version");
    reported_version(&run_command(command, 8, "현재 CLI 확인").await.ok()?)
}

/// Read-only: looks up versions, never downloads or switches a CLI.
async fn check_cli_at(
    provider: &str,
    root: &Path,
    fallback: &Path,
) -> Result<CliVersionCheck, String> {
    let package = package(provider).ok_or("지원하지 않는 CLI입니다.")?;
    // Avoid creating the install folder just to look. npm only needs an existing directory.
    let (latest, _) = latest_version(package, &std::env::temp_dir()).await?;
    let cli = active_cli(root, provider)
        .map(|(_, path)| path)
        .unwrap_or_else(|| fallback.to_path_buf());
    let current = current_version(&cli).await.map(|(version, _)| version);
    Ok(CliVersionCheck { current, latest })
}

async fn update_catalog_at(
    provider: &str,
    root: &Path,
    fallback: &Path,
) -> Result<UpdatedCatalog, String> {
    let package = package(provider).ok_or("지원하지 않는 CLI입니다.")?;
    let dir = root.join(provider);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|_| "CLI 설치 폴더를 만들 수 없습니다.")?;
    let (latest, target) = latest_version(package, &dir).await?;

    let current = active_cli(root, provider)
        .map(|(_, path)| path)
        .unwrap_or_else(|| fallback.to_path_buf());
    let mut previous_version = None;
    if let Some((version, current_key)) = current_version(&current).await {
        if current_key >= target {
            let models = query_catalog(provider, &current, &dir).await?;
            return Ok(UpdatedCatalog {
                previous_version: Some(version.clone()),
                version,
                updated: false,
                models,
            });
        }
        previous_version = Some(version);
    }

    // A unique slot isolates npm from every CLI binary currently in use.
    let slot = uuid::Uuid::new_v4().simple().to_string();
    let stage = dir.join(&slot);
    tokio::fs::create_dir(&stage)
        .await
        .map_err(|_| "CLI 설치 폴더를 만들 수 없습니다.")?;
    let mut install = npm_command(&dir)?;
    install.args(["install", "--prefix"]).arg(&stage).args([
        "--registry",
        REGISTRY,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        &format!("{package}@{latest}"),
    ]);
    run_command(install, 180, "CLI 다운로드·설치").await?;
    let cli = native_binary(&stage, provider).ok_or("설치된 CLI 실행 파일을 찾을 수 없습니다.")?;
    let mut verify = Command::new(&cli);
    verify.arg("--version");
    if reported_version(&run_command(verify, 10, "설치된 CLI 버전 검증").await?).map(|(_, key)| key)
        != Some(target)
    {
        return Err("설치된 CLI 버전이 요청한 버전과 다릅니다.".into());
    }
    let models = query_catalog(provider, &cli, &stage).await?;
    let pointer = serde_json::to_vec(&ActiveCli {
        version: latest.clone(),
        slot: slot.clone(),
    })
    .map_err(|_| "CLI 활성 버전 정보를 만들 수 없습니다.")?;
    let pending = dir.join(format!("active-{slot}.json"));
    tokio::fs::write(&pending, pointer)
        .await
        .map_err(|_| "CLI 활성 버전을 저장할 수 없습니다.")?;
    tokio::fs::rename(pending, dir.join("active.json"))
        .await
        .map_err(|_| "CLI를 전환할 수 없습니다. 기존 버전을 유지합니다.")?;
    Ok(UpdatedCatalog {
        version: latest,
        previous_version,
        updated: true,
        models,
    })
}

fn reported_version(output: &str) -> Option<(String, [u32; 3])> {
    output
        .split_whitespace()
        .find_map(|token| version_key(token).map(|key| (token.to_owned(), key)))
}

#[tauri::command]
pub(crate) async fn check_cli_update(provider: String) -> Result<CliVersionCheck, String> {
    package(&provider).ok_or("지원하지 않는 CLI입니다.")?;
    let root = cli_root().ok_or("사용자 폴더를 찾을 수 없습니다.")?;
    check_cli_at(&provider, &root, &executable(&provider)).await
}

#[tauri::command]
pub(crate) async fn update_cli_and_models(provider: String) -> Result<UpdatedCatalog, String> {
    // Parts run independently inside one frontend action. A second window must
    // not race the first installer for the same provider.
    let (root, lock) = match provider.as_str() {
        "codex" => (cli_root(), &UPDATE),
        "claude" => {
            static CLAUDE_UPDATE: Mutex<()> = Mutex::const_new(());
            (cli_root(), &CLAUDE_UPDATE)
        }
        _ => return Err("지원하지 않는 CLI입니다.".into()),
    };
    let _guard = lock
        .try_lock()
        .map_err(|_| "이 CLI의 업데이트가 이미 진행 중입니다.")?;
    update_catalog_at(
        &provider,
        &root.ok_or("사용자 폴더를 찾을 수 없습니다.")?,
        &executable(&provider),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::parse_catalog;

    #[test]
    fn codex_lists_only_selectable_models_with_runtime_metadata() {
        let models = parse_catalog(
            "codex",
            r#"{"models":[
            {"slug":"review-helper","visibility":"hide"},
            {"slug":"gpt-6.3-astra","visibility":"list","display_name":"GPT-6.3 Astra",
             "context_window":272000,"supported_reasoning_levels":[{"effort":"high"}],
             "default_reasoning_level":"high"},
            {"slug":"-invalid","visibility":"list"}
        ]}"#,
        )
        .unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "gpt-6.3-astra");
        assert_eq!(models[0].context_window, Some(272000));
        assert_eq!(models[0].reasoning_levels, ["high"]);
    }

    #[test]
    fn claude_ignores_default_and_resolves_aliases_once() {
        let models = parse_catalog(
            "claude",
            concat!(
                "startup diagnostic\n",
                r#"{"type":"control_response","response":{"request_id":"kda-model-catalog","subtype":"success","response":{"models":["#,
                r#"{"value":"default","resolvedModel":"claude-opus-5-5"},"#,
                r#"{"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus 5.5"},"#,
                r#"{"value":"claude-opus-5-5","resolvedModel":"claude-opus-5-5","displayName":"Duplicate"}]}}}"#,
            ),
        )
        .unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "claude-opus-5-5");
        assert_eq!(models[0].label, "Opus 5.5");
    }

    #[test]
    fn update_result_reaches_the_frontend_in_camel_case() {
        let value = serde_json::to_value(super::UpdatedCatalog {
            version: "2.0.1".into(),
            previous_version: Some("2.0.0".into()),
            updated: true,
            models: vec![],
        })
        .unwrap();
        assert_eq!(value["previousVersion"], "2.0.0");
        assert_eq!(value["updated"], true);
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires npm registry access and a signed-in CLI; writes only to an isolated root"]
    async fn real_cli_update_and_catalog() {
        let root = std::path::PathBuf::from(std::env::var_os("KDA_ENGINE_CLI_TEST_ROOT").unwrap());
        assert!(root.is_absolute() && !root.exists());
        let missing_cli = root.join("intentionally-missing.exe");
        for provider in ["codex", "claude"] {
            let first = super::update_catalog_at(provider, &root, &missing_cli)
                .await
                .unwrap();
            let (active, executable) = super::active_cli(&root, provider).unwrap();
            assert_eq!(first.version, active.version);
            assert!(executable.starts_with(&root));
            assert!(!first.models.is_empty());
            let ids = first
                .models
                .iter()
                .take(5)
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>();
            let again = super::update_catalog_at(provider, &root, &missing_cli)
                .await
                .unwrap();
            assert_eq!(first.version, again.version);
            assert!(first.updated && first.previous_version.is_none());
            assert!(!again.updated);
            let check = super::check_cli_at(provider, &root, &missing_cli)
                .await
                .unwrap();
            assert_eq!(check.current.as_deref(), Some(first.version.as_str()));
            assert_eq!(check.latest, first.version);
            assert_eq!(
                super::active_cli(&root, provider).unwrap().0.slot,
                active.slot
            );
            println!(
                "{provider}: CLI {} / {} models / slot reused / first models {:?}",
                first.version,
                first.models.len(),
                ids,
            );
        }
    }
}
