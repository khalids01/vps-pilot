import { expect, test } from "@playwright/test";
const profileId = "11111111-1111-4111-8111-111111111111";
test.beforeEach(async ({ page }) => {
  await page.addInitScript((id) => {
    const w = window as any;
    w.isTauri = true;
    const profile = { id, revision: "fixture", name: "Deploy Fixture", host: "192.0.2.10", port: 22, username: "deployer" };
    localStorage.setItem("vps-pilot:sample-workspace:v1", JSON.stringify({ version: 1, openServerIds: [`remote:${id}`], activeServerId: `remote:${id}`, servers: {} }));
    const calls: any[] = [], reviews = new Map<string, any>();
    w.__deployCalls = calls;
    let callback = 0;
    w.__TAURI_INTERNALS__ = {
      transformCallback: () => ++callback, unregisterCallback: () => {},
      invoke: async (cmd: string, args: any = {}) => {
        if (cmd === "app_security_status") return { enabled: false, locked: false, available: false };
        if (cmd === "app_bootstrap") return { settings: { liveStats: false, intervalSeconds: 5, visibleStats: [], zoomPercent: 100 }, documents: {} };
        if (cmd === "app_save_document") { const old = localStorage.getItem(args.key); if (!args.import || !old) localStorage.setItem(args.key, args.value); return args.import && old ? old : args.value; }
        if (cmd === "ssh_profiles") return [profile];
        if (cmd === "ssh_statuses") return [{ profileId: id, connectionId: "fixture-connection", status: "connected", error: null }];
        if (cmd === "ssh_incoming_connections") return { port: 22, connections: [] };
        if (cmd === "ssh_pm2_status") { w.__pm2Reads = (w.__pm2Reads ?? 0) + 1; return { installed: true, processes: [] }; }
        if (cmd === "ssh_pm2_workflows_load") return '{"version":1,"apps":[]}';
        if (cmd === "ssh_app_workflows_load") return localStorage.getItem("fixture-apps") ?? '{"version":1,"apps":[]}';
        if (cmd === "ssh_app_workflows_save") { if (w.__saveFailure) throw "Fixture save failed"; localStorage.setItem("fixture-apps", args.value); return null; }
        if (cmd === "ssh_app_review") { const token = crypto.randomUUID(); reviews.set(token, args.request); return token; }
        if (cmd === "ssh_app_apply") {
          const request = reviews.get(args.reviewId); if (!request) throw "Expired"; reviews.delete(args.reviewId);
          calls.push({ operation: request.operation, name: request.app.name, app: request.app });
          if (request.operation === "key") return { publicKey: "ssh-ed25519 Zml4dHVyZQ== fixture-public-key" };
          if (request.operation === "test") { if (w.__accessFailure) throw "GitHub rejected this deploy key. Add the displayed public key to this exact repository’s Deploy keys."; return { message: "Repository access verified." }; }
          if (request.operation === "prepare") return { examples: ["apps/api/.env.example"], packageManager: "bun", suggestedCommands: ["bun install --frozen-lockfile", "bun run build"], suggestedLaunch: "bun run start" };
          if (request.operation === "deploy") {
            for (let step = 0; step < request.app.commands.length + 4; step++) {
              args.output.onmessage({ step, status: "running" });
              if (w.__failFirst && request.app.name === "one" && step === 3) { args.output.onmessage({ step, status: "failed", code: 17 }); throw "Fixture install failed"; }
              if (w.__startupFailure && step === request.app.commands.length + 3) throw "The app is listening on 3000, but this workflow requires PORT=4001. Only this workflow’s failed PM2 process was stopped; its registration was kept for retry.";
              args.output.onmessage({ step, status: "succeeded", code: 0 });
            }
            return { message: "Process verified." };
          }
        }
        if (cmd === "ssh_files_list") return {path:args.path === "." ? "/home/deployer" : args.path,parent:"/",entries:[{name:args.path === "/var" ? "www" : "apps",path:args.path === "/var" ? "/var/www" : (args.path === "." ? "/home/deployer/apps" : args.path+"/apps"),kind:"directory",protected:false}],truncated:false};
        if (cmd === "ssh_project_env_read" || cmd === "ssh_file_read") {
          const content = args.path.endsWith(".example") ? "TOKEN=fixture-env-value\n" :
            w.__envFiles ? w.__envFiles[args.path] : w.__envValue;
          return { path: args.path, content: content ?? "", revision: content === undefined ? "missing" : "saved", size: content?.length ?? 0, permissions: 33152 };
        }
        if (cmd === "ssh_project_env_review") { w.__envDraft = args.content; w.__envPath = args.path; return { token: "env-token", path: args.path, bytes: args.content.length, backupPath: null }; }
        if (cmd === "ssh_file_commit") { w.__envValue = w.__envDraft; return { path: w.__envPath, revision: "saved", backupPath: null }; }
        if (cmd === "ssh_proxy_workspace_review") { const token = crypto.randomUUID(); reviews.set(token, args.request); return { id: token, privileged: !args.request.instanceId?.startsWith("podman-user:"), command: "fixed proxy worker", operation: args.request.operation, path: args.request.path ?? "" }; }
        if (cmd === "ssh_proxy_workspace_execute") {
          const request = reviews.get(args.reviewId); if (!request) throw "Expired"; reviews.delete(args.reviewId);
          const instance = { id: "podman-user:" + "a".repeat(64), identity: "a".repeat(64), kind: "podman", rootless: true, manager: "caddy", name: "fixture-podman-proxy", config: "/etc/caddy/Caddyfile", roots: [{ host: "/home/deployer/proxy", container: "/etc/caddy", directory: true }], editable: true, actions: true, status: "running" };
          if (request.operation === "upstream") return { upstream: { host: request.host, port: request.port, status: 200 }, message: "Upstream reachable from proxy network." };
          if (["inventory", "inspect"].includes(request.operation)) return { instances: [instance], warnings: [] };
          if (request.operation === "save") { w.__proxyValue = request.content; w.__proxySaves = (w.__proxySaves ?? 0) + 1; }
          return { instance, files: [{ path: "/home/deployer/proxy/Caddyfile", content: w.__proxyValue ?? "old.example.com { respond old }\n", revision: "a".repeat(64), editable: true }], treeRevision: "b".repeat(64), ...(request.operation === "save" ? { backupId: "123", message: "Proxy reloaded. Backup saved." } : {}) };
        }
        if (cmd === "ssh_dns_settings_load") return localStorage.getItem("fixture-dns") ?? '{"version":1,"servers":{}}';
        if (cmd === "ssh_dns_settings_save") { localStorage.setItem("fixture-dns", args.value); return null; }
        if (cmd === "ssh_server_info") return { hostname: "fixture-host", operatingSystem: "Debian 12", architecture: "x86_64", observedAt: 1795914000, addresses: [{ address: "192.0.2.10", family: "IPv4", interface: "eth0", public: true }], warnings: [], ...(args.domain ? { resolved: ["192.0.2.10"] } : {}) };
        if (cmd.startsWith("plugin:")) return null;
        return null;
      },
    };
  }, profileId);
});

