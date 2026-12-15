#!/usr/bin/env python3
# One usage reading (usage.jh): argv[1] is the backend. Prints one Usage JSON
# value and exits 0; a failed reading is logged_in false with an error, never
# a failed step. An error never holds a credential value or the name of the
# variable that holds it.
import datetime
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request

CREDENTIALS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CURSOR_API_KEY", "OPENAI_API_KEY"]
MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def env(key):
    return os.environ.get(key) or ""


def scrub(text):
    for key in CREDENTIALS:
        if env(key):
            text = text.replace(env(key), "***")
        text = text.replace(key, "the credential")
    return text


def out(backend, reading):
    if "error" in reading:
        reading["error"] = scrub(reading["error"])
    print(json.dumps({"backend": backend, **reading}))
    sys.exit(0)


def limit(default):
    try:
        return float(env("JAIPH_USAGE_TIMEOUT") or default)
    except ValueError:
        return default


# Runs a shell command with only `keep` of the credentials in its env.
# Returns (exit code, stdout, stderr), or None on a timeout.
def run(command, seconds, keep):
    child = {k: v for k, v in os.environ.items() if k not in CREDENTIALS or (k in keep and v)}
    try:
        done = subprocess.run(["bash", "-c", command], capture_output=True, text=True, timeout=seconds, env=child)
    except subprocess.TimeoutExpired:
        return None
    return done.returncode, done.stdout, done.stderr


def first_lines(text, count):
    return " | ".join(line.strip() for line in text.strip().splitlines()[:count])


# One GET; logged_in from its status. No quota: a key cannot read plan usage.
def request(backend, url, headers, via):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60) as reply:
            status = reply.status
    except urllib.error.HTTPError as error:
        status = error.code
    except Exception as error:
        if isinstance(error, TimeoutError) or isinstance(getattr(error, "reason", None), TimeoutError):
            out(backend, {"logged_in": False, "error": "the models request timed out after 60s"})
        out(backend, {"logged_in": False, "error": f"the models request failed: {type(error).__name__}"})
    if status == 200:
        out(backend, {"logged_in": True, "via": via})
    out(backend, {"logged_in": False, "error": f"the models request was refused (HTTP {status})"})


# "resets Dec 14 at 9:50pm (Europe/Warsaw)", "resets Dec 14, 9pm",
# "resets 6:00pm", "resets today at 6:00pm", "resets Friday at 9:00am".
# ISO 8601 in UTC, or None when the line has no reset time.
def reset_of(line):
    found = re.search(r"resets\s+(.*)$", line, re.I)
    if not found:
        return None
    rest = found.group(1)
    clock = re.search(r"(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b", rest, re.I)
    if not clock:
        return None
    zone_name = re.search(r"\(([^)]+)\)\s*$", rest)
    try:
        from zoneinfo import ZoneInfo
        zone = ZoneInfo(zone_name.group(1).strip()) if zone_name else datetime.datetime.now().astimezone().tzinfo
    except Exception:
        return None
    now = datetime.datetime.now(zone)
    hour = int(clock.group(1)) % 12 + (12 if clock.group(3).lower() == "pm" else 0)
    at = now.replace(hour=hour, minute=int(clock.group(2) or 0), second=0, microsecond=0)
    before = rest[:clock.start()]
    date = re.search(r"\b(" + "|".join(MONTHS) + r")[a-z]*\s+(\d{1,2})\b", before, re.I)
    weekday = re.search(r"\b(" + "|".join(WEEKDAYS) + r")[a-z]*\b", before, re.I)
    if date:
        try:
            at = at.replace(month=MONTHS.index(date.group(1).lower()[:3]) + 1, day=int(date.group(2)))
            if at < now - datetime.timedelta(days=1):
                at = at.replace(year=at.year + 1)
        except ValueError:
            return None
    elif weekday:
        at += datetime.timedelta(days=(WEEKDAYS.index(weekday.group(1).lower()) - at.weekday()) % 7)
        if at <= now:
            at += datetime.timedelta(days=7)
    elif at <= now:
        at += datetime.timedelta(days=1)
    return at.astimezone(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def claude_from_text(text):
    session = week = None
    models = []
    for line in text.splitlines():
        line = line.strip()
        figure = re.search(r":\s*(\d+)% used", line)
        if not figure:
            continue
        percent = int(figure.group(1))
        named = re.match(r"Current week \(([^)]+)\)", line)
        if line.startswith("Current session"):
            session = (percent, reset_of(line))
        elif named and named.group(1) == "all models":
            week = (percent, reset_of(line))
        elif named:
            model = {"name": named.group(1), "week": percent}
            if reset_of(line):
                model["resets_at"] = reset_of(line)
            models.append(model)
    if session is None:
        return {"logged_in": False, "error": "no 'Current session: N% used' line in the /usage output. It printed: " + first_lines(text, 4)[:300]}
    reading = {"logged_in": True, "quota": {"session": session[0]}, "models": models, "via": "stored login"}
    if session[1]:
        reading["resets_at"] = session[1]
    if week:
        reading["quota"]["week"] = week[0]
        if week[1]:
            reading["week_resets_at"] = week[1]
    return reading


def claude():
    if env("ANTHROPIC_API_KEY"):
        request("claude", "https://api.anthropic.com/v1/models",
                {"x-api-key": env("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01"}, "api key")
    if env("CLAUDE_CODE_OAUTH_TOKEN"):
        request("claude", "https://api.anthropic.com/v1/models",
                {"authorization": "Bearer " + env("CLAUDE_CODE_OAUTH_TOKEN"), "anthropic-version": "2023-06-01",
                 "anthropic-beta": "oauth-2025-04-20"}, "oauth token")
    seconds = limit(120)
    done = run(env("JAIPH_USAGE_CLAUDE_CMD") or 'claude -p "/usage"', seconds, [])
    if done is None:
        out("claude", {"logged_in": False, "error": f"reading Claude usage timed out after {seconds:g}s"})
    code, stdout, stderr = done
    if code != 0:
        out("claude", {"logged_in": False, "error": f"reading Claude usage failed (exit {code}): " + first_lines(stderr or stdout, 4)[:300]})
    out("claude", claude_from_text(stdout))


def cursor():
    seconds = limit(60)
    done = run(env("JAIPH_USAGE_CURSOR_CMD") or "cursor-agent models", seconds, ["CURSOR_API_KEY"])
    if done is None:
        out("cursor", {"logged_in": False, "error": f"reading Cursor login timed out after {seconds:g}s"})
    code, stdout, stderr = done
    if code == 0:
        out("cursor", {"logged_in": True, "via": "cursor-agent"})
    out("cursor", {"logged_in": False, "error": f"Cursor is not logged in (exit {code}): " + (first_lines(stderr or stdout, 1) or "no output")[:200]})


def codex():
    if not env("OPENAI_API_KEY"):
        out("codex", {"logged_in": False, "error": "no OpenAI API key was granted"})
    request("codex", "https://api.openai.com/v1/models", {"authorization": "Bearer " + env("OPENAI_API_KEY")}, "api key")


backend = sys.argv[1] if len(sys.argv) > 1 else ""
if backend == "claude":
    claude()
elif backend == "cursor":
    cursor()
elif backend == "codex":
    codex()
out(backend, {"logged_in": False, "error": f"unknown backend {backend!r}"})
