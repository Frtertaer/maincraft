"""One private-workdir diagnostic. No raw child stream leaves the runner."""
from pathlib import Path
from datetime import datetime
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess as sp
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1] / "Maincraft-Hardcore-d20"
MANIFEST = "c8c5a4e8070fcbb0328948350161fdaec58608fb595fbb666ac155e955930978"
SOURCE = "4806b36344e9900d110c7b7b96d5314d3b96529e30e309be517f23db51ea9029"
RUNNER = "70709b5e0ed32d0f9e3506d68d80abe89fd5181d76fffe0fa348f37910a1a6fb"
JOURNAL = "fd68a2c2c9d56146a64d002aff4ce8d927262ab6a5af60b5add85d7f8d8bcd33"
LIST = "https://fill.papermc.io/v3/projects/paper/versions/1.21.1/builds"
PAPER = "39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9"
JAR = "paper-1.21.1-133.jar"
OBJECT = "https://fill-data.papermc.io/v1/objects/" + PAPER + "/" + JAR
VANILLA = "https://piston-data.mojang.com/v1/objects/59353fb40c36d304f2035d51e7d6e6baa98dc05c/server.jar"
MOJANG = "e3bc55693e93cda0188f2e60aea28113fc647c5e85a15fa3d1b347349231b4bb"
STAGES = frozenset(("WOOD_TOOLS STONE_TOOLS IRON_ORE IRON_SMELT IRON_GEAR DIAMOND_ORE DIAMOND_GEAR WATER_BUCKET OBSIDIAN "
                    "PORTAL NETHER FORTRESS BLAZE_ROD PEARL EYES_CRAFT RETURN_OVERWORLD END_ENTER").split())
GAME_MINUTES = 20
GAME_BUDGET_MS = GAME_MINUTES * 60_000
MONITOR_SECONDS = 1440


def require(ok):
    if not ok:
        raise ValueError("precondition")


D17_PARENT = '2d13c233138e4f67620200210f6f9ae39e90acc7'
D20_WINDOW = '2026-12-15T21:49:00Z/2026-12-15T23:10:00Z'

def approved():
    if not (os.getenv('MC_EULA_ONCE') == 'accepted-once'
            and os.getenv('GITHUB_ACTIONS') == 'true'
            and os.getenv('GITHUB_REPOSITORY') == 'Frtertaer/maincraft'
            and os.getenv('GITHUB_REF') == 'refs/heads/ci/hardcore-preflight-8f640a33cbcf32'
            and os.getenv('GITHUB_RUN_ATTEMPT') == '1'
            and os.getenv('GITHUB_EVENT_NAME') == 'push'):
        return False
    sha = os.getenv('GITHUB_SHA', '')
    if not re.fullmatch(r'[a-f0-9]{40}', sha):
        return False
    stamp = r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z'
    if not re.fullmatch(stamp + '/' + stamp, D20_WINDOW):
        return False
    try:
        start, end = [datetime.fromisoformat(x[:-1] + '+00:00').timestamp() for x in D20_WINDOW.split('/')]
        if not (0 < end - start <= 86400 and start <= time.time() < end):
            return False
        with open(os.getenv('GITHUB_EVENT_PATH', ''), 'rb') as f:
            raw = f.read(1048577)
        if len(raw) > 1048576:
            return False
        event = json.loads(raw)
    except (OSError, ValueError, OverflowError):
        return False
    return (type(event) is dict and event.get('ref') == os.getenv('GITHUB_REF')
            and event.get('before') == D17_PARENT and event.get('after') == sha
            and all(event.get(k) is False for k in ('created', 'deleted', 'forced')))

def validate(root):
    entries = list(root.rglob("*"))
    require(root.is_dir() and not root.is_symlink() and not any(p.is_symlink() for p in entries))
    manifest = root / "SHA256SUMS.txt"
    raw = manifest.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == MANIFEST)
    expected = {manifest}
    for line in raw.decode().splitlines():
        digest, rel = line.split("  ")
        p = root / rel
        require(p.is_file() and hashlib.sha256(p.read_bytes()).hexdigest() == digest)
        expected.add(p)
    require(len(expected) == 46 and {p for p in entries if p.is_file()} == expected)
    lock = json.loads((root / "agent/package-lock.json").read_bytes())
    require(lock["lockfileVersion"] == 3 and len(lock["packages"]) == 225)
    for name, pkg in lock["packages"].items():
        if name:
            require(pkg["resolved"].startswith("https://registry.npmjs.org/"))
            require(pkg["integrity"].startswith("sha512-"))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def official(url):
    require(url in (LIST, OBJECT, VANILLA))
    req = urllib.request.Request(url, headers={
        "User-Agent": "Maincraft-Diagnostic/1.0 (https://github.com/Frtertaer/maincraft)",
        "Accept-Encoding": "identity"})
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    response = client.open(req, timeout=25)
    require(response.status == 200 and response.geturl() == url)
    return response


