//! Opt-in, same-user file IPC. No TCP listener, account token or model API.
//! Each enable creates a fresh session. Claimed requests are never replayed.
use serde_json::{json, Value};
use std::{fs, io::Write, path::{Path, PathBuf}, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};

static STATE: Mutex<Option<Session>> = Mutex::new(None);
struct Session { root: PathBuf, id: String, conversation: String }
fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 }
fn root() -> PathBuf { super::data_root().join("dot-bridge") }
fn exclusive(path: &Path, value: &Value) -> Result<(), String> {
    let mut f = fs::OpenOptions::new().write(true).create_new(true).open(path).map_err(|e| e.to_string())?;
    f.write_all(value.to_string().as_bytes()).map_err(|e| e.to_string())?;
    f.sync_all().map_err(|e| e.to_string())
}
fn view(s: Option<&Session>) -> Value {
    json!({"enabled":s.is_some(), "session":s.map(|x|x.id.as_str()), "conversationId":s.map(|x|x.conversation.as_str()),
        "adapterPath":s.map(|x|x.root.join(&x.id).join("adapter.mjs")), "root":root()})
}
fn descriptor(s: &Session) -> Result<(), String> {
    // Readers fail closed on a partial read. Poll retries only read operations.
    fs::write(s.root.join("connection.json"), json!({"version":1,"enabled":true,
        "session":s.id,"conversationId":s.conversation,"heartbeatMs":now()}).to_string()).map_err(|e|e.to_string())
}

const PREF: &str = "all-projects-auto-connect-v1";

