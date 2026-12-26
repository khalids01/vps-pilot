use super::{Client, Runtime, SshService, NETWORK_TIMEOUT};
use crate::database::LocalDatabase;
use russh::{client, Channel, Disconnect};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::State;
use tokio::{
    net::{TcpListener, TcpStream},
    sync::watch,
    task::JoinSet,
    time::{sleep, timeout},
};

const LOOPBACK: &str = "127.0.0.1";

struct RemoteForward {
    target: u16,
    source: Option<Arc<client::Handle<Client>>>,
    stop: watch::Receiver<bool>,
    clients: JoinSet<()>,
}

#[derive(Clone, Default)]
pub(super) struct RemoteForwards(Arc<Mutex<HashMap<u32, RemoteForward>>>);

impl RemoteForwards {
    pub(super) fn accept(
        &self,
        channel: Channel<client::Msg>,
        address: &str,
        port: u32,
        reply: client::ChannelOpenHandle,
    ) {
        if address != LOOPBACK {
            return;
        }
        let mut forwards = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let Some(forward) = forwards.get_mut(&port) else {
            return;
        };
        while forward.clients.try_join_next().is_some() {}
        let target = forward.target;
        let source = forward.source.clone();
        let mut stop = forward.stop.clone();
        forward.clients.spawn(async move {
            tokio::select! {
                _ = stop.changed() => {}
                _ = async {
                    if let Some(source) = source {
                        if let Ok(Ok(upstream)) = timeout(
                            NETWORK_TIMEOUT,
                            source.channel_open_direct_tcpip(LOOPBACK, target.into(), LOOPBACK, 0),
                        ).await {
                            reply.accept().await;
                            let _ = tokio::io::copy_bidirectional(
                                &mut upstream.into_stream(), &mut channel.into_stream(),
                            ).await;
                        }
                    } else if let Ok(Ok(mut socket)) = timeout(NETWORK_TIMEOUT, TcpStream::connect((LOOPBACK, target))).await {
                        reply.accept().await;
                        let mut stream = channel.into_stream();
                        let _ = tokio::io::copy_bidirectional(&mut socket, &mut stream).await;
                    }
                } => {}
            }
        });
    }

    async fn close(&self, port: u16) {
        let forward = self
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&port.into());
        if let Some(mut forward) = forward {
            forward.clients.shutdown().await;
        }
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ForwardInfo {
    id: String,
    pub(super) profile_id: String,
    from_host: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_profile_id: Option<String>,
    from_port: u16,
    to_port: u16,
}

impl ForwardInfo {
    fn valid_source(&self) -> bool {
        self.source_profile_id.as_ref().is_none_or(|source| {
            !self.from_host && source != &self.profile_id && uuid::Uuid::parse_str(source).is_ok()
        })
    }

