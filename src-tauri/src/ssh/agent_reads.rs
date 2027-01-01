//! Native inventory projection. The bridge will supply an authenticated grant.
use super::*;
use monitor::{Measurement, OverviewSnapshot};
use pilot_contract::{
    Capacity, Error, Field, ListArgs, ListResult, MissingField, MissingReason, OverviewArgs,
    OverviewResult, Server, Source, Status,
};
use russh::{Channel, ChannelMsg};
use serde::Deserialize;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::oneshot;

const PROBE_TIMEOUT: Duration = Duration::from_secs(6);
const MAX_PROBE_OUTPUT: usize = 1024;

#[derive(Default)]
pub(super) struct ProbeSlots(Arc<Mutex<std::collections::HashSet<String>>>);

struct ProbeLease {
    slots: Arc<Mutex<std::collections::HashSet<String>>>,
    profile_id: String,
}

impl ProbeSlots {
    #[cfg(test)]
    pub(super) fn idle(&self) -> bool {
        self.0.lock().unwrap().is_empty()
    }

    fn acquire(&self, profile_id: &str) -> Result<ProbeLease, Error> {
        let mut active = self.0.lock().map_err(|_| Error::AppUnavailable)?;
        if active.len() >= 4 || !active.insert(profile_id.into()) {
            return Err(Error::Busy);
        }
        Ok(ProbeLease {
            slots: self.0.clone(),
            profile_id: profile_id.into(),
        })
    }
}

impl Drop for ProbeLease {
    fn drop(&mut self) {
        if let Ok(mut active) = self.slots.lock() {
            active.remove(&self.profile_id);
        }
    }
}

