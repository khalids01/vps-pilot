import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { Copy, RefreshCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ToolId } from "@/features/workspace/fixtures";
import { type ServerProfile, safeError } from "./api";
import { type AppDocument, useAppWorkflows } from "./app-deployment-model";
import { type DnsSettings, dnsMatches, dnsRecords, dnsZone } from "./dns-model";

interface Snapshot {
  hostname: string;
  operatingSystem: string;
  architecture: string;
  observedAt: number;
  addresses: {
    address: string;
    family: string;
    interface: string;
    public: boolean;
  }[];
  warnings: string[];
  resolved?: string[];
  dnsError?: string;
}
interface SettingsDocument {
  version: 1;
  servers: Record<string, DnsSettings>;
}
interface DnsCheck {
  resolved: string[];
  time: number;
  error?: string;
}
const settingsKey = ["server-dns-settings"];
export function ServerInfo({
  profile,
  connectionId,
  connected,
  active,
  onNavigate,
}: {
  profile: ServerProfile;
  connectionId: string | null | undefined;
  connected: boolean;
  active: boolean;
  onNavigate: (tool: ToolId) => void;
}) {
  const source = {
    profileId: profile.id,
    profileRevision: profile.revision,
    connectionId,
  };
  const snapshot = useQuery({
    queryKey: ["server-info", profile.id, profile.revision, connectionId],
    queryFn: () =>
      invoke<Snapshot>("ssh_server_info", { ...source, domain: null }),
    enabled: active && connected && !!connectionId,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const saved = useQuery({
    queryKey: settingsKey,
    queryFn: () => invoke<string>("ssh_dns_settings_load"),
    retry: false,
  });
  const workflows = useAppWorkflows();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<DnsSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, DnsCheck>>({});
  const generation = useRef(0);
  useEffect(() => {
    void connectionId;
    void profile.revision;
    generation.current++;
    setChecks({});
    setDraft(null);
    return () => {
      generation.current++;
    };
  }, [connectionId, profile.revision]);
  const id = useId();
  const doc: SettingsDocument = JSON.parse(
    saved.data ?? '{"version":1,"servers":{}}',
  );
  const defaultSettings = {
    ipv4:
      snapshot.data?.addresses.find((a) => a.public && a.family === "IPv4")
        ?.address ??
      (/^\d+\.\d+\.\d+\.\d+$/.test(profile.host) ? profile.host : ""),
    ipv6:
      snapshot.data?.addresses.find((a) => a.public && a.family === "IPv6")
        ?.address ?? (profile.host.includes(":") ? profile.host : ""),
    domain: "",
  };
  const settings = draft ?? doc.servers[profile.id] ?? defaultSettings;
  const apps = (
    JSON.parse(workflows.data ?? '{"apps":[]}') as AppDocument
  ).apps.filter((app) => app.profileId === profile.id);
  const domains = [
    ...new Set(
      [settings.domain, ...apps.map((app) => app.domain)].filter(Boolean),
    ),
  ];
  const records = dnsRecords(domains, settings);
  const dirty =
    JSON.stringify(settings) !== JSON.stringify(doc.servers[profile.id]);
  function change(key: keyof DnsSettings, value: string) {
    setDraft({ ...settings, [key]: value.trim() });
    setError("");
    setNotice("");
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Copied.");
    } catch {
      setError(
        "Clipboard unavailable. Select and copy the value from the table.",
      );
    }
  }
  function copyButton(value: string, label: string) {
    return (
      <Button
        size="icon"
        variant="ghost"
        className="size-7 shrink-0"
        aria-label={label}
        onClick={() => copy(value)}
      >
        <Copy className="size-3.5" />
      </Button>
    );
  }
  async function check(domain: string) {
    const token = generation.current;
    setChecking(domain);
    setError("");
    try {
      const result = await invoke<Snapshot>("ssh_server_info", {
        ...source,
        domain,
      });
      if (token !== generation.current) return;
      setChecks((old) => ({
        ...old,
        [domain]: {
          resolved: result.resolved ?? [],
          time: result.observedAt,
          error: result.dnsError,
        },
      }));
    } catch (error) {
      if (token === generation.current) setError(safeError(error));
    } finally {
      if (token === generation.current) setChecking(null);
    }
  }
  return (
    <section aria-label="Server Info" className="space-y-7">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Server Info</h1>
        <Button
          size="icon"
          variant="ghost"
          aria-label="Refresh server info"
          disabled={!connected || snapshot.isFetching}
          onClick={() => snapshot.refetch()}
        >
          <RefreshCw className={snapshot.isFetching ? "animate-spin" : ""} />
        </Button>
      </div>
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-5 gap-y-3 text-sm">
        <dt className="text-muted-foreground">Server</dt>
        <dd>{profile.name}</dd>
        <dt className="text-muted-foreground">SSH address</dt>
        <dd className="flex items-center gap-2 break-all">
          {profile.host}
          {copyButton(profile.host, "Copy SSH address")}
        </dd>
        <dt className="text-muted-foreground">Hostname</dt>
        <dd>{snapshot.data?.hostname ?? "—"}</dd>
        <dt className="text-muted-foreground">System</dt>
        <dd>
          {snapshot.data
            ? `${snapshot.data.operatingSystem} · ${snapshot.data.architecture}`
            : "—"}
        </dd>
      </dl>
      {snapshot.data && (
        <div className="space-y-2">
          <h2 className="text-sm font-medium">Interface addresses</h2>
          <div className="divide-y border-y">
            {snapshot.data.addresses.map((address) => (
              <div
                key={`${address.interface}:${address.address}`}
                className="flex flex-wrap items-center gap-3 py-2 text-sm"
              >
                <span className="min-w-12 text-xs text-muted-foreground">
                  {address.family}
                </span>
                <code className="break-all">{address.address}</code>
                {copyButton(address.address, `Copy ${address.address}`)}
                <span className="ml-auto text-xs text-muted-foreground">
                  {address.interface} ·{" "}
                  {address.public ? "Public" : "Private / local"}
                </span>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Observed{" "}
            {new Date(snapshot.data.observedAt * 1000).toLocaleString()}. A
            provider NAT or CDN address may differ.
          </p>
          {snapshot.data.warnings.map((warning) => (
            <p key={warning} className="text-xs text-muted-foreground">
              {warning}
            </p>
          ))}
        </div>
      )}
      <div className="space-y-4 border-t pt-5">
        <h2 className="text-sm font-medium">DNS records</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          {(
            [
              ["ipv4", "IPv4 target", "203.0.113.10"],
              ["ipv6", "IPv6 target (optional)", "2001:db8::10"],
              ["domain", "Domain (optional)", "example.com"],
            ] as const
          ).map(([key, label, placeholder]) => (
            <label
              key={key}
              className="grid gap-2 text-sm"
              htmlFor={`${id}-${key}`}
            >
              {label}
              <Input
                id={`${id}-${key}`}
                value={settings[key]}
                placeholder={placeholder}
                onChange={(e) => change(key, e.target.value)}
              />
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            variant="outline"
            disabled={!saved.data || saving || !dirty || saved.isError}
            onClick={async () => {
              setSaving(true);
              setError("");
              try {
                const value = JSON.stringify({
                  version: 1,
                  servers: { ...doc.servers, [profile.id]: settings },
                });
                await invoke("ssh_dns_settings_save", {
                  expected: saved.data,
                  value,
                });
                cache.setQueryData(settingsKey, value);
                setDraft(null);
                setNotice("DNS targets saved.");
              } catch (error) {
                setError(safeError(error));
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Saving…" : "Save DNS targets"}
          </Button>
          <span className="text-xs text-muted-foreground">
            {dirty
              ? "Review and save the public addresses supplied by your provider."
              : "Saved locally. Enter these records at your DNS provider."}
          </span>
        </div>
        {records.length ? (
          <>
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="outline"
                onClick={() => copy(dnsZone(records))}
              >
                <Copy />
                Copy all records
              </Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b text-xs text-muted-foreground">
                  <tr>
                    {["Type", "Name", "Value", "TTL", "DNS check"].map(
                      (label) => (
                        <th className="px-2 py-2 first:pl-0" key={label}>
                          {label}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {records.map((record) => {
                    const result = checks[record.name];
                    return (
                      <tr
                        key={`${record.name}:${record.type}`}
                        className="border-b"
                      >
                        <td className="py-3 pr-2 font-mono text-xs">
                          {record.type}
                        </td>
                        <td className="px-2 py-3">
                          <div className="flex items-center gap-1">
                            <span className="break-all">{record.name}</span>
                            {copyButton(
                              record.name,
                              `Copy name for ${record.name} ${record.type}`,
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-3">
                          <div className="flex items-center gap-1">
                            <code className="break-all text-xs">
                              {record.value}
                            </code>
                            {copyButton(
                              record.value,
                              `Copy value for ${record.name} ${record.type}`,
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-3">
                          <div className="flex items-center gap-1">
                            {record.ttl}
                            {copyButton(
                              String(record.ttl),
                              `Copy TTL for ${record.name} ${record.type}`,
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`text-xs ${result && dnsMatches(record, result.resolved) ? "text-primary" : "text-muted-foreground"}`}
                            >
                              {result
                                ? dnsMatches(record, result.resolved)
                                  ? "Target found"
                                  : "Target not found"
                                : "Not checked"}
                            </span>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={!connected || !!checking}
                              onClick={() => check(record.name)}
                            >
                              {checking === record.name ? "Checking…" : "Check"}
                            </Button>
                          </div>
                          {result && (
                            <p
                              className="mt-1 text-xs text-muted-foreground"
                              title={result.error ?? result.resolved.join(", ")}
                            >
                              {new Date(
                                result.time * 1000,
                              ).toLocaleTimeString()}
                            </p>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            Enter a domain and public target address, or save a deployment with
            a domain to see its records here.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Names are full hostnames. Some providers ask for @ or a relative name
          within your zone. Copy all uses DNS zone-file format. Add AAAA only
          when IPv6 is reachable. DNS checks use this VPS’s resolver and may
          reflect caching or a CDN; they do not verify HTTP, proxy routing or
          HTTPS.
        </p>
        <Button size="sm" variant="ghost" onClick={() => onNavigate("proxy")}>
          Open proxy configuration
        </Button>
      </div>
      {(error || snapshot.isError || saved.isError || workflows.isError) && (
        <p role="alert" className="text-sm text-destructive">
          {error || safeError(snapshot.error ?? saved.error ?? workflows.error)}
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
      {!connected && (
        <p className="text-sm text-muted-foreground">
          Connect to refresh server information and check DNS.
        </p>
      )}
    </section>
  );
}
