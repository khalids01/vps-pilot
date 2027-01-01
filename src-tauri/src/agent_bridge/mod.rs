//! Private, explicitly enabled local MCP transport.
#[cfg(test)]
pub(crate) mod codex_fixture;
mod dispatch;
pub(crate) mod locked_review;
mod session;
mod socket;

use crate::{
    security::Security,
    ssh::{agent_reads::ApprovedServer as ProfileGrant, SshService},
};
use dispatch::{Authority, NativeAuthority};
use pilot_contract::{local::Executable, Error};
use session::Pairing;
use std::{
    io,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::Manager;
use tokio::{
    sync::{watch, Mutex},
    task::{JoinHandle, JoinSet},
};
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct Bridge(Mutex<Option<Running>>);

struct Running {
    expected: Executable,
    pairing: Arc<Pairing>,
    shutdown: watch::Sender<bool>,
    listener: JoinHandle<()>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    enabled: bool,
    executable: Option<String>,
    review: Option<session::ReviewState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    next_read: Option<session::ReadStatus>,
}

impl Bridge {
    async fn enable(
        &self,
        runtime: &Path,
        expected: Executable,
        authority: Arc<impl Authority>,
    ) -> io::Result<()> {
        let mut state = self.0.lock().await;
        if state
            .as_ref()
            .is_some_and(|running| !running.listener.is_finished())
        {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "Local MCP is already enabled",
            ));
        }
        if authority.epoch().is_none() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "VPS Pilot is locked",
            ));
        }
        let endpoint = socket::Endpoint::bind(runtime).await?;
        if authority.epoch().is_none() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "VPS Pilot is locked",
            ));
        }
        let pairing = Arc::new(Pairing::default());
        let (shutdown, rx) = watch::channel(false);
        let listener = tokio::spawn(listen(
            endpoint,
            expected.clone(),
            pairing.clone(),
            authority,
            rx,
        ));
        *state = Some(Running {
            expected,
            pairing,
            shutdown,
            listener,
        });
        Ok(())
    }

    pub(crate) async fn disable(&self) {
        let mut state = self.0.lock().await;
        if let Some(running) = state.take() {
            running.pairing.revoke(None, Error::AppUnavailable);
            let _ = running.shutdown.send(true);
            let _ = running.listener.await;
        }
    }

    async fn status(&self) -> Status {
        let state = self.0.lock().await;
        let running = state
            .as_ref()
            .filter(|running| !running.listener.is_finished());
        Status {
            enabled: running.is_some(),
            executable: running
                .map(|running| running.expected.path().to_string_lossy().into_owned()),
            review: running.and_then(|running| running.pairing.state()),
            next_read: None,
        }
    }
}

async fn listen(
    endpoint: socket::Endpoint,
    expected: Executable,
    pairing: Arc<Pairing>,
    authority: Arc<impl Authority>,
    mut shutdown: watch::Receiver<bool>,
) {
    let mut peers = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _ = shutdown.changed() => break,
            _ = peers.join_next(), if !peers.is_empty() => {},
            accepted = endpoint.listener.accept(), if peers.len() < 4 => {
                let Ok((stream, _)) = accepted else { break };
                peers.spawn(dispatch::serve(stream, expected.clone(), pairing.clone(), authority.clone(), shutdown.clone()));
            }
        }
    }
    peers.shutdown().await;
}

#[tauri::command]
pub(crate) async fn mcp_status(app: tauri::AppHandle) -> Status {
    let bridge = app.state::<Bridge>();
    let mut status = bridge.status().await;
    if let Some(lock) = app.state::<Security>().mcp_lock_snapshot() {
        if let Some(running) = bridge.0.lock().await.as_ref() {
            status.next_read = running.pairing.read_status(lock);
        }
    }
    status
}

#[tauri::command]
pub(crate) async fn mcp_enable(app: tauri::AppHandle, executable: String) -> Result<(), String> {
    let runtime = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .ok_or("A private XDG runtime directory is required.")?;
    let expected = Executable::open(Path::new(&executable))
        .map_err(|_| "Choose an executable you own that is writable only by its owner.")?;
    app.state::<Bridge>().enable(&runtime, expected, Arc::new(NativeAuthority(app.clone()))).await
        .map_err(|_| "Cannot enable local MCP. Check the app lock and private runtime directory, or close the other VPS Pilot instance.".into())
}

