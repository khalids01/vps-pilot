import { expect, test } from "bun:test";
import { defaultPreferences, sanitizePreferences } from "./preferences";
import { closeToolTab, reorderToolTabs, toolTabs } from "./tool-tabs";

test("tool tabs reject arbitrary persisted values and never manufacture tabs for navigation", () => {
  expect(
    toolTabs(["terminal", "terminal", "password", { command: "secret" }]),
  ).toEqual(["terminal"]);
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
    tabs: [],
    selected: "overview",
  });
  expect(closeToolTab(["terminal", "pm2"], "terminal", "pm2").selected).toBe(
    "terminal",
  );
});

test("normal navigation and closing the last tab do not create a replacement tab", () => {
  expect(toolTabs(undefined)).toEqual([]);
  expect(closeToolTab(["terminal"], "pm2", "terminal")).toEqual({
    tabs: [],
    selected: "pm2",
  });
  expect(reorderToolTabs(["terminal", "pm2", "files"], "files", 0)).toEqual([
    "files",
    "terminal",
    "pm2",
  ]);
});
