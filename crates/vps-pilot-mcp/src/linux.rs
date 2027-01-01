use pilot_contract::{
    framing::{read_frame, write_frame},
    local::{idle_socket_usable, Executable, DIRECTORY, SOCKET},
    Error, Handshake, ListArgs, ListResult, Operation, Outcome, OverviewArgs, OverviewResult,
    Pm2Args, Pm2Result, Reply, Request, MAX_REPLY_BYTES, MAX_REQUEST_BYTES, VERSION,
};
use rmcp::{
    handler::server::{common::schema_for_type, wrapper::Parameters},
    model::{CallToolResult, ContentBlock},
    service::{RequestContext, RoleServer},
    tool, tool_router,
    transport::stdio,
    ServiceExt,
};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio::{io::AsyncReadExt, net::UnixStream, sync::Mutex, time::timeout};
use uuid::Uuid;

#[derive(Clone, Default)]
struct Companion {
    session: Arc<Mutex<Option<UnixStream>>>,
}

#[tool_router(server_handler)]
impl Companion {
    #[tool(description = "List approved VPS Pilot servers. Use an exact display alias where known and use the returned opaque server ID for reads.", input_schema = schema_for_type::<ListArgs>(), output_schema = schema_for_type::<ListResult>(), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = true))]
    async fn servers_list(
        &self,
        Parameters(args): Parameters<serde_json::Value>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let Ok(args) = serde_json::from_value::<ListArgs>(args) else {
            return failure(Error::InvalidRequest);
        };
        match self
            .cancellable_request(Operation::ServersList(args), context)
            .await
        {
            Ok(Outcome::ServersList(result)) => structured(result),
            Ok(Outcome::Error(error)) | Err(error) => failure(error),
            _ => failure(Error::UpdateRequired),
        }
    }

    #[tool(description = "Read root filesystem capacity and memory for one approved server ID. Defaults to both fields. Each field reports its measurement age in seconds.", input_schema = schema_for_type::<OverviewArgs>(), output_schema = schema_for_type::<OverviewResult>(), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = true))]
    async fn server_overview(
        &self,
        Parameters(args): Parameters<serde_json::Value>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let Ok(args) = serde_json::from_value::<OverviewArgs>(args) else {
            return failure(Error::InvalidRequest);
        };
        match self
            .cancellable_request(Operation::ServerOverview(args), context)
            .await
        {
            Ok(Outcome::ServerOverview(result)) => structured(result),
            Ok(Outcome::Error(error)) | Err(error) => failure(error),
            _ => failure(Error::UpdateRequired),
        }
    }

    #[tool(description = "Read PM2 process status on an approved connected server. Optionally select one exact PM2 process ID. Requires separate PM2 consent.", input_schema = schema_for_type::<Pm2Args>(), output_schema = schema_for_type::<Pm2Result>(), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = true))]
    async fn pm2_status(
        &self,
        Parameters(args): Parameters<serde_json::Value>,
        context: RequestContext<RoleServer>,
    ) -> CallToolResult {
        let Ok(args) = serde_json::from_value::<Pm2Args>(args) else {
            return failure(Error::InvalidRequest);
        };
        match self
            .cancellable_request(Operation::Pm2Status(args), context)
            .await
        {
            Ok(Outcome::Pm2Status(result)) => structured(result),
            Ok(Outcome::Error(error)) | Err(error) => failure(error),
            _ => failure(Error::UpdateRequired),
        }
    }
}

impl Companion {
    async fn cancellable_request(
        &self,
        operation: Operation,
        context: RequestContext<RoleServer>,
    ) -> Result<Outcome, Error> {
        tokio::select! {
            biased;
            _ = context.ct.cancelled() => Err(Error::Cancelled),
            result = self.request(operation) => result,
        }
    }

