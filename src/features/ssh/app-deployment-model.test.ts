import { expect, test } from "bun:test";
import {
  appIssue,
  batchIssue,
  githubRepository,
  newApp,
} from "./app-deployment-model";
import { dnsMatches, dnsRecords, dnsZone } from "./dns-model";
import { appDomainDraft } from "./proxy-domain-model";
import type { ProxyInstance } from "./proxy-workspace-types";

const fixture = () => ({
  ...newApp("11111111-1111-4111-8111-111111111111"),
  name: "web",
  repository: "https://github.com/example/web.git",
  folder: "/srv/web",
  domain: "web.example.com",
});
test("repository URLs reject credentials, query strings and non-GitHub hosts", () => {
  expect(githubRepository("git@github.com:example/web.git")).toBe(
    "example/web",
  );
  expect(githubRepository("ssh://git@github.com/example/web.git")).toBe(
    "example/web",
  );
  for (const value of [
    "https://token@github.com/a/b",
    "https://evil.test/a/b",
    "https://github.com/a/b?token=x",
    "git@github.com:../app",
  ])
    expect(githubRepository(value)).toBeNull();
});
test("batch review rejects name, port, domain and overlapping-folder conflicts", () => {
  const one = fixture();
  expect(appIssue(one)).toBeNull();
  expect(
    batchIssue([
      one,
      {
        ...fixture(),
        name: "api",
        folder: "/srv/api",
        port: 3001,
        domain: "api.example.com",
      },
    ]),
  ).toBeNull();
  for (const patch of [
    { port: 3000 },
    { folder: "/srv/web/nested" },
    { name: "web" },
    { domain: "WEB.example.com" },
  ])
    expect(
      batchIssue([
        one,
        {
          ...fixture(),
          name: "api",
          folder: "/srv/api",
          port: 3001,
          domain: "api.example.com",
          ...patch,
        },
      ]),
    ).not.toBeNull();
});
test("DNS copy exports explicit addresses, deduplicates hostnames and omits unavailable IPv6", () => {
  const records = dnsRecords(["Web.example.com", "web.example.com"], {
    ipv4: "192.0.2.1",
    ipv6: "",
    domain: "",
  });
  expect(records).toHaveLength(1);
  expect(dnsZone(records)).toBe("web.example.com.\t300\tIN\tA\t192.0.2.1");
  expect(
    dnsMatches(
      { type: "AAAA", name: "a.example", ttl: 300, value: "2001:db8:0:0::1" },
      ["2001:db8::1"],
    ),
  ).toBe(true);
});
const proxy: ProxyInstance = {
  id: "fixture",
  identity: "a".repeat(64),
  name: "proxy",
  manager: "nginx",
  kind: "docker",
  status: "running",
  config: "/etc/nginx/nginx.conf",
  roots: [],
  editable: true,
  actions: true,
};
test("container route drafts reject loopback, existing domains and label-owned routes", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"])
    expect(() =>
      appDomainDraft(proxy, fixture(), "/srv/proxy/web.conf", host, []),
    ).toThrow("Container localhost");
  expect(() =>
    appDomainDraft(
      { ...proxy, labelRoutes: true },
      fixture(),
      "/srv/proxy/web.conf",
      "host.containers.internal",
      [],
    ),
  ).toThrow("owned");
  expect(() =>
    appDomainDraft(proxy, fixture(), "/srv/proxy/web.conf", "192.0.2.1", [
      {
        path: "/srv/proxy/other.conf",
        content: "server_name web.example.com;",
        editable: true,
        revision: "a",
      },
    ]),
  ).toThrow("already appears");
  const draft = appDomainDraft(
    proxy,
    fixture(),
    "/srv/proxy/web.conf",
    "host.containers.internal",
    [],
  );
  expect(draft.content).toContain(
    "proxy_pass http://host.containers.internal:3000",
  );
});
test("Caddy preserves existing source while nginx/Traefik require separate included files", () => {
  const file = {
    path: "/etc/caddy/Caddyfile",
    content: "old.example.com { respond ok }\n",
    editable: true,
    revision: "a",
  };
  const draft = appDomainDraft(
    { ...proxy, kind: "system", manager: "caddy" },
    fixture(),
    file.path,
    "127.0.0.1",
    [file],
  );
  expect(draft.content.startsWith(file.content)).toBe(true);
  expect(() =>
    appDomainDraft(proxy, fixture(), file.path, "192.0.2.1", [file]),
  ).toThrow("new included");
});