    fn listens_remotely(&self) -> bool {
        self.from_host || self.source_profile_id.is_some()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardStatus {
    #[serde(flatten)]
    info: ForwardInfo,
    active: bool,
}

const FORWARDS_KEY: &str = "ssh_port_forwards";

#[derive(Default)]
pub(super) struct SavedForwards {
    database: Option<Arc<LocalDatabase>>,
    memory: Vec<ForwardInfo>,
}

impl SavedForwards {
    pub(super) fn with_database(database: Arc<LocalDatabase>) -> Self {
        Self {
            database: Some(database),
            memory: Vec::new(),
        }
    }

    fn read(&self) -> Result<(Vec<ForwardInfo>, Option<String>), String> {
        let Some(db) = &self.database else {
            return Ok((self.memory.clone(), None));
        };
        let raw = match db.read(FORWARDS_KEY)? {
            Some(raw) => raw,
            None => db.import(FORWARDS_KEY, "[]")?,
        };
        let entries: Vec<ForwardInfo> =
            serde_json::from_str(&raw).map_err(|_| "Saved port forwards could not be read.")?;
        if entries.iter().enumerate().any(|(index, entry)| {
            uuid::Uuid::parse_str(&entry.id).is_err()
                || uuid::Uuid::parse_str(&entry.profile_id).is_err()
                || !entry.valid_source()
                || entry.from_port == 0
                || entry.to_port == 0
                || entries[..index].iter().any(|other| other.id == entry.id)
        }) {
            return Err("Saved port forwards contain invalid entries.".into());
        }
        Ok((entries, Some(raw)))
    }

    fn commit(
        &mut self,
        entries: Vec<ForwardInfo>,
        original: Option<String>,
    ) -> Result<(), String> {
        if let Some(db) = &self.database {
            let value = serde_json::to_string(&entries)
                .map_err(|_| "Could not encode saved port forwards.")?;
            db.compare_and_swap(
                FORWARDS_KEY,
                &original.ok_or("Saved port forwards are unavailable.")?,
                &value,
            )?;
        } else {
            self.memory = entries;
        }
        Ok(())
    }
}

pub(super) struct Forward {
    pub(super) info: ForwardInfo,
    stop: watch::Sender<bool>,
    listener: Option<tokio::task::JoinHandle<()>>,
}

async fn local_listener(
    listener: TcpListener,
    handle: Arc<client::Handle<Client>>,
    target: u16,
    mut stop: watch::Receiver<bool>,
) {
    let mut clients = JoinSet::new();
    loop {
        if handle.is_closed() {
            break;
        }
        tokio::select! {
            _ = stop.changed() => break,
            _ = sleep(Duration::from_secs(1)) => {},
            _ = clients.join_next(), if !clients.is_empty() => {},
            result = listener.accept() => {
                let Ok((mut socket, peer)) = result else { break; };
                let handle = handle.clone();
                let mut stop = stop.clone();
                clients.spawn(async move {
                    tokio::select! {
                        _ = stop.changed() => {}
                        _ = async {
                            if let Ok(Ok(channel)) = timeout(NETWORK_TIMEOUT, handle.channel_open_direct_tcpip(LOOPBACK, target.into(), peer.ip().to_string(), peer.port().into())).await {
                                let mut stream = channel.into_stream();
                                let _ = tokio::io::copy_bidirectional(&mut socket, &mut stream).await;
                            }
                        } => {}
                    }
                });
            }
        }
    }
    clients.shutdown().await;
}

#[tauri::command]
pub async fn ssh_forward_start(
    service: State<'_, SshService>,
    profile_id: String,
    from_host: bool,
    from_port: u16,
    to_port: u16,
    source_profile_id: Option<String>,
) -> Result<ForwardInfo, String> {
    start(
        &service,
        profile_id,
        from_host,
        from_port,
        to_port,
        source_profile_id,
    )
    .await
}

async fn start(
    service: &SshService,
    profile_id: String,
    from_host: bool,
    from_port: u16,
    to_port: u16,
    source_profile_id: Option<String>,
) -> Result<ForwardInfo, String> {
    if from_port == 0 || to_port == 0 {
        return Err("Ports must be between 1 and 65535.".into());
    }
    let mut info = ForwardInfo {
        id: uuid::Uuid::new_v4().to_string(),
        profile_id,
        from_host,
        from_port,
        to_port,
        source_profile_id,
    };
    if !info.valid_source() {
        return Err("Choose two different machines.".into());
    }
    let mut runtime = service.runtime.lock().await;
    if runtime.shutting_down {
        return Err("VPS Pilot is closing.".into());
    }
    let (mut entries, original) = runtime.saved_forwards.read()?;
    if let Some(saved) = entries.iter().find(|saved| {
        saved.profile_id == info.profile_id
            && saved.from_host == info.from_host
            && saved.source_profile_id == info.source_profile_id
            && saved.from_port == info.from_port
            && saved.to_port == info.to_port
    }) {
        info.id = saved.id.clone();
    } else {
        connected_handle(&runtime, &info.profile_id)?;
        if let Some(source) = &info.source_profile_id {
            connected_handle(&runtime, source)?;
        }
        entries.push(info.clone());
        runtime.saved_forwards.commit(entries, original)?;
    }
    activate(&mut runtime, &info, &service.runtime).await?;
    Ok(info)
}

#[tauri::command]
pub async fn ssh_forward_resume(service: State<'_, SshService>, id: String) -> Result<(), String> {
    resume(&service, id).await
}

async fn resume(service: &SshService, id: String) -> Result<(), String> {
    let mut runtime = service.runtime.lock().await;
    let (entries, _) = runtime.saved_forwards.read()?;
    let info = entries
        .iter()
        .find(|info| info.id == id)
        .ok_or("Saved port forward no longer exists.")?;
    activate(&mut runtime, info, &service.runtime).await
}

fn prune(runtime: &mut Runtime) {
    let Runtime {
        connections,
        forwards,
        ..
    } = runtime;
    forwards.retain(|_, forward| {
        connections
            .get(&forward.info.profile_id)
            .is_some_and(|h| !h.is_closed())
            && forward
                .listener
                .as_ref()
                .is_none_or(|task| !task.is_finished())
    });
}

fn connected_handle(
    runtime: &Runtime,
    profile: &str,
) -> Result<Arc<client::Handle<Client>>, String> {
    runtime
        .connections
        .get(profile)
        .filter(|handle| !handle.is_closed())
        .cloned()
        .ok_or_else(|| "Connect to the selected machines first.".into())
}

async fn activate(
    runtime: &mut Runtime,
    info: &ForwardInfo,
    shared: &Arc<tokio::sync::Mutex<Runtime>>,
) -> Result<(), String> {
    if runtime.shutting_down {
        return Err("VPS Pilot is closing.".into());
    }
    prune(runtime);
    if runtime.forwards.contains_key(&info.id) {
        return Ok(());
    }
    let ForwardInfo {
        profile_id,
        from_port,
        to_port,
        ..
    } = info;
    let (from_port, to_port) = (*from_port, *to_port);
    let handle = connected_handle(runtime, profile_id)?;
    let source = info
        .source_profile_id
        .as_deref()
        .map(|id| connected_handle(runtime, id))
        .transpose()?;
    let (stop, receiver) = watch::channel(false);
    let monitor = receiver.clone();
    let listener = if info.listens_remotely() {
        let remote = runtime
            .remote_forwards
            .get(profile_id)
            .ok_or("SSH connection is unavailable.")?;
        if remote
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(&u32::from(to_port))
        {
            return Err("This VPS port is already forwarded.".into());
        }
        remote.0.lock().unwrap_or_else(|e| e.into_inner()).insert(
            to_port.into(),
            RemoteForward {
                target: from_port,
                source: source.clone(),
                stop: receiver,
                clients: JoinSet::new(),
            },
        );
        let result = timeout(
            NETWORK_TIMEOUT,
            handle.tcpip_forward(LOOPBACK, to_port.into()),
        )
        .await;
        if !matches!(result, Ok(Ok(_))) {
            remote.close(to_port).await;
            if result.is_err() {
                let _ = timeout(
                    NETWORK_TIMEOUT,
                    handle.cancel_tcpip_forward(LOOPBACK, to_port.into()),
                )
                .await;
            }
            return Err("Could not open the VPS listening port. Check whether it is in use and SSH forwarding is permitted.".into());
        }
        None
    } else {
        let listener = TcpListener::bind((LOOPBACK, to_port))
            .await
            .map_err(|error| format!("Could not open the Host listening port: {error}"))?;
        Some(tokio::spawn(local_listener(
            listener, handle, from_port, receiver,
        )))
    };
    runtime.forwards.insert(
        info.id.clone(),
        Forward {
            info: info.clone(),
            stop,
            listener,
        },
    );
    if let Some(source) = source {
        tokio::spawn(watch_source(
            Arc::downgrade(shared),
            info.id.clone(),
            source,
            monitor,
        ));
    }
    Ok(())
}

async fn watch_source(
    runtime: std::sync::Weak<tokio::sync::Mutex<Runtime>>,
    id: String,
    source: Arc<client::Handle<Client>>,
    mut stop: watch::Receiver<bool>,
) {
    loop {
        tokio::select! {
            _ = stop.changed() => return,
            _ = sleep(Duration::from_secs(1)) => {}
        }
        if source.is_closed() {
            let Some(runtime) = runtime.upgrade() else {
                return;
            };
            let mut runtime = runtime.lock().await;
            if stop.has_changed().is_err() || stop_active(&mut runtime, &id).await.is_ok() {
                return;
            }
        }
    }
}

pub(super) async fn stop_source_forwards(runtime: &mut Runtime, profile: &str) {
    let ids: Vec<_> = runtime
        .forwards
        .values()
        .filter(|forward| forward.info.source_profile_id.as_deref() == Some(profile))
        .map(|forward| forward.info.id.clone())
        .collect();
    for id in ids {
        // A failed cancellation can be retried by the source watcher after disconnect.
        let _ = stop_active(runtime, &id).await;
    }
}

#[tauri::command]
pub async fn ssh_forward_list(
    service: State<'_, SshService>,
) -> Result<Vec<ForwardStatus>, String> {
    list(&service).await
}

async fn list(service: &SshService) -> Result<Vec<ForwardStatus>, String> {
    let mut runtime = service.runtime.lock().await;
    prune(&mut runtime);
    let (entries, _) = runtime.saved_forwards.read()?;
    Ok(entries
        .into_iter()
        .map(|info| ForwardStatus {
            active: runtime.forwards.contains_key(&info.id),
            info,
        })
        .collect())
}

#[tauri::command]
pub async fn ssh_forward_stop(service: State<'_, SshService>, id: String) -> Result<(), String> {
    stop(&service, id).await
}

async fn stop(service: &SshService, id: String) -> Result<(), String> {
    let mut runtime = service.runtime.lock().await;
    stop_active(&mut runtime, &id).await
}

async fn stop_active(runtime: &mut Runtime, id: &str) -> Result<(), String> {
    let Some(info) = runtime.forwards.get(id).map(|forward| forward.info.clone()) else {
        return Ok(());
    };
    if info.listens_remotely() {
        if let Some(handle) = runtime
            .connections
            .get(&info.profile_id)
            .filter(|h| !h.is_closed())
        {
            timeout(
                NETWORK_TIMEOUT,
                handle.cancel_tcpip_forward(LOOPBACK, info.to_port.into()),
            )
            .await
            .map_err(|_| "Stopping the VPS listener timed out.")?
            .map_err(|_| "The VPS could not stop the listener.")?;
        }
        if let Some(remote) = runtime.remote_forwards.get(&info.profile_id) {
            remote.close(info.to_port).await;
        }
    }
    if let Some(forward) = runtime.forwards.remove(id) {
        drop(forward.stop);
        if let Some(listener) = forward.listener {
            let _ = listener.await;
        }
    }
    Ok(())
}

// Detach forwards while holding the runtime lock, then release them outside it.
pub(super) fn take_profile_forwards(runtime: &mut Runtime, profile_id: &str) -> Vec<Forward> {
    let ids: Vec<_> = runtime
        .forwards
        .iter()
        .filter(|(_, forward)| forward.info.profile_id == profile_id)
        .map(|(id, _)| id.clone())
        .collect();
    ids.into_iter()
        .filter_map(|id| runtime.forwards.remove(&id))
        .collect()
}

pub(super) async fn close_connection(
    forwards: Vec<Forward>,
    remote: Option<RemoteForwards>,
    handle: Option<Arc<client::Handle<Client>>>,
) {
    let had_forwards = !forwards.is_empty();
    let mut tasks = JoinSet::new();
    for forward in forwards {
        let remote = remote.clone();
        let handle = handle.clone();
        tasks.spawn(async move {
            let Forward {
                info,
                stop,
                listener,
            } = forward;
            drop(stop);
            if let Some(listener) = listener {
                let _ = listener.await;
            }
            if info.listens_remotely() {
                if let Some(remote) = remote {
                    remote.close(info.to_port).await;
                }
                if let Some(handle) = handle.filter(|handle| !handle.is_closed()) {
                    // The server acknowledges removing the remote listening socket.
                    // If that request fails, closing the SSH session still releases it.
                    let _ = timeout(
                        Duration::from_secs(3),
                        handle.cancel_tcpip_forward(LOOPBACK, info.to_port.into()),
                    )
                    .await;
                }
            }
        });
    }
    while tasks.join_next().await.is_some() {}
    if let Some(handle) = handle {
        let _ = timeout(Duration::from_secs(3), async {
            let _ = handle
                .disconnect(Disconnect::ByApplication, "Session closed", "")
                .await;
            while had_forwards && !handle.is_closed() {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
    }
}

impl SshService {
    pub async fn shutdown_forwards(&self) {
        let connections = {
            let mut runtime = self.runtime.lock().await;
            runtime.shutting_down = true;
            let profiles: std::collections::HashSet<_> = runtime
                .forwards
                .values()
                .map(|forward| forward.info.profile_id.clone())
                .collect();
            profiles
                .into_iter()
                .map(|profile| {
                    let forwards = take_profile_forwards(&mut runtime, &profile);
                    let remote = runtime.remote_forwards.remove(&profile);
                    let handle = runtime.connections.remove(&profile);
                    (forwards, remote, handle)
                })
                .collect::<Vec<_>>()
        };
        let mut tasks = JoinSet::new();
        for (forwards, remote, handle) in connections {
            tasks.spawn(close_connection(forwards, remote, handle));
        }
        while tasks.join_next().await.is_some() {}
    }
}

#[tauri::command]
pub async fn ssh_forward_delete(service: State<'_, SshService>, id: String) -> Result<(), String> {
    delete(&service, id).await
}

async fn delete(service: &SshService, id: String) -> Result<(), String> {
    let mut runtime = service.runtime.lock().await;
    let (mut entries, original) = runtime.saved_forwards.read()?;
    if !entries.iter().any(|entry| entry.id == id) {
        return Ok(());
    }
    stop_active(&mut runtime, &id).await?;
    entries.retain(|entry| entry.id != id);
    runtime.saved_forwards.commit(entries, original)
}

pub(super) struct VerifiedConnection {
    pub(super) handle: client::Handle<Client>,
    pub(super) remote_forwards: RemoteForwards,
}

impl VerifiedConnection {
    pub(super) fn is_closed(&self) -> bool {
        self.handle.is_closed()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::{
        keys::{Algorithm, PrivateKey},
        server::{self, Server as _},
    };
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        task::JoinHandle,
    };

    #[derive(Default)]
    struct ForwardingServer {
        listeners: HashMap<u32, JoinHandle<()>>,
    }
    impl Drop for ForwardingServer {
        fn drop(&mut self) {
            for (_, task) in self.listeners.drain() {
                task.abort();
            }
        }
    }
    impl server::Server for ForwardingServer {
        type Handler = Self;
        fn new_client(&mut self, _: Option<std::net::SocketAddr>) -> Self {
            Self::default()
        }
    }
    impl server::Handler for ForwardingServer {
        type Error = russh::Error;
        async fn auth_password(&mut self, _: &str, _: &str) -> Result<server::Auth, Self::Error> {
            Ok(server::Auth::Accept)
        }
        async fn channel_open_direct_tcpip(
            &mut self,
            channel: Channel<server::Msg>,
            address: &str,
            port: u32,
            _: &str,
            _: u32,
            reply: server::ChannelOpenHandle,
            _: &mut server::Session,
        ) -> Result<(), Self::Error> {
            if address != LOOPBACK {
                return Ok(());
            }
            if let Ok(mut socket) = TcpStream::connect((LOOPBACK, port as u16)).await {
                reply.accept().await;
                tokio::spawn(async move {
                    let _ = tokio::io::copy_bidirectional(&mut socket, &mut channel.into_stream())
                        .await;
                });
            }
            Ok(())
        }
        async fn tcpip_forward(
            &mut self,
            address: &str,
            port: &mut u32,
            session: &mut server::Session,
        ) -> Result<bool, Self::Error> {
            if address != LOOPBACK {
                return Ok(false);
            }
            let Ok(listener) = TcpListener::bind((LOOPBACK, *port as u16)).await else {
                return Ok(false);
            };
            let port = u32::from(listener.local_addr().unwrap().port());
            let handle = session.handle();
            self.listeners.insert(
                port,
                tokio::spawn(async move {
                    while let Ok((mut socket, peer)) = listener.accept().await {
                        if let Ok(channel) = handle
                            .channel_open_forwarded_tcpip(
                                LOOPBACK,
                                port,
                                LOOPBACK,
                                peer.port().into(),
                            )
                            .await
                        {
                            tokio::spawn(async move {
                                let _ = tokio::io::copy_bidirectional(
                                    &mut socket,
                                    &mut channel.into_stream(),
                                )
                                .await;
                            });
                        }
                    }
                }),
            );
            Ok(true)
        }
        async fn cancel_tcpip_forward(
            &mut self,
            address: &str,
            port: u32,
            _: &mut server::Session,
        ) -> Result<bool, Self::Error> {
            if address != LOOPBACK {
                return Ok(false);
            }
            if let Some(task) = self.listeners.remove(&port) {
                task.abort();
                let _ = task.await;
                return Ok(true);
            }
            Ok(false)
        }
    }

    async fn reserve_destination() -> TcpListener {
        // Other concurrent SSH tests allocate ephemeral ports. Keep these
        // deliberately released and rebound test ports outside that range.
        for _ in 0..100 {
            let port = 15_000 + rand::random::<u16>() % 15_000;
            if let Ok(listener) = TcpListener::bind((LOOPBACK, port)).await {
                return listener;
            }
        }
        panic!("Could not reserve a forwarding fixture port");
    }

    #[tokio::test]
    async fn forwards_tcp_both_directions_and_releases_ports() {
        let server_socket = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
        let ssh_port = server_socket.local_addr().unwrap().port();
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let expected = super::super::HostKey {
            algorithm: key.public_key().algorithm().to_string(),
            fingerprint: key
                .public_key()
                .fingerprint(russh::keys::HashAlg::Sha256)
                .to_string(),
        };
        let config = Arc::new(server::Config {
            keys: vec![key],
            auth_rejection_time: Duration::ZERO,
            ..Default::default()
        });
        let server = tokio::spawn(async move {
            ForwardingServer::default()
                .run_on_socket(config, &server_socket)
                .await
                .unwrap();
        });
        let remote_forwards = RemoteForwards::default();
        let mut handle = client::connect(
            Arc::new(super::super::client_config()),
            (LOOPBACK, ssh_port),
            Client {
                expected: Some(expected.clone()),
                observed: Default::default(),
                remote_forwards: remote_forwards.clone(),
            },
        )
        .await
        .unwrap();
        assert!(handle
            .authenticate_password("test", "test")
            .await
            .unwrap()
            .success());
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("database.sqlite3");
        let profile_path = dir.path().join("profiles.json");
        let db = LocalDatabase::open(&db_path).unwrap();
        let service = SshService::with_database(db.clone(), profile_path.clone());
        let profile_id = uuid::Uuid::new_v4().to_string();
        {
            let mut runtime = service.runtime.lock().await;
            runtime
                .connections
                .insert(profile_id.clone(), Arc::new(handle));
            runtime
                .remote_forwards
                .insert(profile_id.clone(), remote_forwards);
        }
        let endpoint = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
        let source_port = endpoint.local_addr().unwrap().port();
        let echo = tokio::spawn(async move {
            while let Ok((mut socket, _)) = endpoint.accept().await {
                tokio::spawn(async move {
                    let mut buffer = [0; 4];
                    while socket.read_exact(&mut buffer).await.is_ok() {
                        if socket.write_all(&buffer).await.is_err() {
                            break;
                        }
                    }
                });
            }
        });
        let mut saved_id = String::new();
        let mut remote_port = 0;
        let mut live_remote_socket = None;
        for from_host in [false, true] {
            let reservation = reserve_destination().await;
            let destination_port = reservation.local_addr().unwrap().port();
            assert!(start(
                &service,
                profile_id.clone(),
                from_host,
                source_port,
                destination_port,
                None,
            )
            .await
            .is_err());
            drop(reservation);
            let info = start(
                &service,
                profile_id.clone(),
                from_host,
                source_port,
                destination_port,
                None,
            )
            .await
            .unwrap();
            let mut socket = TcpStream::connect((LOOPBACK, destination_port))
                .await
                .unwrap();
            socket.write_all(b"test").await.unwrap();
            let mut buffer = [0; 4];
            timeout(Duration::from_secs(5), socket.read_exact(&mut buffer))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(&buffer, b"test");
            stop(&service, info.id.clone()).await.unwrap();
            let states = list(&service).await.unwrap();
            assert!(states
                .iter()
                .any(|row| row.info.id == info.id && !row.active));
            let released = TcpListener::bind(("0.0.0.0", destination_port))
                .await
                .unwrap();
            let mut byte = [0u8; 1];
            assert!(matches!(
                timeout(Duration::from_secs(2), socket.read(&mut byte))
                    .await
                    .unwrap(),
                Ok(0) | Err(_)
            ));
            drop(released);
            resume(&service, info.id.clone()).await.unwrap();
            let mut socket = TcpStream::connect((LOOPBACK, destination_port))
                .await
                .unwrap();
            socket.write_all(b"back").await.unwrap();
            timeout(Duration::from_secs(5), socket.read_exact(&mut buffer))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(&buffer, b"back");
            if from_host {
                saved_id = info.id;
                remote_port = destination_port;
                live_remote_socket = Some(socket);
            } else {
                delete(&service, info.id.clone()).await.unwrap();
                assert!(list(&service)
                    .await
                    .unwrap()
                    .iter()
                    .all(|row| row.info.id != info.id));
                let released = TcpListener::bind(("0.0.0.0", destination_port))
                    .await
                    .unwrap();
                let mut byte = [0u8; 1];
                assert!(matches!(
                    timeout(Duration::from_secs(2), socket.read(&mut byte))
                        .await
                        .unwrap(),
                    Ok(0) | Err(_)
                ));
                drop(released);
            }
        }
        let source_id = uuid::Uuid::new_v4().to_string();
        let mut source = client::connect(
            Arc::new(super::super::client_config()),
            (LOOPBACK, ssh_port),
            Client {
                expected: Some(expected),
                observed: Default::default(),
                remote_forwards: Default::default(),
            },
        )
        .await
        .unwrap();
        assert!(source
            .authenticate_password("test", "test")
            .await
            .unwrap()
            .success());
        let source = Arc::new(source);
        service
            .runtime
            .lock()
            .await
            .connections
            .insert(source_id.clone(), source.clone());
        let reservation = reserve_destination().await;
        let relay_port = reservation.local_addr().unwrap().port();
        drop(reservation);
        let relay = start(
            &service,
            profile_id.clone(),
            false,
            source_port,
            relay_port,
            Some(source_id.clone()),
        )
        .await
        .unwrap();
        let mut socket = TcpStream::connect((LOOPBACK, relay_port)).await.unwrap();
        socket.write_all(b"both").await.unwrap();
        let mut echoed = [0; 4];
        timeout(Duration::from_secs(5), socket.read_exact(&mut echoed))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&echoed, b"both");
        stop(&service, relay.id.clone()).await.unwrap();
        drop(TcpListener::bind((LOOPBACK, relay_port)).await.unwrap());
        resume(&service, relay.id.clone()).await.unwrap();
        source
            .disconnect(Disconnect::ByApplication, "Source lost", "")
            .await
            .unwrap();
        timeout(Duration::from_secs(5), async {
            loop {
                if !list(&service)
                    .await
                    .unwrap()
                    .iter()
                    .any(|row| row.info.id == relay.id && row.active)
                {
                    break;
                }
                sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        drop(TcpListener::bind((LOOPBACK, relay_port)).await.unwrap());
        assert!(resume(&service, relay.id.clone()).await.is_err());
        delete(&service, relay.id).await.unwrap();

        // Exercise the same cleanup used when the desktop app exits, with
        // both directions active and an actual TCP connection to each.
        let reservation = reserve_destination().await;
        let local_port = reservation.local_addr().unwrap().port();
        drop(reservation);
        let local = start(
            &service,
            profile_id.clone(),
            false,
            source_port,
            local_port,
            None,
        )
        .await
        .unwrap();
        let mut local_socket = TcpStream::connect((LOOPBACK, local_port)).await.unwrap();
        local_socket.write_all(b"exit").await.unwrap();
        let mut buffer = [0; 4];
        timeout(Duration::from_secs(5), local_socket.read_exact(&mut buffer))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&buffer, b"exit");
        assert!(TcpListener::bind(("0.0.0.0", local_port)).await.is_err());
        assert!(TcpListener::bind(("0.0.0.0", remote_port)).await.is_err());
        service.shutdown_forwards().await;
        let _local_replacement = TcpListener::bind(("0.0.0.0", local_port)).await.unwrap();
        let _remote_replacement = TcpListener::bind(("0.0.0.0", remote_port)).await.unwrap();
        let mut byte = [0u8; 1];
        assert!(matches!(
            timeout(Duration::from_secs(2), local_socket.read(&mut byte))
                .await
                .unwrap(),
            Ok(0) | Err(_)
        ));
        assert!(matches!(
            timeout(
                Duration::from_secs(2),
                live_remote_socket.as_mut().unwrap().read(&mut byte)
            )
            .await
            .unwrap(),
            Ok(0) | Err(_)
        ));
        let stopped = list(&service).await.unwrap();
        assert_eq!(stopped.len(), 2);
        assert!(stopped.iter().all(|row| !row.active));
        drop(service);
        drop(db);
        let reopened =
            SshService::with_database(LocalDatabase::open(&db_path).unwrap(), profile_path);
        let restored = list(&reopened).await.unwrap();
        assert_eq!(restored.len(), 2);
        assert!(restored.iter().any(|row| row.info.id == saved_id));
        assert!(restored.iter().any(|row| row.info.id == local.id));
        assert!(restored.iter().all(|row| !row.active));
        assert!(resume(&reopened, saved_id.clone()).await.is_err());
        delete(&reopened, saved_id).await.unwrap();
        delete(&reopened, local.id).await.unwrap();
        assert!(list(&reopened).await.unwrap().is_empty());
        echo.abort();
        server.abort();
    }
}
