import type { ContainerRow } from "./docker-view";
import type { DatabaseShell } from "./streams";
export type DatabaseEngine = DatabaseShell["engine"];
export function detectDatabase(image: string): DatabaseEngine | null {
  const name = image.split("/").pop()?.split(/[:@]/)[0].toLowerCase() ?? "";
  if (/postgres|postgis|timescale/.test(name)) return "postgres";
  if (/mariadb/.test(name)) return "mariadb";
  if (/mysql|percona/.test(name)) return "mysql";
  if (/mongo/.test(name)) return "mongodb";
  return null;
}
export function databaseEndpoint(
  container: ContainerRow,
  engine: DatabaseEngine,
  serverHost: string,
) {
  const port =
    engine === "postgres" ? 5432 : engine === "mongodb" ? 27017 : 3306;
  for (const value of container.ports.split(/,\s*/)) {
    const match = value.match(/^(.*):(\d+)->(\d+)\/tcp$/);
    if (!match || Number(match[3]) !== port) continue;
    const address = match[1].replace(/^\[|\]$/g, "");
    const loopback = address === "::1" || /^127\./.test(address);
    return {
      host: ["0.0.0.0", "::", ""].includes(address) ? serverHost : address,
      port: Number(match[2]),
      scope: loopback
        ? "VPS loopback · use on the server or through an SSH tunnel"
        : "Published server endpoint · network access depends on your firewall",
    };
  }
  return {
    host: container.name,
    port,
    scope: "Container network only · this port is not published on the VPS",
  };
}
export function databaseUrl(
  engine: DatabaseEngine,
  host: string,
  port: number,
  username: string,
  password: string,
  database: string,
  authDatabase: string,
) {
  const encode = (value: string) =>
    encodeURIComponent(value).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  const authority =
    host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const auth = username
    ? `${encode(username)}${password ? `:${encode(password)}` : ""}@`
    : "";
  const scheme =
    engine === "postgres"
      ? "postgresql"
      : engine === "mongodb"
        ? "mongodb"
        : "mysql";
  return `${scheme}://${auth}${authority}:${port}/${encode(database)}${engine === "mongodb" && authDatabase ? `?authSource=${encode(authDatabase)}` : ""}`;
}
