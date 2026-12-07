"""JSON-RPC 2.0 over `open-artifacts harness --stdio`: one JSON object per line, both ways.

The host (this plugin) sends requests with ids "h1", "h2", ... and waits for their answers. The bridge sends its own
requests (`wake.deliver`, ids "d1", "d2", ...), answered here on a thread each, and notifications (`bridge.state`,
`bridge.reattached`, `event`). The bridge reconnects to the daemon by itself (starting it again when needed) and
attaches our sessions again; when the bridge process itself ends, :class:`Bridge` starts a new one on the next call.

Standard library only. stdout carries protocol only; stderr is the bridge's log and is drained to ``logging``.
"""
from __future__ import annotations

import itertools
import json
import logging
import os
import shlex
import shutil
import subprocess
import threading
from typing import Any, Callable, Optional

logger = logging.getLogger("open_artifacts.bridge")


def split_command(line: str) -> list[str]:
    """A command line as its words. On Windows a backslash is a path separator, not an escape."""
    if os.name != "nt":
        return shlex.split(line)
    lexer = shlex.shlex(line, posix=True)
    lexer.whitespace_split = True
    lexer.escape = ""
    lexer.commenters = ""
    return list(lexer)


def kill_bridge(proc: subprocess.Popen, env: Optional[dict] = None) -> None:
    """Ends the bridge child; never raises. On Windows the child is usually npm's command shim (`cmd.exe`), and the
    bridge is a `node` below it that `proc.kill()` alone leaves running, holding the other end of the pipe. So there
    the processes below the child end too, except the daemon (the ``pid`` in ``daemon.json`` of the home in ``env``)
    and what it started: the daemon is shared and outlives the bridge, as it does elsewhere."""
    if os.name == "nt":
        try:
            _end_windows_tree(proc, _daemon_pid(os.environ if env is None else env))
            return
        except Exception:  # noqa: BLE001 — the child alone, as elsewhere
            pass
    try:
        proc.kill()
    except OSError:
        pass


def _is_junction(path: str) -> bool:
    """A Windows junction (the link the daemon leaves there; ``os.path.islink`` does not count one before Python 3.12)."""
    check = getattr(os.path, "isjunction", None)
    if check:
        return check(path)
    try:
        return bool(getattr(os.lstat(path), "st_file_attributes", 0) & 0x400)  # FILE_ATTRIBUTE_REPARSE_POINT
    except OSError:
        return False


def _daemon_pid(env: dict) -> Optional[int]:
    """The daemon's process id from ``<home>/daemon.json``: the home is ``$OPEN_ARTIFACTS_HOME`` (or its name before
    0.23, ``$OPEN_ARTIFACT_HOME``), else ``~/.agents/open-artifacts``, or the home before 0.23,
    ``~/.agents/open-artifact``, while that is a folder and not the link the daemon leaves once it has moved it (a
    leading ``~`` is the home folder). ``None`` when the file cannot be read."""
    path = env.get("OPEN_ARTIFACTS_HOME") or env.get("OPEN_ARTIFACT_HOME")
    folder = env.get("USERPROFILE" if os.name == "nt" else "HOME") or os.path.expanduser("~")
    if not path:
        legacy = os.path.join(folder, ".agents", "open-artifact")
        path = legacy if os.path.isdir(legacy) and not os.path.islink(legacy) and not _is_junction(legacy) else "~/.agents/open-artifacts"
    if path == "~":
        path = folder
    elif path.startswith("~/"):
        path = os.path.join(folder, path[2:])
    try:
        with open(os.path.join(os.path.abspath(path), "daemon.json"), encoding="utf-8") as file:
            pid = json.load(file).get("pid")
    except (OSError, ValueError, AttributeError):
        return None
    return pid if isinstance(pid, int) else None


