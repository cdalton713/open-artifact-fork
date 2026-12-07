"""A page's model round (``sample.create``) in the plugin, with Hermes's ``ctx.llm`` faked: no model is ever called.
One line per case on stdout; the first failure exits non-zero.

  caps        caps.sample (one tier, nothing else) and the handler only where the ctx has ``llm``
  messages    the round's system text and turns, nothing of a session; tool turns as text; one role at a time
  answer      text, stop "end", the model Hermes names, usage; max_tokens, timeout and purpose passed on
  model       a named model only when Hermes grants llm.model_override; its trust gate falls back to the active model
  refusals    rate limit, rejected sign-in or key, context overflow, no provider, as Hermes's process and its plugin
              host raise them; anything else a failed round; images refused
  wire        a refusal leaves bridge.py with its code as data.code

With ``--serve`` it is instead a plugin over the real ``open-artifacts harness --stdio`` (OPEN_ARTIFACTS_CLI and
OPEN_ARTIFACTS_HOME from the caller), answering rounds with a fake ``ctx.llm`` until stdin ends.
"""
import importlib.util
import io
import json
import sys
import tempfile
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent.parent


def load():
    spec = importlib.util.spec_from_file_location("open_artifacts_hermes", PLUGIN / "__init__.py",
                                                  submodule_search_locations=[str(PLUGIN)])
    module = importlib.util.module_from_spec(spec)
    sys.modules["open_artifacts_hermes"] = module
    spec.loader.exec_module(module)
    return module


m = load()
bridge_module = sys.modules[m.Bridge.__module__]


def say(*words):
    print(*words, flush=True)


def fail(message):
    say("FAIL", message)
    sys.exit(1)


def check(ok, message):
    if not ok:
        fail(message)


# Exceptions shaped as Hermes's providers raise them (the OpenAI SDK's classes carry status_code).
class AuthenticationError(Exception):
    status_code = 401


class RateLimitError(Exception):
    status_code = 429


class BadRequestError(Exception):
    status_code = 400


class AuxiliaryClientUnavailable(RuntimeError):
    pass


class PluginHostError(RuntimeError):
    """As Hermes's plugin host re-raises a provider error: the class name kept, the status lost."""

    def __init__(self, type_name, message):
        super().__init__(f"{type_name}: {message}")
        self.type_name = type_name


class Usage:
    def __init__(self, i, o):
        self.input_tokens, self.output_tokens = i, o


class Result:
    def __init__(self, text, model, usage):
        self.text, self.model, self.usage, self.provider = text, model, usage, "openrouter"


class FakeLlm:
    """``ctx.llm``: records each ``complete`` call and answers it with ``reply(messages, kwargs)``."""

    def __init__(self, reply):
        self.calls, self.reply = [], reply

    def complete(self, messages, **kwargs):
        self.calls.append({"messages": messages, **kwargs})
        return self.reply(messages, kwargs)


class Ctx:
    def __init__(self, llm, granted=None):
        self.llm = llm
        if granted is not None:
            self.has_capability = lambda capability: capability in granted


def adapter(ctx):
    return m.Adapter(ctx, data_dir=tempfile.mkdtemp(prefix="oa-hermes-sample-"))


def refused(a, params):
    try:
        a.on_sample(params)
    except m.HostRefusal as error:
        return error.code
    except Exception as error:  # noqa: BLE001
        return "error:" + type(error).__name__
    return None


