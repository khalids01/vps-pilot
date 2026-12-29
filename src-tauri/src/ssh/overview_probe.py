# Fixed unprivileged probe. The native client passes two boolean flags.
import json
import os
import signal
import sys

signal.alarm(4)
result = {}
if sys.argv[1] == "1":
    try:
        fs = os.statvfs("/")
        result["root"] = {
            "total": fs.f_blocks * fs.f_frsize,
            "available": fs.f_bavail * fs.f_frsize,
        }
    except OSError:
        pass
if sys.argv[2] == "1":
    try:
        memory = {}
        with open("/proc/meminfo", encoding="ascii") as source:
            for line in source.read(16384).splitlines():
                key, _, value = line.partition(":")
                if key in ("MemTotal", "MemAvailable"):
                    count, unit = value.split()
                    if unit == "kB":
                        memory[key] = int(count) * 1024
        result["memory"] = {
            "total": memory["MemTotal"],
            "available": memory["MemAvailable"],
        }
    except (OSError, ValueError, KeyError):
        pass
print(json.dumps(result, separators=(",", ":")))
