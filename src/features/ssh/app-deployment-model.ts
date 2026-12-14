import { useQuery } from "@tanstack/react-query";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { ServerProfile } from "./api";

export interface NewApp {
  id: string;
  profileId: string;
  name: string;
  repository: string;
  branch: string;
  folder: string;
  workdir: string;
  deployKey: boolean;
  envFile: string;
  commands: string[];
  launch: string;
  startPm2?: boolean;
  stagingSource?: string;
  port: number;
  domain: string;
}
export interface AppDocument {
  version: 1;
  apps: NewApp[];
}
export interface DeploymentEvent {
  step?: number;
  status: string;
  text?: string;
  message?: string;
  code?: number;
}
export interface AppReceipt {
  repository?: string;
  root?: string;
  workdir?: string;
  ports?: number[];
  available?: boolean;
  publicKey?: string;
  examples?: string[];
  message?: string;
  packageManager?: string;
  suggestedCommands?: string[];
  suggestedLaunch?: string;
}
export const appWorkflowsKey = ["new-app-workflows"];
export function useAppWorkflows() {
  return useQuery({
    queryKey: appWorkflowsKey,
    queryFn: () => invoke<string>("ssh_app_workflows_load"),
    retry: false,
  });
}
export function githubRepository(url: string) {
  const match = url
    .trim()
    .match(
      /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
    );
  if (!match || [match[1], match[2]].some((v) => v === "." || v === ".."))
    return null;
  return `${match[1]}/${match[2]}`;
}
export function newApp(profileId: string): NewApp {
  return {
    id: crypto.randomUUID(),
    profileId,
    name: "",
    repository: "",
    branch: "",
    folder: "",
    workdir: "",
    deployKey: true,
    envFile: "",
    commands: ["npm ci", "npm run build"],
    launch: "npm run start",
    port: 3000,
    domain: "",
  };
}
export function appIssue(app: NewApp) {
  if (
    (!app.stagingSource || app.deployKey) &&
    !githubRepository(app.repository)
  )
    return "Enter a GitHub repository URL without credentials.";
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(app.name))
    return "Use a process name with letters, numbers, dots, dashes or underscores.";
  if (
    !app.folder.startsWith("/") ||
    app.folder === "/" ||
    app.folder.split("/").includes("..")
  )
    return "Choose an absolute destination folder.";
  if (
    [app.workdir, app.envFile].some(
      (v) => v.startsWith("/") || v.split("/").includes(".."),
    )
  )
    return "Working and environment paths must stay inside the repository.";
  if (app.envFile && !/(?:^|\/)\.env(?:\.[A-Za-z0-9_.-]+)?$/.test(app.envFile))
    return "Choose .env or a named .env file.";
  if (!Number.isInteger(app.port) || app.port < 1024 || app.port > 65535)
    return "Choose an app port from 1024 to 65535.";
  if (
    !app.launch.trim() ||
    app.commands.length > 18 ||
    app.commands.some((c) => !c.trim())
  )
    return "Enter a launch command and complete or remove empty commands.";
  if (
    app.domain &&
    (!app.domain.includes(".") ||
      app.domain.length > 253 ||
      !app.domain
        .split(".")
        .every((v) =>
          /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(v),
        ))
  )
    return "Enter a domain without a scheme, path or wildcard.";
  return null;
}
export function batchIssue(apps: NewApp[]) {
  const names = new Set<string>(),
    ports = new Set<number>(),
    folders = new Set<string>(),
    domains = new Set<string>();
  for (const app of apps) {
    const issue = appIssue(app);
    if (issue) return `${app.name || "App"}: ${issue}`;
    if (
      names.has(app.name) ||
      (app.startPm2 !== false && ports.has(app.port)) ||
      [...folders].some(
        (folder) =>
          app.folder.replace(/\/$/, "") === folder ||
          app.folder.startsWith(`${folder}/`) ||
          folder.startsWith(`${app.folder.replace(/\/$/, "")}/`),
      ) ||
      (app.domain && domains.has(app.domain.toLowerCase()))
    )
      return "Selected workflows must have distinct PM2 names, ports, destination folders and domains.";
    names.add(app.name);
    if (app.startPm2 !== false) ports.add(app.port);
    folders.add(app.folder.replace(/\/$/, ""));
    if (app.domain) domains.add(app.domain.toLowerCase());
  }
  return null;
}
export async function appOperation(
  profile: ServerProfile,
  connectionId: string,
  app: NewApp,
  operation:
    | "key"
    | "test"
    | "prepare"
    | "deploy"
    | "inspect"
    | "port"
    | "verify",
  onEvent?: (event: DeploymentEvent) => void,
): Promise<AppReceipt> {
  const reviewId = await invoke<string>("ssh_app_review", {
    request: {
      profileId: profile.id,
      profileRevision: profile.revision,
      connectionId,
      app,
      operation,
    },
  });
  const output = new Channel<DeploymentEvent>();
  output.onmessage = (event) => onEvent?.(event);
  return invoke<AppReceipt>("ssh_app_apply", { reviewId, output });
}