def cases():
    echo = lambda messages, kw: Result("Hello", "anthropic/claude-sonnet", Usage(12, 3))

    # caps
    plain = m.Adapter(object(), data_dir=tempfile.mkdtemp())
    check("sample" not in plain.bridge._hello["caps"] and "sample.create" not in plain.bridge._handlers,
          "caps: declared without ctx.llm")
    a = adapter(Ctx(FakeLlm(echo)))
    check(a.bridge._hello["caps"]["sample"] == {"tiers": ["default"]}, "caps: %r" % a.bridge._hello["caps"].get("sample"))
    check(a.bridge._handlers.get("sample.create") == a.on_sample, "caps: no handler")
    say("caps ok")

    # messages
    llm = FakeLlm(echo)
    a = adapter(Ctx(llm))
    a.on_sample({"id": "r1", "session": "agent:main:x", "system": "SYS", "tier": "default", "maxOutputTokens": 500,
                 "turns": [{"role": "user", "content": "one"}, {"role": "user", "content": "two"},
                           {"role": "assistant", "content": "a", "toolCalls": [{"id": "t1", "name": "f", "input": {}}]},
                           {"role": "tool", "results": [{"id": "t1", "content": "42"}]}]})
    sent = llm.calls[0]["messages"]
    check(sent == [{"role": "system", "content": "SYS"}, {"role": "user", "content": "one\n\ntwo"},
                   {"role": "assistant", "content": "a"}, {"role": "user", "content": "[tool result t1]\n42"}],
          "messages: %r" % sent)
    say("messages ok")

    # answer
    llm = FakeLlm(echo)
    a = adapter(Ctx(llm))
    answer = a.on_sample({"id": "r2", "system": "", "turns": [{"role": "user", "content": "hi"}], "tier": "quick",
                          "maxOutputTokens": 900})
    check(answer == {"text": "Hello", "stop": "end", "model": "anthropic/claude-sonnet",
                     "usage": {"input": 12, "output": 3}}, "answer: %r" % answer)
    call = llm.calls[0]
    check(call["messages"] == [{"role": "user", "content": "hi"}], "answer: system sent though empty")
    check(call["max_tokens"] == 900 and call["timeout"] == m.SAMPLE_TIMEOUT_S and call["purpose"] == m.SAMPLE_PURPOSE
          and "model" not in call, "answer: kwargs %r" % call)
    # A record from Hermes's plugin host (dict-like), no usage, the placeholder model name.
    a = adapter(Ctx(FakeLlm(lambda *_: {"text": "x", "model": "default", "usage": {"input_tokens": 0, "output_tokens": 0}})))
    answer = a.on_sample({"id": "r3", "turns": [{"role": "user", "content": "hi"}]})
    check(answer == {"text": "x", "stop": "end"}, "answer: record %r" % answer)
    say("answer ok")

    # model
    round_ = {"id": "r4", "turns": [{"role": "user", "content": "hi"}], "model": "gpt-9"}
    llm = FakeLlm(echo)
    adapter(Ctx(llm, granted=set())).on_sample(round_)
    check([c.get("model") for c in llm.calls] == [None], "model: asked without the grant %r" % llm.calls)
    llm = FakeLlm(echo)
    adapter(Ctx(llm, granted={"llm.model_override"})).on_sample(round_)
    check([c.get("model") for c in llm.calls] == ["gpt-9"], "model: not asked with the grant %r" % llm.calls)

    def gate(messages, kw):
        if kw.get("model"):
            raise PermissionError("Plugin 'open-artifacts' cannot override the model")
        return Result("ok", "main", None)
    llm = FakeLlm(gate)
    answer = adapter(Ctx(llm)).on_sample(round_)  # no has_capability: Hermes's gate decides
    check([c.get("model") for c in llm.calls] == ["gpt-9", None] and answer["text"] == "ok", "model: gate %r" % llm.calls)
    say("model ok")

    # refusals
    def raising(error):
        def reply(*_):
            raise error
        return adapter(Ctx(FakeLlm(reply)))
    hi = {"id": "r5", "turns": [{"role": "user", "content": "hi"}]}
    table = [
        (RateLimitError("Too many requests"), "rate_limited"),
        (PluginHostError("RateLimitError", "slow down"), "rate_limited"),
        (AuthenticationError("Incorrect API key provided"), "session_expired"),
        (PluginHostError("AuthenticationError", "invalid x-api-key"), "session_expired"),
        (RuntimeError("Codex token expired: sign in again with hermes auth"), "session_expired"),
        (BadRequestError("This model's maximum context length is 8192 tokens"), "prompt_too_large"),
        (PluginHostError("BadRequestError", "prompt is too long: 250000 tokens > 200000 maximum"), "prompt_too_large"),
        (AuxiliaryClientUnavailable("No LLM provider configured for task=None provider=auto. Run: hermes setup"),
         "unavailable"),
        (TimeoutError("Auxiliary call timed out after 280s"), "error:RuntimeError"),
        (BadRequestError("Invalid value for temperature"), "error:RuntimeError"),
    ]
    for error, code in table:
        got = refused(raising(error), hi)
        check(got == code, "refusals: %s(%s) -> %s, not %s" % (type(error).__name__, error, got, code))
    got = refused(adapter(Ctx(FakeLlm(echo))), {"id": "r6", "turns": [
        {"role": "user", "content": "look", "images": [{"mediaType": "image/png", "data": "AA=="}]}]})
    check(got == "unavailable", "refusals: images -> %s" % got)
    say("refusals ok")

    # wire
    class Pipe:
        def __init__(self):
            self.stdin = io.StringIO()

    b = bridge_module.Bridge("x", {}, {"sample.create": lambda p: (_ for _ in ()).throw(
        m.HostRefusal("session_expired", "sign in"))}, lambda *_: None)
    proc = Pipe()
    b._answer(proc, {"id": "d1", "method": "sample.create", "params": {}})
    sent = json.loads(proc.stdin.getvalue())
    check(sent["id"] == "d1" and sent["error"]["data"] == {"code": "session_expired", "message": "sign in"},
          "wire: %r" % sent)
    b = bridge_module.Bridge("x", {}, {"sample.create": lambda p: 1 / 0}, lambda *_: None)
    proc = Pipe()
    b._answer(proc, {"id": "d2", "method": "sample.create", "params": {}})
    check(json.loads(proc.stdin.getvalue())["error"]["data"]["code"] == "error", "wire: a plain failure")
    say("wire ok")


def serve():
    """The plugin over the real stdio bridge. The fake model answers by the last user turn: ``auth`` and ``overflow``
    raise as a provider would; anything else is echoed back with the messages it got."""
    def reply(messages, kw):
        last = messages[-1]["content"]
        if last == "auth":
            raise AuthenticationError("Error code: 401 - invalid api key")
        if last == "overflow":
            raise BadRequestError("Error code: 400 - This model's maximum context length is 8192 tokens")
        return Result(json.dumps({"messages": messages, "max_tokens": kw.get("max_tokens")}), "fake/model", Usage(5, 2))

    a = adapter(Ctx(FakeLlm(reply)))
    a.start_bridge()
    say("ready")
    sys.stdin.read()  # until the caller ends the test
    a.stop()


if __name__ == "__main__":
    if "--serve" in sys.argv:
        serve()
    else:
        cases()