    async fn request(&self, operation: Operation) -> Result<Outcome, Error> {
        let request = Request {
            v: VERSION,
            id: Uuid::new_v4().to_string(),
            budget_ms: 6500,
            operation,
        };
        let bytes = serde_json::to_vec(&request).map_err(|_| Error::InvalidRequest)?;
        Request::decode(&bytes)?;
        let mut session = self.session.try_lock().map_err(|_| Error::Busy)?;
        // A dropped MCP call drops its owned socket and revokes the native grant.
        let mut socket = match session.take() {
            Some(socket) if idle_socket_usable(&socket) => socket,
            _ => connect().await?,
        };
        write_frame(&mut socket, &bytes, MAX_REQUEST_BYTES)
            .await
            .map_err(|_| Error::AppUnavailable)?;
        let reply: Reply = receive(&mut socket, Duration::from_secs(38)).await?;
        if reply.v != VERSION || reply.id != request.id {
            return Err(Error::UpdateRequired);
        }
        if !matches!(
            reply.outcome,
            Outcome::Error(Error::AppLocked | Error::ApprovalRequired)
        ) {
            *session = Some(socket);
        }
        Ok(reply.outcome)
    }
}

async fn receive<T: serde::de::DeserializeOwned>(
    socket: &mut UnixStream,
    wait: Duration,
) -> Result<T, Error> {
    let first = [timeout(wait, socket.read_u8())
        .await
        .map_err(|_| Error::Timeout)?
        .map_err(|_| Error::AppUnavailable)?];
    let bytes = read_frame(&mut first.as_slice().chain(socket), MAX_REPLY_BYTES)
        .await
        .map_err(|_| Error::AppUnavailable)?;
    serde_json::from_slice(&bytes).map_err(|_| Error::UpdateRequired)
}

async fn connect() -> Result<UnixStream, Error> {
    let runtime = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .ok_or(Error::AppUnavailable)?;
    if !runtime.is_absolute() {
        return Err(Error::AppUnavailable);
    }
    let mut socket = timeout(
        Duration::from_secs(1),
        UnixStream::connect(runtime.join(DIRECTORY).join(SOCKET)),
    )
    .await
    .map_err(|_| Error::AppUnavailable)?
    .map_err(|_| Error::AppUnavailable)?;
    let executable = std::env::var_os("VPS_PILOT_APP_EXE")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::current_exe()
                .ok()
                .map(|path| path.with_file_name("vps-pilot"))
        })
        .ok_or(Error::AppUnavailable)?;
    let expected = Executable::open(&executable).map_err(|_| Error::AppUnavailable)?;
    expected
        .verify(&socket)
        .map_err(|_| Error::AppUnavailable)?;
    let handshake: Handshake = receive(&mut socket, Duration::from_secs(62)).await?;
    if handshake.v != VERSION {
        return Err(Error::UpdateRequired);
    }
    if let Some(error) = handshake.error {
        return Err(error);
    }
    Ok(socket)
}

fn structured(value: impl serde::Serialize) -> CallToolResult {
    match serde_json::to_value(value) {
        Ok(data) => CallToolResult::structured(data),
        Err(_) => failure(Error::AppUnavailable),
    }
}

fn failure(error: Error) -> CallToolResult {
    let code = serde_json::to_value(error).unwrap_or_default();
    let message = match error {
        Error::AppUnavailable => "Open VPS Pilot and enable local MCP access.",
        Error::AppLocked => "VPS Pilot is locked. Unlock it in the app.",
        Error::ApprovalRequired => "Approve the connection in VPS Pilot Settings.",
        Error::AmbiguousAlias => "More than one approved server has this alias.",
        Error::TargetUnavailable => "The selected server is unavailable to this connection.",
        Error::TargetChanged => "The server connection changed. Refresh the selection.",
        Error::Disconnected => "Connect the server in VPS Pilot.",
        Error::UpdateRequired => "Use compatible VPS Pilot and companion versions.",
        Error::InvalidRequest => "Use the tool's documented arguments.",
        Error::NoFreshData => "No fresh measurement is available.",
        Error::Unsupported => "The read is unsupported on this server.",
        Error::Busy => "A local MCP request or session is already active.",
        Error::Timeout => "The local MCP request timed out.",
        Error::Cancelled => "The local MCP request was cancelled.",
    };
    CallToolResult::error(vec![ContentBlock::text(format!(
        "{}: {message}",
        code.as_str().unwrap_or("APP_UNAVAILABLE")
    ))])
}

#[tokio::main(flavor = "current_thread")]
pub async fn run() -> Result<(), Box<dyn std::error::Error>> {
    Companion::default().serve(stdio()).await?.waiting().await?;
    Ok(())
}
