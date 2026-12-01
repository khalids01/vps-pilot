#!/usr/bin/env python3
"""Exercise database console CLI/password prompts in disposable rootless Podman containers.
No host ports, volumes, production servers or saved credentials are used.
Requires pre-pulled postgres:17, mongo:7 and mysql:8.4 official images.
"""
import os
import fcntl
import struct
import termios
import pty
import select
import subprocess
import time
import uuid


def run(*args):
    return subprocess.run(["podman", *args], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def client(name, arguments, prompt, query, marker):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 120, 0, 0))
    proc = subprocess.Popen(["podman", "exec", "-it", "--", name, *arguments], stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)
    output = b""
    stage = 0
    deadline = time.monotonic() + 40
    try:
        while time.monotonic() < deadline:
            if select.select([master], [], [], 0.2)[0]:
                try:
                    chunk = os.read(master, 65536)
                except OSError:
                    break
                if not chunk:
                    break
                output += chunk
                if stage == 0 and b"password" in output.lower():
                    os.write(master, b"fixture-console-only\n")
                    stage = 1
                if stage == 1 and prompt in output:
                    os.write(master, query)
                    stage = 2
            if proc.poll() is not None:
                break
        assert stage == 2 and marker in output, "Client did not authenticate and execute the fixture query"
        assert b"fixture-console-only" not in output, "Password appeared in terminal output"
        assert proc.wait(timeout=5) == 0, "Client exited unsuccessfully"
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=5)
        os.close(master)


def main():
    prefix = "vps-pilot-console-test-" + uuid.uuid4().hex[:8]
    names = []
    cases = [
        ("pg", "docker.io/library/postgres:17", ["POSTGRES_PASSWORD=fixture-console-only"], ["pg_isready", "-U", "postgres"], ["psql", "-X", "--host=127.0.0.1", "--port=5432", "--username=postgres", "--dbname=postgresql://127.0.0.1:5432/postgres", "--password"], b"postgres=#", b"\\pset pager off\nSELECT concat('PG_', 'CONSOLE_OK');\n\\q\n", b"PG_CONSOLE_OK"),
        ("mongo", "docker.io/library/mongo:7", ["MONGO_INITDB_ROOT_USERNAME=console", "MONGO_INITDB_ROOT_PASSWORD=fixture-console-only"], ["mongosh", "--quiet", "--eval", "db.runCommand({ping:1}).ok"], ["mongosh", "mongodb://127.0.0.1:27017/test", "--username=console", "--authenticationDatabase=admin", "--password"], b"test>", b"print('MONGO_'+'CONSOLE_OK'); quit();\n", b"MONGO_CONSOLE_OK"),
        ("mysql", "docker.io/library/mysql:8.4", ["MYSQL_ROOT_PASSWORD=fixture-console-only"], ["mysql", "--host=127.0.0.1", "--user=root", "--password=fixture-console-only", "-Nse", "SELECT 1"], ["mysql", "--host=127.0.0.1", "--port=3306", "--user=root", "--password"], b"mysql>", b"SELECT concat('MYSQL_', 'CONSOLE_OK');\nquit\n", b"MYSQL_CONSOLE_OK"),
    ]
    try:
        for suffix, image, env, ready, arguments, prompt, query, marker in cases:
            name = prefix + "-" + suffix
            run("run", "-d", "--rm", "--name", name, "--network=none", "--memory=1g", "--pids-limit=256", *[item for value in env for item in ("-e", value)], image)
            names.append(name)
            deadline = time.monotonic() + 90
            while time.monotonic() < deadline:
                check = subprocess.run(["podman", "exec", name, *ready], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if check.returncode == 0:
                    break
                time.sleep(0.5)
            else:
                raise AssertionError("Fixture database did not become ready")
            # Mongo/MySQL initialization restarts their temporary daemon; wait for the final daemon.
            time.sleep(3)
            client(name, arguments, prompt, query, marker)
            print(suffix + ": authenticated interactive client and password masking passed", flush=True)
    finally:
        for name in names:
            subprocess.run(["podman", "rm", "-fv", name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)


if __name__ == "__main__":
    main()
