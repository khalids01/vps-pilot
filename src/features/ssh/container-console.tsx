import { Copy, Eye, EyeOff, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ServerProfile } from "./api";
import { useConfiguration } from "./configuration-context";
import {
  type DatabaseEngine,
  databaseEndpoint,
  databaseUrl,
  detectDatabase,
} from "./database-connection";
import type { ContainerRow } from "./docker-view";
import { RemoteTerminal } from "./remote-terminal";
import type { TerminalOpenRequest } from "./streams";

const clients = {
  postgres: "psql",
  mysql: "mysql",
  mariadb: "mariadb",
  mongodb: "mongosh",
};
export function ContainerConsole({
  profile,
  container,
  connected,
  active,
  mode,
  requestKey,
  onClose,
}: {
  profile: ServerProfile;
  container: ContainerRow;
  connected: boolean;
  active: boolean;
  mode: "shell" | "database";
  requestKey: string;
  onClose: () => void;
}) {
  const fieldId = useId();
  const [engine, setEngine] = useState<DatabaseEngine>(
    detectDatabase(container.image) ?? "postgres",
  );
  const [username, setUsername] = useState(
    engine === "postgres" ? "postgres" : engine === "mongodb" ? "" : "root",
  );
  const [database, setDatabase] = useState(
    engine === "postgres" ? "postgres" : "",
  );
  const [authDatabase, setAuthDatabase] = useState("admin");
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [notice, setNotice] = useState("");
  const [closing, setClosing] = useState(false);
  const [requests, setRequests] = useState<TerminalOpenRequest[]>([]);
  const handled = useRef("");
  useEffect(() => {
    if (handled.current === requestKey) return;
    handled.current = requestKey;
    if (mode === "shell")
      setRequests((old) => [
        ...old,
        { id: requestKey, title: `${container.name} · sh` },
      ]);
  }, [requestKey, mode, container.name]);
  const { connectionId } = useConfiguration();
  const previousConnection = useRef(connectionId);
  useEffect(() => {
    if (previousConnection.current === connectionId) return;
    previousConnection.current = connectionId;
    setPassword("");
    setReveal(false);
    setRequests([]);
  }, [connectionId]);
  useEffect(() => {
    if (!connected) setRequests([]);
    if (!active || !connected) {
      setPassword("");
      setReveal(false);
    }
  }, [active, connected]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) {
        setPassword("");
        setReveal(false);
      }
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);
  const endpoint = databaseEndpoint(container, engine, profile.host);
  const uri = databaseUrl(
    engine,
    endpoint.host,
    endpoint.port,
    username,
    password,
    database,
    authDatabase,
  );
  return (
    <section
      aria-label={`${container.name} console`}
      className="min-w-0 space-y-4 p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium">{container.name} · Console</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Close ${container.name} console`}
          onClick={() => setClosing(true)}
        >
          <X />
        </Button>
      </div>
      <details
        open={mode === "database" ? true : undefined}
        className="space-y-3"
      >
        <summary className="cursor-pointer text-sm">
          Database connection
        </summary>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label htmlFor={`${fieldId}-client`} className="grid gap-2 text-sm">
            Client
            <Select
              value={engine}
              onValueChange={(value) => {
                if (!value) return;
                setEngine(value as DatabaseEngine);
                setUsername(
                  value === "postgres"
                    ? "postgres"
                    : value === "mongodb"
                      ? ""
                      : "root",
                );
                setDatabase(value === "postgres" ? "postgres" : "");
                setPassword("");
              }}
            >
              <SelectTrigger
                id={`${fieldId}-client`}
                aria-label="Database client"
              >
                <SelectValue>{clients[engine]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {Object.entries(clients).map(([id, label]) => (
                  <SelectItem key={id} value={id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label htmlFor={`${fieldId}-user`} className="grid gap-2 text-sm">
            Username
            <Input
              id={`${fieldId}-user`}
              aria-label="Console database username"
              value={username}
              maxLength={256}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="off"
            />
          </label>
          <label htmlFor={`${fieldId}-database`} className="grid gap-2 text-sm">
            Database
            <Input
              id={`${fieldId}-database`}
              aria-label="Console database name"
              value={database}
              maxLength={256}
              onChange={(e) => setDatabase(e.target.value)}
              autoComplete="off"
            />
          </label>
          {engine === "mongodb" && (
            <label htmlFor={`${fieldId}-auth`} className="grid gap-2 text-sm">
              Authentication database
              <Input
                id={`${fieldId}-auth`}
                aria-label="Console authentication database"
                value={authDatabase}
                maxLength={256}
                onChange={(e) => setAuthDatabase(e.target.value)}
              />
            </label>
          )}
          <label htmlFor={`${fieldId}-password`} className="grid gap-2 text-sm">
            Password for URL (optional)
            <PasswordInput
              id={`${fieldId}-password`}
              aria-label="Connection URL password"
              value={password}
              maxLength={4096}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={
              !connected ||
              (engine !== "mongodb" && !username) ||
              (engine === "postgres" && !database)
            }
            onClick={() =>
              setRequests((old) => [
                ...old,
                {
                  id: crypto.randomUUID(),
                  title: `${container.name} · ${clients[engine]}`,
                  database: { engine, username, database, authDatabase },
                },
              ])
            }
          >
            Open {clients[engine]} terminal
          </Button>
          <span className="self-center text-xs text-muted-foreground">
            The client prompts for its password.
          </span>
        </div>
        <div className="flex min-w-0 gap-2">
          <Input
            aria-label="Database connection URL"
            readOnly
            type={reveal ? "text" : "password"}
            value={uri}
            className="min-w-0 flex-1 font-mono text-xs"
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={reveal ? "Hide connection URL" : "Show connection URL"}
            onClick={() => setReveal(!reveal)}
          >
            {reveal ? <EyeOff /> : <Eye />}
          </Button>
          <Button
            variant="outline"
            aria-label="Copy connection URL"
            onClick={() =>
              void navigator.clipboard
                .writeText(uri)
                .then(() => setNotice("Connection URL copied."))
                .catch(() => setNotice("Could not copy the connection URL."))
            }
          >
            <Copy />
            Copy URL
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{endpoint.scope}</p>
        {notice && (
          <p role="status" className="text-xs">
            {notice}
          </p>
        )}
      </details>
      <div className="flex min-h-[75dvh] flex-col">
        <RemoteTerminal
          profile={profile}
          connected={connected}
          container={container.id}
          autoStart={false}
          requests={requests}
          onRequestsHandled={(ids) =>
            setRequests((old) => old.filter((item) => !ids.includes(item.id)))
          }
        />
      </div>
      <Dialog open={closing} onOpenChange={setClosing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Close {container.name} console?</DialogTitle>
            <DialogDescription>
              This ends its terminal sessions. Commands already submitted to the
              database may continue running.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setClosing(false)}>
              Cancel
            </Button>
            <Button onClick={onClose}>Close console</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
