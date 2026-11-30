import { expect, test } from "bun:test";
import { defaultPreferences, sanitizePreferences } from "./preferences";
import { closeToolTab, toolTabs } from "./tool-tabs";

test("tool tabs reject arbitrary persisted values and keep the selected tool reachable", () => {
  expect(
    toolTabs(
      ["terminal", "terminal", "password", { command: "secret" }],
      "pm2",
    ),
  ).toEqual(["terminal", "pm2"]);
  const input = defaultPreferences();
  input.openServerIds = ["remote:11111111-1111-4111-8111-111111111111"];
  input.servers[input.openServerIds[0]] = {
    tool: "pm2",
    commandExpanded: true,
    softwareCategory: "All",
    helperScenario: "not-installed",
    toolTabs: ["terminal", "pm2"],
  };
  expect(
    sanitizePreferences(input)?.servers[input.openServerIds[0]].toolTabs,
  ).toEqual(["terminal", "pm2"]);
});
test("closing a selected tab chooses its neighbor; the final tab falls back to Overview", () => {
  expect(closeToolTab(["terminal", "pm2", "files"], "pm2", "pm2")).toEqual({
    tabs: ["terminal", "files"],
    selected: "files",
  });
  expect(closeToolTab(["terminal"], "terminal", "terminal")).toEqual({
    tabs: ["overview"],
    selected: "overview",
  });
  expect(closeToolTab(["terminal", "pm2"], "terminal", "pm2").selected).toBe(
    "terminal",
  );
});
