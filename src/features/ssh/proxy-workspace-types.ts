export interface ProxyInstance {
  id: string;
  identity: string;
  manager: "caddy" | "nginx" | "traefik";
  kind: "system" | "docker" | "podman";
  rootless?: boolean;
  name: string;
  status: string;
  config: string;
  roots: { host: string; container: string; directory: boolean }[];
  editable: boolean;
  actions: boolean;
  message?: string;
  composeProject?: string;
  composeService?: string;
  labelRoutes?: boolean;
}
export interface ProxyFile {
  path: string;
  content: string;
  revision: string;
  editable: boolean;
  target?: string;
}
export interface ProxyLocation {
  pid: number | null;
  ports: number[];
  manager?: string | null;
  config: string;
  binary?: string;
  evidence: string;
  message: string;
  instances?: string[];
}
export interface ProxyResult {
  locations?: ProxyLocation[];
  instances?: ProxyInstance[];
  warnings?: string[];
  instance?: ProxyInstance;
  files?: ProxyFile[];
  treeRevision?: string;
  message?: string;
  logs?: string;
  backupId?: string;
  upstream?: { host: string; port: number; status: number };
}
export type ProxyOperation =
  | "inventory"
  | "upstream"
  | "open"
  | "logs"
  | "validate"
  | "save"
  | "reload"
  | "restart"
  | "restore";
export interface ProxyIntent {
  host?: string;
  port?: number;
  operation: ProxyOperation;
  instanceId?: string;
  identity?: string;
  path?: string;
  revision?: string;
  treeRevision?: string;
  content?: string;
  backupId?: string;
  acknowledgeTraefik?: boolean;
}
