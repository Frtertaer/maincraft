"""V3 hosted preflight only. Never boot a JAR or enter a world."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1] / "Maincraft-Hardcore-v3"
MANIFEST = "6dd6cc2c00f6d982d7d7feda8c1a472681e1ba5c1d27cef2268a21f9163d6499"
LIST = "https://fill.papermc.io/v3/projects/paper/versions/1.21.1/builds"
PAPER = "39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9"
SIZE = 49394394
JAR = "paper-1.21.1-133.jar"
OBJECT = "https://fill-data.papermc.io/v1/objects/" + PAPER + "/" + JAR


def require(condition):
    if not condition:
        raise ValueError("precondition")


def validate(root):
    # The allowlist itself is pinned, not supplied by an arbitrary manifest.
    require(root.is_dir() and not root.is_symlink())
    entries = list(root.rglob("*"))
    require(not any(p.is_symlink() for p in entries))
    manifest = root / "SHA256SUMS.txt"
    raw = manifest.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == MANIFEST)
    expected = {manifest}
    for line in raw.decode().splitlines():
        digest, rel = line.split("  ")
        p = root / rel
        require(p.is_file() and hashlib.sha256(p.read_bytes()).hexdigest() == digest)
        expected.add(p)
    require(len(expected) == 39 and {p for p in entries if p.is_file()} == expected)
    lock = json.loads((root / "agent/package-lock.json").read_bytes())
    require(lock["lockfileVersion"] == 3 and len(lock["packages"]) == 225)
    for name, pkg in lock["packages"].items():
        if name:
            require(pkg["resolved"].startswith("https://registry.npmjs.org/"))
            require(pkg["integrity"].startswith("sha512-"))
    clients = sorted(str(p.relative_to(root)) for p in (root / "agent/src").glob("hardcore-*.test.js"))
    checks = ["agent/hardcore-journal.test.mjs", "agent/run-hardcore.test.mjs"]
    require(len(clients) == 8)
    return clients, checks


def invoke(argv, cwd, env, seconds):
    # No Actions env / output files / inherited authentication for child tasks.
    result = subprocess.run(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            timeout=seconds, check=False)
    require(result.returncode == 0)
    return result.stdout


def verify_tap(tap, count):
    for field, expected in (("tests", count), ("pass", count), ("fail", 0),
                            ("cancelled", 0), ("skipped", 0), ("todo", 0)):
        values = re.findall(rb"^# " + field.encode() + rb" (\d+)$", tap, re.M)
        require(values == [str(expected).encode()])


def child_env(tmp):
    return {"PATH": os.environ["PATH"], "HOME": tmp, "TMPDIR": tmp, "LC_ALL": "C.UTF-8",
            "CI": "true", "npm_config_cache": tmp + "/npm-cache",
            "npm_config_userconfig": "/dev/null", "npm_config_ignore_scripts": "true"}


def run_tests(root, files, count, env):
    tap = invoke(["node", "--test", "--test-reporter=tap", "--test-concurrency=2", *files],
                 root, env, 75)
    verify_tap(tap, count)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def official(url, repo):
    require(url == LIST or url == OBJECT)
    require(re.fullmatch(r"[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+", repo))
    req = urllib.request.Request(url, headers={
        "User-Agent": "Maincraft-Preflight/3.0 (https://github.com/" + repo + ")",
        "Accept-Encoding": "identity"
    })
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    response = client.open(req, timeout=25)
    require(response.status == 200 and response.geturl() == url)
    return response


def paper(repo, fetch=official):
    # Only a still-listed stable build qualifies. No fallback branch, mirror,
    # redirect, alternate version, file storage, server execution or EULA write.
    with fetch(LIST, repo) as r:
        raw = r.read(4 * 1024 * 1024 + 1)
    require(len(raw) <= 4 * 1024 * 1024)
    builds = [b for b in json.loads(raw) if b.get("id") == 133]
    require(len(builds) == 1 and builds[0].get("channel") == "STABLE")
    item = builds[0]["downloads"]["server:default"]
    if (item.get("name") != JAR or item.get("size") != SIZE or
            item.get("checksums", {}).get("sha256") != PAPER or item.get("url") != OBJECT):
        return 16
    digest, size = hashlib.sha256(), 0
    with fetch(OBJECT, repo) as r:
        while chunk := r.read(1024 * 256):
            size += len(chunk)
            if size > SIZE:
                return 16
            digest.update(chunk)
    return 0 if size == SIZE and digest.hexdigest() == PAPER else 16


def main():
    stage = 10
    try:
        clients, checks = validate(ROOT)
        stage = 11
        with tempfile.TemporaryDirectory(prefix="v3-") as tmp:
            env = child_env(tmp)
            java = Path(os.environ["JAVA_HOME_21_X64"]) / "bin/java"
            require(java.is_absolute())
            require(re.search(rb'version "21[.+"]', invoke([str(java), "-version"], ROOT, env, 10)))
            require(invoke(["node", "--version"], ROOT, env, 10).startswith(b"v24."))
            stage = 12
            invoke(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund",
                    "--registry=https://registry.npmjs.org/", "--fetch-retries=0",
                    "--fetch-timeout=20000", "--no-progress"], ROOT / "agent", env, 115)
            stage = 13
            run_tests(ROOT, clients, 106, env)
            stage = 14
            run_tests(ROOT, checks, 32, env)
        stage = 15
        return paper(os.environ["GITHUB_REPOSITORY"])
    except Exception:
        # Never route a traceback, log excerpt, payload or file name to CI.
        return stage


if __name__ == "__main__":
    raise SystemExit(main())
