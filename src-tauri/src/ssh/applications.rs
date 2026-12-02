//! Fixed-catalog application transactions, bound to one account and SSH connection.
use super::*;
use russh::ChannelMsg;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use tauri::ipc::Channel;

const IDS: &[&str] = &[
    "neovim",
    "lazyvim-starter",
    "bun",
    "uv",
    "go",
    "herdr",
    "git",
    "curl",
    "ripgrep",
    "fd",
    "fzf",
    "jq",
    "btop",
    "unzip",
    "tmux",
    "bat",
    "eza",
    "rsync",
    "direnv",
];
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    profile_id: String,
    profile_revision: String,
    connection_id: String,
}
#[derive(Clone)]
struct Review {
    source: Source,
    item: String,
    operation: String,
    plan: Value,
    deadline: Instant,
}
#[derive(Default)]
pub struct ApplicationState {
    reviews: Mutex<HashMap<String, Review>>,
    busy: Mutex<HashSet<String>>,
}
struct Lease<'a> {
    state: &'a ApplicationState,
    profile: String,
}
impl Drop for Lease<'_> {
    fn drop(&mut self) {
        if let Ok(mut busy) = self.state.busy.lock() {
            busy.remove(&self.profile);
        }
    }
}
fn lease<'a>(state: &'a ApplicationState, profile: &str) -> Result<Lease<'a>, String> {
    let mut busy = state
        .busy
        .lock()
        .map_err(|_| "Application state unavailable.")?;
    if busy.len() >= 4 || !busy.insert(profile.to_string()) {
        return Err("Wait for the current Application operation.".into());
    }
    Ok(Lease {
        state,
        profile: profile.to_string(),
    })
}
fn validate_action(item: &str, operation: &str) -> Result<(), String> {
    if !matches!(operation, "install" | "remove" | "refresh")
        || (operation == "refresh" && !item.is_empty())
        || (operation != "refresh" && !IDS.contains(&item))
    {
        return Err("Choose a supported application action.".into());
    }
    Ok(())
}
fn script() -> String {
    let core = format!(
        "USER_CODE={}\nAPP_USER_CODE={}\nAPP_DNF_CODE={}\n{}",
        serde_json::to_string(include_str!("setup_user_tools.py")).unwrap(),
        serde_json::to_string(include_str!("applications_user.py")).unwrap(),
        serde_json::to_string(include_str!("applications_dnf.py")).unwrap(),
        include_str!("applications_core.py")
    );
    format!(
        "CORE={}\nexec(CORE)\n{}",
        serde_json::to_string(&core).unwrap(),
        include_str!("setup_packages.py")
    )
}
fn command() -> String {
    format!("/usr/bin/python3 -I -S -u -c {}", docker::quoted(&script()))
}
async fn identity(service: &SshService, source: &Source) -> Result<Profile, String> {
    let profile = service.profile(&source.profile_id)?;
    let runtime = service.runtime.lock().await;
    if profile.revision != source.profile_revision
        || runtime.connection_ids.get(&source.profile_id) != Some(&source.connection_id)
        || runtime
            .connections
            .get(&source.profile_id)
            .is_none_or(|c| c.is_closed())
    {
        return Err("Connection changed. Check installed and review again.".into());
    }
    Ok(profile)
}
async fn call(
    service: &SshService,
    source: &Source,
    action: &str,
    item: &str,
    operation: &str,
    plan: Option<&Value>,
    password: Zeroizing<String>,
    progress: Option<&Channel<Value>>,
) -> Result<Value, String> {
    let profile = identity(service, source).await?;
    if password.len() > 4096 || password.contains(['\r', '\n', '\0']) {
        return Err("Invalid sudo password.".into());
    }
    let mut request = json!({"action":action,"items":["application"],"user":profile.username,"item":item,"operation":operation,"plan":plan,"sudoPassword":password.as_str()});
    let payload = Zeroizing::new(
        serde_json::to_string(&request).map_err(|_| "Cannot prepare Application request.")? + "\n",
    );
    if let Some(Value::String(secret)) = request.get_mut("sudoPassword") {
        use zeroize::Zeroize;
        secret.zeroize();
    }
    drop(request);
    drop(password);
    let mut channel = {
        let runtime = service.runtime.lock().await;
        if runtime.connection_ids.get(&source.profile_id) != Some(&source.connection_id) {
            return Err("Connection changed.".into());
        }
        let handle = runtime
            .connections
            .get(&source.profile_id)
            .ok_or("Connect first.")?;
        timeout(NETWORK_TIMEOUT, handle.channel_open_session())
            .await
            .map_err(|_| "Application channel timed out.")?
            .map_err(|_| "Cannot open Application channel.")?
    };
    let result = timeout(
        Duration::from_secs(if action == "install" {
            1800
        } else if action == "prepare" {
            600
        } else {
            120
        }),
        async {
            channel
                .exec(true, command())
                .await
                .map_err(|_| "Cannot start Application operation.")?;
            channel
                .data(payload.as_bytes())
                .await
                .map_err(|_| "Cannot send private Application input.")?;
            drop(payload);
            channel
                .eof()
                .await
                .map_err(|_| "Cannot finish Application input.")?;
            let mut pending = Vec::new();
            let mut total = 0;
            let mut code = None;
            let mut final_result = None;
            while let Some(message) = channel.wait().await {
                match message {
                    ChannelMsg::Data { data } => {
                        total += data.len();
                        if total > 131072 {
                            return Err("Application response exceeds its limit.".to_string());
                        }
                        pending.extend_from_slice(&data);
                        while let Some(end) = pending.iter().position(|b| *b == b'\n') {
                            let line: Vec<_> = pending.drain(..=end).collect();
                            let value: Value = serde_json::from_slice(&line).map_err(|_| {
                                "Invalid Application response. Python 3 is required."
                            })?;
                            if let Some(event) = value.get("progress") {
                                if let Some(progress) = progress {
                                    let _ = progress.send(event.clone());
                                }
                            } else if final_result.replace(value).is_some() {
                                return Err("Application returned duplicate results.".into());
                            }
                        }
                    }
                    ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                    ChannelMsg::Failure => return Err("Application operation was refused.".into()),
                    _ => {}
                }
            }
            if !pending.is_empty() {
                return Err(
                    "Application response interrupted. Check installed before retrying.".into(),
                );
            }
            let value = final_result.ok_or("No Application result. Python 3 is required.")?;
            if code != Some(0) || value.get("error").is_some() {
                return Err(value["error"]
                    .as_str()
                    .unwrap_or("Application operation failed. Check installed before retrying.")
                    .to_string());
            }
            if !value["items"].is_array() {
                return Err("Invalid Application inventory.".into());
            }
            identity(service, source).await?;
            Ok(value)
        },
    )
    .await
    .map_err(|_| "Application operation timed out. Check installed before retrying.".to_string())
    .and_then(|r| r);
    let _ = channel.close().await;
    result
}
#[tauri::command]
pub async fn ssh_applications_scan(
    service: tauri::State<'_, SshService>,
    state: tauri::State<'_, ApplicationState>,
    source: Source,
) -> Result<Value, String> {
    let _lease = lease(&state, &source.profile_id)?;
    call(
        &service,
        &source,
        "scan",
        "",
        "",
        None,
        Zeroizing::new(String::new()),
        None,
    )
    .await
}
#[tauri::command]
pub async fn ssh_applications_prepare(
    service: tauri::State<'_, SshService>,
    state: tauri::State<'_, ApplicationState>,
    source: Source,
    item: String,
    operation: String,
) -> Result<Value, String> {
    validate_action(&item, &operation)?;
    let _lease = lease(&state, &source.profile_id)?;
    let result = call(
        &service,
        &source,
        "prepare",
        &item,
        &operation,
        None,
        Zeroizing::new(String::new()),
        None,
    )
    .await?;
    if !result["plan"].is_object() || !result["review"].is_object() {
        return Err("Invalid application plan.".into());
    }
    let token = Uuid::new_v4().to_string();
    let mut reviews = state
        .reviews
        .lock()
        .map_err(|_| "Application state unavailable.")?;
    reviews.retain(|_, r| r.deadline > Instant::now());
    if reviews.len() >= 32 {
        return Err("Too many pending Application reviews.".into());
    }
    reviews.insert(
        token.clone(),
        Review {
            source,
            item,
            operation,
            plan: result["plan"].clone(),
            deadline: Instant::now() + Duration::from_secs(300),
        },
    );
    Ok(json!({"reviewId":token,"details":result["review"],"command":command()}))
}
#[tauri::command]
pub fn ssh_applications_reject(
    state: tauri::State<'_, ApplicationState>,
    review_id: String,
) -> Result<(), String> {
    state
        .reviews
        .lock()
        .map_err(|_| "Application state unavailable.")?
        .remove(&review_id);
    Ok(())
}
#[tauri::command]
pub async fn ssh_applications_apply(
    service: tauri::State<'_, SshService>,
    state: tauri::State<'_, ApplicationState>,
    review_id: String,
    sudo_password: String,
    on_progress: Channel<Value>,
) -> Result<Value, String> {
    let password = Zeroizing::new(sudo_password);
    let review = state
        .reviews
        .lock()
        .map_err(|_| "Application state unavailable.")?
        .remove(&review_id)
        .ok_or("Review expired. Check installed and review again.")?;
    if review.deadline <= Instant::now() {
        return Err("Review expired. Check installed and review again.".into());
    }
    let _lease = lease(&state, &review.source.profile_id)?;
    call(
        &service,
        &review.source,
        "install",
        &review.item,
        &review.operation,
        Some(&review.plan),
        password,
        Some(&on_progress),
    )
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn actions_are_fixed_and_sources_reject_extra_fields() {
        assert!(validate_action("neovim", "install").is_ok());
        assert!(validate_action("git", "remove").is_ok());
        assert!(validate_action("", "refresh").is_ok());
        for (item, op) in [
            ("sudo", "remove"),
            ("git; reboot", "install"),
            ("neovim", "shell"),
            ("neovim", "refresh"),
        ] {
            assert!(validate_action(item, op).is_err());
        }
        assert!(serde_json::from_value::<Source>(
            json!({"profileId":"a","profileRevision":"b","connectionId":"c","username":"root"})
        )
        .is_err());
        assert!(script().len() < 100000);
    }
    #[test]
    fn operation_lease_rejects_overlap_and_releases() {
        let state = ApplicationState::default();
        let first = lease(&state, "one").unwrap();
        assert!(lease(&state, "one").is_err());
        drop(first);
        assert!(lease(&state, "one").is_ok());
    }
}
