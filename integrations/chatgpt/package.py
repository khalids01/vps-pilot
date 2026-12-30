import argparse
import json
import os
import shutil
import stat


def fail(message):
    raise SystemExit("error: " + message)


def require_absolute(label, value):
    if not os.path.isabs(value):
        fail(label + " must be an absolute path")


def require_executable(label, path):
    try:
        st = os.stat(path)
    except OSError as exc:
        fail("cannot access " + label + ": " + str(exc))
    if not stat.S_ISREG(st.st_mode):
        fail(label + " must be a regular file")
    if st.st_uid not in (0, os.geteuid()):
        fail(label + " must be owned by root or the current user")
    if st.st_mode & 0o022:
        fail(label + " must not be group- or other-writable")
    if not (st.st_mode & 0o111):
        fail(label + " must be executable")


def write_json(path, data):
    with open(path, "x", encoding="utf-8") as handle:
        json.dump(data, handle, indent=2)
        handle.write("\n")


def copy_file(source, destination, mode):
    shutil.copyfile(source, destination)
    os.chmod(destination, mode)


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True)
    parser.add_argument("--app-exe", required=True)
    parser.add_argument("--companion", required=True)
    args = parser.parse_args(argv)

    require_absolute("--output", args.output)
    require_absolute("--app-exe", args.app_exe)
    require_absolute("--companion", args.companion)

    require_executable("--app-exe", args.app_exe)
    require_executable("--companion", args.companion)

    runtime = os.environ.get("XDG_RUNTIME_DIR", "")
    require_absolute("XDG_RUNTIME_DIR", runtime)
    try:
        runtime_stat = os.stat(runtime)
    except OSError as exc:
        fail("cannot access XDG_RUNTIME_DIR: " + str(exc))
    if (
        runtime != os.path.realpath(runtime)
        or not stat.S_ISDIR(runtime_stat.st_mode)
        or runtime_stat.st_uid != os.geteuid()
        or stat.S_IMODE(runtime_stat.st_mode) != 0o700
    ):
        fail("XDG_RUNTIME_DIR must be a private, owner-only runtime directory")

    if os.path.lexists(args.output):
        fail("--output destination already exists")

    output_name = os.path.basename(args.output.rstrip(os.sep))
    if not output_name or output_name in (".", ".."):
        fail("--output must name a destination directory")

    output = args.output.rstrip(os.sep)
    parent = os.path.dirname(output)
    if not parent or not os.path.isdir(parent):
        fail("--output parent directory must exist")

    script_dir = os.path.dirname(os.path.abspath(__file__))
    plugin_dir = os.path.join(script_dir, "plugin")
    plugin_manifest_path = os.path.join(plugin_dir, "plugin.json")
    mcp_manifest_path = os.path.join(plugin_dir, "mcp.json")

    with open(mcp_manifest_path, encoding="utf-8") as handle:
        mcp = json.load(handle)
    mcp["mcpServers"]["vps_pilot"]["env"] = {
        "VPS_PILOT_APP_EXE": os.path.realpath(args.app_exe),
        "XDG_RUNTIME_DIR": runtime,
    }

    try:
        os.mkdir(output, 0o700)
    except OSError as exc:
        fail("cannot create new destination: " + str(exc))

    old_umask = os.umask(0o077)
    try:
        plugin_out = os.path.join(output, "plugins", "vps-pilot")
        bin_out = os.path.join(plugin_out, "bin")
        agents_out = os.path.join(output, ".agents", "plugins")
        os.makedirs(bin_out, mode=0o700)
        os.makedirs(agents_out, mode=0o700)

        copy_file(plugin_manifest_path, os.path.join(plugin_out, "plugin.json"), 0o600)
        write_json(os.path.join(plugin_out, "mcp.json"), mcp)
        copy_file(args.companion, os.path.join(bin_out, "vps-pilot-mcp"), 0o700)
        marketplace = {
            "name": "vps-pilot-local",
            "interface": {"displayName": "VPS Pilot Local"},
            "plugins": [
                {
                    "name": "vps-pilot",
                    "source": {"source": "local", "path": "./plugins/vps-pilot"},
                    "policy": {"installation": "AVAILABLE", "authentication": "ON_INSTALL"},
                    "category": "Productivity",
                }
            ],
        }
        write_json(os.path.join(agents_out, "marketplace.json"), marketplace)
    except OSError as exc:
        shutil.rmtree(output, ignore_errors=True)
        fail("packaging failed: " + str(exc))
    finally:
        os.umask(old_umask)


if __name__ == "__main__":
    main()
