use super::session::{Grant, Lease, Pairing};
use crate::security::Security;
use crate::ssh::SshService;
use pilot_contract::framing::{read_frame, write_frame};
use pilot_contract::local::Executable;
use pilot_contract::{
    Error, Handshake, Operation, Outcome, Reply, Request, MAX_REPLY_BYTES, MAX_REQUEST_BYTES,
    VERSION,
};
use std::{future::Future, io, sync::Arc, time::Duration};
use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWrite};
use tokio::net::UnixStream;
use tokio::sync::watch;

pub(super) trait Authority: Send + Sync + 'static {
    fn epoch(&self) -> Option<u64>;
    fn lock_snapshot(&self) -> Option<(u64, bool)> {
        None
    }
    fn execute(
        &self,
        grant: &Grant,
        op: Operation,
        budget: Duration,
    ) -> impl Future<Output = Outcome> + Send;
}

pub(super) struct NativeAuthority(pub tauri::AppHandle);

impl Authority for NativeAuthority {
    fn epoch(&self) -> Option<u64> {
        self.0.state::<Security>().mcp_epoch()
    }

    fn lock_snapshot(&self) -> Option<(u64, bool)> {
        self.0.state::<Security>().mcp_lock_snapshot()
    }

    async fn execute(&self, grant: &Grant, op: Operation, budget: Duration) -> Outcome {
        run_read(&self.0.state::<SshService>(), grant, op, budget).await
    }
}

pub(super) async fn run_read(
    ssh: &SshService,
    grant: &Grant,
    op: Operation,
    budget: Duration,
) -> Outcome {
    match op {
        Operation::ServersList(args) => ssh
            .list_approved_servers(&grant.profiles, &args)
            .await
            .map(Outcome::ServersList)
            .unwrap_or_else(Outcome::Error),
        Operation::Pm2Status(args) if grant.pm2 => ssh
            .approved_pm2_status(&grant.profiles, &args, budget)
            .await
            .map(Outcome::Pm2Status)
            .unwrap_or_else(Outcome::Error),
        Operation::Pm2Status(_) => Outcome::Error(Error::ApprovalRequired),
        Operation::ServerOverview(args) => ssh
            .approved_server_overview(&grant.profiles, &args, budget)
            .await
            .map(Outcome::ServerOverview)
            .unwrap_or_else(Outcome::Error),
    }
}

async fn send(
    writer: &mut (impl AsyncWrite + Unpin),
    value: &impl serde::Serialize,
) -> io::Result<()> {
    let reply = serde_json::to_vec(value).map_err(io::Error::other)?;
    write_frame(writer, &reply, MAX_REPLY_BYTES).await
}

fn approved(authority: &impl Authority, lease: &Lease) -> Result<Grant, Error> {
    let epoch = authority.epoch().ok_or(Error::AppLocked)?;
    let grant = lease.grant()?;
    if grant.epoch != epoch {
        return Err(Error::ApprovalRequired);
    }
    Ok(grant)
}

