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
            _ = invalidated(authority.as_ref(), &lease) => return Ok(()),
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
    async fn focus_lock_during_read_discards_data_and_revokes_pairing() {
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
            )
            .unwrap();
        let handshake: Handshake =
            serde_json::from_slice(&read_frame(&mut client, MAX_REPLY_BYTES).await.unwrap())
                .unwrap();
        assert_eq!(handshake.error, None);
        let request = Request {
            v: VERSION,
            id: "request".into(),
            budget_ms: 1000,
            operation: Operation::ServersList(ListArgs {
                alias: None,
                limit: 1,
            }),
        };
        write_frame(
            &mut client,
            &serde_json::to_vec(&request).unwrap(),
            MAX_REQUEST_BYTES,
        )
        .await
        .unwrap();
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
