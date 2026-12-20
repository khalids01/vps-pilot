import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import {
  Container,
  Folder,
  Info,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Network,
  Package,
  Pencil,
  Server,
  Shield,
  Terminal,
  Workflow,
} from "lucide-react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  MenuItem,
} from "@/components/ui/menu";
import { useModalBoundary } from "@/components/ui/modal-boundary";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { useAppSettings } from "@/features/settings/app-settings";
import { SettingsPage } from "@/features/settings/settings-page";
import {
  SidebarFooter as AppSidebarFooter,
  SidebarVersion,
} from "@/features/updates/sidebar-footer";
import { UpdateSidebarNotice } from "@/features/updates/update-control";
import type { ToolId } from "@/features/workspace/fixtures";
import {
  clampSplit,
  SplitToolControls,
  ToolDivider,
  type ToolPair,
} from "@/features/workspace/tool-split";
import {
  closeToolTab,
  ToolTabs,
  toolTabs,
} from "@/features/workspace/tool-tabs";
import { CommandActivityProvider } from "./command-activity";
import { ConfigurationProvider } from "./configuration-context";
import { ConnectionButton } from "./connection-button";
import { LiveMetricsProvider } from "./live-metrics";
import { LiveMetricsBar } from "./live-metrics-view";
import { RemoteActions } from "./remote-actions";
import { RemoteApplications } from "./remote-applications";
import { RemoteInspection } from "./remote-inspection";
import { RemotePm2 } from "./remote-pm2";
import { RemoteProxy } from "./remote-proxy";
import { ServerInfo } from "./server-info";
import { SshConnections } from "./ssh-connections";
import type { TerminalOpenRequest } from "./streams";

const ConfigurationWorkspace = lazy(() =>
  import("./configuration-workspace").then((module) => ({
    default: module.ConfigurationWorkspace,
  })),
);

const RemoteDocker = lazy(() =>
  import("./remote-docker").then((m) => ({ default: m.RemoteDocker })),
);
const RemoteFiles = lazy(() =>
  import("./remote-files").then((module) => ({ default: module.RemoteFiles })),
);

const RemoteTerminal = lazy(() =>
  import("./remote-terminal").then((module) => ({
    default: module.RemoteTerminal,
  })),
);

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { Tooltip } from "@/components/ui/tooltip";
import {
  address,
  type ConnectionStatus,
  type Inspection,
  type ServerProfile,
  safeError,
  sshApi,
  statusQueryKey,
} from "./api";

