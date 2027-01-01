"""Drive the local Codex MCP client over app-server stdio, without a model call."""
import json
import os
from pathlib import Path
from queue import Queue
import subprocess
import sys
from threading import Thread
import time


class Codex:
    def __init__(self, env, cwd):
        self.responses = Queue()
        self.process = subprocess.Popen(
            ["codex", "app-server", "--listen", "stdio://"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, env=env, cwd=cwd,
        )
        Thread(target=self.read, daemon=True).start()
        self.sequence = 0

    def read(self):
        try:
            for line in self.process.stdout:
                self.responses.put(json.loads(line))
        finally:
            self.responses.put(None)

    def send(self, method, params, request_id=None):
        message = {"method": method, "params": params}
        if request_id is not None:
            message["id"] = request_id
        self.process.stdin.write(json.dumps(message) + "\n")
        self.process.stdin.flush()

    def request(self, method, params):
        self.sequence += 1
        self.send(method, params, self.sequence)
        while True:
            message = self.responses.get(timeout=75)
            if message is None:
                raise AssertionError(f"Codex exited before {method}")
            if message.get("id") == self.sequence:
                if "error" in message:
                    raise AssertionError(f"{method}: {message['error']}")
                return message["result"]

    def close(self):
        self.process.terminate()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()


def main():
    root, companion, app, mode = sys.argv[1:5]
    benchmark_output = sys.argv[5] if len(sys.argv) > 5 else ""
    root = Path(root)
    codex_home = root / "codex"
    codex_home.mkdir(exist_ok=True)
    (codex_home / "config.toml").write_text(
        "check_for_update_on_startup = false\n"
        "[analytics]\nenabled = false\n"
        "[mcp_servers.vps_pilot]\n"
        f"command = {json.dumps(companion)}\n"
        "startup_timeout_sec = 10\n"
        "tool_timeout_sec = 70\n"
        "[mcp_servers.vps_pilot.env]\n"
        f"VPS_PILOT_APP_EXE = {json.dumps(app)}\n"
        f"XDG_RUNTIME_DIR = {json.dumps(str(root / 'runtime'))}\n",
        encoding="utf-8",
    )
    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(root),
        "CODEX_HOME": str(codex_home),
        "XDG_RUNTIME_DIR": str(root / "runtime"),
    }
    def wait_for_marker(name):
        deadline = time.monotonic() + 5
        while not (root / name).exists():
            assert time.monotonic() < deadline, f"fixture marker missing: {name}"
            time.sleep(0.02)

    client = Codex(env, root)
    try:
        client.request("initialize", {
            "clientInfo": {"name": "vps-pilot-fixture", "version": "1.0.0", "title": "VPS Pilot fixture"},
            "capabilities": {"experimentalApi": True},
        })
        client.send("initialized", {})
        thread = client.request("thread/start", {"cwd": str(root), "ephemeral": True})
        thread_id = thread["thread"]["id"]
        inventory = client.request("mcpServerStatus/list", {
            "threadId": thread_id, "serverName": "vps_pilot", "detail": "toolsAndAuthOnly",
        })
        tools = next(server["tools"] for server in inventory["data"] if server["name"] == "vps_pilot")
        assert set(tools) == {"servers_list", "server_overview", "pm2_status"}, tools

        def call(name, args):
            result = client.request("mcpServer/tool/call", {
                "threadId": thread_id, "server": "vps_pilot", "tool": name, "arguments": args,
            })
            print(json.dumps({"tool": name, "result": result}), flush=True)
            return result

        def error(result, code):
            assert result["isError"] and result["content"][0]["text"].startswith(code + ":"), result

        if mode == "offline":
            error(call("servers_list", {}), "APP_UNAVAILABLE")
            return

        error(call("servers_list", {}), "APP_LOCKED")
        (root / "unlock-fixture").touch()
        wait_for_marker("fixture-unlocked")
        if benchmark_output:
            paired = call("servers_list", {"alias": "fixture"})
            assert paired["structuredContent"]["servers"][0]["server_id"] == "known-fixture-id"
            print("Catalog bytes:", len(json.dumps(tools, separators=(",", ":"), ensure_ascii=False).encode()))
            benchmark(client.request, thread_id, benchmark_output, len(sys.argv) > 6 and sys.argv[6] == "cold")
            return
        # This request is intentionally first after unlock and triggers fresh approval.
        listed = call("servers_list", {"alias": "fixture"})
        server = listed["structuredContent"]["servers"][0]
        assert server == {"alias": "fixture", "server_id": "known-fixture-id", "status": "connected"}, listed
        result = call("server_overview", {"server_id": server["server_id"]})
        assert_overview(result)
        assert_overview(call("server_overview", {"server_id": "known-fixture-id"}))
        inventory = call("pm2_status", {"server_id": "known-fixture-id"})["structuredContent"]
        assert inventory["daemon"] == "running" and inventory["truncated"]
        assert len(inventory["processes"]) == 25 and inventory["total"] == 26
        selected = call("pm2_status", {"server_id": "known-fixture-id", "process_id": 0})["structuredContent"]
        assert selected == {"daemon": "running", "total": 1, "truncated": False, "processes": [
            {"id": 0, "name": "disposable-pm2", "status": "stopped"}
        ]}, selected
        error(call("pm2_status", {"server_id": "denied-id"}), "TARGET_UNAVAILABLE")
        error(call("server_overview", {"server_id": "denied-id"}), "TARGET_UNAVAILABLE")
        malformed = call("server_overview", {"server_id": "known-fixture-id", "field_canary_secret": True})
        error(malformed, "INVALID_REQUEST")
        assert "field_canary_secret" not in json.dumps(malformed)
        (root / "relock-fixture").touch()
        wait_for_marker("fixture-relocked")
        error(call("server_overview", {"server_id": "known-fixture-id"}), "APP_LOCKED")
    finally:
        client.close()