def _end_windows_tree(proc: subprocess.Popen, spare: Optional[int]) -> None:
    """Ends ``proc``, then every process below it but ``spare`` and its own. A process id can be reused, so a process
    counts as a child only when it was created at or after its recorded parent."""
    import ctypes
    from ctypes import wintypes

    class ProcessEntry(ctypes.Structure):  # PROCESSENTRY32W
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD),
                    ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD),
                    ("pcPriClassBase", wintypes.LONG), ("dwFlags", wintypes.DWORD),
                    ("szExeFile", wintypes.WCHAR * 260)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    handle, dword, boolean, filetime = wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL, ctypes.POINTER(wintypes.FILETIME)
    for name, restype, argtypes in (
            ("CreateToolhelp32Snapshot", handle, [dword, dword]),
            ("Process32FirstW", boolean, [handle, ctypes.POINTER(ProcessEntry)]),
            ("Process32NextW", boolean, [handle, ctypes.POINTER(ProcessEntry)]),
            ("OpenProcess", handle, [dword, boolean, dword]),
            ("GetProcessTimes", boolean, [handle, filetime, filetime, filetime, filetime]),
            ("TerminateProcess", boolean, [handle, wintypes.UINT]),
            ("CloseHandle", boolean, [handle])):
        function = getattr(kernel, name)
        function.restype, function.argtypes = restype, argtypes
    query, terminate = 0x1000, 0x0001  # PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE

    def created(process) -> Optional[int]:
        times = [wintypes.FILETIME() for _ in range(4)]
        if not kernel.GetProcessTimes(process, *(ctypes.byref(t) for t in times)):
            return None
        return times[0].dwHighDateTime << 32 | times[0].dwLowDateTime

    # The child's creation time first: Popen holds a handle to it, so its id is not reused while we look.
    root = kernel.OpenProcess(query, False, proc.pid)
    if not root:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        born = created(root)
    finally:
        kernel.CloseHandle(root)
    if born is None:
        raise ctypes.WinError(ctypes.get_last_error())
    proc.kill()  # first, so a launcher starts nothing new; its children still name it as their parent

    snapshot = kernel.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS
    if not snapshot or snapshot == ctypes.c_void_p(-1).value:  # NULL or INVALID_HANDLE_VALUE
        raise ctypes.WinError(ctypes.get_last_error())
    children: dict[int, list[int]] = {}
    try:
        entry = ProcessEntry()
        entry.dwSize = ctypes.sizeof(ProcessEntry)
        if not kernel.Process32FirstW(snapshot, ctypes.byref(entry)):
            raise ctypes.WinError(ctypes.get_last_error())
        while True:
            if entry.th32ProcessID != entry.th32ParentProcessID:
                children.setdefault(entry.th32ParentProcessID, []).append(entry.th32ProcessID)
            if not kernel.Process32NextW(snapshot, ctypes.byref(entry)):
                break
    finally:
        kernel.CloseHandle(snapshot)

    found, seen, todo = [], {proc.pid}, [(proc.pid, born)]
    try:
        while todo:
            parent, parent_born = todo.pop(0)
            for pid in children.get(parent, ()):
                if pid in seen or pid == spare:
                    continue
                process = kernel.OpenProcess(query | terminate, False, pid)
                if not process:
                    continue
                when = created(process)
                if when is None or when < parent_born:
                    kernel.CloseHandle(process)
                    continue
                seen.add(pid)
                found.append(process)
                todo.append((pid, when))
        for process in found:
            kernel.TerminateProcess(process, 1)
    finally:
        for process in found:
            kernel.CloseHandle(process)


class RpcError(Exception):
    """An error answer. ``code`` is Open Artifacts' word for it (``not_granted``, ``invalid_argument``, ...)."""

    def __init__(self, error: dict):
        data = error.get("data") or {}
        super().__init__(data.get("message") or error.get("message") or "error")
        self.code = data.get("code") or str(error.get("code"))
        self.fix = data.get("fix")


class BridgeGone(RpcError):
    pass