def fetch(url, dest, length, expected):
    sha = hashlib.sha256()
    with official(url) as r, dest.open("xb") as out:
        while chunk := r.read(256 * 1024):
            length -= len(chunk)
            require(length >= 0)
            sha.update(chunk)
            out.write(chunk)
    require(length == 0 and sha.hexdigest() == expected)


def paper(dest):
    with official(LIST) as r:
        raw = r.read(4 * 1024 * 1024 + 1)
    require(len(raw) <= 4 * 1024 * 1024)
    builds = [b for b in json.loads(raw) if b.get("id") == 133]
    require(len(builds) == 1 and builds[0].get("channel") == "STABLE")
    item = builds[0]["downloads"]["server:default"]
    require(item["name"] == JAR and item["size"] == 49394394 and
            item["checksums"]["sha256"] == PAPER and item["url"] == OBJECT)
    fetch(OBJECT, dest, 49394394, PAPER)


def child_env(tmp):
    # No Actions credentials, output files, control fd or runtime injection flags.
    return {"PATH": os.environ["PATH"], "HOME": str(tmp), "TMPDIR": str(tmp), "LC_ALL": "C.UTF-8",
            "CI": "true", "npm_config_cache": str(tmp / "cache"),
            "npm_config_userconfig": "/dev/null", "npm_config_ignore_scripts": "true"}


def invoke(args, root, env, seconds, capture=True):
    return sp.run(args, cwd=root, env=env, stdin=sp.DEVNULL, close_fds=True,
                  stdout=sp.PIPE if capture else sp.DEVNULL, stderr=sp.STDOUT,
                  timeout=seconds, check=True).stdout


def emit(token):
    os.write(3, (token + "\n").encode("ascii"))


def audit_dir(root):
    dirs = list((root / "agent").glob("world-run-*"))
    if not dirs:
        return None
    require(len(dirs) == 1 and re.fullmatch(r"world-run-\d+", dirs[0].name))
    return dirs[0] / "audit"


