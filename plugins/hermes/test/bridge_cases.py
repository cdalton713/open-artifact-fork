"""bridge.py on its own, without a daemon. One line per case on stdout; the first failure exits non-zero.

  stale-exit  an old bridge process that ends fails only the requests sent to it, not its replacement's
  stuck-write a child that stops reading its stdin: a write gives up within its deadline and the child is killed
  tree-kill   (Windows) killing a bridge started through the shell ends the bridge too, but not the daemon
  legacy-home the daemon's pid is read from the home before 0.23 (its variable, or the folder while it is not a link)
"""
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

spec = importlib.util.spec_from_file_location("oa_bridge", Path(__file__).resolve().parent.parent / "bridge.py")
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


def fail(message):
    print("FAIL", message, flush=True)
    sys.exit(1)


class Ended:
    """A process whose stdout is at its end."""
    stdout = iter(())

    def poll(self):
        return 0


notices = []
b = bridge.Bridge("x", {}, {}, lambda method, params: notices.append(method))
old, new = Ended(), object()
b._proc = new
b._pending["h1"] = {"done": threading.Event(), "proc": old}
replacement = {"done": threading.Event(), "proc": new}
b._pending["h2"] = replacement
b._read(old)
if "h1" in b._pending or "h2" not in b._pending or replacement["done"].is_set() or "bridge.exited" in notices:
    fail("stale-exit: %s %s" % (sorted(b._pending), notices))
print("stale-exit ok", flush=True)

child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, text=True, bufsize=1)
started = time.time()
try:
    b._send(child, {"id": "h3", "method": "x", "params": {"big": "x" * (4 << 20)}}, 1.0)
    fail("stuck-write: the write went through")
except (BrokenPipeError, OSError, ValueError):
    pass
took = time.time() - started
child.wait(5)
if took > 10 or child.poll() is None:
    fail("stuck-write: %.1fs, child alive=%s" % (took, child.poll() is None))
print("stuck-write ok", flush=True)


def legacy_home():
    user = Path(tempfile.mkdtemp(prefix="oa-hermes-legacy-"))
    try:
        env = {"HOME": str(user), "USERPROFILE": str(user)}
        old = user / ".agents" / "open-artifact"
        new = user / ".agents" / "open-artifacts"
        old.mkdir(parents=True)
        (old / "daemon.json").write_text(json.dumps({"pid": 4242}), encoding="utf-8")
        if bridge._daemon_pid(env) != 4242:
            fail("legacy-home: the old home was not read")
        named = user / "named"
        named.mkdir()
        (named / "daemon.json").write_text(json.dumps({"pid": 77}), encoding="utf-8")
        if bridge._daemon_pid({**env, "OPEN_ARTIFACT_HOME": str(named)}) != 77:
            fail("legacy-home: OPEN_ARTIFACT_HOME was not read")
        if bridge._daemon_pid({**env, "OPEN_ARTIFACTS_HOME": str(new), "OPEN_ARTIFACT_HOME": str(named)}) is not None:
            fail("legacy-home: OPEN_ARTIFACTS_HOME did not come first")
        if os.name != "nt":  # a link needs a privilege there; the daemon leaves a junction, covered by its own tests
            old.rename(new)
            old.symlink_to(new, target_is_directory=True)
            (new / "daemon.json").write_text(json.dumps({"pid": 99}), encoding="utf-8")
            if bridge._daemon_pid(env) != 99:
                fail("legacy-home: the new home was not read once the old one is a link")
    finally:
        shutil.rmtree(user, ignore_errors=True)
    print("legacy-home ok", flush=True)


legacy_home()


def tree_kill():
    """Windows: the bridge started through the shell (cmd -> bridge -> daemon). Killing it ends the bridge below the
    shell and spares the daemon named in daemon.json. The stand-ins also end once their flag file is gone."""
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype, kernel.OpenProcess.argtypes = wintypes.HANDLE, [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.TerminateProcess.restype, kernel.TerminateProcess.argtypes = wintypes.BOOL, [wintypes.HANDLE, wintypes.UINT]
    kernel.CloseHandle.restype, kernel.CloseHandle.argtypes = wintypes.BOOL, [wintypes.HANDLE]
    synchronize_terminate = 0x00100000 | 0x0001

    home = Path(tempfile.mkdtemp(prefix="oa-tree-"))
    flag = home / "running"
    flag.write_text("")
    wait = "import os, time\ndeadline = time.time() + 60\nwhile os.path.exists(%r) and time.time() < deadline:\n" \
           "    time.sleep(0.2)\n" % str(flag)
    (home / "daemon.py").write_text(wait)
    (home / "bridge.py").write_text(
        "import os, subprocess, sys\nprint(os.getpid(), flush=True)\n"
        "daemon = subprocess.Popen([sys.executable, %r], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, "
        "stderr=subprocess.DEVNULL)\nprint(daemon.pid, flush=True)\n" % str(home / "daemon.py") + wait)
    line = subprocess.list2cmdline([sys.executable, str(home / "bridge.py")])
    shell = subprocess.Popen('cmd /s /c "%s"' % line, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    handles = []
    try:
        pids = [int(shell.stdout.readline()), int(shell.stdout.readline())]
        handles = [kernel.OpenProcess(synchronize_terminate, False, pid) for pid in pids]
        if not all(handles):
            fail("tree-kill: cannot open the stand-ins %s" % pids)
        (home / "daemon.json").write_text(json.dumps({"pid": pids[1]}))
        bridge.Bridge("x", {}, {}, lambda method, params: None,
                      env={**os.environ, "OPEN_ARTIFACTS_HOME": str(home)})._kill(shell)
        if kernel.WaitForSingleObject(handles[0], 5000) != 0:
            fail("tree-kill: the bridge below the shell is still running")
        if kernel.WaitForSingleObject(handles[1], 0) == 0:
            fail("tree-kill: the daemon was ended")
        shell.wait(5)
    finally:
        for handle in handles:
            if handle:
                kernel.TerminateProcess(handle, 1)
                kernel.CloseHandle(handle)
        try:
            shell.kill()
        except OSError:
            pass
        flag.unlink(missing_ok=True)
        time.sleep(0.5)
        shutil.rmtree(home, ignore_errors=True)
    print("tree-kill ok", flush=True)


if os.name == "nt":
    tree_kill()