interface RemoteWorkspaceProps {
  profile: ServerProfile;
  status?: ConnectionStatus;
  selectedTool: ToolId;
  openTools?: ToolId[];
  splitTools?: ToolPair;
  splitRatio?: number;
  onSplitChange?: (tools: ToolPair | null, ratio: number) => void;
  onToolTabsChange?: (tools: ToolId[], selected: ToolId) => void;
  connectionRequest?: number;
  onConnectionRequestHandled?: (sequence: number) => void;
  onConnectionErrorChange?: (error: boolean) => void;
  active: boolean;
  onSelectTool: (tool: ToolId) => void;
  onSettings: () => void;
  onPortForwarding: () => void;
  forwardingContent?: ReactNode;
  settingsOpen: boolean;
  sidebarCollapsed: boolean;
  onSidebarCollapsedChange: (collapsed: boolean) => void;
  onEditConnection: () => void;
  onOpenProfile?: (profileId: string) => void;
}
export function RemoteWorkspace(props: RemoteWorkspaceProps) {
  const [footerHost, setFooterHost] = useState<HTMLDivElement | null>(null);
  return (
    <CommandActivityProvider
      key={props.profile.revision}
      serverId={props.profile.id}
      serverName={props.profile.name}
      footerRef={setFooterHost}
    >
      <LiveMetricsProvider
        profile={props.profile}
        connected={props.status?.status === "connected"}
      >
        <ConfigurationProvider
          profile={props.profile}
          connected={props.status?.status === "connected"}
          connectionId={props.status?.connectionId}
        >
          <RemoteWorkspaceContent {...props} footerHost={footerHost} />
        </ConfigurationProvider>
      </LiveMetricsProvider>
    </CommandActivityProvider>
  );
}
function RemoteWorkspaceContent({
  profile,
  status,
  selectedTool: requestedTool,
  openTools,
  connectionRequest,
  onConnectionRequestHandled,
  onConnectionErrorChange,
  splitTools,
  splitRatio,
  onSplitChange,
  onToolTabsChange,
  active,
  onSelectTool: navigate,
  onSettings,
  onPortForwarding,
  forwardingContent,
  settingsOpen,
  sidebarCollapsed,
  onSidebarCollapsedChange,
  onEditConnection,
  onOpenProfile,
  footerHost,
}: RemoteWorkspaceProps & { footerHost: HTMLElement | null }) {
  const queryClient = useQueryClient();
  const secondaryBoundary = useModalBoundary(
    "secondary",
    active || settingsOpen,
  );
  const [infoOpen, setInfoOpen] = useState(false);
  const { settings } = useAppSettings();
  const labels: Record<ToolId, string> = {
    overview: "Overview",
    "server-info": "Server Info",
    "quick-setup": "Quick Setup",
    "ssh-access": "SSH Access",
    terminal: "Terminal",
    files: "Files",
    software: "Application",
    docker: "Docker",
    pm2: "PM2",
    proxy: "Proxy",
    services: "Services",
    storage: "Storage",
    firewall: "UFW Firewall",
    helper: "Server helper",
    network: "Network",
    processes: "Processes",
  };
  const selectedTool = requestedTool === "helper" ? "overview" : requestedTool;
  const tool = labels[selectedTool];
  const tabs = toolTabs(openTools);
  const [closingTool, setClosingTool] = useState<ToolId | null>(null);
  function closeTab(id: ToolId) {
    if (pairRef.current?.includes(id)) unsplit();
    const next = closeToolTab(tabs, selectedTool, id);
    onToolTabsChange?.(next.tabs, next.selected);
    setClosingTool(null);
  }
  const [pair, setPair] = useState<ToolPair | null>(splitTools ?? null);
  const pairRef = useRef(pair);
  pairRef.current = pair;
  const focusPane = useRef(splitTools?.indexOf(selectedTool) === 1 ? 1 : 0);
  const [ratio, setRatio] = useState(clampSplit(splitRatio ?? 50));
  const ratioRef = useRef(ratio);
  ratioRef.current = ratio;
  const toolArea = useRef<HTMLElement | null>(null);
  const [terminalRequests, setTerminalRequests] = useState<
    TerminalOpenRequest[]
  >([]);
  const [visited, setVisited] = useState<ToolId[]>([selectedTool]);
  const activePair = pair?.includes(selectedTool) ? pair : null;
  const visibleTools: ToolId[] = activePair ?? [selectedTool];
  const mountedTools = [...new Set([...visited, ...visibleTools])];
  useEffect(() => {
    setVisited((old) =>
      [selectedTool, ...(pairRef.current ?? [])].every((id) => old.includes(id))
        ? old
        : [...new Set([...old, selectedTool, ...(pairRef.current ?? [])])],
    );
    if (pairRef.current?.includes(selectedTool))
      focusPane.current = pairRef.current.indexOf(selectedTool);
  }, [selectedTool]);
  function onSelectTool(id: ToolId) {
    navigate(id);
  }
  function openTab(id: ToolId) {
    onToolTabsChange?.([...new Set([...tabs, id])], id);
    navigate(id);
  }
  function splitTabs(next: ToolPair) {
    if (next[0] === next[1]) return;
    pairRef.current = next;
    setPair(next);
    focusPane.current = 0;
    setVisited((old) => [...new Set([...old, ...next])]);
    onSplitChange?.(next, ratioRef.current);
    onToolTabsChange?.([...new Set([...tabs, ...next])], next[0]);
    navigate(next[0]);
  }
  function unsplit() {
    pairRef.current = null;
    setPair(null);
    onSplitChange?.(null, ratioRef.current);
  }
  const [phase, setPhase] = useState<
    "inspect" | "identity" | "password" | null
  >(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [verified, setVerified] = useState(false);
  const [password, setPassword] = useState("");
  const [rememberPassword, setRememberPassword] = useState(false);
  const [useSavedPassword, setUseSavedPassword] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [challengeConsumed, setChallengeConsumed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState("");
  const request = useRef(0);
  const connected = status?.status === "connected";
  useEffect(() => {
    void status?.connectionId;
    setTerminalRequests([]);
  }, [status?.connectionId]);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: statusQueryKey });
  async function cancel() {
    request.current++;
    setPassword("");
    setPassphrase("");
    setPhase(null);
    setBusy(false);
    setInspection(null);
    setVerified(false);
    try {
      await sshApi.disconnect(profile.id);
      await refresh();
    } catch (error) {
      setError(safeError(error));
    }
  }
  async function inspect() {
    setChallengeConsumed(false);
    const current = ++request.current;
    setError("");
    setVerified(false);
    setInspection(null);
    setPassword("");
    setPassphrase("");
    setBusy(true);
    setPhase("inspect");
    try {
      const result = await sshApi.inspect(profile.id);
      if (request.current !== current) return;
      setInspection(result);
      setPhase(result.status === "known" ? "password" : "identity");
    } catch (error) {
      if (request.current === current) {
        setError(safeError(error));
        setPhase(null);
      }
    } finally {
      if (request.current === current) setBusy(false);
      await refresh();
    }
  }
  useEffect(() => {
    onConnectionErrorChange?.(
      !!error || !!status?.error || status?.status === "failed",
    );
  }, [error, status?.error, status?.status, onConnectionErrorChange]);
  const connectionAction = useRef(() => {});
  connectionAction.current = () => {
    if (busy || status?.status === "connecting") return;
    if (connected) {
      setDisconnectError("");
      setDisconnectOpen(true);
    } else void inspect();
  };
  const handledConnectionRequest = useRef(0);
  useEffect(() => {
    if (
      !active ||
      !connectionRequest ||
      handledConnectionRequest.current === connectionRequest
    )
      return;
    handledConnectionRequest.current = connectionRequest;
    connectionAction.current();
    onConnectionRequestHandled?.(connectionRequest);
  }, [active, connectionRequest, onConnectionRequestHandled]);
  function renderTool(id: ToolId) {
    const visible =
      active &&
      !settingsOpen &&
      !forwardingContent &&
      visibleTools.includes(id);
    switch (id) {
      case "terminal":
        return (
          <Suspense fallback={<p>Loading terminal workspace…</p>}>
            <RemoteTerminal
              profile={profile}
              connected={connected}
              requests={terminalRequests}
              onRequestsHandled={(ids) =>
                setTerminalRequests((old) =>
                  old.filter((item) => !ids.includes(item.id)),
                )
              }
            />
          </Suspense>
        );
      case "proxy":
        return (
          <RemoteProxy
            profile={profile}
            connected={connected}
            active={visible}
          />
        );
      case "pm2":
        return (
          <RemotePm2
            profile={profile}
            connected={connected}
            active={visible}
            onNavigate={onSelectTool}
            onOpenTerminal={(requests) => {
              setTerminalRequests((old) => [...old, ...requests]);
              openTab("terminal");
            }}
          />
        );
      case "software":
        return (
          <RemoteApplications
            profile={profile}
            connected={connected}
            active={visible}
          />
        );
      case "files":
        return (
          <Suspense fallback={<p>Loading files workspace…</p>}>
            <RemoteFiles profile={profile} connected={connected} />
          </Suspense>
        );
      case "docker":
        return (
          <Suspense fallback={<p>Loading Docker workspace…</p>}>
            <RemoteDocker
              profile={profile}
              connected={connected}
              active={visible}
            />
          </Suspense>
        );
      case "server-info":
        return (
          <ServerInfo
            profile={profile}
            connected={connected}
            connectionId={status?.connectionId}
            active={visible}
            onNavigate={onSelectTool}
          />
        );
      case "quick-setup":
      case "ssh-access":
        return (
          <Suspense fallback={<p>Loading configuration workspace…</p>}>
            <ConfigurationWorkspace
              visible={visible}
              tool={id}
              profile={profile}
              connected={connected}
              onNavigate={onSelectTool}
              onOpenProfile={onOpenProfile}
            />
          </Suspense>
        );
      default:
        return (
          <>
            <RemoteInspection
              profile={profile}
              connected={connected}
              tool={labels[id]}
              connectionId={status?.connectionId ?? undefined}
              active={visible}
              autoLoad={[
                "services",
                "network",
                "processes",
                "firewall",
              ].includes(id)}
            />
            {id !== "firewall" && (
              <div className="mt-5">
                <RemoteActions
                  profile={profile}
                  connected={connected}
                  tool={labels[id]}
                />
              </div>
            )}
          </>
        );
    }
  }
  return (
    <SidebarProvider
      open={!sidebarCollapsed}
      onOpenChange={(open) => onSidebarCollapsedChange(!open)}
      className="flex min-h-0 flex-1 flex-col"
    >
      <header
        ref={secondaryBoundary}
        data-secondary-tabbar
        className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b bg-sidebar/40 px-4 py-3 sm:px-6"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <SidebarTrigger aria-label="Toggle tool sidebar" />
          <ToolTabs
            tabs={tabs}
            selected={selectedTool}
            labels={labels}
            onSelect={onSelectTool}
            onSplit={splitTabs}
            onReorder={(order) => onToolTabsChange?.(order, selectedTool)}
            onClose={(id) => {
              if (["terminal", "pm2", "files", "proxy", "docker"].includes(id))
                setClosingTool(id);
              else closeTab(id);
            }}
          />
          <SplitToolControls
            pair={activePair}
            onUnsplit={unsplit}
            onSwap={() => {
              if (!pairRef.current) return;
              const next: ToolPair = [pairRef.current[1], pairRef.current[0]];
              pairRef.current = next;
              setPair(next);
              focusPane.current = next.indexOf(selectedTool);
              onSplitChange?.(next, ratioRef.current);
            }}
          />
        </div>
        {settings.statsPosition === "top" && settings.statsCollapsed && (
          <LiveMetricsBar />
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <details
            className="group relative"
            onToggle={(event) => setInfoOpen(event.currentTarget.open)}
          >
            <Tooltip content="Connection details">
              <summary
                aria-label="Connection details"
                className="flex size-8 cursor-pointer list-none items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Info className="size-4" />
              </summary>
            </Tooltip>
            <div className="absolute top-full right-0 z-20 mt-2 w-72 rounded-xl border bg-popover p-4 text-xs shadow-lg">
              <dl className="grid grid-cols-[4rem_minmax(0,1fr)] gap-x-3 gap-y-2">
                <dt className="text-muted-foreground">Host</dt>
                <dd className="break-all">{profile.host}</dd>
                <dt className="text-muted-foreground">User</dt>
                <dd>{profile.username}</dd>
                <dt className="text-muted-foreground">Port</dt>
                <dd>{profile.port}</dd>
                <dt className="text-muted-foreground">Key</dt>
                <dd className="break-all">
                  {profile.identityFile || "SSH agent / default keys"}
                </dd>
              </dl>
              <SshConnections
                profile={profile}
                status={status}
                active={(active || settingsOpen) && infoOpen}
              />
            </div>
          </details>
          <Tooltip content="Edit connection">
            <Button
              aria-label="Edit connection"
              variant="ghost"
              size="icon-sm"
              onClick={onEditConnection}
              disabled={busy}
            >
              <Pencil aria-hidden="true" />
            </Button>
          </Tooltip>
          <ConnectionButton
            status={status?.status}
            error={!!error || !!status?.error}
            busy={busy}
            onClick={() => {
              if (connected) {
                setDisconnectError("");
                setDisconnectOpen(true);
              } else void inspect();
            }}
          />
        </div>
      </header>
      {settings.statsPosition === "top" && !settings.statsCollapsed && (
        <div
          data-stats-position="top"
          className="shrink-0 border-b bg-sidebar/20 px-4 py-1"
        >
          <LiveMetricsBar />
        </div>
      )}
      {(error || status?.error) && (
        <p role="alert" className="border-b px-6 py-2 text-xs text-destructive">
          {error || status?.error}
        </p>
      )}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav
          aria-label={`${profile.name} tools`}
          className="sidebar-scroll flex min-h-0 shrink-0"
        >
          <Sidebar collapsible="icon">
            <SidebarContent className="px-2 py-2">
              <SidebarMenu>
                {[
                  { label: "Overview", icon: LayoutDashboard },
                  { label: "Server Info", icon: Server },
                  { label: "Quick Setup", icon: ListChecks },
                  { label: "SSH Access", icon: KeyRound },
                  { label: "Terminal", icon: Terminal },
                  { label: "Files", icon: Folder },
                  { label: "Application", icon: Package },
                  { label: "Docker", icon: Container },
                  { label: "PM2", icon: Workflow },
                  { label: "Proxy", icon: Network },
                  { label: "Services", icon: Workflow },
                  { label: "UFW Firewall", icon: Shield },
                  { label: "Network", icon: Network },
                  { label: "Processes", icon: Workflow },
                ].map(({ label, icon: Icon }) => {
                  const active =
                    !settingsOpen && !forwardingContent && label === tool;
                  return (
                    <SidebarMenuItem key={label}>
                      <ContextMenu>
                        <ContextMenuTrigger render={<div />}>
                          <SidebarMenuButton
                            isActive={active}
                            aria-current={active ? "page" : undefined}
                            aria-label={label}
                            tooltip={label}
                            onClick={() => {
                              const id = (Object.keys(labels) as ToolId[]).find(
                                (key) => labels[key] === label,
                              );
                              if (id) onSelectTool(id);
                            }}
                            className={`h-10 gap-3 px-3 data-active:text-primary! ${active ? "" : "text-muted-foreground"}`}
                          >
                            <Icon className="size-4" aria-hidden="true" />
                            <span className="truncate transition-opacity duration-200 group-data-[collapsible=icon]:opacity-0">
                              {label}
                            </span>
                          </SidebarMenuButton>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                          <MenuItem
                            onClick={() => {
                              const id = (Object.keys(labels) as ToolId[]).find(
                                (key) => labels[key] === label,
                              );
                              if (id) openTab(id);
                            }}
                          >
                            Open in new tab
                          </MenuItem>
                          <MenuItem
                            disabled={label === tool}
                            onClick={() => {
                              const id = (Object.keys(labels) as ToolId[]).find(
                                (key) => labels[key] === label,
                              );
                              if (id) splitTabs([selectedTool, id]);
                            }}
                          >
                            Open in new tab with split view
                          </MenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarContent>
            <SidebarFooter>
              <AppSidebarFooter
                settingsOpen={settingsOpen}
                onSettings={onSettings}
                onPortForwarding={onPortForwarding}
                forwardingOpen={!!forwardingContent}
              />
              <UpdateSidebarNotice />
              <SidebarVersion />
            </SidebarFooter>
          </Sidebar>
        </nav>
        {settingsOpen && <SettingsPage />}
        {forwardingContent}
        <main
          ref={toolArea}
          aria-label={`${profile.name}: Connection`}
          className={`${settingsOpen || forwardingContent ? "hidden" : "grid"} relative isolate has-[.terminal-view-full]:z-30 min-h-0 min-w-0 flex-1 overflow-hidden`}
          style={{
            gridTemplateColumns: activePair
              ? `minmax(0, ${ratio}fr) 6px minmax(0, ${100 - ratio}fr)`
              : "minmax(0, 1fr)",
          }}
        >
          {mountedTools.map((id) => (
            <section
              key={id}
              aria-label={`${labels[id]} tool view`}
              hidden={!visibleTools.includes(id)}
              className={`min-h-0 min-w-0 overflow-auto p-4 ${activePair && id === selectedTool ? "ring-1 ring-inset ring-primary/40" : ""}`}
              style={{
                gridColumn: activePair ? (activePair[0] === id ? 1 : 3) : 1,
                gridRow: 1,
              }}
              onPointerDownCapture={() => {
                if (pairRef.current?.includes(id)) {
                  focusPane.current = pairRef.current.indexOf(id);
                  if (selectedTool !== id) navigate(id);
                }
              }}
            >
              {activePair && (
                <div className="mb-3 border-b pb-2 text-xs font-medium text-muted-foreground">
                  {labels[id]}
                </div>
              )}
              <div
                className={
                  activePair || id === "files"
                    ? "w-full"
                    : "mx-auto w-full max-w-6xl"
                }
              >
                {renderTool(id)}
              </div>
            </section>
          ))}
          {activePair && (
            <ToolDivider
              ratio={ratio}
              container={toolArea}
              onChange={(value) => {
                ratioRef.current = value;
                setRatio(value);
              }}
              onCommit={() =>
                onSplitChange?.(pairRef.current, ratioRef.current)
              }
            />
          )}
        </main>
      </div>
      {settings.statsPosition === "footer" &&
        footerHost &&
        createPortal(
          <section
            aria-label="Server stats footer"
            data-stats-position="footer"
            className="min-w-0 max-w-full"
          >
            <LiveMetricsBar />
          </section>,
          footerHost,
        )}
      <Dialog
        open={!!closingTool}
        onOpenChange={(open) => {
          if (!open) setClosingTool(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Close {closingTool ? labels[closingTool] : "tool"} tab?
            </DialogTitle>
            <DialogDescription>
              This hides the tool tab. Terminal sessions, running deployments
              and in-memory tool state stay with this server. Reopen the tool
              from the sidebar to return. End sessions or stop work through the
              tool’s own controls.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setClosingTool(null)}>
              Cancel
            </Button>
            <Button onClick={() => closingTool && closeTab(closingTool)}>
              Close tool tab
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={disconnectOpen}
        onOpenChange={(open) => {
          if (!disconnecting) setDisconnectOpen(open);
        }}
      >
        <DialogContent showCloseButton={!disconnecting}>
          <DialogHeader>
            <DialogTitle>Disconnect from {profile.name}?</DialogTitle>
            <DialogDescription>
              {address(profile)} · This closes the SSH connection and all its
              terminal sessions, and interrupts app actions in progress. Remote
              processes may continue running. Reconnecting requires new terminal
              sessions.
            </DialogDescription>
          </DialogHeader>
          {disconnectError && (
            <p role="alert" className="text-sm text-destructive">
              {disconnectError}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={disconnecting}
              onClick={() => setDisconnectOpen(false)}
            >
              Stay connected
            </Button>
            <Button
              disabled={disconnecting}
              onClick={async () => {
                setDisconnecting(true);
                setDisconnectError("");
                try {
                  await sshApi.disconnect(profile.id);
                  setDisconnectOpen(false);
                  await refresh();
                } catch (error) {
                  setDisconnectError(safeError(error));
                } finally {
                  setDisconnecting(false);
                }
              }}
            >
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={phase !== null}
        onOpenChange={(open) => {
          if (!open) void cancel();
        }}
      >
        {phase && (
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
            showCloseButton={false}
          >
            <DialogHeader>
              <DialogTitle>
                {phase === "inspect"
                  ? "Checking host key…"
                  : phase === "password"
                    ? `Connect to ${profile.name}`
                    : inspection?.status === "changed"
                      ? "Host identity changed — blocked"
                      : "Trust this server?"}
              </DialogTitle>
              <DialogDescription>
                {profile.name} · {address(profile)}
              </DialogDescription>
            </DialogHeader>
            {phase === "inspect" ? (
              <p role="status" className="text-sm text-muted-foreground">
                Waiting for the server’s host key.
              </p>
            ) : (
              <>
                {phase === "identity" && (
                  <dl className="space-y-3 border-y py-4">
                    <div>
                      <dt className="text-xs text-muted-foreground">
                        Algorithm
                      </dt>
                      <dd className="mt-1 text-sm">
                        {inspection?.observed.algorithm}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">
                        SHA256 fingerprint
                      </dt>
                      <dd className="mt-1 select-all break-all font-mono text-xs">
                        {inspection?.observed.fingerprint}
                      </dd>
                    </div>
                    {inspection?.previous &&
                      inspection.status === "changed" && (
                        <div>
                          <dt className="text-xs text-destructive">
                            Previously trusted fingerprint
                          </dt>
                          <dd className="mt-1 break-all font-mono text-xs">
                            {inspection.previous.fingerprint}
                          </dd>
                        </div>
                      )}
                  </dl>
                )}
                {phase === "identity" ? (
                  inspection?.status === "changed" ? (
                    <p
                      role="alert"
                      className="text-sm leading-relaxed text-destructive"
                    >
                      This host key differs from the one you saved.
                      Authentication is blocked. Check the change with your
                      server provider.
                    </p>
                  ) : (
                    <>
                      <p className="text-sm leading-relaxed text-muted-foreground">
                        Compare this fingerprint with your server console or
                        another trusted source before saving it.
                      </p>
                      <div className="flex items-start gap-3">
                        <Checkbox
                          id={`trust-${profile.id}`}
                          checked={verified}
                          onCheckedChange={setVerified}
                          className="mt-0.5"
                        />
                        <label
                          htmlFor={`trust-${profile.id}`}
                          className="text-sm"
                        >
                          I verified this fingerprint.
                        </label>
                      </div>
                    </>
                  )
                ) : (
                  <form
                    id={`authenticate-${profile.id}`}
                    onSubmit={async (event) => {
                      event.preventDefault();
                      const current = ++request.current;
                      const credential = password;
                      const keyPassphrase = passphrase;
                      setPassword("");
                      setPassphrase("");
                      setChallengeConsumed(true);
                      setBusy(true);
                      setError("");
                      try {
                        await sshApi.connect(
                          profile.id,
                          inspection?.challengeId ?? "",
                          credential,
                          keyPassphrase,
                          rememberPassword,
                          useSavedPassword,
                        );
                        if (request.current === current) {
                          setPhase(null);
                          setInspection(null);
                        }
                      } catch (error) {
                        if (request.current === current)
                          setError(safeError(error));
                      } finally {
                        if (request.current === current) setBusy(false);
                        await refresh();
                      }
                    }}
                  >
                    {profile.passwordAllowed !== false && (
                      <label
                        htmlFor={`password-${profile.id}`}
                        className="block text-sm"
                      >
                        Password{" "}
                        <span className="text-muted-foreground">
                          (optional)
                        </span>
                        <Input
                          id={`password-${profile.id}`}
                          className="mt-2"
                          type="password"
                          autoComplete="off"
                          value={password}
                          maxLength={4096}
                          disabled={
                            busy || challengeConsumed || useSavedPassword
                          }
                          onChange={(event) => setPassword(event.target.value)}
                        />
                      </label>
                    )}
                    <p className="mt-2 text-xs text-muted-foreground">
                      {profile.identityFile
                        ? `Private key: ${profile.identityFile.replace(/^.*[\\/]/, "")}`
                        : "SSH agent or default keys"}
                      {profile.passwordAllowed !== false &&
                        " · Leave the password blank to use a key."}
                    </p>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="mt-2"
                      disabled={busy}
                      onClick={() => void cancel().then(onEditConnection)}
                    >
                      <KeyRound aria-hidden="true" />
                      {profile.identityFile
                        ? "Change key file"
                        : "Set a key file"}
                    </Button>
                    {profile.passwordAllowed !== false && (
                      <div className="mt-3 space-y-3 text-sm">
                        <label
                          htmlFor={`use-saved-${profile.id}`}
                          className="flex items-center gap-2"
                        >
                          <Checkbox
                            id={`use-saved-${profile.id}`}
                            checked={useSavedPassword}
                            onCheckedChange={(value) => {
                              setUseSavedPassword(value);
                              setPassword("");
                            }}
                            disabled={busy}
                          />
                          Use saved password
                        </label>
                        <label
                          htmlFor={`remember-${profile.id}`}
                          className="flex items-center gap-2"
                        >
                          <Checkbox
                            id={`remember-${profile.id}`}
                            checked={rememberPassword}
                            onCheckedChange={setRememberPassword}
                            disabled={busy || useSavedPassword}
                          />
                          Remember password on this device
                        </label>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={async () => {
                            try {
                              await invoke("ssh_password_forget", {
                                profileId: profile.id,
                              });
                              setUseSavedPassword(false);
                            } catch (error) {
                              setError(safeError(error));
                            }
                          }}
                        >
                          Forget saved password
                        </Button>
                      </div>
                    )}
                    <details
                      className="mt-5 text-sm"
                      open={profile.identityFile ? true : undefined}
                    >
                      <summary className="cursor-pointer text-muted-foreground">
                        Key passphrase
                      </summary>
                      <label
                        className="mt-3 block text-xs text-muted-foreground"
                        htmlFor={`passphrase-${profile.id}`}
                      >
                        Only needed for an encrypted key
                        <Input
                          id={`passphrase-${profile.id}`}
                          className="mt-2"
                          type="password"
                          autoComplete="off"
                          value={passphrase}
                          maxLength={4096}
                          disabled={busy || challengeConsumed}
                          onChange={(event) =>
                            setPassphrase(event.target.value)
                          }
                        />
                      </label>
                    </details>
                    <p className="mt-4 text-xs text-muted-foreground">
                      Passwords are saved only when requested, in OS credential
                      storage. Key passphrases remain temporary.
                    </p>
                  </form>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => void cancel()}>
                Cancel
              </Button>
              {phase === "identity" && inspection?.status === "unknown" && (
                <Button
                  disabled={!verified || busy}
                  onClick={async () => {
                    if (!inspection) return;
                    setBusy(true);
                    setError("");
                    const current = request.current;
                    try {
                      await sshApi.trust(profile.id, inspection.challengeId);
                      if (request.current === current) setPhase("password");
                    } catch (error) {
                      if (request.current === current)
                        setError(safeError(error));
                    } finally {
                      if (request.current === current) setBusy(false);
                    }
                  }}
                >
                  Trust and continue
                </Button>
              )}
              {phase === "password" && challengeConsumed && !busy ? (
                <Button onClick={inspect}>Verify and retry</Button>
              ) : (
                phase === "password" && (
                  <Button
                    type="submit"
                    form={`authenticate-${profile.id}`}
                    disabled={busy}
                  >
                    {busy ? "Authenticating…" : "Connect"}
                  </Button>
                )
              )}
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </SidebarProvider>
  );
}