class Observer:
    """Provisional checkpoints only. Full replay below decides the outcome."""
    def __init__(self):
        self.pos, self.seen = 0, set()
        self.pulse_anchor, self.pulse_last, self.pulse_mark = None, None, 0

    def update(self, root):
        audit = audit_dir(root)
        if not audit or not (audit / "events.jsonl").is_file():
            return
        with (audit / "events.jsonl").open("rb") as f:
            f.seek(self.pos)
            while row := f.readline(2048):
                if not row.endswith(b"\n"):
                    require(len(row) < 2048)
                    break
                self.pos = f.tell()
                record = json.loads(row)
                kind, data = record["type"], record["data"]
                label = None
                if kind == "process":
                    label = {"paper": "SERVER", "bot": "CLIENT"}.get(data["role"])
                elif kind == "login" and "CLIENT" in self.seen and type(data.get("clean")) is bool:
                    # A mode check after first spawn, not the raw protocol login.
                    label = "LOGIN_CLEAN" if data["clean"] else "LOGIN_FAILED"
                elif (kind == "spawn" and data.get("empty") is True and
                      "LOGIN_CLEAN" in self.seen and "LOGIN_FAILED" not in self.seen):
                    # Empty inventory snapshot after chunk wait AND setup; no separate chunk timestamp.
                    label = "SPAWN"
                elif kind == "milestone" and "SPAWN" in self.seen and data.get("name") in STAGES:
                    label = data["name"]
                elif (kind == "pulse" and "SPAWN" in self.seen and data.get("stage") == "trial"
                      and data.get("botAlive") is True and data.get("paperAlive") is True):
                    elapsed = data.get("elapsedMs")
                    if type(elapsed) is int and 0 <= elapsed <= MONITOR_SECONDS * 1000:
                        if self.pulse_anchor is None:
                            self.pulse_anchor = self.pulse_last = elapsed
                        if elapsed >= self.pulse_last:
                            self.pulse_last = elapsed
                            mark = min(GAME_MINUTES, ((elapsed - self.pulse_anchor) // 300_000) * 5)
                            if mark > self.pulse_mark:
                                self.pulse_mark = mark
                                emit(f"CHECKPOINT={mark:02}")
                if label and label not in self.seen:
                    self.seen.add(label)
                    emit(label)


def monitor(args, root, env, seconds=MONITOR_SECONDS, interval=3):
    observer = Observer()
    end = time.monotonic() + seconds
    proc = sp.Popen(args, cwd=root, env=env, stdin=sp.DEVNULL, stdout=sp.DEVNULL,
                    stderr=sp.DEVNULL, start_new_session=True, close_fds=True)
    try:
        while proc.poll() is None:
            observer.update(root)
            if time.monotonic() >= end:
                raise TimeoutError()
            try:
                proc.wait(timeout=interval)
            except sp.TimeoutExpired:
                continue
        observer.update(root)
        return proc.returncode
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=12)
            except sp.TimeoutExpired:
                pass
        # The launcher normally reaps both children. Also cover launcher loss.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.wait(timeout=3)


def failure_summary(state):
    # Only called after a matching, sealed error. Absent is not "not seen".
    observed = state.get("observedResult") or {}
    d = observed.get("failure") or {}
    cause = d.get("cause")
    age = d.get("age")
    if (observed.get("reason") != "error" or observed.get("clear") is not False
            or observed.get("deaths") != 0 or observed.get("commandsBlocked") != 0
            or cause not in ("refused", "reset", "transport_timeout", "kicked", "ended",
                             "spawn_timeout", "client_exception", "run_exception", "chunk_wait", "setup_exception", "unknown")
            or age not in ("under_10s", "10_29s", "30_59s", "60s_plus")
            or type(d.get("login")) is not bool or type(d.get("spawn")) is not bool):
        return "FAULT=unknown,unknown,unknown,unknown,unknown"
    login = "seen" if d["login"] else "not_seen"
    spawn = "seen" if d["spawn"] else "not_seen"
    check = "unseen" if "cleanLogin" not in state else "clean" if state["cleanLogin"] is True else "failed"
    if ((check != "unseen" or "emptySpawn" in state) and not (d["login"] and d["spawn"])
            or cause == "spawn_timeout" and (d["spawn"] or age != "60s_plus")
            or cause in ("chunk_wait", "setup_exception") and (check != "clean" or "emptySpawn" in state)):
        return "FAULT=unknown,unknown,unknown,unknown,unknown"
    return f"FAULT={cause},{login},{spawn},{check},{age}"


def stall_summary(report):
    """Emit only a full, matching projection. No client-supplied free text."""
    fields = {
        "ore": ("unsearched", "scan_empty", "seen", "gained"),
        "smelt": ("not_tried", "no_gain", "gain"),
        "nav": ("none", "moved", "blocked", "mixed"),
        "guard": ("none", "recover", "danger", "mixed"),
        "food": ("none", "needed", "gained", "mixed"),
        "action": ("survey", "mine", "move", "smelt", "craft", "food", "guard", "other"),
        "repeat": ("short", "4_15", "16_plus"),
    }
    d = report.get("diagnostic")
    if type(d) is dict and ("branch" in d or "craft" in d):
        if d.get("action") != "craft" or d.get("repeat") != "16_plus":
            return "DIAG=unknown"
        fields["branch"] = ("ignite", "metal", "station", "vessel", "mixed", "unknown")
        fields["craft"] = ("pre", "call", "flat", "delta", "some_delta", "mixed", "unknown")
    if type(d) is dict and "early" in d:
        if d.get("action") != "other" or d.get("repeat") != "16_plus" or "branch" in d or "craft" in d:
            return "DIAG=unknown"
        fields["early"] = ("pickup", "survey", "route", "station", "turn", "guard_only", "no_catch", "mixed")
    if type(d) is dict and "post_ore" in d:
        fields["post_ore"] = ("seek_reached", "seek_unconfirmed", "target", "handles", "mixed")
    state = report["state"]
    client = state["observedResult"]
    close = state["close"]
    if (type(d) is not dict or d.keys() != fields.keys() or
            not all(type(d[k]) is str and d[k] in allowed for k, allowed in fields.items()) or
            d != client.get("stall") or d != close.get("stall") or
            client.get("reason") != "timeout" or client.get("clear") is not False or
            client.get("deaths") != 0 or client.get("commandsBlocked") != 0 or
            close.get("matched") is not True or close.get("reason") != "bot.closed" or
            close.get("result") != "timeout" or close.get("code") != 2):
        return "DIAG=unknown"
    wire = "DIAG=" + ",".join(d[k] for k in fields if k != "post_ore")
    return wire + (",post_ore=" + d["post_ore"] if "post_ore" in d else "")


def fatal_summary(r):
    # The outcome is decided only by recovery. Reject missing or unsealed proof.
    s = r["state"]
    row, end = s["observedResult"], s["close"]
    require(r["outcome"] == "death" and s.get("observedDeath") is True
            and s.get("invalid") is True and "credits" not in s.get("proof", [])
            and type(row.get("deaths")) is int and row["deaths"] == 1
            and type(row["commandsBlocked"]) is int and row["commandsBlocked"] == 0
            and row.get("clear") is False and row.get("reason") == "death"
            and end.get("matched") is True and end.get("reason") == "bot.closed"
            and end.get("result") == "death" and end.get("code") == s.get("botExit") == 2
            and type(s.get("paperExit")) is int)
    d = r.get("fatal")
    actions = "survey mine move smelt craft food guard other unknown".split()
    fields = ("cause", "last", "pending")
    if type(d) is dict and "guard" in d:
        if (tuple(d.get(k) for k in fields) != ("attack", "guard", "none") or
                d["guard"] not in ("emergency", "recovery", "unknown")):
            return "FATAL=unknown"
        fields += ("guard",)
        if "local" in d:
            if d["guard"] != "emergency" or d["local"] not in ("input", "released", "unknown"):
                return "FATAL=unknown"
            fields += ("local",)
    if (type(d) is not dict or set(d) != set(fields) or
            d != row.get("fatal") or d != end.get("fatal") or
            d["cause"] not in "fall fire lava drown starve void attack projectile blast crush unknown".split() or
            d["last"] not in actions or d["pending"] not in actions + ["none"]):
        return "FATAL=unknown"
    return "FATAL=" + ",".join(d[k] for k in fields)


def portal_summary(r, code):
    s = r.get('state')
    if type(s) is not dict:
        return
    row, close = s.get('observedResult'), s.get('close')
    if type(row) is not dict or type(close) is not dict:
        return
    tag = r.get('portal_metal')
    if (type(tag) is str and tag in ('ignite_metal', 'vessel_metal', 'mixed')
            and s.get('portalMetalOptIn') is True
            and s.get('source') == SOURCE and s.get('runner') == RUNNER and s.get('journal') == JOURNAL
            and s.get('budgetMs') == GAME_BUDGET_MS
            and r.get('outcome') == 'timeout' and r.get('verifiedClear') is False
            and r.get('integrity') == 'ok' and r.get('checkpoint') == 'current'
            and r.get('status') == 'supervisor_closed'
            and code == close.get('code') == s.get('botExit') == 2
            and type(s.get('paperExit')) is int and s['paperExit'] in (0, 143)
            and s.get('cleanLogin') is True and s.get('emptySpawn') is True
            and not any(s.get(k) for k in ('invalid', 'proof', 'captureError', 'storageError'))
            and row.get('reason') == 'timeout' and row.get('clear') is False
            and type(row.get('deaths')) is int and row['deaths'] == 0
            and type(row.get('commandsBlocked')) is int and row['commandsBlocked'] == 0
            and 'portal_metal' not in row
            and close.get('matched') is True and close.get('reason') == 'bot.closed'
            and close.get('result') == 'timeout' and close.get('portal_metal') == tag):
        return 'PORTAL_METAL=' + tag


def projectile_summary(report, code, enabled=False):
    if enabled is not True:
        return
    s = report.get("state")
    if type(s) is not dict:
        return
    close = s.get("close")
    row = s.get("observedResult")
    meta = report.get("projectile_meta")
    if (type(meta) is not dict or set(meta) != {"projectile", "prior_guard"}
            or type(close) is not dict or type(row) is not dict
            or close.get("projectile_meta") != meta or "projectile_meta" in row
            or s.get("projectileOptIn") is not True
            or s.get("source") != SOURCE or s.get("runner") != RUNNER or s.get("journal") != JOURNAL
            or s.get("budgetMs") != GAME_BUDGET_MS or s.get("paperExit") not in (0, 143)
            or s.get("cleanLogin") is not True or s.get("emptySpawn") is not True
            or report.get("integrity") != "ok" or report.get("checkpoint") != "current"
            or report.get("status") != "supervisor_closed" or report.get("verifiedClear") is not False
            or code != 2 or s.get("proof") or s.get("captureError") or s.get("storageError")):
        return
    try:
        if fatal_summary(report) != "FATAL=projectile,guard,move":
            return
    except (ValueError, KeyError, TypeError):
        return
    kind, guard = meta["projectile"], meta["prior_guard"]
    if (type(kind) is str and kind in ("arrow", "trident", "fireball")
            and type(guard) is str and guard in ("emergency", "recovery", "unknown")):
        return "PROJECTILE_META=" + kind + "," + guard


def verdict(root, env, code, projectile_enabled=False):
    audit = audit_dir(root)
    require(audit is not None)
    # This is the kit's npm run recover entry point, without the npm wrapper.
    res = sp.run(["node", "agent/hardcore-journal.mjs", audit], cwd=root, env=env,
                 stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.DEVNULL, timeout=12, close_fds=True)
    if res.returncode:
        return 25
    r = json.loads(res.stdout)
    state = r["state"]
    require(r["integrity"] == "ok" and r["checkpoint"] == "current" and
            r["status"] == "supervisor_closed" and state["source"] == SOURCE and
            state["budgetMs"] == GAME_BUDGET_MS and state["close"]["code"] == code)
    result = r["outcome"]
    if result == "error":
        require(code == 2 and r["verifiedClear"] is False and state["close"]["matched"] is True
                and state["close"]["reason"] == "bot.closed" and state["close"]["result"] == "error")
        emit(failure_summary(state))
    if result in ("verified_credits", "death", "timeout"):
        win = result == "verified_credits"
        require(r["verifiedClear"] is win and code == (0 if win else 2) and
                state["cleanLogin"] is True and state["emptySpawn"] is True and
                state["observedResult"]["commandsBlocked"] == 0)
    if result == "death":
        emit(fatal_summary(r))
        projectile = projectile_summary(r, code, projectile_enabled)
        if projectile:
            emit(projectile)
    if result == "timeout":
        emit(stall_summary(r))
        metal = portal_summary(r, code)
        if metal:
            emit(metal)
    return {"verified_credits": 0, "death": 20, "timeout": 21, "invalid": 22,
            "interrupted": 23, "infrastructure_error": 24, "error": 26}.get(result, 25)


def deadline(*_):
    raise TimeoutError()


def main():
    if not approved():
        return 10
    projectile_enabled = os.getenv("MC_D20_PROJECTILE") == "reviewed-closed-death"
    signal.signal(signal.SIGTERM, deadline)
    signal.signal(signal.SIGALRM, deadline)
    signal.alarm(180)
    os.umask(0o077)
    stage = 11
    try:
        validate(ROOT)
        with tempfile.TemporaryDirectory(prefix="diagnostic-") as tmpname:
            tmp = Path(tmpname)
            root = shutil.copytree(ROOT, tmp / "kit")
            env = child_env(tmp)
            stage = 12
            java = Path(os.environ["JAVA_HOME_21_X64"]) / "bin/java"
            require(java.is_absolute())
            require(re.search(rb'version "21[.+"]', invoke([java, "-version"], root, env, 10)))
            require(invoke(["node", "--version"], root, env, 10).startswith(b"v24."))
            stage = 13
            invoke(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--no-progress",
                    "--registry=https://registry.npmjs.org/", "--fetch-retries=0", "--fetch-timeout=20000"],
                   root / "agent", env, 105, False)
            stage = 14
            paper(tmp / "paper.jar")
            stage = 15
            fetch(VANILLA, tmp / "vanilla.jar", 51627615, MOJANG)
            stage = 16
            require(approved())
            marker = tmp / "eula.txt"
            marker.write_text("eula=true\n", encoding="ascii")
            signal.alarm(0)
            emit("READY")
            stage = 17
            # Same command as npm start. No shell, server console or manual inputs.
            code = monitor(["node", "agent/run-hardcore.mjs", "--java", java,
                            "--paper", tmp / "paper.jar", "--mojang", tmp / "vanilla.jar",
                            "--eula", marker, "--minutes", str(GAME_MINUTES), "--diagnose-portal-metal"] +
                           (["--diagnose-projectile"] if projectile_enabled else []), root, env)
            stage = 18
            return verdict(root, env, code, projectile_enabled)
    except TimeoutError:
        return 124
    except Exception:
        return stage
    finally:
        signal.alarm(0)


if __name__ == "__main__":
    raise SystemExit(main())