pub(super) fn overview_command(root: bool, memory: bool) -> String {
    let script = include_str!("overview_probe.py").replace('\'', "'\\''");
    format!(
        "exec python3 -I -S -B -c '{}' {} {}",
        script,
        u8::from(root),
        u8::from(memory)
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProbeCapacity {
    total: u64,
    available: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProbeOutput {
    root: Option<ProbeCapacity>,
    memory: Option<ProbeCapacity>,
}

impl ProbeOutput {
    fn measurements(self) -> OverviewSnapshot {
        let received = Instant::now();
        let unix_seconds = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let measure = |value: ProbeCapacity| {
            (value.total > 0 && value.available <= value.total).then_some(Measurement {
                total: value.total,
                available: value.available,
                received,
                unix_seconds,
                age_at_receipt: Duration::ZERO,
            })
        };
        OverviewSnapshot {
            root: self.root.and_then(measure),
            memory: self.memory.and_then(measure),
        }
    }
}

async fn collect_probe(
    channel: &mut Channel<client::Msg>,
    root: bool,
    memory: bool,
) -> Result<OverviewSnapshot, Error> {
    channel
        .exec(true, overview_command(root, memory))
        .await
        .map_err(|_| Error::Disconnected)?;
    let mut bytes = Vec::new();
    let mut exit = None;
    while let Some(message) = channel.wait().await {
        match message {
            ChannelMsg::Data { data } => {
                if bytes.len() + data.len() > MAX_PROBE_OUTPUT {
                    return Err(Error::NoFreshData);
                }
                bytes.extend_from_slice(&data);
            }
            ChannelMsg::ExitStatus { exit_status } => exit = Some(exit_status),
            ChannelMsg::ExtendedData { .. } | ChannelMsg::Failure => {
                return Err(Error::Unsupported)
            }
            ChannelMsg::Close => break,
            _ => {}
        }
    }
    if exit != Some(0) {
        return Err(Error::NoFreshData);
    }
    let output: ProbeOutput = serde_json::from_slice(&bytes).map_err(|_| Error::NoFreshData)?;
    if (!root && output.root.is_some()) || (!memory && output.memory.is_some()) {
        return Err(Error::NoFreshData);
    }
    Ok(output.measurements())
}

async fn probe(
    lease: ProbeLease,
    handle: Arc<client::Handle<Client>>,
    root: bool,
    memory: bool,
    deadline: tokio::time::Instant,
) -> Result<OverviewSnapshot, Error> {
    let (mut reply, result) = oneshot::channel();
    // Finish a pending channel open before handling caller cancellation so a
    // late-confirmed channel can be closed without executing the probe.
    tokio::spawn(async move {
        let _lease = lease;
        let opening = timeout(NETWORK_TIMEOUT, handle.channel_open_session()).await;
        let mut channel = match opening {
            Ok(Ok(channel)) => channel,
            Ok(Err(_)) => {
                let _ = reply.send(Err(Error::Disconnected));
                return;
            }
            Err(_) => {
                let _ = reply.send(Err(Error::Timeout));
                return;
            }
        };
        if reply.is_closed() || tokio::time::Instant::now() >= deadline {
            let _ = reply.send(Err(Error::Timeout));
            let _ = timeout(Duration::from_secs(2), channel.close()).await;
            return;
        }
        let response = tokio::select! {
            biased;
            _ = reply.closed() => None,
            result = tokio::time::timeout_at(deadline, collect_probe(&mut channel, root, memory)) => {
                Some(result.unwrap_or(Err(Error::Timeout)))
            }
        };
        if let Some(response) = response {
            let _ = reply.send(response);
        }
        let _ = timeout(Duration::from_secs(2), channel.close()).await;
    });
    tokio::time::timeout_at(deadline, result)
        .await
        .map_err(|_| Error::Timeout)?
        .unwrap_or(Err(Error::Disconnected))
}

fn fresh(value: Option<Measurement>, now: Instant, max_age: u8) -> Option<Measurement> {
    value.filter(|value| max_age > 0 && value.age(now) <= Duration::from_secs(max_age.into()))
}

fn capacity(value: Measurement, now: Instant) -> Capacity {
    let age = value.age(now);
    Capacity {
        total_bytes: value.total,
        available_bytes: value.available,
        age_s: age
            .as_secs()
            .saturating_add(u64::from(age.subsec_nanos() != 0)),
    }
}

pub(crate) struct ApprovedServer {
    pub(crate) profile_id: String,
    pub(crate) revision: String,
    pub(crate) server_id: String,
    pub(crate) alias: String,
}

pub(super) struct PinnedServer {
    profile_id: String,
    revision: String,
    connection_id: String,
    handle: Arc<client::Handle<Client>>,
}

impl SshService {
    pub(super) async fn pin_approved_server(
        &self,
        approved: &[ApprovedServer],
        server_id: &str,
    ) -> Result<PinnedServer, Error> {
        let grant = approved
            .iter()
            .find(|grant| grant.server_id == server_id)
            .ok_or(Error::TargetUnavailable)?;
        let runtime = self.runtime.lock().await;
        let store = self.store().map_err(|_| Error::AppUnavailable)?;
        let profile = store
            .database()
            .map_err(|_| Error::AppUnavailable)?
            .profiles
            .iter()
            .find(|profile| profile.id == grant.profile_id && profile.revision == grant.revision)
            .ok_or(Error::TargetUnavailable)?;
        let handle = runtime
            .connections
            .get(&profile.id)
            .filter(|handle| !handle.is_closed())
            .ok_or(Error::Disconnected)?;
        let connection_id = runtime
            .connection_ids
            .get(&profile.id)
            .ok_or(Error::Disconnected)?;
        Ok(PinnedServer {
            profile_id: profile.id.clone(),
            revision: profile.revision.clone(),
            connection_id: connection_id.clone(),
            handle: Arc::clone(handle),
        })
    }

    pub(super) async fn revalidate_pinned_server(
        &self,
        pinned: &PinnedServer,
    ) -> Result<(), Error> {
        let runtime = self.runtime.lock().await;
        let store = self.store().map_err(|_| Error::AppUnavailable)?;
        let profile = store
            .database()
            .map_err(|_| Error::AppUnavailable)?
            .profiles
            .iter()
            .find(|profile| profile.id == pinned.profile_id)
            .ok_or(Error::TargetChanged)?;
        if profile.revision != pinned.revision {
            return Err(Error::TargetChanged);
        }
        let handle = runtime
            .connections
            .get(&pinned.profile_id)
            .filter(|handle| !handle.is_closed())
            .ok_or(Error::Disconnected)?;
        if !Arc::ptr_eq(handle, &pinned.handle)
            || runtime.connection_ids.get(&pinned.profile_id) != Some(&pinned.connection_id)
        {
            return Err(Error::TargetChanged);
        }
        Ok(())
    }

    pub(crate) async fn approved_server_overview(
        &self,
        approved: &[ApprovedServer],
        args: &OverviewArgs,
        budget: Duration,
    ) -> Result<OverviewResult, Error> {
        let deadline = tokio::time::Instant::now() + budget.min(PROBE_TIMEOUT);
        tokio::time::timeout_at(deadline, async {
            let pinned = self.pin_approved_server(approved, &args.server_id).await?;
            let snapshot = {
                let runtime = self.runtime.lock().await;
                runtime
                    .streams
                    .values()
                    .filter(|stream| stream.profile_id == pinned.profile_id)
                    .filter_map(|stream| stream.monitor_snapshot.as_ref())
                    .filter(|slot| slot.connection_id == pinned.connection_id)
                    .filter_map(|slot| slot.latest.lock().ok().and_then(|latest| *latest))
                    .max_by_key(|snapshot| snapshot.memory.map(|measurement| measurement.received))
            };
            let requested = |field| {
                args.fields
                    .as_ref()
                    .is_none_or(|fields| fields.contains(&field))
            };
            let want_root = requested(Field::Root);
            let want_memory = requested(Field::Memory);
            let now = Instant::now();
            let root_age = args.max_age_s.unwrap_or(75);
            let memory_age = args.max_age_s.unwrap_or(10);
            let cached_root = want_root
                .then(|| fresh(snapshot.and_then(|s| s.root), now, root_age))
                .flatten();
            let cached_memory = want_memory
                .then(|| fresh(snapshot.and_then(|s| s.memory), now, memory_age))
                .flatten();
            let need_root = want_root && cached_root.is_none();
            let need_memory = want_memory && cached_memory.is_none();
            let mut live = OverviewSnapshot {
                root: None,
                memory: None,
            };
            let mut reason = MissingReason::Unavailable;
            if need_root || need_memory {
                self.revalidate_pinned_server(&pinned).await?;
                // Leave a portion of the request budget for a partial reply and revalidation.
                let probe_deadline =
                    deadline - deadline.saturating_duration_since(tokio::time::Instant::now()) / 10;
                match probe(
                    self.agent_probe_slots.acquire(&pinned.profile_id)?,
                    Arc::clone(&pinned.handle),
                    need_root,
                    need_memory,
                    probe_deadline,
                )
                .await
                {
                    Ok(values) => live = values,
                    Err(Error::Timeout) => reason = MissingReason::Timeout,
                    Err(Error::Unsupported) => reason = MissingReason::Unsupported,
                    Err(Error::NoFreshData) => {}
                    Err(error) => return Err(error),
                }
            }
            self.revalidate_pinned_server(&pinned).await?;
            let now = Instant::now();
            let cached_root = fresh(cached_root, now, root_age);
            let cached_memory = fresh(cached_memory, now, memory_age);
            let root = live.root.or(cached_root);
            let memory = live.memory.or(cached_memory);
            let observed_at_unix_s = root
                .into_iter()
                .chain(memory)
                .map(|value| value.unix_seconds)
                .max()
                .ok_or(match reason {
                    MissingReason::Timeout => Error::Timeout,
                    MissingReason::Unsupported => Error::Unsupported,
                    _ => Error::NoFreshData,
                })?;
            let source = match (
                cached_root.is_some() || cached_memory.is_some(),
                live.root.is_some() || live.memory.is_some(),
            ) {
                (true, true) => Source::Mixed,
                (true, false) => Source::Cache,
                _ => Source::Live,
            };
            let missing = [
                (want_root, root, need_root, Field::Root),
                (want_memory, memory, need_memory, Field::Memory),
            ]
            .into_iter()
            .filter(|(wanted, value, _, _)| *wanted && value.is_none())
            .map(|(_, _, was_probed, field)| MissingField {
                field,
                reason: if was_probed {
                    reason
                } else {
                    MissingReason::Stale
                },
            })
            .collect();
            Ok(OverviewResult {
                server_id: args.server_id.clone(),
                observed_at_unix_s,
                source,
                root: root.map(|value| capacity(value, now)),
                memory: memory.map(|value| capacity(value, now)),
                missing,
            })
        })
        .await
        .unwrap_or(Err(Error::Timeout))
    }

    pub(crate) async fn approved_pm2_status(
        &self,
        approved: &[ApprovedServer],
        args: &pilot_contract::Pm2Args,
        budget: Duration,
    ) -> Result<pilot_contract::Pm2Result, Error> {
        let pinned = self.pin_approved_server(approved, &args.server_id).await?;
        let lease = self.agent_probe_slots.acquire(&pinned.profile_id)?;
        let handle = Arc::clone(&pinned.handle);
        let process_id = args.process_id;
        let command = pm2::status_command(match process_id {
            Some(id) => format!("--mcp-status {id}"),
            None => "--mcp-status".into(),
        });
        let (mut reply, result) = oneshot::channel();
        tokio::spawn(async move {
            let _lease = lease;
            // Finish opening before checking cancellation so a late channel can be closed.
            let mut channel = match timeout(NETWORK_TIMEOUT, handle.channel_open_session()).await {
                Ok(Ok(channel)) => channel,
                Ok(Err(_)) => {
                    let _ = reply.send(Err(Error::Disconnected));
                    return;
                }
                Err(_) => {
                    let _ = reply.send(Err(Error::Timeout));
                    return;
                }
            };
            let response = tokio::select! {
                biased;
                _ = reply.closed() => None,
                result = timeout(budget, pm2::collect_status(&mut channel, command)) => Some(
                    result.map_err(|_| Error::Timeout).and_then(|value| value.map_err(|_| Error::Unsupported))
                ),
            };
            if let Some(response) = response {
                let _ = reply.send(response);
            }
            let _ = timeout(Duration::from_secs(2), channel.close()).await;
        });
        let raw = timeout(budget, result)
            .await
            .map_err(|_| Error::Timeout)?
            .map_err(|_| Error::Disconnected)??;
        self.revalidate_pinned_server(&pinned).await?;
        pm2_projection(raw, process_id)
    }

    pub(crate) async fn list_approved_servers(
        &self,
        approved: &[ApprovedServer],
        args: &ListArgs,
    ) -> Result<ListResult, Error> {
        // Match the lock order used by profile edits and disconnect.
        let runtime = self.runtime.lock().await;
        let store = self.store().map_err(|_| Error::AppUnavailable)?;
        let saved = &store
            .database()
            .map_err(|_| Error::AppUnavailable)?
            .profiles;
        let mut matches: Vec<_> = approved
            .iter()
            .filter(|grant| {
                pilot_contract::valid_alias(&grant.alias)
                    && args
                        .alias
                        .as_ref()
                        .is_none_or(|alias| alias == &grant.alias)
                    && saved.iter().any(|profile| {
                        profile.id == grant.profile_id && profile.revision == grant.revision
                    })
            })
            .collect();
        if args.alias.is_some() && matches.len() > 1 {
            return Err(Error::AmbiguousAlias);
        }
        matches.sort_unstable_by(|left, right| {
            (&left.alias, &left.server_id).cmp(&(&right.alias, &right.server_id))
        });
        let limit = args.limit.min(pilot_contract::MAX_SERVERS) as usize;
        let truncated = matches.len() > limit;
        let servers = matches
            .into_iter()
            .take(limit)
            .map(|grant| {
                let id = &grant.profile_id;
                let status = if runtime.jobs.contains_key(id) {
                    Status::Connecting
                } else if runtime
                    .connections
                    .get(id)
                    .is_some_and(|handle| !handle.is_closed())
                {
                    Status::Connected
                } else if runtime.errors.contains_key(id) {
                    Status::Failed
                } else {
                    Status::Disconnected
                };
                Server {
                    server_id: grant.server_id.clone(),
                    alias: grant.alias.clone(),
                    status,
                }
            })
            .collect();
        Ok(ListResult { servers, truncated })
    }
}

// Keep the MCP projection allowlisted even if the SSH peer returns extra data.
fn pm2_projection(
    raw: serde_json::Value,
    process_id: Option<u32>,
) -> Result<pilot_contract::Pm2Result, Error> {
    use pilot_contract::{Pm2Daemon, Pm2Result};
    let result: Pm2Result = serde_json::from_value(raw).map_err(|_| Error::NoFreshData)?;
    let expected = result.total.min(25) as usize;
    if result.processes.len() != expected
        || result.truncated != (result.total > 25)
        || (process_id.is_some() && result.total > 1)
        || (result.daemon != Pm2Daemon::Running && result.total != 0)
        || result.processes.iter().any(|row| {
            process_id.is_some_and(|id| row.id != id)
                || row.name.chars().count() > 64
                || row.name.chars().any(char::is_control)
        })
    {
        return Err(Error::NoFreshData);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grant(profile_id: &str, revision: &str, server_id: &str) -> ApprovedServer {
        ApprovedServer {
            profile_id: profile_id.into(),
            revision: revision.into(),
            server_id: server_id.into(),
            alias: "staging".into(),
        }
    }

    #[test]
    fn pm2_projection_distinguishes_missing_daemon_and_refuses_extra_data() {
        let missing = serde_json::json!({"daemon": "not_running", "processes": [], "total": 0, "truncated": false});
        assert_eq!(
            pm2_projection(missing.clone(), None).unwrap().daemon,
            pilot_contract::Pm2Daemon::NotRunning
        );
        let mut unsafe_reply = missing;
        unsafe_reply["logs"] = serde_json::json!("secret-canary");
        assert_eq!(
            pm2_projection(unsafe_reply, None).unwrap_err(),
            Error::NoFreshData
        );
    }

    #[test]
    fn probe_quota_is_per_profile_and_released_on_drop() {
        let slots = ProbeSlots::default();
        let first = slots.acquire("first").unwrap();
        assert!(matches!(slots.acquire("first"), Err(Error::Busy)));
        let _second = slots.acquire("second").unwrap();
        let _third = slots.acquire("third").unwrap();
        let _fourth = slots.acquire("fourth").unwrap();
        assert!(matches!(slots.acquire("fifth"), Err(Error::Busy)));
        drop(first);
        assert!(slots.acquire("fifth").is_ok());
    }

    #[tokio::test]
    async fn inventory_only_projects_saved_approved_profiles_and_rejects_ambiguity() {
        let dir = tempfile::tempdir().unwrap();
        let service = SshService::new(dir.path().join("profiles.json"));
        let mut ids = Vec::new();
        for name in ["First", "Second", "Denied"] {
            let profile = service
                .save_profile(store::ProfileInput {
                    id: None,
                    name: name.into(),
                    host: "fixture.invalid".into(),
                    port: 22,
                    username: "fixture".into(),
                    identity_file: None,
                    password_allowed: false,
                })
                .await
                .unwrap();
            ids.push(profile);
        }
        let args = ListArgs {
            alias: Some("staging".into()),
            limit: 1,
        };
        let grants = [
            grant(&ids[0].id, &ids[0].revision, "s_first"),
            grant("orphan", "invalid", "s_orphan"),
        ];
        let result = service.list_approved_servers(&grants, &args).await.unwrap();
        assert_eq!(result.servers.len(), 1);
        assert_eq!(result.servers[0].server_id, "s_first");
        assert_eq!(result.servers[0].status, Status::Disconnected);
        assert!(!result.truncated);
        let grants = [
            grant(&ids[0].id, &ids[0].revision, "s_first"),
            grant(&ids[1].id, &ids[1].revision, "s_second"),
        ];
        assert_eq!(
            service
                .list_approved_servers(&grants, &args)
                .await
                .unwrap_err(),
            Error::AmbiguousAlias
        );
    }
}