class HostRefusal(Exception):
    """Raised by a handler to refuse the bridge's request for a reason the daemon knows: the answer's ``data.code`` is
    ``code`` (``rate_limited``, ``unavailable``, ``session_expired``, ...), not the generic ``error``."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class Bridge:
    """One `open-artifacts harness --stdio` child and the conversation over its stdin/stdout.

    ``handlers`` answer the bridge's requests (method -> fn(params) -> result); ``on_notify(method, params)`` gets its
    notifications. ``hello`` is sent by :meth:`start`; a second start after the child ended sends it again.
    """

    def __init__(self, harness: str, hello: dict, handlers: dict[str, Callable[[dict], Any]],
                 on_notify: Callable[[str, dict], None], cli: Optional[str | list[str]] = None,
                 env: Optional[dict] = None):
        self.harness = harness
        self._hello = hello
        self._handlers = handlers
        self._on_notify = on_notify
        self._cli = cli
        self._env = env
        self._ids = itertools.count(1)
        self._pending: dict[str, dict] = {}
        self._lock = threading.Lock()
        self._write = threading.Lock()
        self._start_lock = threading.Lock()
        self._proc: Optional[subprocess.Popen] = None
        self.hello_result: Optional[dict] = None
        self.connected = threading.Event()

    # ---- lifecycle ----

    def command(self) -> list[str]:
        if isinstance(self._cli, str):
            base = split_command(self._cli)  # OPEN_ARTIFACTS_CLI: a command line
            if base and os.name == "nt":
                # Windows starts only a program it is given the file of: `npx` is found as npx.cmd by the PATH search.
                base[0] = shutil.which(base[0]) or base[0]
        elif self._cli:
            base = list(self._cli)  # the runtime the plugin folder carries: [node, script]
        else:
            base = [shutil.which("open-artifacts") or "open-artifacts"]
        return base + ["harness", "--stdio", "--harness", self.harness]

    @property
    def alive(self) -> bool:
        return self._proc is not None and self._proc.poll() is None and self.hello_result is not None

    def start(self, timeout: float = 30.0) -> dict:
        """Starts the child (if it is not running) and says hello. Returns hello's result."""
        with self._start_lock:
            if self.alive:
                return self.hello_result  # type: ignore[return-value]
            self.hello_result = None
            proc = subprocess.Popen(
                self.command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8", bufsize=1, env=self._env,
            )
            self._proc = proc
            threading.Thread(target=self._read, args=(proc,), name="open-artifacts-bridge-read", daemon=True).start()
            threading.Thread(target=self._drain_stderr, args=(proc,), name="open-artifacts-bridge-log", daemon=True).start()
            try:
                self.hello_result = self._request_on(proc, "hello", self._hello, timeout)
            except Exception:
                self._kill(proc)
                raise
            logger.info("open-artifacts: bridge up (daemon %s, pid %s)", self.hello_result.get("daemon"), proc.pid)
            return self.hello_result

    def close(self) -> None:
        proc, self._proc = self._proc, None
        if proc is None:
            return
        try:
            proc.stdin.close()  # the bridge ends when its stdin ends; the daemon keeps running
        except (BrokenPipeError, OSError, ValueError):
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self._kill(proc)

    def _kill(self, proc: subprocess.Popen) -> None:
        kill_bridge(proc, self._env)

    @property
    def features(self) -> list[str]:
        return list((self.hello_result or {}).get("features") or [])

    # ---- requests ----

    def request(self, method: str, params: Optional[dict] = None, timeout: float = 60.0) -> Any:
        """Sends a request (starting the bridge when needed) and returns its result; raises :class:`RpcError`."""
        if not self.alive:
            self.start()
        return self._request_on(self._proc, method, params or {}, timeout)  # type: ignore[arg-type]

    def notify_async(self, method: str, params: dict, timeout: float = 15.0) -> None:
        """Fire-and-forget request (status updates, wrote reports); failures are logged at debug."""
        if not self.alive:
            return

        def run():
            try:
                self.request(method, params, timeout)
            except Exception as exc:  # noqa: BLE001
                logger.debug("open-artifacts: %s failed: %s", method, exc)
        threading.Thread(target=run, name="open-artifacts-async", daemon=True).start()

    def _request_on(self, proc: subprocess.Popen, method: str, params: dict, timeout: float) -> Any:
        rid = "h%d" % next(self._ids)
        waiter: dict = {"done": threading.Event(), "proc": proc}
        with self._lock:
            self._pending[rid] = waiter
        try:
            self._send(proc, {"id": rid, "method": method, "params": params}, timeout)
        except (BrokenPipeError, OSError, ValueError) as exc:
            with self._lock:
                self._pending.pop(rid, None)
            raise BridgeGone({"message": f"the bridge is gone: {exc}", "data": {"code": "disconnected"}}) from exc
        if not waiter["done"].wait(timeout):
            with self._lock:
                self._pending.pop(rid, None)
            raise TimeoutError("%s: no answer in %d s" % (method, timeout))
        if "error" in waiter:
            cls = BridgeGone if (waiter["error"].get("data") or {}).get("code") == "disconnected" else RpcError
            raise cls(waiter["error"])
        return waiter.get("result")

    def _send(self, proc: subprocess.Popen, message: dict, timeout: float = 30.0) -> None:
        """Writes one line. A child that stops reading its stdin would block the write for good: past ``timeout`` it
        is killed, which fails this write and every request waiting on it (the next call starts a new bridge)."""
        line = json.dumps(dict(jsonrpc="2.0", **message), ensure_ascii=False, separators=(",", ":"))
        if not self._write.acquire(timeout=timeout):
            self._kill(proc)
            raise BrokenPipeError("the bridge did not take a write in %d s" % timeout)
        watchdog = threading.Timer(timeout, self._kill, args=(proc,))
        watchdog.daemon = True
        watchdog.start()
        try:
            proc.stdin.write(line + "\n")
            proc.stdin.flush()
        finally:
            watchdog.cancel()
            self._write.release()

    # ---- reading ----

    def _drain_stderr(self, proc: subprocess.Popen) -> None:
        for line in proc.stderr:
            line = line.rstrip()
            if line:
                logger.debug("open-artifacts bridge: %s", line[:500])

    def _read(self, proc: subprocess.Popen) -> None:
        for line in proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except ValueError:
                logger.warning("open-artifacts: not JSON from the bridge: %s", line[:200])
                continue
            if "method" in message:
                if message.get("id") is not None:
                    threading.Thread(target=self._answer, args=(proc, message), name="open-artifacts-answer",
                                     daemon=True).start()
                else:
                    method, params = message["method"], message.get("params") or {}
                    if method == "bridge.state":
                        (self.connected.set if params.get("state") == "connected" else self.connected.clear)()
                    try:
                        self._on_notify(method, params)
                    except Exception:  # noqa: BLE001
                        logger.exception("open-artifacts: notification %s failed", method)
                continue
            with self._lock:
                waiter = self._pending.pop(str(message.get("id")), None)
            if waiter is None:
                continue
            if "error" in message:
                waiter["error"] = message["error"]
            else:
                waiter["result"] = message.get("result")
            waiter["done"].set()
        # stdout ended: this bridge is gone; nothing waiting on it will be answered.
        if self._proc is proc:
            self.connected.clear()
            self.hello_result = None
        # Only what was sent to this process: a new one may already be up, with requests of its own.
        with self._lock:
            for rid, waiter in list(self._pending.items()):
                if waiter.get("proc") is not proc:
                    continue
                waiter["error"] = {"code": -32000, "message": "the bridge ended", "data": {"code": "disconnected"}}
                waiter["done"].set()
                del self._pending[rid]
        logger.info("open-artifacts: bridge process ended (exit %s)", proc.poll())
        if self._proc is not proc:
            return  # an old process: the new one's sessions are attached and stay so
        try:
            self._on_notify("bridge.exited", {"code": proc.poll()})
        except Exception:  # noqa: BLE001
            logger.exception("open-artifacts: bridge.exited handler failed")

    def _answer(self, proc: subprocess.Popen, message: dict) -> None:
        method = message["method"]
        handler = self._handlers.get(method)
        try:
            if handler is None:
                raise LookupError("this host does not answer %s" % method)
            result = handler(message.get("params") or {})
            self._send(proc, {"id": message["id"], "result": result})
        except Exception as error:  # noqa: BLE001 — the bridge gets an error answer instead
            code = error.code if isinstance(error, HostRefusal) else "error"
            (logger.info if isinstance(error, HostRefusal) else logger.warning)(
                "open-artifacts: answering %s failed (%s): %s", method, code, error)
            try:
                self._send(proc, {"id": message["id"], "error": {
                    "code": -32000, "message": str(error), "data": {"code": code, "message": str(error)}}})
            except Exception:  # noqa: BLE001
                pass
