//! Versioned private messages shared by VPS Pilot and its stdio companion.
use serde::{Deserialize, Serialize};
pub mod framing;
#[cfg(target_os = "linux")]
pub mod local;

pub const VERSION: u16 = 1;
pub const MAX_REQUEST_BYTES: usize = 8 * 1024;
pub const MAX_REPLY_BYTES: usize = 32 * 1024;
pub const MAX_SERVERS: u8 = 25;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Error {
    InvalidRequest,
    UpdateRequired,
    AppUnavailable,
    AppLocked,
    ApprovalRequired,
    AmbiguousAlias,
    TargetUnavailable,
    TargetChanged,
    Disconnected,
    NoFreshData,
    Unsupported,
    Busy,
    Timeout,
    Cancelled,
}

/// The server sends this after native review on the same live socket.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Handshake {
    pub v: u16,
    pub error: Option<Error>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub v: u16,
    pub id: String,
    pub budget_ms: u32,
    #[serde(flatten)]
    pub operation: Operation,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(
    tag = "op",
    content = "args",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum Operation {
    ServersList(ListArgs),
    ServerOverview(OverviewArgs),
    Pm2Status(Pm2Args),
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ListArgs {
    #[cfg_attr(feature = "schema", schemars(length(min = 1, max = 64)))]
    pub alias: Option<String>,
    #[cfg_attr(feature = "schema", schemars(range(min = 1, max = 25)))]
    #[serde(default = "default_limit")]
    pub limit: u8,
}

fn default_limit() -> u8 {
    10
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct OverviewArgs {
    #[cfg_attr(
        feature = "schema",
        schemars(length(min = 1, max = 96), regex(pattern = "^[A-Za-z0-9_-]+$"))
    )]
    pub server_id: String,
    #[cfg_attr(feature = "schema", schemars(length(min = 1, max = 2)))]
    pub fields: Option<Vec<Field>>,
    #[cfg_attr(feature = "schema", schemars(range(max = 120)))]
    pub max_age_s: Option<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub enum Field {
    Root,
    Memory,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Pm2Args {
    pub server_id: String,
    pub process_id: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Pm2Result {
    pub daemon: Pm2Daemon,
    pub processes: Vec<Pm2Process>,
    pub total: u32,
    pub truncated: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub enum Pm2Daemon {
    NotInstalled,
    NotRunning,
    Running,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Pm2Process {
    pub id: u32,
    pub name: String,
    pub status: Pm2ProcessStatus,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub enum Pm2ProcessStatus {
    Online,
    Stopped,
    Stopping,
    Launching,
    Errored,
    WaitingRestart,
    Unknown,
}

pub fn valid_alias(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 64 && !value.chars().any(char::is_control)
}

fn valid_id(value: &str, maximum: usize) -> bool {
    (1..=maximum).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}

impl Request {
    pub fn decode(bytes: &[u8]) -> Result<Self, Error> {
        if bytes.len() > MAX_REQUEST_BYTES {
            return Err(Error::InvalidRequest);
        }
        #[derive(Deserialize)]
        struct Version {
            v: u16,
        }
        let version: Version = serde_json::from_slice(bytes).map_err(|_| Error::InvalidRequest)?;
        if version.v != VERSION {
            return Err(Error::UpdateRequired);
        }
        let request: Self = serde_json::from_slice(bytes).map_err(|_| Error::InvalidRequest)?;
        let valid_args = match &request.operation {
            Operation::ServersList(args) => {
                (1..=MAX_SERVERS).contains(&args.limit)
                    && args.alias.as_deref().is_none_or(valid_alias)
            }
            Operation::Pm2Status(args) => valid_id(&args.server_id, 96),
            Operation::ServerOverview(args) => {
                valid_id(&args.server_id, 96)
                    && args.max_age_s.is_none_or(|age| age <= 120)
                    && matches!(
                        args.fields.as_deref(),
                        None | Some([_])
                            | Some([Field::Root, Field::Memory] | [Field::Memory, Field::Root])
                    )
            }
        };
        if !valid_args || !valid_id(&request.id, 64) || request.budget_ms == 0 {
            return Err(Error::InvalidRequest);
        }
        Ok(request)
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reply {
    pub v: u16,
    pub id: String,
    pub outcome: Outcome,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    content = "value",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum Outcome {
    ServersList(ListResult),
    ServerOverview(OverviewResult),
    Pm2Status(Pm2Result),
    Error(Error),
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ListResult {
    pub servers: Vec<Server>,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Server {
    pub server_id: String,
    pub alias: String,
    pub status: Status,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub enum Status {
    Connected,
    Connecting,
    Disconnected,
    Failed,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct OverviewResult {
    pub server_id: String,
    // UTC Unix seconds of the latest included measurement.
    pub observed_at_unix_s: u64,
    pub source: Source,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<Capacity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory: Option<Capacity>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<MissingField>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub enum Source {
    Cache,
    Live,
    Mixed,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Capacity {
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub age_s: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MissingField {
    pub field: Field,
    pub reason: MissingReason,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub enum MissingReason {
    Stale,
    Unavailable,
    Unsupported,
    Timeout,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_v1_requests() {
        let fixtures = [
            (
                r#"{"v":1,"id":"abc","budget_ms":5000,"op":"servers_list","args":{}}"#,
                None,
            ),
            (
                r#"{"v":1,"id":"abc","budget_ms":5000,"op":"server_overview","args":{"server_id":"s_demo","fields":["memory","root"]}}"#,
                None,
            ),
            (
                r#"{"v":2,"id":"abc","op":"future"}"#,
                Some(Error::UpdateRequired),
            ),
            (
                r#"{"v":1,"id":"abc","budget_ms":5000,"op":"servers_list","args":{"limit":26}}"#,
                Some(Error::InvalidRequest),
            ),
            (
                r#"{"v":1,"id":"abc","budget_ms":5000,"op":"servers_list","args":{},"trusted":true}"#,
                Some(Error::InvalidRequest),
            ),
            (
                r#"{"v":1,"id":"abc","budget_ms":5000,"op":"server_overview","args":{"server_id":"s_demo","fields":["root","root"]}}"#,
                Some(Error::InvalidRequest),
            ),
            (
                r#"{"v":1,"id":"abc","budget_ms":5000,"op":"server_overview","args":{"server_id":"s_demo","fields":["cpu"]}}"#,
                Some(Error::InvalidRequest),
            ),
            (
                r#"{"v":1,"id":"abc","budget_ms":5000,"op":"server_overview","args":{"server_id":"s_demo","command":"df"}}"#,
                Some(Error::InvalidRequest),
            ),
        ];
        for (fixture, expected) in fixtures {
            assert_eq!(
                Request::decode(fixture.as_bytes()).err(),
                expected,
                "{fixture}"
            );
        }
    }

    #[test]
    fn typed_failures_round_trip() {
        for code in [
            Error::AmbiguousAlias,
            Error::Disconnected,
            Error::AppLocked,
            Error::NoFreshData,
            Error::UpdateRequired,
        ] {
            let reply = Reply {
                v: VERSION,
                id: "abc".into(),
                outcome: Outcome::Error(code),
            };
            let encoded = serde_json::to_vec(&reply).unwrap();
            let decoded: Reply = serde_json::from_slice(&encoded).unwrap();
            assert!(matches!(decoded.outcome, Outcome::Error(actual) if actual == code));
        }
    }
}
