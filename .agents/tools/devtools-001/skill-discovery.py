"""Read native skill metadata only; protocol/discovery failures must fail closed."""
import json
import pathlib
import selectors
import subprocess
import sys
import time


def validate_response(message, method):
    if not isinstance(message, dict) or "error" in message or "result" not in message or not isinstance(message["result"], dict):
        raise RuntimeError(method + " returned a protocol error or missing result")
    if method == "skills/list":
        groups = message["result"].get("data", [])
        if not groups or any(group.get("errors") for group in groups):
            raise RuntimeError("skills/list returned no groups or discovery errors")
        names = [skill.get("name", "") for group in groups for skill in group.get("skills", []) if skill.get("enabled")]
        if not all(any(name.startswith(prefix) for name in names) for prefix in ("ecc:", "superpowers:")):
            raise RuntimeError("Expected enabled ECC and Superpowers skills were not discovered")
    return message


def main():
    root = pathlib.Path(__file__).resolve().parents[3]
    evidence = root / "output/devtools-001/skill-discovery.json"
    process = None
    try:
        process = subprocess.Popen(["codex", "app-server", "--stdio"], cwd=root, stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1)
        selector = selectors.DefaultSelector()
        selector.register(process.stdout, selectors.EVENT_READ)

        def request(identifier, method, params):
            process.stdin.write(json.dumps({"id": identifier, "method": method, "params": params}) + "\n")
            process.stdin.flush()
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                if selector.select(1):
                    line = process.stdout.readline()
                    if not line:
                        raise RuntimeError("App server closed")
                    message = json.loads(line)
                    if message.get("id") == identifier:
                        return validate_response(message, method)
            raise TimeoutError(method)

        request(1, "initialize", {"clientInfo": {"name": "prop-venturas-devtools-readonly", "version": "1.0.0"},
                                  "capabilities": {"experimentalApi": True}})
        process.stdin.write(json.dumps({"method": "initialized"}) + "\n")
        process.stdin.flush()
        result = request(2, "skills/list", {"cwds": [str(root)], "forceReload": True})
        evidence.write_text(json.dumps(result, indent=2))
        print("PASS native discovery; no model turn, thread or hook invocation requested")
        return 0
    except Exception as error:
        evidence.parent.mkdir(parents=True, exist_ok=True)
        evidence.write_text(json.dumps({"status": "FAIL", "error_type": type(error).__name__, "message": str(error)}, indent=2))
        print("FAIL native discovery: " + type(error).__name__, file=sys.stderr)
        return 1
    finally:
        if process is not None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)


if __name__ == "__main__":
    sys.exit(main())