def benchmark(request, thread_id, output, cold):
    import csv

    def size(value):
        return len(json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode())

    rows = []
    scenarios = ("known_cold",) if cold else ("known_cache", "known_fresh", "alias_cache", "denied")
    for iteration in range(1, 13):
        for scenario in scenarios:
            calls = []

            def call(tool, args):
                result = request("mcpServer/tool/call", {
                    "threadId": thread_id, "server": "vps_pilot", "tool": tool, "arguments": args,
                })
                calls.append((args, result))
                return result

            server_id = "denied-id" if scenario == "denied" else "known-fixture-id"
            start = time.perf_counter_ns()
            if scenario == "alias_cache":
                found = call("servers_list", {"alias": "fixture"})["structuredContent"]["servers"]
                assert len(found) == 1 and found[0]["alias"] == "fixture", found
                server_id = found[0]["server_id"]
            args = {"server_id": server_id}
            if scenario == "known_fresh":
                args["max_age_s"] = 0
            result = call("server_overview", args)
            elapsed = (time.perf_counter_ns() - start) / 1_000_000
            data = result.get("structuredContent", {})
            if scenario == "denied":
                assert result["isError"] and result["content"][0]["text"].startswith("TARGET_UNAVAILABLE:")
            else:
                assert not result["isError"], result
                assert data["source"] == ("live" if scenario in ("known_fresh", "known_cold") else "cache"), result
                assert (data["root"]["available_bytes"], data["root"]["total_bytes"]) == (7000, 10000)
                assert (data["memory"]["available_bytes"], data["memory"]["total_bytes"]) == (4096, 8192)
            rows.append({
                "iteration": iteration,
                "scenario": scenario,
                "elapsed_ms": round(elapsed, 3),
                "tool_calls": len(calls),
                "ssh_execs": int(scenario in ("known_fresh", "known_cold")),
                "argument_bytes": sum(size(args) for args, _ in calls),
                "structured_bytes": sum(size(r["structuredContent"]) for _, r in calls if "structuredContent" in r),
                "result_bytes": sum(size(r) for _, r in calls),
                "source": data.get("source", ""),
                "root_age_s": data.get("root", {}).get("age_s", ""),
                "memory_age_s": data.get("memory", {}).get("age_s", ""),
            })
    with open(output, "x", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=rows[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def assert_overview(result):
    value = result["structuredContent"]
    assert value["source"] == "live", result
    assert value["root"]["total_bytes"] == 10000 and value["root"]["available_bytes"] == 7000, result
    assert value["memory"]["total_bytes"] == 8192 and value["memory"]["available_bytes"] == 4096, result
    assert 0 <= value["root"]["age_s"] <= 2 and 0 <= value["memory"]["age_s"] <= 2, result


if __name__ == "__main__":
    main()
