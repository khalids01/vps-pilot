//! Opt-in integration test using the real bridge, companion and Codex client.
use super::*;
use pilot_contract::{Operation, Outcome};
use std::{os::unix::fs::PermissionsExt, time::Duration};

struct FixtureAuthority {
    ssh: Arc<SshService>,
    security: Security,
}

impl Authority for FixtureAuthority {
    fn epoch(&self) -> Option<u64> {
        self.security.mcp_epoch()
    }

    async fn execute(&self, grant: &session::Grant, op: Operation, budget: Duration) -> Outcome {
        dispatch::run_read(&self.ssh, grant, op, budget).await
    }
}

pub(crate) async fn verify(ssh: SshService, profile: crate::ssh::store::Profile) {
    let companion =
        std::env::var_os("VPS_PILOT_MCP_FIXTURE_BIN").expect("set VPS_PILOT_MCP_FIXTURE_BIN");
    let companion = PathBuf::from(companion).canonicalize().unwrap();
    let current = std::env::current_exe().unwrap();
    let expected = Executable::open(&companion).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let runtime = dir.path().join("runtime");
    std::fs::DirBuilder::new()
        .recursive(false)
        .create(&runtime)
        .unwrap();
    std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o700)).unwrap();
    let lock = dir.path().join("fixture-lock.json");
    std::fs::write(&lock, b"true").unwrap();
    let authority = Arc::new(FixtureAuthority {
        ssh: Arc::new(ssh),
        security: Security::load(lock).unwrap(),
    });
    let bridge = Bridge::default();
    authority.security.unlock_test_fixture();
    bridge
        .enable(&runtime, expected, authority.clone())
        .await
        .unwrap();
    authority.security.lock();

    let benchmark = std::env::var_os("VPS_PILOT_MCP_BENCHMARK_CSV");
    let runner = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/codex-mcp.py");
    let mut child = std::process::Command::new("python3")
        .arg(runner)
        .arg(dir.path())
        .arg(companion)
        .arg(current)
        .arg("paired")
        .arg(benchmark.as_deref().unwrap_or_default())
        .arg(
            if std::env::var_os("VPS_PILOT_MCP_BENCHMARK_COLD").is_some() {
                "cold"
            } else {
                ""
            },
        )
        .spawn()
        .unwrap();
    let result = tokio::time::timeout(Duration::from_secs(90), async {
        let mut unlocked = false;
        let mut approved = false;
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if !unlocked && dir.path().join("unlock-fixture").exists() {
                authority.security.unlock_test_fixture();
                std::fs::write(dir.path().join("fixture-unlocked"), b"").unwrap();
                unlocked = true;
            }
            if approved
                && dir.path().join("relock-fixture").exists()
                && !dir.path().join("fixture-relocked").exists()
            {
                authority.security.lock();
                let mut state = bridge.status().await;
                while state.review.is_some() {
                    tokio::time::sleep(Duration::from_millis(15)).await;
                    state = bridge.status().await;
                }
                std::fs::write(dir.path().join("fixture-relocked"), b"").unwrap();
            }
            if unlocked && !approved {
                let state = bridge.0.lock().await;
                let running = state.as_ref().unwrap();
                if let Some(review) = running.pairing.state() {
                    running
                        .pairing
                        .approve(
                            Uuid::parse_str(&review.id).unwrap(),
                            vec![ProfileGrant {
                                profile_id: profile.id.clone(),
                                revision: profile.revision.clone(),
                                server_id: "known-fixture-id".into(),
                                alias: "fixture".into(),
                            }],
                            authority.epoch().unwrap(),
                            true,
                        )
                        .unwrap();
                    approved = true;
                }
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await;
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    bridge.disable().await;
    assert!(result.expect("isolated Codex fixture timed out").success());
}