async fn invalidated(authority: &impl Authority, lease: &Lease) -> Error {
    loop {
        if let Err(error) = approved(authority, lease) {
            return error;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn idle_invalidated(authority: &impl Authority, lease: &Lease) {
    loop {
        if approved(authority, lease).is_err()
            && !(lease.grant().is_ok()
                && authority
                    .lock_snapshot()
                    .is_some_and(|lock| lease.armed(lock)))
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn queued_overview(
    authority: &impl Authority,
    lease: &Lease,
    lock: (u64, bool),
    args: pilot_contract::OverviewArgs,
    budget: Duration,
) -> Outcome {
    if let Err(error) = lease.queue_read(lock, args) {
        return Outcome::Error(error);
    }
    let approved = match lease.await_read(|| authority.lock_snapshot()).await {
        Ok(approved) => approved,
        Err(error) => return Outcome::Error(error),
    };
    let mut grant = match lease.grant() {
        Ok(grant) => grant,
        Err(error) => return Outcome::Error(error),
    };
    let Some(epoch) = authority.epoch() else {
        return Outcome::Error(Error::AppLocked);
    };
    grant.epoch = epoch;
    let guard = || {
        lease.grant().is_ok()
            && authority
                .lock_snapshot()
                .is_some_and(|lock| approved.can_release(lock))
    };
    if !guard() {
        return Outcome::Error(Error::AppLocked);
    }
    let op = Operation::ServerOverview(approved.overview.clone());
    tokio::select! {
        biased;
        _ = async { while guard() { tokio::time::sleep(Duration::from_millis(50)).await; } } =>
            Outcome::Error(Error::AppLocked),
        result = tokio::time::timeout(budget, authority.execute(&grant, op, budget)) => {
            if !guard() { Outcome::Error(Error::AppLocked) }
            else { result.unwrap_or(Outcome::Error(Error::Timeout)) }
        }
    }
}

pub(super) async fn serve(
    mut stream: UnixStream,
    expected: Executable,
    pairing: Arc<Pairing>,
    authority: Arc<impl Authority>,
    mut shutdown: watch::Receiver<bool>,
) -> io::Result<()> {
    let peer = match expected.verify(&stream) {
        Ok(peer) => peer,
        Err(_) => {
            return send(
                &mut stream,
                &Handshake {
                    v: VERSION,
                    error: Some(Error::ApprovalRequired),
                },
            )
            .await
        }
    };
    let Some(epoch) = authority.epoch() else {
        return send(
            &mut stream,
            &Handshake {
                v: VERSION,
                error: Some(Error::AppLocked),
            },
        )
        .await;
    };
    let mut lease = match pairing.begin(peer) {
        Ok(lease) => lease,
        Err(error) => {
            return send(
                &mut stream,
                &Handshake {
                    v: VERSION,
                    error: Some(error),
                },
            )
            .await
        }
    };
    let (mut reader, mut writer) = stream.split();
    let review = tokio::select! {
        biased;
        _ = shutdown.changed() => return Ok(()),
        _ = reader.read_u8() => return Ok(()),
        error = async {
            loop {
                match authority.epoch() {
                    None => break Error::AppLocked,
                    Some(current) if current != epoch => break Error::ApprovalRequired,
                    _ => tokio::time::sleep(Duration::from_millis(50)).await,
                }
            }
        } => Err(error),
        review = lease.wait_for_review() => review,
    };
    let review = review
        .and_then(|_| approved(authority.as_ref(), &lease))
        .err();
    send(
        &mut writer,
        &Handshake {
            v: VERSION,
            error: review,
        },
    )
    .await?;
    if review.is_some() {
        return Ok(());
    }
    loop {
        let idle = async {
            // A paired session may be idle, but a partially sent frame has a fixed deadline.
            let first = [reader.read_u8().await?];
            read_frame(&mut first.as_slice().chain(&mut reader), MAX_REQUEST_BYTES).await
        };
        let bytes = tokio::select! {
            biased;
            _ = shutdown.changed() => return Ok(()),
            _ = idle_invalidated(authority.as_ref(), &lease) => return Ok(()),
            bytes = idle => bytes?,
        };
        let request = match Request::decode(&bytes) {
            Ok(request) => request,
            Err(error) => {
                return send(
                    &mut writer,
                    &Reply {
                        v: VERSION,
                        id: String::new(),
                        outcome: Outcome::Error(error),
                    },
                )
                .await;
            }
        };
        let budget = Duration::from_millis(u64::from(request.budget_ms.min(6500)));
        if let Some(lock) = authority
            .lock_snapshot()
            .filter(|lock| lock.1 && lease.armed(*lock))
        {
            if let Operation::ServerOverview(args) = request.operation {
                let outcome = tokio::select! {
                    biased;
                    _ = shutdown.changed() => return Ok(()),
                    _ = reader.read_u8() => return Ok(()),
                    outcome = queued_overview(authority.as_ref(), &lease, lock, args, budget) => outcome,
                };
                let outcome = if authority.lock_snapshot() == Some((lock.0, false)) {
                    outcome
                } else {
                    Outcome::Error(Error::AppLocked)
                };
                let reply = Reply {
                    v: VERSION,
                    id: request.id,
                    outcome,
                };
                return tokio::select! {
                    biased;
                    _ = shutdown.changed() => Ok(()),
                    result = send(&mut writer, &reply) => result,
                };
            }
        }
        let mut outcome = match approved(authority.as_ref(), &lease) {
            Ok(grant) => tokio::select! {
                biased;
                _ = shutdown.changed() => return Ok(()),
                _ = reader.read_u8() => return Ok(()), // EOF or pipelining cancels the owned read.
                error = invalidated(authority.as_ref(), &lease) => Outcome::Error(error),
                value = tokio::time::timeout(budget, authority.execute(&grant, request.operation, budget)) =>
                    value.unwrap_or(Outcome::Error(Error::Timeout)),
            },
            Err(error) => Outcome::Error(error),
        };
        if let Err(error) = approved(authority.as_ref(), &lease) {
            outcome = Outcome::Error(error);
        }
        let terminal = matches!(
            outcome,
            Outcome::Error(Error::AppLocked | Error::ApprovalRequired)
        );
        let reply = Reply {
            v: VERSION,
            id: request.id,
            outcome,
        };
        tokio::select! {
            biased;
            _ = shutdown.changed() => return Ok(()),
            result = send(&mut writer, &reply) => result?,
        }
        if terminal {
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pilot_contract::{ListArgs, ListResult, Server, Status};
    use tokio::sync::Notify;

    struct FixtureAuthority {
        security: Security,
        started: Notify,
        release: Notify,
    }

    impl Authority for FixtureAuthority {
        fn epoch(&self) -> Option<u64> {
            self.security.mcp_epoch()
        }

        fn lock_snapshot(&self) -> Option<(u64, bool)> {
            self.security.mcp_lock_snapshot()
        }

        async fn execute(&self, _: &Grant, _: Operation, _: Duration) -> Outcome {
            self.started.notify_one();
            self.release.notified().await;
            Outcome::ServersList(ListResult {
                servers: vec![Server {
                    server_id: "fixture-id".into(),
                    alias: "data-canary".into(),
                    status: Status::Connected,
                }],
                truncated: false,
            })
        }
    }

    #[tokio::test]
    async fn pm2_requires_separate_consent() {
        let directory = tempfile::tempdir().unwrap();
        let ssh = SshService::new(directory.path().join("profiles"));
        let grant = Grant {
            profiles: Arc::new([]),
            expires: std::time::Instant::now() + Duration::from_secs(1),
            epoch: 0,
            pm2: false,
        };
        let operation = Operation::Pm2Status(pilot_contract::Pm2Args {
            server_id: "fixture".into(),
            process_id: None,
        });
        assert!(matches!(
            run_read(&ssh, &grant, operation, Duration::from_secs(1)).await,
            Outcome::Error(Error::ApprovalRequired)
        ));
    }

    #[tokio::test]
    async fn focus_lock_during_read_discards_data_and_revokes_pairing() {
        desktop_review_fixture(None).await;
    }

    #[tokio::test]
    async fn armed_socket_waits_for_exact_native_review() {
        for decision in [Some(true), Some(false), None] {
            desktop_review_fixture(Some(decision)).await;
        }
    }

    async fn desktop_review_fixture(one_shot: Option<Option<bool>>) {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("lock.json");
        std::fs::write(&path, b"true").unwrap();
        let security = Security::load(path).unwrap();
        security.unlock_test_fixture();
        let authority = Arc::new(FixtureAuthority {
            security,
            started: Notify::new(),
            release: Notify::new(),
        });
        let pairing = Arc::new(Pairing::default());
        let expected = Executable::open(&std::env::current_exe().unwrap()).unwrap();
        let (mut client, server) = UnixStream::pair().unwrap();
        let (_disabled, shutdown) = watch::channel(false);
        let task = tokio::spawn(serve(
            server,
            expected,
            pairing.clone(),
            authority.clone(),
            shutdown,
        ));
        let review = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if let Some(review) = pairing.state() {
                    break review;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        pairing
            .approve(
                uuid::Uuid::parse_str(&review.id).unwrap(),
                vec![super::super::ProfileGrant {
                    profile_id: "fixture".into(),
                    revision: "fixture".into(),
                    server_id: "fixture-id".into(),
                    alias: "fixture".into(),
                }],
                authority.epoch().unwrap(),
                false,
            )
            .unwrap();
        let handshake: Handshake =
            serde_json::from_slice(&read_frame(&mut client, MAX_REPLY_BYTES).await.unwrap())
                .unwrap();
        assert_eq!(handshake.error, None);
        let operation = if one_shot.is_some() {
            pairing
                .review_read(
                    uuid::Uuid::parse_str(&review.id).unwrap(),
                    authority.lock_snapshot().unwrap(),
                    None,
                )
                .unwrap();
            authority.security.lock();
            Operation::ServerOverview(pilot_contract::OverviewArgs {
                server_id: "fixture-id".into(),
                fields: Some(vec![pilot_contract::Field::Root]),
                max_age_s: None,
            })
        } else {
            Operation::ServersList(ListArgs {
                alias: None,
                limit: 1,
            })
        };
        let request = Request {
            v: VERSION,
            id: "request".into(),
            budget_ms: 1000,
            operation,
        };
        write_frame(
            &mut client,
            &serde_json::to_vec(&request).unwrap(),
            MAX_REQUEST_BYTES,
        )
        .await
        .unwrap();
        if let Some(decision) = one_shot {
            assert!(
                tokio::time::timeout(Duration::from_millis(100), authority.started.notified())
                    .await
                    .is_err()
            );
            assert!(pairing
                .read_status(authority.lock_snapshot().unwrap())
                .is_none());
            authority.security.unlock_test_fixture();
            let lock = authority.lock_snapshot().unwrap();
            let pending = pairing.read_status(lock).unwrap();
            assert_eq!(pending.alias.as_deref(), Some("fixture"));
            assert_eq!(pending.fields, Some(vec![pilot_contract::Field::Root]));
            if let Some(approve) = decision {
                pairing
                    .review_read(
                        uuid::Uuid::parse_str(&pending.id).unwrap(),
                        lock,
                        Some(approve),
                    )
                    .unwrap();
                if approve {
                    authority.release.notify_one();
                }
                let reply: Reply = serde_json::from_slice(
                    &read_frame(&mut client, MAX_REPLY_BYTES).await.unwrap(),
                )
                .unwrap();
                assert!(if approve {
                    matches!(reply.outcome, Outcome::ServersList(_))
                } else {
                    matches!(reply.outcome, Outcome::Error(Error::ApprovalRequired))
                });
            }
            drop(client);
            task.await.unwrap().unwrap();
            assert!(pairing.state().is_none());
            return;
        }
        authority.started.notified().await;
        authority.security.lock();
        authority.release.notify_one();
        let response = read_frame(&mut client, MAX_REPLY_BYTES).await.unwrap();
        let reply: Reply = serde_json::from_slice(&response).unwrap();
        assert!(matches!(reply.outcome, Outcome::Error(Error::AppLocked)));
        assert!(!String::from_utf8(response).unwrap().contains("data-canary"));
        task.await.unwrap().unwrap();
        assert!(pairing.state().is_none());
    }
}
