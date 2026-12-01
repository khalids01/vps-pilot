import { expect, test } from "bun:test";
import {
  databaseEndpoint,
  databaseUrl,
  detectDatabase,
} from "./database-connection";
import type { ContainerRow } from "./docker-view";

const container = (ports: string) => ({ name: "db", ports }) as ContainerRow;
test("connection endpoints preserve loopback and private container scope", () => {
  expect(
    databaseEndpoint(
      container("0.0.0.0:15432->5432/tcp, [::]:15432->5432/tcp"),
      "postgres",
      "vps.example",
    ).host,
  ).toBe("vps.example");
  expect(
    databaseEndpoint(
      container("127.0.0.1:15432->5432/tcp"),
      "postgres",
      "vps.example",
    ),
  ).toMatchObject({
    host: "127.0.0.1",
    port: 15432,
    scope: expect.stringContaining("loopback"),
  });
  expect(
    databaseEndpoint(container("5432/tcp"), "postgres", "vps.example"),
  ).toMatchObject({
    host: "db",
    scope: expect.stringContaining("Container network only"),
  });
  expect(
    databaseEndpoint(
      container("[2001:db8::1]:27018->27017/tcp"),
      "mongodb",
      "vps.example",
    ).host,
  ).toBe("2001:db8::1");
});
test("database URLs encode credentials, paths and Mongo authentication source", () => {
  const uri = databaseUrl(
    "postgres",
    "2001:db8::1",
    5432,
    "user@name",
    "p:/?#'!",
    "app/db?x",
    "",
  );
  expect(uri).toBe(
    "postgresql://user%40name:p%3A%2F%3F%23%27%21@[2001:db8::1]:5432/app%2Fdb%3Fx",
  );
  expect(databaseUrl("mongodb", "db", 27017, "", "", "app", "admin?x")).toBe(
    "mongodb://db:27017/app?authSource=admin%3Fx",
  );
  expect(databaseUrl("mariadb", "db", 3306, "root", "", "app", "")).toBe(
    "mysql://root@db:3306/app",
  );
  expect(detectDatabase("registry.example/team/postgres:17")).toBe("postgres");
  expect(detectDatabase("mongo:8")).toBe("mongodb");
  expect(detectDatabase("nginx:stable")).toBeNull();
});
