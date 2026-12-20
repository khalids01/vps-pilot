import { DragDropProvider } from "@dnd-kit/react";
import { isSortable } from "@dnd-kit/react/sortable";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronUp,
  Container,
  Folder,
  HardDrive,
  House,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Network,
  Package,
  Plug,
  Plus,
  Search,
  Shield,
  SquareTerminal,
  Terminal,
  Workflow,
} from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useModalBoundary } from "@/components/ui/modal-boundary";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Tabs, TabsContent, TabsList } from "@/components/ui/tabs";
import { useDeviceLocked } from "@/features/security/lock-context";
import { SettingsPage } from "@/features/settings/settings-page";
import {
  address,
  profileQueryKey,
  remoteTabId,
  type ServerProfile,
  safeError,
  sshApi,
  statusQueryKey,
  useConnectionStatuses,
  useServerProfiles,
} from "@/features/ssh/api";
import { PortForwarding } from "@/features/ssh/port-forwarding";
import { ProfileManager } from "@/features/ssh/profile-manager";
import { RemoteWorkspace } from "@/features/ssh/remote-workspace";
import {
  SidebarFooter as AppSidebarFooter,
  SidebarVersion,
} from "@/features/updates/sidebar-footer";
import {
  UpdateManager,
  UpdateSidebarNotice,
} from "@/features/updates/update-control";
import { CommandPalette } from "./command-palette";
import { type SampleServer, sampleServers, type ToolId } from "./fixtures";
import { FleetHome } from "./fleet-home";
import { FleetProvider, useFleet } from "./fleet-store";
import { Overview } from "./overview";
import {
  newServerPreferences,
  type ServerPreferences,
  useWorkspacePreferences,
} from "./preferences";
import { ServerTab } from "./server-tab";
import { Software } from "./software";

const TerminalWorkspace = lazy(() =>
  import("@/features/terminal/terminal-workspace").then((module) => ({
    default: module.TerminalWorkspace,
  })),
);

const tools = [
  {
    id: "files",
    label: "Files",
    icon: Folder,
    description:
      "Remote file browsing, transfers, and reviewed text edits over SFTP.",
  },
  {
    id: "overview",
    label: "Overview",
    icon: LayoutDashboard,
    description: "Your server, at a glance.",
  },
  {
    id: "quick-setup",
    label: "Quick Setup",
    icon: ListChecks,
    description: "Inspect configuration and choose individual setup actions.",
  },
  {
    id: "ssh-access",
    label: "SSH Access",
    icon: KeyRound,
    description: "SSH authentication, keys, and safe access changes.",
  },
  {
    id: "terminal",
    label: "Terminal",
    icon: Terminal,
    description: "Independent shell sessions, grouped tabs, and split panes.",
  },
  {
    id: "software",
    label: "Application",
    icon: Package,
    description:
      "Installed tools, ownership, and conflict checks before changes.",
  },
  {
    id: "docker",
    label: "Docker",
    icon: Container,
    description: "Containers, Compose projects, images, volumes, and logs.",
  },
  {
    id: "proxy",
    label: "Proxy",
    icon: Network,
    description: "Proxy ownership, routing, and configuration.",
  },
  {
    id: "services",
    label: "Services",
    icon: Workflow,
    description: "Service status, startup behavior, and logs.",
  },
  {
    id: "storage",
    label: "Storage",
    icon: HardDrive,
    description: "Disk usage, scans, and cleanup with exact previews.",
  },
  {
    id: "firewall",
    label: "UFW Firewall",
    icon: Shield,
    description: "Firewall rules with protection for active SSH access.",
  },
  {
    id: "helper",
    label: "Server helper",
    icon: Plug,
    description: "Helper installation, updates, and desktop or manual removal.",
  },
] as const;

function SampleStatus({ available }: { available: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap text-xs text-muted-foreground">
      <span
        aria-hidden="true"
        className={`size-1.5 rounded-full ${available ? "bg-primary" : "bg-muted-foreground"}`}
      />
      {available ? "Sample data" : "Sample · disconnected"}
    </span>
  );
}