fn preference(root: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(root.join(PREF)) {
        Ok(meta) if meta.file_type().is_dir() => Ok(true),
        Ok(_) => Err("unexpected DOT auto-connect setting type".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}
fn forget(root: &Path) -> Result<(), String> {
    if preference(root)? {
        fs::remove_dir(root.join(PREF)).map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn prepare(root: &Path, conversation: String) -> Result<Session, String> {
    let s = Session {root:root.to_path_buf(), id:uuid::Uuid::new_v4().to_string(), conversation};
    fs::create_dir_all(s.root.join(&s.id)).map_err(|e| e.to_string())?;
    fs::write(s.root.join(&s.id).join("adapter.mjs"), include_str!("../../scripts/dot-bridge.mjs")).map_err(|e| e.to_string())?;
    Ok(s)
}
fn restore(state: &mut Option<Session>, root: &Path) -> Result<(), String> {
    if state.is_none() && preference(root)? {
        // Never restore the former session or consume its outstanding requests.
        let s = prepare(root, "*".to_string())?;
        descriptor(&s)?;
        *state = Some(s);
    }
    Ok(())
}
fn set_scope(state: &mut Option<Session>, root: &Path, conversation: Option<String>) -> Result<(), String> {
    match conversation {
        Some(id) => {
            let remember = id == "*";
            let s = prepare(root, id)?;
            let created = if remember {
                if preference(root)? { false } else {
                    fs::create_dir(root.join(PREF)).map_err(|e| e.to_string())?;
                    true
                }
            } else {
                forget(root)?;
                false
            };
            if let Err(e) = descriptor(&s) {
                if created { forget(root)?; }
                return Err(e);
            }
            *state = Some(s);
        }
        None => {
            forget(root)?;
            // Revoke in memory even if updating the client-facing descriptor fails.
            *state = None;
            fs::create_dir_all(root).map_err(|e|e.to_string())?;
            fs::write(root.join("connection.json"), json!({"enabled":false}).to_string()).map_err(|e|e.to_string())?;
        }
    }
    Ok(())
}
#[tauri::command]
pub fn dot_bridge_info() -> Result<Value, String> {
    let mut state = STATE.lock().map_err(|e|e.to_string())?;
    restore(&mut state, &root())?;
    Ok(view(state.as_ref()))
}
#[tauri::command]
pub fn dot_bridge_pair(conversation_id: Option<String>, all_projects: Option<bool>) -> Result<Value, String> {
    let mut state = STATE.lock().map_err(|e|e.to_string())?;
    let multi = all_projects.unwrap_or(false);
    if multi && conversation_id.is_some() { return Err("select only one scope".into()); }
    if let Some(id) = &conversation_id {
        uuid::Uuid::parse_str(id).map_err(|_|"invalid conversation id")?;
    }
    set_scope(&mut state, &root(), if multi { Some("*".to_string()) } else { conversation_id })?;
    Ok(view(state.as_ref()))
}
fn validate(r: &Value, s: &Session, id: &str, time: u64) -> Result<(), String> {
    if r["id"].as_str()!=Some(id) || r["session"].as_str()!=Some(&s.id) { return Err("wrong session or request".into()); }
    let multi = s.conversation == "*";
    let uuid_field = |key: &str| r[key].as_str().is_some_and(|v| uuid::Uuid::parse_str(v).is_ok());
    if multi {
        let action = r["action"].as_str().unwrap_or_default();
        let root_operation = matches!(action,"root_list"|"root_status"|"root_send"|"root_stop"|"root_rename"|"root_move");
        let project_list = action == "list_projects";
        let folder_only = matches!(action,"rename_folder"|"list_conversations"|"create_folder"|"create_conversation"|"move_folder") || project_list || action == "root_list";
        let allowed_project = if project_list || root_operation { r["projectId"].as_str() == Some("") }
            else { uuid_field("projectId") || (action == "create_folder" && r["projectId"].as_str() == Some("")) };
        if !allowed_project ||
            (if folder_only { r["conversationId"].as_str() != Some("") } else { !uuid_field("conversationId") }) {
            return Err("exact target required".into());
        }
        if matches!(action,"stop"|"root_stop") && !uuid_field("expectedTurnId") { return Err("exact turn required".into()); }
        if matches!(action,"send"|"root_send") && r["mode"] != "queue" { return Err("steering not permitted in project mode".into()); }
    } else if r["conversationId"].as_str()!=Some(&s.conversation) {
        return Err("wrong conversation".into());
    }
    let t=r["createdAt"].as_u64().ok_or("missing timestamp")?;
    if t>time+2000 || time.saturating_sub(t)>15_000 { return Err("request expired; do not auto-retry".into()); }
    match r["action"].as_str() {
        Some("status"|"stop") => {},
        Some("list_projects"|"list_conversations"|"root_list") if multi => {
            if !r["page"].as_u64().is_some_and(|page| page <= 1000) { return Err("invalid page".into()); }
        },
        Some("set_pin") if multi => {
            if !r["pinned"].is_boolean() || !r["expectedPinned"].is_boolean() { return Err("missing pin state".into()); }
        },
        Some("create_folder"|"create_conversation") if multi => {
            let name = r["newName"].as_str().ok_or("missing new label")?;
            if name.is_empty() || name.trim() != name || name.len() > 512 || name.chars().any(char::is_control) {
                return Err("invalid label".into());
            }
        },
        Some("move_folder"|"move_conversation") if multi => {
            let root_or_uuid = |key: &str| r[key].as_str() == Some("") || uuid_field(key);
            if !root_or_uuid("destination") || (r["action"] == "move_folder" && !root_or_uuid("expectedParent")) {
                return Err("invalid move targets".into());
            }
        },
        Some("queue_list"|"root_status"|"root_stop") if multi => {},
        Some("root_move") if multi => {
            if !uuid_field("destination") { return Err("invalid root destination".into()); }
        },
        Some("schedule_list") if multi => {
            if !r["page"].as_u64().is_some_and(|page| page <= 1000) { return Err("invalid page".into()); }
        },
        Some("schedule_cancel"|"schedule_cancel_series") if multi => {
            if !uuid_field("scheduleId") { return Err("exact schedule ID required".into()); }
        },
        Some("schedule_once"|"schedule_repeat") if multi => {
            let due = r["dueAt"].as_u64().ok_or("missing UTC time")?;
            if due < time + 1000 || due > time + 366 * 86_400_000 { return Err("invalid UTC time".into()); }
            if r["action"] == "schedule_repeat" {
                let step = match r["cadence"].as_str() {
                    Some("daily") => 86_400_000, Some("weekly") => 604_800_000,
                    _ => return Err("invalid cadence".into()),
                };
                let count = r["occurrenceCount"].as_u64().filter(|n| (2..=366).contains(n)).ok_or("invalid count")?;
                if due + (count-1)*step > time + 366 * 86_400_000 { return Err("recurrence outside window".into()); }
            }
            let text = r["text"].as_str().ok_or("missing scheduled instruction")?;
            if text.trim().is_empty() || text.len() > 12_000 { return Err("invalid scheduled instruction".into()); }
        },
        Some("queue_pause"|"queue_resume"|"queue_cancel") if multi => {
            if !uuid_field("expectedQueueId") && (r["action"] == "queue_cancel" || r["expectedQueueId"].as_str() != Some("")) {
                return Err("exact queue item required".into());
            }
        },
        Some("rename_folder"|"rename_conversation"|"root_rename") if multi => {
            let expected = r["expectedName"].as_str().ok_or("missing expected label")?;
            let new_name = r["newName"].as_str().ok_or("missing new label")?;
            if expected.trim().is_empty() || expected.len() > 4096 ||
                new_name.trim().is_empty() || new_name.trim() != new_name ||
                new_name.len() > 512 || new_name.chars().any(char::is_control) {
                return Err("invalid label".into());
            }
        },
        Some("send"|"root_send") if r["action"] == "send" || multi => {
            let text=r["text"].as_str().ok_or("missing text")?;
            if text.trim().is_empty() || text.len()>12_000 {return Err("invalid text length".into());}
            if !matches!(r["mode"].as_str(),Some("steer"|"queue")) {return Err("invalid mode".into());}
        },
        _=>return Err("unsupported action".into())
    }
    Ok(())
}
fn scan(s: &Session) -> Result<Vec<Value>,String> {
    let dir=s.root.join(&s.id);
    let mut pending=Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e|e.to_string())? {
        let e=entry.map_err(|e|e.to_string())?;
        let name=e.file_name().to_string_lossy().to_string();
        let Some(id)=name.strip_suffix(".request.json") else {continue};
        if uuid::Uuid::parse_str(id).is_err() || dir.join(format!("{id}.claim.json")).exists() {continue;}
        let meta=fs::symlink_metadata(e.path()).map_err(|e|e.to_string())?;
        if !meta.is_file() || meta.len()>20_000 {continue;}
        let r:Value=match fs::read(e.path()).ok().and_then(|b|serde_json::from_slice(&b).ok()) {Some(v)=>v,None=>continue};
        // The durable claim is written before exposing a mutation to the frontend.
        exclusive(&dir.join(format!("{id}.claim.json")), &json!({"at":now()}))?;
        if let Err(error)=validate(&r,s,id,now()) {
            exclusive(&dir.join(format!("{id}.response.json")), &json!({"id":id,"ok":false,"error":error}))?;
        } else {pending.push(r);}
        if pending.len()>=8 {break;}
    }
    // A stop in the same batch preempts older queued requests in the frontend.
    pending.sort_by_key(|r|(r["action"]!="stop" && r["action"]!="root_stop",r["createdAt"].as_u64().unwrap_or(0)));
    Ok(pending)
}
#[tauri::command]
pub fn dot_bridge_poll() -> Result<Vec<Value>, String> {
    let state=STATE.lock().map_err(|e|e.to_string())?;
    let Some(s)=state.as_ref() else {return Ok(vec![])};
    descriptor(s)?;
    scan(s)
}
#[tauri::command]
pub fn dot_bridge_reply(session: String, id: String, result: Value) -> Result<(), String> {
    uuid::Uuid::parse_str(&id).map_err(|_|"invalid request id")?;
    let state=STATE.lock().map_err(|e|e.to_string())?;
    let s=state.as_ref().ok_or("bridge disabled")?;
    if s.id!=session {return Err("bridge session changed".into());}
    let dir=s.root.join(&s.id);
    if !dir.join(format!("{id}.claim.json")).is_file() {return Err("unclaimed request".into());}
    if result.to_string().len()>40_000 {return Err("reply too large".into());}
    exclusive(&dir.join(format!("{id}.response.json")), &response(&id,result))
}
fn response(id:&str,result:Value)->Value {
    let failed=result["state"]=="failed";
    json!({"id":id,"ok":!failed,"error":if failed {result["error"].clone()} else {Value::Null},"result":result})
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture()->Session {
        let root=std::env::temp_dir().join(format!("kda-dot-test-{}",uuid::Uuid::new_v4()));
        let s=Session{root,id:uuid::Uuid::new_v4().to_string(),conversation:uuid::Uuid::new_v4().to_string()};
        fs::create_dir_all(s.root.join(&s.id)).unwrap(); s
    }
    fn request(s:&Session)->Value {json!({"id":uuid::Uuid::new_v4().to_string(),"session":s.id,"conversationId":s.conversation,"createdAt":now(),"action":"send","text":"hello","mode":"steer"})}

    #[test] fn opt_in_restores_new_session_but_never_replays_old_request() {
        let initial = fixture();
        let mut state = None;
        restore(&mut state, &initial.root).unwrap();
        assert!(state.is_none());
        set_scope(&mut state, &initial.root, Some("*".into())).unwrap();
        let old = state.take().unwrap();
        let r = request(&old);
        let id = r["id"].as_str().unwrap();
        exclusive(&old.root.join(&old.id).join(format!("{id}.request.json")), &r).unwrap();
        restore(&mut state, &initial.root).unwrap();
        let restored = state.as_ref().unwrap();
        assert_eq!(restored.conversation, "*");
        assert_ne!(restored.id, old.id);
        assert!(scan(restored).unwrap().is_empty());
        assert!(validate(&r,restored,id,now()).is_err());
    }
    #[test] fn explicit_disable_and_single_scope_stay_off_after_restart() {
        let initial = fixture();
        let mut state = None;
        set_scope(&mut state, &initial.root, Some("*".into())).unwrap();
        set_scope(&mut state, &initial.root, None).unwrap();
        restore(&mut state, &initial.root).unwrap();
        assert!(state.is_none());
        let descriptor: Value = serde_json::from_slice(&fs::read(initial.root.join("connection.json")).unwrap()).unwrap();
        assert_eq!(descriptor["enabled"], false);
        set_scope(&mut state, &initial.root, Some(initial.conversation)).unwrap();
        state.take();
        restore(&mut state, &initial.root).unwrap();
        assert!(state.is_none());
    }
    #[test] fn stale_descriptor_is_not_auto_connect_consent() {
        let initial = fixture();
        descriptor(&initial).unwrap();
        let mut state = None;
        restore(&mut state, &initial.root).unwrap();
        assert!(state.is_none());
        fs::write(initial.root.join(PREF), b"corrupt").unwrap();
        assert!(restore(&mut state, &initial.root).is_err());
        assert!(state.is_none());
    }
    #[test] fn failed_execution_is_not_a_successful_receipt() {
        let r=response("id",json!({"state":"failed","error":"stop unconfirmed"}));
        assert_eq!(r["ok"],false);assert_eq!(r["error"],"stop unconfirmed");
        assert_eq!(response("id",json!({"state":"submitted"}))["ok"],true);
    }
    #[test] fn claim_prevents_replay_after_scan() {
        let s=fixture();let r=request(&s);let id=r["id"].as_str().unwrap();
        exclusive(&s.root.join(&s.id).join(format!("{id}.request.json")),&r).unwrap();
        assert_eq!(scan(&s).unwrap().len(),1);assert!(scan(&s).unwrap().is_empty());
    }
    #[test] fn expired_and_foreign_requests_never_dispatch() {
        let s=fixture();let mut r=request(&s);r["conversationId"]=json!("other");
        assert!(validate(&r,&s,r["id"].as_str().unwrap(),now()).is_err());
        r=request(&s);r["createdAt"]=json!(1);
        assert!(validate(&r,&s,r["id"].as_str().unwrap(),now()).is_err());
    }
    #[test] fn project_requests_require_scope_and_exact_stop() {
        let mut s=fixture(); s.conversation="*".into();
        let mut r=request(&s);
        let id=r["id"].as_str().unwrap().to_string();
        r["conversationId"]=json!(uuid::Uuid::new_v4().to_string());
        assert!(validate(&r,&s,&id,now()).is_err());
        r["projectId"]=json!(uuid::Uuid::new_v4().to_string());
        assert!(validate(&r,&s,&id,now()).is_err()); // steer is not start
        r["mode"]=json!("queue");
        assert!(validate(&r,&s,&id,now()).is_ok());
        r["action"]=json!("stop");
        assert!(validate(&r,&s,&id,now()).is_err());
        r["expectedTurnId"]=json!(uuid::Uuid::new_v4().to_string());
        assert!(validate(&r,&s,&id,now()).is_ok());
        r["createdAt"]=json!(1);
        assert!(validate(&r,&s,&id,now()).is_err());
    }
    #[test] fn metadata_writes_require_exact_target_and_names() {
        let mut s = fixture();
        let mut r = request(&s);
        let id = r["id"].as_str().unwrap().to_owned();
        r["action"] = json!("rename_conversation");
        r["projectId"] = json!(uuid::Uuid::new_v4().to_string());
        r["expectedName"] = json!("Old");
        r["newName"] = json!("New");
        assert!(validate(&r,&s,&id,now()).is_err());
        s.conversation = "*".into();
        assert!(validate(&r,&s,&id,now()).is_ok());
        r["action"] = json!("rename_folder");
        assert!(validate(&r,&s,&id,now()).is_err());
        r["conversationId"] = json!("");
        assert!(validate(&r,&s,&id,now()).is_ok());
        r["newName"] = json!("bad\nname");
        assert!(validate(&r,&s,&id,now()).is_err());
    }
    #[test] fn organization_and_queue_require_exact_scope_and_state() {
        let mut s = fixture();
        let mut r = request(&s);
        let id = r["id"].as_str().unwrap().to_owned();
        r["action"] = json!("create_folder");
        r["projectId"] = json!("");
        r["conversationId"] = json!("");
        r["newName"] = json!("New project");
        assert!(validate(&r,&s,&id,now()).is_err());
        s.conversation = "*".into();
        assert!(validate(&r,&s,&id,now()).is_ok());
        r["action"] = json!("move_folder");
        r["projectId"] = json!(uuid::Uuid::new_v4().to_string());
        r["destination"] = json!("");
        assert!(validate(&r,&s,&id,now()).is_err());
        r["expectedParent"] = json!("");
        assert!(validate(&r,&s,&id,now()).is_ok());
        r["action"] = json!("queue_resume");
        r["conversationId"] = json!(uuid::Uuid::new_v4().to_string());
        assert!(validate(&r,&s,&id,now()).is_err());
        r["expectedQueueId"] = json!("");
        assert!(validate(&r,&s,&id,now()).is_ok());
        r["action"] = json!("queue_cancel");
        assert!(validate(&r,&s,&id,now()).is_err());
        r["expectedQueueId"] = json!(uuid::Uuid::new_v4().to_string());
        assert!(validate(&r,&s,&id,now()).is_ok());
    }
    #[test] fn root_operations_require_all_projects_and_exact_null_scope() {
        let mut s = fixture();
        let mut r = request(&s);
        let id = r["id"].as_str().unwrap().to_owned();
        let t = now();
        r["action"] = json!("root_status");
        r["projectId"] = json!("");
        assert!(validate(&r,&s,&id,t).is_err());
        s.conversation = "*".into();
        r["conversationId"] = json!(uuid::Uuid::new_v4().to_string());
        assert!(validate(&r,&s,&id,t).is_ok());
        r["projectId"] = json!(uuid::Uuid::new_v4().to_string());
        assert!(validate(&r,&s,&id,t).is_err());
        r["projectId"] = json!("");
        r["action"] = json!("root_stop");
        assert!(validate(&r,&s,&id,t).is_err());
        r["expectedTurnId"] = json!(uuid::Uuid::new_v4().to_string());
        assert!(validate(&r,&s,&id,t).is_ok());
        r["action"] = json!("root_move");
        assert!(validate(&r,&s,&id,t).is_err());
        r["destination"] = json!(uuid::Uuid::new_v4().to_string());
        assert!(validate(&r,&s,&id,t).is_ok());
    }
    #[test] fn repeating_schedule_native_validation() {
        let mut s = fixture();
        let mut r = request(&s);
        let id = r["id"].as_str().unwrap().to_owned();
        let t = now();
        s.conversation = "*".into();
        r["projectId"] = json!(uuid::Uuid::new_v4().to_string());
        r["action"] = json!("schedule_repeat");
        r["dueAt"] = json!(t + 60_000);
        r["cadence"] = json!("weekly");
        r["occurrenceCount"] = json!(4);
        assert!(validate(&r,&s,&id,t).is_ok());
        r["occurrenceCount"] = json!(54);
        assert!(validate(&r,&s,&id,t).is_err());
        r["occurrenceCount"] = json!(3);
        r["cadence"] = json!("hourly");
        assert!(validate(&r,&s,&id,t).is_err());
        r["action"] = json!("schedule_cancel_series");
        assert!(validate(&r,&s,&id,t).is_err());
        r["scheduleId"] = json!(uuid::Uuid::new_v4().to_string());
        assert!(validate(&r,&s,&id,t).is_ok());
    }
    #[test] fn invalid_mode_and_text_are_rejected() {
        let s=fixture();let mut r=request(&s);r["mode"]=json!("execute");
        assert!(validate(&r,&s,r["id"].as_str().unwrap(),now()).is_err());
        r["mode"]=json!("steer");r["text"]=json!(" ");
        assert!(validate(&r,&s,r["id"].as_str().unwrap(),now()).is_err());
    }
    #[test] fn node_adapter_native_spool_roundtrip_and_retry_are_at_most_once() {
        use std::process::{Command,Stdio};
        let s=fixture();descriptor(&s).unwrap();
        let adapter=s.root.join(&s.id).join("adapter.mjs");
        fs::write(&adapter,include_str!("../../scripts/dot-bridge.mjs")).unwrap();
        let js=r#"import {pathToFileURL} from 'node:url';
            const {request,connect}=await import(pathToFileURL(process.env.DOT_TEST_ADAPTER));
            const root=process.env.DOT_TEST_ROOT,c=await connect(root);
            const input={action:'send',session:c.session,conversationId:c.conversationId,id:process.env.DOT_TEST_ID,text:'native roundtrip',mode:'steer'};
            const a=await request(root,input),b=await request(root,input);
            if(!a.ok || a.result.state!=='submitted' || JSON.stringify(a)!==JSON.stringify(b)) process.exitCode=2;
            console.log(JSON.stringify(a));"#;
        let mut child=Command::new("node").args(["--input-type=module","-e",js])
            .env("DOT_TEST_ADAPTER",adapter).env("DOT_TEST_ROOT",&s.root)
            .env("DOT_TEST_ID",uuid::Uuid::new_v4().to_string())
            .stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let start=now();let mut dispatched=0;
        loop {
            descriptor(&s).unwrap();
            for r in scan(&s).unwrap() {
                dispatched+=1;let id=r["id"].as_str().unwrap();
                exclusive(&s.root.join(&s.id).join(format!("{id}.response.json")),&json!({"id":id,"ok":true,"result":{"state":"submitted"}})).unwrap();
            }
            if child.try_wait().unwrap().is_some() {break;}
            if now()-start>10_000 {child.kill().unwrap();panic!("Node/native roundtrip timed out");}
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        let output=child.wait_with_output().unwrap();
        assert!(output.status.success(),"{}",String::from_utf8_lossy(&output.stderr));
        assert_eq!(dispatched,1);
    }
}
