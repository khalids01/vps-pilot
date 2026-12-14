//! New JS applications: typed non-secret workflows and one-use native reviews.
use super::*;
use russh::ChannelMsg;
use serde::{Deserialize, Serialize};

const KEY: &str = "new-app-deployments-v1";
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct App {
    id: String,
    profile_id: String,
    pub(super) name: String,
    repository: String,
    branch: String,
    folder: String,
    workdir: String,
    deploy_key: bool,
    env_file: String,
    commands: Vec<String>,
    launch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    start_pm2: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    staging_source: Option<String>,
    pub(super) port: u16,
    pub(super) domain: String,
}
fn relative(value: &str) -> bool {
    !value.starts_with('/')
        && value.len() <= 512
        && !value.chars().any(char::is_control)
        && value.split('/').all(|part| part != "..")
}
impl App {
    fn validate_repository(&self) -> Result<(), String> {
        let repository = self
            .repository
            .strip_prefix("https://github.com/")
            .or_else(|| self.repository.strip_prefix("git@github.com:"))
            .or_else(|| self.repository.strip_prefix("ssh://git@github.com/"))
            .ok_or("Enter a GitHub.com repository URL without credentials.")?;
        let repository = repository.trim_end_matches('/').trim_end_matches(".git");
        let parts: Vec<_> = repository.split('/').collect();
        let part = |v: &&str| {
            !v.is_empty()
                && *v != "."
                && *v != ".."
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        };
        if Uuid::parse_str(&self.id).is_err()
            || Uuid::parse_str(&self.profile_id).is_err()
            || parts.len() != 2
            || !parts.iter().all(part)
            || self.repository.len() > 512
        {
            return Err(
                "Enter a GitHub.com repository URL without credentials or query parameters.".into(),
            );
        }
        Ok(())
    }
    fn validate(&self) -> Result<(), String> {
        if self.staging_source.is_some() && !self.deploy_key {
            if self.repository.is_empty()
                || self.repository.len() > 512
                || self.repository.chars().any(char::is_control)
            {
                return Err("Choose a supported HTTPS or SSH repository.".into());
            }
        } else {
            self.validate_repository()?;
        }
        let name = |v: &str| {
            !v.is_empty()
                && v != "."
                && v != ".."
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        };
        if Uuid::parse_str(&self.id).is_err()
            || Uuid::parse_str(&self.profile_id).is_err()
            || self.name.len() > 64
            || !name(&self.name)
            || self.name.starts_with('-')
            || self.branch.len() > 128
            || self.branch.starts_with('-')
            || self.branch.chars().any(char::is_control)
            || !self.folder.starts_with('/')
            || self.folder == "/"
            || self.folder.len() > 1024
            || self.folder.split('/').any(|p| p == "..")
            || self.folder.chars().any(char::is_control)
            || !relative(&self.workdir)
            || !relative(&self.env_file)
            || (!self.env_file.is_empty()
                && !self
                    .env_file
                    .rsplit('/')
                    .next()
                    .is_some_and(|n| n == ".env" || n.starts_with(".env.")))
            || self.commands.len() > 18
            || self.commands.iter().any(|c| {
                c.trim().is_empty()
                    || c.len() > 4096
                    || c.contains('\0')
                    || c.split(|v: char| !v.is_alphanumeric() && v != '_')
                        .any(|w| w == "sudo")
            })
            || self.launch.trim().is_empty()
            || self.launch.len() > 1024
            || self.launch.chars().any(char::is_control)
            || self
                .staging_source
                .as_ref()
                .is_some_and(|source| source.len() > 2048 || source.chars().any(char::is_control))
            || self.port < 1024
            || !valid_domain(&self.domain)
        {
            return Err("Invalid app settings. Use a unique process name, application path, non-secret commands and port 1024–65535.".into());
        }
        Ok(())
    }
}
pub(super) fn valid_domain(value: &str) -> bool {
    value.is_empty()
        || (value.len() <= 253
            && value.contains('.')
            && value.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            }))
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Document {
    version: u8,
    pub(super) apps: Vec<App>,
}
pub(super) fn document(value: &str) -> Result<Document, String> {
    if value.len() > 256000 {
        return Err("Deployment storage limit exceeded.".into());
    }
    let doc: Document = serde_json::from_str(value)
        .map_err(|_| "Invalid deployment workflows. Existing data was preserved.")?;
    if doc.version != 1 || doc.apps.len() > 50 {
        return Err("Unsupported deployment document version or app count.".into());
    }
    let mut ids = std::collections::HashSet::new();
    for app in &doc.apps {
        app.validate()?;
        if !ids.insert(&app.id) {
            return Err("Duplicate deployment ID.".into());
        }
    }
    Ok(doc)
}
#[tauri::command]
pub fn ssh_app_workflows_load(
    db: tauri::State<'_, Arc<crate::database::LocalDatabase>>,
) -> Result<String, String> {
    let value = db.import(KEY, "{\"version\":1,\"apps\":[]}")?;
    document(&value)?;
    Ok(value)
}
#[tauri::command]
pub fn ssh_app_workflows_save(
    db: tauri::State<'_, Arc<crate::database::LocalDatabase>>,
    expected: String,
    value: String,
) -> Result<(), String> {
    document(&value)?;
    db.compare_and_swap(KEY, &expected, &value)
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    profile_id: String,
    profile_revision: String,
    connection_id: String,
    operation: Operation,
    app: App,
}
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Key,
    Test,
    Prepare,
    Inspect,
    Port,
    Verify,
    Deploy,
}
#[derive(Default)]
pub struct AppDeployState {
    reviews: Mutex<HashMap<String, (Request, Instant)>>,
}
async fn identity(service: &SshService, request: &Request) -> Result<(), String> {
    if request.app.profile_id != request.profile_id
        || service.profile(&request.profile_id)?.revision != request.profile_revision
        || service
            .runtime
            .lock()
            .await
            .connection_ids
            .get(&request.profile_id)
            != Some(&request.connection_id)
    {
        return Err("Server or connection changed. Review again.".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn ssh_app_review(
    service: tauri::State<'_, SshService>,
    state: tauri::State<'_, AppDeployState>,
    request: Request,
) -> Result<String, String> {
    match request.operation {
        Operation::Key | Operation::Test => request.app.validate_repository()?,
        Operation::Port if request.app.port >= 1024 => {}
        Operation::Verify
            if !request.app.domain.is_empty() && valid_domain(&request.app.domain) => {}
        Operation::Port | Operation::Verify => return Err("Choose a valid port or domain.".into()),
        Operation::Inspect => {
            let folder = &request.app.folder;
            if !folder.starts_with('/')
                || folder.len() > 1024
                || folder.split('/').any(|part| part == "..")
                || folder.chars().any(char::is_control)
            {
                return Err("Choose an absolute project directory.".into());
            }
        }
        _ => request.app.validate()?,
    }
    identity(&service, &request).await?;
    let mut reviews = state
        .reviews
        .lock()
        .map_err(|_| "Deployment state unavailable.")?;
    reviews.retain(|_, (_, time)| time.elapsed() < Duration::from_secs(300));
    if reviews.len() >= 32 {
        return Err("Too many pending reviews.".into());
    }
    let id = Uuid::new_v4().to_string();
    reviews.insert(id.clone(), (request, Instant::now()));
    Ok(id)
}
#[tauri::command]
pub fn ssh_app_reject(
    state: tauri::State<'_, AppDeployState>,
    review_id: String,
) -> Result<(), String> {
    state
        .reviews
        .lock()
        .map_err(|_| "Deployment state unavailable.")?
        .remove(&review_id);
    Ok(())
}
#[tauri::command]
pub async fn ssh_app_apply(
    service: tauri::State<'_, SshService>,
    state: tauri::State<'_, AppDeployState>,
    pm2: tauri::State<'_, super::pm2::Pm2State>,
    review_id: String,
    output: tauri::ipc::Channel<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let (request, issued) = state
        .reviews
        .lock()
        .map_err(|_| "Deployment state unavailable.")?
        .remove(&review_id)
        .ok_or("Review expired. Review again.")?;
    if issued.elapsed() > Duration::from_secs(300) {
        return Err("Review expired. Review again.".into());
    }
    identity(&service, &request).await?;
    {
        let mut running = pm2
            .running
            .lock()
            .map_err(|_| "Deployment state unavailable.")?;
        if running.len() >= 4 || !running.insert(request.profile_id.clone()) {
            return Err("A PM2 operation is already running on this server.".into());
        }
    }
    let _lease = super::pm2::RunLease(&pm2, request.profile_id.clone());
    let mut channel = {
        let runtime = service.runtime.lock().await;
        if runtime.connection_ids.get(&request.profile_id) != Some(&request.connection_id) {
            return Err("Connection changed.".into());
        }
        timeout(
            NETWORK_TIMEOUT,
            runtime
                .connections
                .get(&request.profile_id)
                .ok_or("Connect first.")?
                .channel_open_session(),
        )
        .await
        .map_err(|_| "Deployment channel timed out.")?
        .map_err(|_| "Cannot open deployment channel.")?
    };
    let payload = serde_json::to_vec(&request).map_err(|_| "Invalid deployment request.")?;
    let access_only = matches!(
        request.operation,
        Operation::Key | Operation::Test | Operation::Inspect | Operation::Port | Operation::Verify
    );
    let budget = Duration::from_secs(if access_only { 120 } else { 1800 });
    let result = timeout(budget, async {
        channel
            .exec(
                true,
                format!(
                    "/usr/bin/python3 -I -S -u -c {}",
                    super::docker::quoted(include_str!("app_deploy.py"))
                ),
            )
            .await
            .map_err(|_| "Cannot start deployment.")?;
        channel
            .data(payload.as_slice())
            .await
            .map_err(|_| "Cannot send deployment.")?;
        channel.eof().await.map_err(|_| "Cannot send deployment.")?;
        let mut pending = Vec::new();
        let mut total = 0;
        let mut code = None;
        let mut receipt = None;
        let mut failure = None;
        while let Some(message) = channel.wait().await {
            match message {
                ChannelMsg::Data { data } => {
                    total += data.len();
                    if total > 262144 {
                        return Err(
                            "Deployment response limit reached. Inspect the server.".to_string()
                        );
                    }
                    pending.extend_from_slice(&data);
                    while let Some(end) = pending.iter().position(|b| *b == b'\n') {
                        let line: Vec<_> = pending.drain(..=end).collect();
                        let event: serde_json::Value = serde_json::from_slice(&line)
                            .map_err(|_| "Invalid deployment response.")?;
                        if event["status"] == "result" {
                            receipt = Some(event.clone());
                        }
                        if event["status"] == "failed" {
                            failure = event["message"].as_str().map(str::to_owned);
                        }
                        output.send(event).map_err(|_| {
                            "Deployment view closed. Inspect the server before retrying."
                        })?;
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                _ => {}
            }
        }
        if code == Some(0) && pending.is_empty() {
            receipt.ok_or_else(|| "Deployment did not provide a verified result.".to_string())
        } else {
            Err(failure.unwrap_or_else(|| {
                "Deployment interrupted. Inspect partial work before retrying.".to_string()
            }))
        }
    })
    .await;
    if !matches!(&result, Ok(Ok(_))) {
        let _ = channel.signal(russh::Sig::TERM).await;
    }
    let _ = channel.close().await;
    result.map_err(|_| {
        if access_only {
            "GitHub access check timed out. Check the VPS network and deploy-key setup, then test again.".to_string()
        } else {
            "Deployment timed out. Remote work may continue; inspect before retrying.".to_string()
        }
    })?
}

#[tauri::command]
pub fn ssh_app_github_settings(app_handle: tauri::AppHandle, app: App) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.validate_repository()?;
    let repository = app
        .repository
        .strip_prefix("https://github.com/")
        .or_else(|| app.repository.strip_prefix("git@github.com:"))
        .or_else(|| app.repository.strip_prefix("ssh://git@github.com/"))
        .ok_or("Invalid GitHub repository.")?;
    let repository = repository.trim_end_matches('/').trim_end_matches(".git");
    app_handle
        .opener()
        .open_url(
            format!("https://github.com/{repository}/settings/keys"),
            None::<&str>,
        )
        .map_err(|_| "Cannot open GitHub. Copy the repository settings URL instead.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn app() -> App {
        serde_json::from_value(serde_json::json!({"id":Uuid::new_v4(),"profileId":Uuid::new_v4(),"name":"web","repository":"https://github.com/owner/web.git","branch":"","folder":"/srv/web","workdir":"","deployKey":true,"envFile":".env","commands":["npm ci"],"launch":"npm run start","port":3100,"domain":"web.example.com"})).unwrap()
    }
    #[test]
    fn repository_access_setup_precedes_destination_and_runtime_settings() {
        let mut draft = app();
        draft.name.clear();
        draft.folder.clear();
        draft.launch.clear();
        draft.port = 0;
        assert!(draft.validate_repository().is_ok());
        assert!(draft.validate().is_err());
    }
    #[test]
    fn validates_urls_paths_and_commands() {
        let a = app();
        assert!(a.validate().is_ok());
        for url in [
            "https://token@github.com/a/b",
            "https://evil.test/a/b",
            "https://github.com/a/b?token=x",
            "git@github.com:../app",
            "https://github.com/a/b\n",
        ] {
            let mut b = a.clone();
            b.repository = url.into();
            assert!(b.validate().is_err(), "{url}");
        }
        for path in ["/srv/../etc/app", "relative", "/"] {
            let mut b = a.clone();
            b.folder = path.into();
            assert!(b.validate().is_err());
        }
        let mut b = a.clone();
        b.workdir = "../other".into();
        assert!(b.validate().is_err());
        b = a.clone();
        b.commands = vec!["sudo npm i".into()];
        assert!(b.validate().is_err());
        b = a.clone();
        b.port = 80;
        assert!(b.validate().is_err());
    }
    #[test]
    fn storage_refuses_future_corrupt_duplicate_and_secret_fields() {
        let value = serde_json::json!({"version":1,"apps":[app()]});
        assert!(document(&value.to_string()).is_ok());
        let mut bad = value.clone();
        bad["apps"][0]["privateKey"] = serde_json::json!("secret");
        assert!(document(&bad.to_string()).is_err());
        bad = value.clone();
        bad["version"] = serde_json::json!(2);
        assert!(document(&bad.to_string()).is_err());
        bad = value.clone();
        let copy = bad["apps"][0].clone();
        bad["apps"].as_array_mut().unwrap().push(copy);
        assert!(document(&bad.to_string()).is_err());
    }
    #[test]
    fn domain_is_a_hostname_not_a_config_injection() {
        for v in ["app.example.com", "", "xn--bcher-kva.example"] {
            assert!(valid_domain(v));
        }
        for v in [
            "*.example.com",
            "https://example.com",
            "example.com {",
            "x..com",
            "-a.com",
        ] {
            assert!(!valid_domain(v));
        }
    }
}