function ToolPlaceholder({
  tool,
  server,
}: {
  tool: (typeof tools)[number];
  server: SampleServer;
}) {
  const Icon = tool.icon;
  return (
    <section className="flex min-h-72 flex-col items-center justify-center rounded-xl border border-dashed p-8 text-center">
      <span className="mb-5 rounded-xl border bg-card p-3 text-primary">
        <Icon className="size-6" aria-hidden="true" />
      </span>
      <h2 className="text-lg font-medium">{tool.label} workspace</h2>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">
        {tool.description}
      </p>
      <p className="mt-5 max-w-md text-xs leading-relaxed text-muted-foreground">
        This screen is reserved for a later increment. No{" "}
        {tool.id === "terminal"
          ? "terminal session is open"
          : "management actions are available"}{" "}
        on {server.name}.
      </p>
    </section>
  );
}

function CommandPanel({
  server,
  expanded,
  onExpandedChange,
}: {
  server: SampleServer;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const outputId = `activity-${server.id}`;
  return (
    <section
      aria-label={`Sample command activity for ${server.name}`}
      className="shrink-0 border-t bg-background/80"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="flex items-center gap-2 font-medium">
            <SquareTerminal
              className="size-4 text-primary"
              aria-hidden="true"
            />
            Command activity
          </span>
          <span className="text-muted-foreground">
            {server.name} · sample output
          </span>
        </div>
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={expanded}
          aria-controls={outputId}
          onClick={() => onExpandedChange(!expanded)}
        >
          {expanded ? "Hide output" : "Show output"}
          {expanded ? (
            <ChevronDown aria-hidden="true" />
          ) : (
            <ChevronUp aria-hidden="true" />
          )}
        </Button>
      </div>
      <div
        id={outputId}
        hidden={!expanded}
        className="max-h-40 overflow-auto border-t px-4 py-3 sm:px-6"
      >
        {server.activity.length ? (
          <div className="space-y-3 font-mono text-xs leading-relaxed">
            {server.activity.map((entry) => (
              <div key={entry.command}>
                <p className="break-all">
                  <span className="mr-3 text-primary">[sample]</span>
                  <span className="select-all">{entry.command}</span>
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words pl-0 text-muted-foreground sm:pl-19">
                  {entry.output}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No activity for this sample server.
          </p>
        )}
      </div>
    </section>
  );
}

function ServerWorkspace({
  server,
  preferences,
  onPreferencesChange,
  onSettings,
  onPortForwarding,
  forwardingContent,
  settingsOpen,
  sidebarCollapsed,
  onSidebarCollapsedChange,
}: {
  server: SampleServer;
  preferences: ServerPreferences;
  onPreferencesChange: (patch: Partial<ServerPreferences>) => void;
  onSettings: () => void;
  onPortForwarding: () => void;
  forwardingContent?: ReactNode;
  settingsOpen: boolean;
  sidebarCollapsed: boolean;
  onSidebarCollapsedChange: (collapsed: boolean) => void;
}) {
  const selectedTool =
    preferences.tool === "helper" ? "overview" : preferences.tool;
  const [terminalOpened, setTerminalOpened] = useState(
    selectedTool === "terminal",
  );
  function navigateToTool(id: ToolId) {
    if (id === "terminal") setTerminalOpened(true);
    onPreferencesChange({ tool: id });
  }
  const tool = tools.find((item) => item.id === selectedTool) ?? tools[0];
  const sidebarTools = tools.filter(
    ({ id }) => id !== "software" && id !== "storage",
  );
  const sidebarGroups = [
    { label: "Workspace", items: sidebarTools.slice(0, 2) },
    { label: "Manage", items: sidebarTools.slice(2) },
  ];
  return (
    <SidebarProvider
      open={!sidebarCollapsed}
      onOpenChange={(open) => onSidebarCollapsedChange(!open)}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav
          aria-label={`${server.name} tools`}
          className="sidebar-scroll flex min-h-0 shrink-0"
        >
          <Sidebar collapsible="icon">
            <SidebarContent className="px-2 py-2">
              {sidebarGroups.map(({ label, items }) => (
                <SidebarGroup key={label} className="p-0">
                  <SidebarGroupLabel className="px-3 text-[10px] tracking-[0.18em] uppercase">
                    {label}
                  </SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {items
                        .filter(({ id }) => id !== "helper")
                        .map(({ id, label, icon: Icon }) => {
                          const active =
                            !settingsOpen &&
                            !forwardingContent &&
                            selectedTool === id;
                          return (
                            <SidebarMenuItem key={id}>
                              <SidebarMenuButton
                                isActive={active}
                                aria-current={active ? "page" : undefined}
                                aria-label={label}
                                tooltip={label}
                                onClick={() => navigateToTool(id)}
                                className={`h-10 gap-3 px-3 data-active:text-primary! ${active ? "" : "text-muted-foreground"}`}
                              >
                                <Icon className="size-4" aria-hidden="true" />
                                <span className="truncate transition-opacity duration-200 group-data-[collapsible=icon]:opacity-0">
                                  {label}
                                </span>
                              </SidebarMenuButton>
                            </SidebarMenuItem>
                          );
                        })}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              ))}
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
          aria-label={`${server.name}: ${tool.label}`}
          className={`${settingsOpen || forwardingContent ? "hidden" : ""} min-h-0 min-w-0 flex-1 overflow-y-auto p-5 sm:p-8`}
        >
          <div
            className={`mx-auto w-full max-w-6xl ${selectedTool === "terminal" ? "flex min-h-full flex-col" : ""}`}
          >
            <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 items-start gap-3">
                <SidebarTrigger
                  aria-label="Toggle tool sidebar"
                  className="mt-1 shrink-0"
                />
                <div>
                  <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.16em] text-primary">
                    {server.name} / {tool.label}
                  </p>
                  <h1 className="text-2xl font-medium tracking-tight sm:text-3xl">
                    {selectedTool === "overview"
                      ? "Your server, at a glance."
                      : tool.label}
                  </h1>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {selectedTool === "overview"
                      ? server.description
                      : tool.description}
                  </p>
                </div>
              </div>
              <span className="rounded-lg border bg-card px-3 py-2">
                <SampleStatus available={server.available} />
              </span>
            </div>
            {selectedTool === "overview" ? (
              <Overview
                server={server}
                helperScenario={preferences.helperScenario}
                onNavigate={navigateToTool}
              />
            ) : selectedTool === "software" ? (
              <Software
                server={server}
                category={preferences.softwareCategory}
                onCategoryChange={(softwareCategory) =>
                  onPreferencesChange({ softwareCategory })
                }
              />
            ) : selectedTool !== "terminal" ? (
              <ToolPlaceholder tool={tool} server={server} />
            ) : null}
            {terminalOpened && (
              <div
                className={
                  selectedTool === "terminal"
                    ? "flex min-h-96 flex-1 flex-col"
                    : "hidden"
                }
              >
                <Suspense
                  fallback={
                    <p role="status" className="text-sm text-muted-foreground">
                      Loading terminal workspace…
                    </p>
                  }
                >
                  <TerminalWorkspace server={server} />
                </Suspense>
              </div>
            )}
          </div>
        </main>
      </div>
      <CommandPanel
        server={server}
        expanded={preferences.commandExpanded}
        onExpandedChange={(commandExpanded) =>
          onPreferencesChange({ commandExpanded })
        }
      />
      <footer className="flex shrink-0 flex-wrap justify-between gap-x-6 gap-y-1 border-t bg-sidebar px-4 py-2 text-[11px] text-muted-foreground">
        <span className="break-all">
          {server.name} · {server.address}
        </span>
        <span>No SSH connection · sample workspace</span>
      </footer>
    </SidebarProvider>
  );
}

export function Workspace() {
  return (
    <FleetProvider>
      <WorkspaceContent />
    </FleetProvider>
  );
}
function WorkspaceContent() {
  const modalBoundary = useModalBoundary();
  const fleet = useFleet();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const locked = useDeviceLocked();
  const { preferences, setPreferences, notice } = useWorkspacePreferences();
  const { openServerIds, activeServerId } = preferences;
  const setSidebarCollapsed = (sidebarCollapsed: boolean) =>
    setPreferences((current) => ({ ...current, sidebarCollapsed }));
  const forwardingOpen = preferences.page === "forwarding";
  const fleetOpen =
    preferences.page === "fleet" ||
    !activeServerId ||
    !openServerIds.includes(activeServerId);
  const [connectionErrors, setConnectionErrors] = useState<
    Record<string, boolean>
  >({});
  const [connectionRequest, setConnectionRequest] = useState({
    id: "",
    sequence: 0,
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const [editProfile, setEditProfile] = useState<ServerProfile | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [closeError, setCloseError] = useState("");
  const [closing, setClosing] = useState(false);
  const profiles = useServerProfiles();
  const statuses = useConnectionStatuses(Boolean(profiles.data?.length));
  const queryClient = useQueryClient();
  useEffect(() => {
    let lastSpace = -Infinity;
    const reset = () => {
      lastSpace = -Infinity;
    };
    const key = (event: KeyboardEvent) => {
      const dialog = document.querySelector(
        '[role="dialog"], [role="alertdialog"]',
      );
      if (locked) return;
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      ) {
        reset();
        if (dialog && !paletteOpen) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) setPaletteOpen((open) => !open);
        return;
      }
      if (
        event.key !== " " ||
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing ||
        paletteOpen ||
        dialog ||
        event.defaultPrevented
      ) {
        reset();
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement) {
        const textOrControl =
          target.isContentEditable ||
          target.closest(
            'input, textarea, select, [contenteditable], .xterm, .cm-editor, [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"], [role="tab"], [role="checkbox"], [role="switch"], [role="slider"], [role="radio"]',
          );
        const button = target.closest('button, [role="button"], a[href]');
        const navigationButton = target.closest(
          'nav [data-slot="sidebar-menu-button"]',
        );
        if (textOrControl || (button && !navigationButton)) {
          reset();
          return;
        }
      }
      if (event.timeStamp - lastSpace <= 350) {
        reset();
        event.preventDefault();
        event.stopPropagation();
        setPaletteOpen(true);
      } else {
        lastSpace = event.timeStamp;
      }
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", reset);
    window.addEventListener("pointerdown", reset, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", reset);
      window.removeEventListener("pointerdown", reset, true);
    };
  }, [locked, paletteOpen]);
  const showFleet = () => {
    setSettingsOpen(false);
    setPreferences((current) => ({ ...current, page: "fleet" }));
  };
  const showForwarding = () => {
    setSettingsOpen(false);
    setPreferences((current) => ({ ...current, page: "forwarding" }));
  };
  const forwardingPage =
    forwardingOpen && !settingsOpen ? (
      <PortForwarding
        profiles={profiles.data ?? []}
        statuses={statuses.data ?? []}
      />
    ) : undefined;
  const tabInfo = (id: string) => {
    const sample = sampleServers.find((server) => server.id === id);
    if (sample) return sample;
    const profile = profiles.data?.find(
      (profile) => remoteTabId(profile.id) === id,
    );
    return profile
      ? {
          id,
          name: profile.name,
          detail: address(profile),
          connectionStatus: statuses.data?.find(
            (status) => status.profileId === profile.id,
          )?.status,
        }
      : { id, name: "Saved server" };
  };
  function openRemote(profile: ServerProfile, tool?: ToolId) {
    setSettingsOpen(false);
    const id = remoteTabId(profile.id);
    setPreferences((current) => ({
      ...current,
      openServerIds: current.openServerIds.includes(id)
        ? current.openServerIds
        : [...current.openServerIds, id],
      activeServerId: id,
      page: "server",
      servers: {
        ...current.servers,
        [id]: {
          ...(current.servers[id] ?? newServerPreferences()),
          ...(tool
            ? {
                tool,
              }
            : {}),
        },
      },
    }));
  }
  function requestClose(id: string) {
    if (id.startsWith("remote:")) {
      setCloseError("");
      setClosingId(id);
    } else closeServer(id);
  }
  const closedServers = sampleServers.filter(
    (server) => !openServerIds.includes(server.id),
  );

  function closeServer(serverId: string) {
    // Real tabs reach this point after disconnect or a successful native delete.
    // Use current state because the native operation may have completed later.
    setPreferences((current) => {
      const index = current.openServerIds.indexOf(serverId);
      const remaining = current.openServerIds.filter((id) => id !== serverId);
      return {
        ...current,
        openServerIds: remaining,
        activeServerId:
          current.activeServerId === serverId
            ? (remaining[Math.min(index, remaining.length - 1)] ?? null)
            : current.activeServerId,
      };
    });
    requestAnimationFrame(() => {
      const target =
        document.querySelector<HTMLElement>(
          '[data-slot="tabs-trigger"][aria-selected="true"]',
        ) ?? document.getElementById("new-vps-tab");
      target?.focus();
    });
  }

  function openSample(serverId: string) {
    setPreferences((current) => ({
      ...current,
      openServerIds: current.openServerIds.includes(serverId)
        ? current.openServerIds
        : [...current.openServerIds, serverId],
      activeServerId: serverId,
      page: "server",
    }));
    setManagerOpen(false);
    requestAnimationFrame(() =>
      document.getElementById(`tab-${serverId}`)?.focus(),
    );
  }

  return (
    <div className="flex h-dvh min-h-0 flex-col">
      <UpdateManager />
      {notice && (
        <p
          role="status"
          className="border-b bg-muted/40 px-5 py-2 text-xs text-muted-foreground"
        >
          {notice}
        </p>
      )}
      <Tabs
        value={fleetOpen ? null : activeServerId}
        onValueChange={(value) => {
          if (typeof value === "string" && openServerIds.includes(value)) {
            setSettingsOpen(false);
            setPreferences((current) => ({
              ...current,
              activeServerId: value,
              page: "server",
            }));
          }
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div
          ref={modalBoundary}
          data-slot="vps-tab-bar"
          className="flex shrink-0 items-end gap-2 border-b bg-shell px-3 pt-2"
        >
          <div className="mb-2 mr-2 flex shrink-0 items-center gap-2 px-2 text-primary">
            <img
              src="/app-icon.png"
              alt=""
              className="size-5"
              width={20}
              height={20}
            />
            <span className="hidden text-xs font-semibold tracking-wide sm:inline">
              VPS PILOT
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="mb-1 shrink-0"
            aria-label="Fleet home"
            aria-pressed={fleetOpen && !settingsOpen && !forwardingOpen}
            onClick={showFleet}
          >
            <House />
          </Button>
          <div className="min-w-0 flex-1 overflow-x-auto">
            <DragDropProvider
              onDragEnd={(event) => {
                const source = event.operation.source;
                if (
                  event.canceled ||
                  !isSortable(source) ||
                  source.group !== "vps-tabs" ||
                  source.index === source.initialIndex
                )
                  return;
                const sourceId = String(source.id);
                const targetIndex = source.index;
                setPreferences((current) => {
                  const order = [...current.openServerIds];
                  const from = order.indexOf(sourceId);
                  if (
                    from < 0 ||
                    targetIndex < 0 ||
                    targetIndex >= order.length
                  )
                    return current;
                  const [id] = order.splice(from, 1);
                  order.splice(targetIndex, 0, id);
                  return { ...current, openServerIds: order };
                });
              }}
            >
              <TabsList
                aria-label="VPS workspaces"
                activateOnFocus
                className="w-max"
              >
                {openServerIds.map((id, index) => {
                  const server = tabInfo(id);
                  return (
                    <ServerTab
                      key={id}
                      server={server}
                      environment={
                        id.startsWith("remote:")
                          ? fleet.metadata(id.slice(7)).environment
                          : "none"
                      }
                      index={index}
                      connectionError={connectionErrors[id]}
                      onActivate={
                        forwardingOpen && activeServerId === id
                          ? () => {
                              setSettingsOpen(false);
                              setPreferences((current) => ({
                                ...current,
                                page: "server",
                              }));
                            }
                          : undefined
                      }
                      onConnectionAction={
                        id.startsWith("remote:")
                          ? () => {
                              setSettingsOpen(false);
                              setPreferences((current) => ({
                                ...current,
                                page: "server",
                                activeServerId: id,
                              }));
                              setConnectionRequest((current) => ({
                                id,
                                sequence: current.sequence + 1,
                              }));
                            }
                          : undefined
                      }
                      onClose={() => requestClose(id)}
                    />
                  );
                })}
              </TabsList>
            </DragDropProvider>
            <p id="server-reorder-help" className="sr-only">
              Drag the handle to reorder VPS tabs. With the handle focused,
              press Space, use arrow keys, then Space to drop or Escape to
              cancel.
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="mb-1 shrink-0"
            aria-label="Open command palette"
            title="Search servers and tools (double Space or Ctrl/Cmd+K)"
            onClick={() => setPaletteOpen(true)}
          >
            <Search />
          </Button>
          <Button
            id="new-vps-tab"
            variant="ghost"
            size="icon"
            className="mb-1 shrink-0"
            aria-label="New VPS tab"
            onClick={() => setManagerOpen(true)}
          >
            <Plus aria-hidden="true" />
          </Button>
        </div>
        {openServerIds.map((id) => {
          const server = sampleServers.find((item) => item.id === id);
          const profile = profiles.data?.find(
            (profile) => remoteTabId(profile.id) === id,
          );
          if (!server)
            return (
              <TabsContent
                key={id}
                value={id}
                keepMounted
                className="flex flex-1 flex-col data-hidden:hidden"
              >
                {profile ? (
                  <RemoteWorkspace
                    key={profile.revision}
                    profile={profile}
                    onEditConnection={() => {
                      setEditProfile(profile);
                      setManagerOpen(true);
                    }}
                    onOpenProfile={async (profileId) => {
                      const result = await queryClient.fetchQuery({
                        queryKey: profileQueryKey,
                        queryFn: sshApi.profiles,
                      });
                      const opened = result.find(
                        (item) => item.id === profileId,
                      );
                      if (opened) openRemote(opened, "quick-setup");
                      void statuses.refetch();
                    }}
                    onSettings={() => setSettingsOpen(true)}
                    onPortForwarding={showForwarding}
                    forwardingContent={
                      !fleetOpen && activeServerId === id
                        ? forwardingPage
                        : undefined
                    }
                    settingsOpen={
                      settingsOpen && !fleetOpen && activeServerId === id
                    }
                    active={
                      !fleetOpen && !settingsOpen && activeServerId === id
                    }
                    onConnectionRequestHandled={(sequence) =>
                      setConnectionRequest((current) =>
                        current.id === id && current.sequence === sequence
                          ? { ...current, id: "" }
                          : current,
                      )
                    }
                    onConnectionErrorChange={(error) =>
                      setConnectionErrors((current) =>
                        current[id] === error
                          ? current
                          : { ...current, [id]: error },
                      )
                    }
                    connectionRequest={
                      connectionRequest.id === id
                        ? connectionRequest.sequence
                        : 0
                    }
                    selectedTool={preferences.servers[id]?.tool ?? "overview"}
                    openTools={preferences.servers[id]?.toolTabs}
                    splitTools={preferences.servers[id]?.splitTools}
                    splitRatio={preferences.servers[id]?.splitRatio}
                    onSplitChange={(splitTools, splitRatio) =>
                      setPreferences((current) => ({
                        ...current,
                        servers: {
                          ...current.servers,
                          [id]: {
                            ...(current.servers[id] ?? newServerPreferences()),
                            splitTools: splitTools ?? undefined,
                            splitRatio,
                          },
                        },
                      }))
                    }
                    onToolTabsChange={(toolTabs, tool) =>
                      setPreferences((current) => ({
                        ...current,
                        servers: {
                          ...current.servers,
                          [id]: {
                            ...(current.servers[id] ?? newServerPreferences()),
                            toolTabs,
                            tool,
                          },
                        },
                      }))
                    }
                    onSelectTool={(tool) => {
                      setSettingsOpen(false);
                      setPreferences((current) => ({
                        ...current,
                        page: "server",
                        servers: {
                          ...current.servers,
                          [id]: {
                            ...(current.servers[id] ?? newServerPreferences()),
                            tool,
                          },
                        },
                      }));
                    }}
                    sidebarCollapsed={preferences.sidebarCollapsed}
                    onSidebarCollapsedChange={setSidebarCollapsed}
                    status={statuses.data?.find(
                      (status) => status.profileId === profile.id,
                    )}
                  />
                ) : (
                  <main className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                    <h1 className="text-xl font-medium">
                      Saved server unavailable
                    </h1>
                    <p className="text-sm text-muted-foreground">
                      {profiles.isFetching
                        ? "Loading profile metadata…"
                        : "Use the plus button in the desktop app to choose a connection. No connection has been started."}
                    </p>
                    <Button
                      variant="outline"
                      onClick={() => setManagerOpen(true)}
                    >
                      Choose a connection
                    </Button>
                  </main>
                )}
              </TabsContent>
            );
          return server ? (
            <TabsContent
              key={id}
              value={id}
              keepMounted
              className="flex flex-1 flex-col data-hidden:hidden"
            >
              <ServerWorkspace
                server={server}
                onSettings={() => setSettingsOpen(true)}
                onPortForwarding={showForwarding}
                forwardingContent={
                  !fleetOpen && activeServerId === id
                    ? forwardingPage
                    : undefined
                }
                settingsOpen={
                  settingsOpen && !fleetOpen && activeServerId === id
                }
                preferences={preferences.servers[server.id]}
                sidebarCollapsed={preferences.sidebarCollapsed}
                onSidebarCollapsedChange={setSidebarCollapsed}
                onPreferencesChange={(patch) => {
                  if (patch.tool) setSettingsOpen(false);
                  setPreferences((current) => ({
                    ...current,
                    ...(patch.tool ? { page: "server" as const } : {}),
                    servers: {
                      ...current.servers,
                      [server.id]: { ...current.servers[server.id], ...patch },
                    },
                  }));
                }}
              />
            </TabsContent>
          ) : null;
        })}
        {fleetOpen && (
          <SidebarProvider
            open={!preferences.sidebarCollapsed}
            onOpenChange={(open) => setSidebarCollapsed(!open)}
            className="flex min-h-0 flex-1 flex-col md:flex-row"
          >
            <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2 md:hidden">
              <SidebarTrigger aria-label="Toggle navigation sidebar" />
              <span className="text-xs text-muted-foreground">Navigation</span>
            </div>
            <nav
              aria-label="Application navigation"
              className="sidebar-scroll order-2 flex min-h-0 shrink-0 md:order-none"
            >
              <Sidebar collapsible="icon">
                <SidebarHeader className="hidden md:flex">
                  <SidebarTrigger aria-label="Toggle navigation sidebar" />
                </SidebarHeader>
                <SidebarContent className="px-2 py-2">
                  <SidebarMenu>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={forwardingOpen && !settingsOpen}
                        aria-current={
                          forwardingOpen && !settingsOpen ? "page" : undefined
                        }
                        aria-label="Port Forwarding"
                        tooltip="Port Forwarding"
                        className={`h-10 gap-3 px-3 data-active:text-primary! ${forwardingOpen && !settingsOpen ? "" : "text-muted-foreground"}`}
                        onClick={showForwarding}
                      >
                        <Network className="size-4" aria-hidden="true" />
                        <span className="truncate transition-opacity duration-200 group-data-[collapsible=icon]:opacity-0">
                          Port Forwarding
                        </span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                </SidebarContent>
                <SidebarFooter>
                  <AppSidebarFooter
                    settingsOpen={settingsOpen}
                    onSettings={() => setSettingsOpen(true)}
                  />
                  <UpdateSidebarNotice />
                  <SidebarVersion />
                </SidebarFooter>
              </Sidebar>
            </nav>
            <div className="order-3 flex min-h-0 min-w-0 flex-1 flex-col md:order-none">
              {settingsOpen ? (
                <SettingsPage />
              ) : forwardingOpen ? (
                forwardingPage
              ) : (
                <FleetHome
                  profiles={profiles.data ?? []}
                  statuses={statuses.data ?? []}
                  onOpen={openRemote}
                  onAdd={() => setManagerOpen(true)}
                  onRefresh={() => {
                    void profiles.refetch();
                    void statuses.refetch();
                  }}
                  loading={profiles.isFetching}
                  error={
                    profiles.error
                      ? safeError(profiles.error)
                      : statuses.error
                        ? safeError(statuses.error)
                        : ""
                  }
                />
              )}
            </div>
          </SidebarProvider>
        )}
      </Tabs>
      {paletteOpen && (
        <CommandPalette
          profiles={profiles.data ?? []}
          activeId={activeServerId}
          onOpen={openRemote}
          onHome={showFleet}
          onPortForwarding={showForwarding}
          onSettings={() => {
            setPreferences((current) => ({ ...current, page: "fleet" }));
            setSettingsOpen(true);
          }}
          onAdd={() => setManagerOpen(true)}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      <ProfileManager
        samples={closedServers}
        onOpenSample={openSample}
        open={managerOpen}
        editProfile={editProfile}
        onOpenChange={(open) => {
          setManagerOpen(open);
          if (!open) setEditProfile(null);
        }}
        onOpenServer={openRemote}
        onDeleteServer={(profile) => {
          fleet.remove(profile.id);
          const id = remoteTabId(profile.id);
          closeServer(id);
          setPreferences((current) => {
            const servers = { ...current.servers };
            delete servers[id];
            return { ...current, servers };
          });
        }}
      />
      <Dialog
        open={closingId !== null}
        onOpenChange={(open) => {
          if (!open && !closing) setClosingId(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Disconnect and close{" "}
              {closingId ? tabInfo(closingId).name : "server"}?
            </DialogTitle>
            <DialogDescription>
              This ends any active SSH connection or pending attempt for this
              VPS and discards its unsaved file edits. Its saved profile is
              kept. Other server connections are preserved.
            </DialogDescription>
          </DialogHeader>
          {closeError && (
            <p role="alert" className="text-sm text-destructive">
              {closeError}
            </p>
          )}
          <DialogFooter>
            <DialogClose
              render={<Button variant="outline" disabled={closing} />}
            >
              Cancel
            </DialogClose>
            <Button
              disabled={closing}
              onClick={async () => {
                if (!closingId) return;
                setClosing(true);
                setCloseError("");
                try {
                  await sshApi.disconnect(closingId.slice(7));
                  closeServer(closingId);
                  setClosingId(null);
                  await queryClient.invalidateQueries({
                    queryKey: statusQueryKey,
                  });
                } catch (error) {
                  setCloseError(safeError(error));
                } finally {
                  setClosing(false);
                }
              }}
            >
              Disconnect and close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