test("new app key, clone, example env and workflow save use the existing modal style", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "PM2", exact: true }).click();
  await page.getByRole("button", { name: "Deploy new app", exact: true }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Deploy new app" }) });
  await dialog.getByLabel("GitHub repository", { exact: true }).pressSequentially("https://github.com/example/web");
  await expect(dialog.getByLabel("PM2 process name", { exact: true })).toHaveValue("web");
  await dialog.getByRole("button", { name: "Create / show public key" }).click();
  await expect(dialog.getByRole("textbox", { name: "Deploy public key" })).toHaveValue(/ssh-ed25519/);
  await dialog.getByRole("button", { name: "Test repository access" }).click();
  await expect(dialog.getByRole("status")).toContainText("Repository access verified");
  await dialog.getByLabel("Parent directory", { exact: true }).fill("/home/deployer/apps");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await dialog.getByRole("button", { name: "Clone / prepare repository" }).click();
  await expect(dialog.getByLabel("Environment file inside repo")).toHaveValue("apps/api/.env");
  await expect(dialog.getByLabel("Deployment command 1", { exact: true })).toHaveValue("bun install --frozen-lockfile");
  await page.screenshot({ path: "/tmp/vps-pilot-deploy-setup.png" });
  const env = dialog.getByRole("region", { name: "Environment values" });
  await env.getByRole("button", { name: "Show values", exact: true }).click();
  await expect(env.getByLabel("Environment file", { exact: true })).toHaveValue("TOKEN=fixture-env-value\n");
  await env.getByRole("button", { name: "Review changes" }).click();
  await env.getByRole("button", { name: "Confirm save" }).click();
  await expect(env.getByText("Environment saved.", { exact: true })).toBeVisible();

  await dialog.getByLabel("Domain (optional)").fill("web.example.com");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await dialog.getByRole("button", { name: "Save workflow" }).click();
  await expect(page.getByRole("region", { name: "New app workflows" })).toContainText("web.example.com");
  const stored = await page.evaluate(() => localStorage.getItem("fixture-apps"));
  expect(stored).not.toContain("fixture-env-value");
  expect(stored).not.toContain("PRIVATE");
  await page.getByRole("button", { name: "Server Info", exact: true }).click();
  await expect(page.getByRole("region", { name: "Server Info", exact: true }).getByText("web.example.com", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Copy all records" }).click();
  await expect(page.getByRole("region", { name: "Server Info", exact: true }).getByRole("status")).toHaveText("Copied.");
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await expect(page.getByText("Target found", { exact: true })).toBeVisible();
  await page.screenshot({ path: "/tmp/vps-pilot-server-info.png" });
});

test("selected apps keep separate run tabs and continue after one fails", async ({ page }) => {
  await page.addInitScript((id) => {
    (window as any).__failFirst = true;
    const apps = ["one", "two"].map((name, index) => ({ id: crypto.randomUUID(), profileId: id, name, repository: `https://github.com/example/${name}`, branch: "", folder: `/home/deployer/apps/${name}`, workdir: "", deployKey: false, envFile: "", commands: ["npm ci", "npm run build"], launch: "npm run start", port: 3100 + index, domain: "" }));
    localStorage.setItem("fixture-apps", JSON.stringify({ version: 1, apps }));
  }, profileId);
  await page.goto("/");
  await page.getByRole("button", { name: "PM2", exact: true }).click();
  await page.getByRole("button", { name: "Deploy all", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Deploy", exact: true }).click();
  await expect(page.getByRole("tab", { name: /one.*Failed/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /two.*Succeeded/ })).toBeVisible();
  const calls = await page.evaluate(() => (window as any).__deployCalls.filter((call: any) => call.operation === "deploy").map((call: any) => call.name));
  expect(calls).toEqual(["one", "two"]);
});

test("narrow form preserves controls and failed saves retain the draft", async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "PM2", exact: true }).click();
  await page.getByRole("button", { name: "Deploy new app", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("GitHub repository", { exact: true }).fill("https://github.com/example/web");
  await dialog.getByLabel("Parent directory", { exact: true }).fill("/home/deployer/apps");
  await dialog.getByLabel("Folder name (optional)", { exact: true }).fill("frontend");
  await dialog.getByRole("button", { name: "3. Review" }).click();
  await page.evaluate(() => { (window as any).__saveFailure = true; });
  await dialog.getByRole("button", { name: "Save workflow" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Fixture save failed");
  await page.evaluate(() => { (window as any).__saveFailure = false; });
  await dialog.getByRole("button", { name: "Save workflow" }).click();
  await expect(page.getByRole("region", { name: "New app workflows" })).toContainText("web");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fixture-apps") ?? "{}").apps[0].folder)).toBe("/home/deployer/apps/frontend");
});


test("Podman app-domain drafts preserve existing routes and reject container localhost", async ({ page }) => {
  await page.addInitScript((id) => {
    localStorage.setItem("fixture-apps", JSON.stringify({ version: 1, apps: [{ id: crypto.randomUUID(), profileId: id, name: "web", repository: "https://github.com/example/web", branch: "", folder: "/home/deployer/web", workdir: "", deployKey: true, envFile: "", commands: ["npm ci"], launch: "npm run start", port: 3000, domain: "web.example.com" }] }));
  }, profileId);
  await page.goto("/");
  await page.getByRole("button", { name: "Proxy", exact: true }).click();
  const proxy = page.getByRole("region", { name: "Proxy managers", exact: true });
  await expect(proxy.getByRole("article")).toContainText("Podman · account");
  await proxy.getByRole("button", { name: "Configs", exact: true }).click();
  let approval = page.getByRole("dialog");
  await expect(approval.getByLabel("Proxy sudo password")).toHaveCount(0);
  await approval.getByRole("button", { name: "Approve", exact: true }).click();
  const editor = proxy.getByRole("region", { name: "Proxy configurations", exact: true });
  await editor.getByRole("button", { name: "Add app domain", exact: true }).click();
  await editor.getByLabel("Upstream host", { exact: false }).fill("localhost");
  await editor.getByRole("checkbox").check();
  await editor.getByRole("button", { name: "Test upstream", exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText("Container localhost");
  await editor.getByLabel("Upstream host", { exact: false }).fill("host.containers.internal");
  await editor.getByRole("button", { name: "Test upstream", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
  await expect(editor.getByText("HTTP 200 · reachable", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Create route draft", exact: true }).click();
  await expect(editor.getByLabel("Proxy configuration editor", { exact: true })).toContainText("old.example.com");
  await expect(editor.getByLabel("Proxy configuration editor", { exact: true })).toContainText("web.example.com");
  await editor.getByRole("button", { name: "Review & apply", exact: true }).click();
  approval = page.getByRole("dialog", { name: "Review configuration changes", exact: true });
  await expect(approval.getByLabel("Proxy sudo password")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__proxySaves ?? 0)).toBe(0);
  await approval.getByRole("button", { name: "Save & apply", exact: true }).click();
  await expect(proxy.getByRole("status")).toContainText("Backup saved");
  await page.screenshot({ path: "/tmp/vps-pilot-domain-route.png" });
});


test("a failed repository retest clears verified access before clone preparation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "PM2", exact: true }).click();
  await page.getByRole("button", { name: "Deploy new app", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("GitHub repository", { exact: true }).fill("https://github.com/example/web");
  await dialog.getByLabel("Parent directory", { exact: true }).fill("/home/deployer/apps");
  await dialog.getByRole("button", { name: "Test repository access", exact: true }).click();
  await dialog.getByRole("button", { name: "2. Setup", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Clone / prepare repository", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "1. Repository", exact: true }).click();
  await page.evaluate(() => { (window as any).__accessFailure = true; });
  await dialog.getByRole("button", { name: "Test repository access", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("GitHub rejected this deploy key");
  await dialog.getByRole("button", { name: "2. Setup", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Clone / prepare repository", exact: true })).toBeDisabled();
});


test("failed PM2 startup shows its diagnostic and refreshes process state", async ({ page }) => {
  await page.addInitScript((id) => {
    (window as any).__startupFailure = true;
    localStorage.setItem("fixture-apps", JSON.stringify({ version: 1, apps: [{ id: crypto.randomUUID(), profileId: id, name: "web", repository: "https://github.com/example/web", branch: "", folder: "/home/deployer/web", workdir: "", deployKey: false, envFile: "", commands: ["bun run build"], launch: "bun run start", port: 4001, domain: "" }] }));
  }, profileId);
  await page.goto("/");
  await page.getByRole("button", { name: "PM2", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__pm2Reads ?? 0)).toBeGreaterThan(0);
  const before = await page.evaluate(() => (window as any).__pm2Reads);
  await page.getByRole("button", { name: "Deploy all", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("only this workflow’s verified process is stopped");
  await page.getByRole("dialog").getByRole("button", { name: "Deploy", exact: true }).click();
  await expect(page.getByRole("tab", { name: /web.*Failed/ })).toBeVisible();
  await expect(page.getByText(/The app is listening on 3000/).first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__pm2Reads)).toBeGreaterThan(before);
});


test("editing a staged workflow loads its configured env file without preparing Git again", async ({ page }) => {
  const path = "/home/deployer/stage-web/apps/api/.env.staging";
  await page.addInitScript(({ id, path }) => {
    (window as any).__envFiles = { [path]: "TOKEN=staging-fixture-value\n", "/home/deployer/stage-web/.env": "" };
    localStorage.setItem("fixture-apps", JSON.stringify({ version: 1, apps: [{
      id: crypto.randomUUID(), profileId: id, name: "stage-web",
      repository: "git@github-work:example/web.git", branch: "stage",
      folder: "/home/deployer/stage-web", workdir: "apps/api",
      deployKey: false, envFile: "apps/api/.env.staging", commands: [],
      launch: "bun run start", port: 3100, domain: "",
      stagingSource: JSON.stringify(["web", "/home/deployer/web/apps/api"]),
    }] }));
  }, { id: profileId, path });
  await page.goto("/");
  await page.getByRole("button", { name: "PM2", exact: true }).click();
  await page.getByRole("row").filter({ hasText: "stage-web" }).getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit deployment" });
  await dialog.getByRole("button", { name: "2. Setup", exact: true }).click();
  const env = dialog.getByRole("region", { name: "Environment values" });
  await expect(env.getByText(`Loaded from VPS · ${path}`)).toBeVisible();
  const editor = env.getByLabel("Environment file", { exact: true });
  await expect(editor).not.toHaveValue(/staging-fixture-value/);
  await env.getByRole("button", { name: "Show values", exact: true }).click();
  await expect(editor).toHaveValue("TOKEN=staging-fixture-value\n");
  expect(await page.evaluate(() => (window as any).__deployCalls)).toEqual([]);
  await dialog.getByLabel("Environment file inside repo", { exact: true }).fill(".env");
  await expect(env.getByText("File is empty on VPS · /home/deployer/stage-web/.env")).toBeVisible();
  await dialog.getByLabel("Environment file inside repo", { exact: true }).fill(".env.missing");
  await expect(env.getByText("File not found on VPS · /home/deployer/stage-web/.env.missing")).toBeVisible();
});

test("workflow setup accepts actual environment values before cloning and saves them remotely", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "PM2", exact: true }).click();
  await page.getByRole("button", { name: "Deploy new app", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("GitHub repository", { exact: true }).fill("https://github.com/example/web");
  await dialog.getByLabel("PM2 process name", { exact: true }).fill("web");
  await dialog.getByLabel("Parent directory", { exact: true }).fill("/home/deployer/apps");
  await dialog.getByRole("button", { name: "Test repository access", exact: true }).click();
  await dialog.getByRole("button", { name: "2. Setup", exact: true }).click();
  const env = dialog.getByRole("region", { name: "Environment values" });
  const editor = env.getByLabel("Environment file", { exact: true });
  await env.getByRole("button", { name: "Show values", exact: true }).click();
  await editor.fill('DATABASE_URL="postgres://fixture:secret@localhost/app"\nTOKEN=entered-value');
  await expect(dialog.getByLabel("Environment file inside repo", { exact: true })).toHaveValue(".env");
  await dialog.getByRole("button", { name: "3. Review", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Save or discard environment changes");
  await dialog.getByRole("button", { name: "1. Repository", exact: true }).click();
  await dialog.getByRole("button", { name: "2. Setup", exact: true }).click();
  await expect(editor).toHaveValue(/TOKEN=entered-value/);
  await dialog.getByRole("button", { name: "Clone / prepare repository", exact: true }).click();
  await expect(editor).toHaveValue(/TOKEN=entered-value/);
  await expect(editor).toHaveValue(/postgres:\/\/fixture:secret@localhost\/app/);
  await editor.fill((await editor.inputValue()) + "\nCUSTOM_KEY=actual-value");
  await env.getByRole("button", { name: "Review changes", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__envValue)).toBeUndefined();
  await env.getByRole("button", { name: "Confirm save", exact: true }).click();
  await expect(env.getByRole("status")).toHaveText("Environment saved.");
  const written = await page.evaluate(() => (window as any).__envValue);
  expect(written).toContain("entered-value");
  expect(written).toContain("CUSTOM_KEY=actual-value");
  await dialog.getByRole("button", { name: "3. Review", exact: true }).click();
  await dialog.getByRole("button", { name: "Save workflow", exact: true }).click();
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain("entered-value");
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain("postgres://fixture");
});


test("deployment correction suggests parent paths, previews the destination and marks required fields", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.getByRole("button",{name:"PM2",exact:true}).click();
  await page.getByRole("button",{name:"Deploy new app",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.getByLabel("GitHub repository",{exact:true})).toHaveAttribute("required","");
  await expect(dialog.getByLabel("PM2 process name",{exact:true})).toHaveAttribute("required","");
  await expect(dialog.getByLabel("Parent directory",{exact:true})).toHaveAttribute("required","");
  await expect(dialog.getByLabel("Branch (optional)",{exact:true})).not.toHaveAttribute("required");
  await dialog.getByLabel("GitHub repository",{exact:true}).fill("https://github.com/example/web");
  await dialog.getByLabel("Parent directory",{exact:true}).fill("/var/w");
  await dialog.getByRole("group",{name:"Parent directory suggestions",exact:true}).getByRole("button",{name:"/var/www",exact:true}).click();
  await expect(dialog).toContainText("Clone destination: /var/www/web");
  await dialog.getByLabel("Folder name (optional)",{exact:true}).fill("api");
  await dialog.getByLabel("Parent directory",{exact:true}).fill("/var/www/new/apps");
  await expect(dialog).toContainText("Clone destination: /var/www/new/apps/api");
  await expect(dialog).toContainText("Missing parent folders are created");
  await page.screenshot({path:testInfo.outputPath("deployment-destination.png")});
  await dialog.getByRole("button",{name:"2. Setup",exact:true}).click();
  await expect(dialog.getByLabel("App port",{exact:true})).toHaveAttribute("required","");
  await expect(dialog.getByLabel("PM2 launch command",{exact:true})).toHaveAttribute("required","");
});