#[tauri::command]
pub(crate) async fn mcp_next_read(
    app: tauri::AppHandle,
    id: String,
    approve: Option<bool>,
) -> Result<(), String> {
    let id = Uuid::parse_str(&id).map_err(|_| "Invalid review.")?;
    let lock = app
        .state::<Security>()
        .mcp_lock_snapshot()
        .ok_or("Enable app lock first.")?;
    if lock.1 {
        return Err("Unlock VPS Pilot first.".into());
    }
    let bridge = app.state::<Bridge>();
    let state = bridge.0.lock().await;
    let running = state.as_ref().ok_or("Local MCP is disabled.")?;
    running
        .pairing
        .review_read(id, lock, approve)
        .map_err(|_| "The read review is no longer available.".into())
}

#[tauri::command]
pub(crate) async fn mcp_disable(app: tauri::AppHandle) {
    app.state::<Bridge>().disable().await;
}

#[tauri::command]
pub(crate) async fn mcp_review(
    app: tauri::AppHandle,
    id: String,
    selection: Option<Vec<String>>,
    pm2: Option<bool>,
) -> Result<(), String> {
    let id = Uuid::parse_str(&id).map_err(|_| "Invalid review.")?;
    let bridge = app.state::<Bridge>();
    let state = bridge.0.lock().await;
    let running = state.as_ref().ok_or("Local MCP is disabled.")?;
    let Some(selection) = selection else {
        running.pairing.revoke(Some(id), Error::ApprovalRequired);
        return Ok(());
    };
    let epoch = app
        .state::<Security>()
        .mcp_epoch()
        .ok_or("VPS Pilot is locked.")?;
    if selection.is_empty() || selection.len() > 100 {
        return Err("Choose at least one saved server.".into());
    }
    let saved = app
        .state::<SshService>()
        .profiles()
        .map_err(|_| "Server profiles are unavailable.")?;
    let scope: Vec<_> = saved
        .into_iter()
        .filter(|profile| selection.contains(&profile.id))
        .map(|profile| ProfileGrant {
            profile_id: profile.id,
            revision: profile.revision,
            server_id: Uuid::new_v4().to_string(),
            alias: profile.name,
        })
        .collect();
    if scope.len() != selection.len()
        || scope
            .iter()
            .any(|grant| !pilot_contract::valid_alias(&grant.alias))
    {
        return Err("Review the current saved profiles and their display names.".into());
    }
    if app.state::<Security>().mcp_epoch() != Some(epoch) {
        return Err("The app lock changed. Start a new review.".into());
    }
    running
        .pairing
        .approve(id, scope, epoch, pm2.unwrap_or(false))
        .map_err(|_| "The MCP review expired or was already decided.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pilot_contract::{
        local::{DIRECTORY, SOCKET},
        Operation, Outcome,
    };
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;

    struct Unlocked;

    impl Authority for Unlocked {
        fn epoch(&self) -> Option<u64> {
            Some(0)
        }

        async fn execute(&self, _: &session::Grant, _: Operation, _: Duration) -> Outcome {
            panic!("unpaired client reached native dispatch")
        }
    }

    #[tokio::test]
    async fn default_off_and_disabling_closes_pending_peer_and_removes_socket() {
        let bridge = Bridge::default();
        let runtime = tempfile::tempdir().unwrap();
        std::fs::set_permissions(runtime.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let path = runtime.path().join(DIRECTORY).join(SOCKET);
        assert!(!bridge.status().await.enabled);
        assert!(!path.exists());
        let current = Executable::open(&std::env::current_exe().unwrap()).unwrap();
        bridge
            .enable(runtime.path(), current, Arc::new(Unlocked))
            .await
            .unwrap();
        let client = tokio::net::UnixStream::connect(&path).await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            while bridge.status().await.review.is_none() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        bridge.disable().await;
        drop(client);
        assert!(!bridge.status().await.enabled);
        assert!(bridge.status().await.review.is_none());
        assert!(!path.exists());
    }
}
