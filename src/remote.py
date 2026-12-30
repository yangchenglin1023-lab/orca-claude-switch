import copy
import datetime
import getpass
import hashlib
import json
import os
import shutil
import socket
import sys
from pathlib import Path

PREFIX = "CLAUDE_SWITCH_RESULT="
MANAGED_ENV_KEYS = [
    "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_MODEL", "ANTHROPIC_SMALL_FAST_MODEL",
    "ANTHROPIC_DEFAULT_FABLE_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL_NAME",
    "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME",
    "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME",
    "CLAUDE_CODE_SUBAGENT_MODEL", "CLAUDE_CODE_EFFORT_LEVEL",
    "CLAUDE_CODE_AUTO_COMPACT_WINDOW", "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "API_TIMEOUT_MS",
]
MANAGED_TOP_LEVEL_KEYS = ["model", "effortLevel"]
CREDENTIAL_KEYS = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")
PLACEHOLDER = "{{SECRET}}"

def emit(data):
    # ASCII-escaped JSON keeps stdout decodable under any locale/pipe encoding.
    print(PREFIX + json.dumps(data, ensure_ascii=True))

def load_json(path):
    if not path.exists():
        return {}
    with path.open("r", encoding="utf-8-sig") as handle:
        data = json.load(handle)
    if not isinstance(data, dict):
        raise ValueError(str(path) + " 必须是 JSON 对象")
    return data

def backup(path, stamp):
    if not path.exists():
        return None
    target = path.with_name(path.name + "." + stamp + ".bak")
    counter = 1
    while target.exists():
        target = path.with_name(path.name + "." + stamp + "-" + str(counter) + ".bak")
        counter += 1
    shutil.copy2(str(path), str(target))
    return str(target)

def write_bytes(path, data):
    # Same directory, so os.replace is atomic; fsync first, so a crash cannot leave a
    # renamed-but-empty file behind.
    temporary = path.with_name(path.name + ".tmp-claude-switch-" + str(os.getpid()))
    try:
        with temporary.open("wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(str(temporary), 0o600)
        os.replace(str(temporary), str(path))
    finally:
        if temporary.exists():
            temporary.unlink()

def write_json(path, data):
    write_bytes(path, (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))

def list_backups_for(path, kind):
    items = []
    if not path.parent.exists():
        return items
    try:
        candidates = list(path.parent.glob(path.name + ".*.bak"))
    except OSError:
        return items
    for candidate in candidates:
        if not candidate.is_file():
            continue
        try:
            stat = candidate.stat()
        except OSError:
            continue
        items.append({
            "kind": kind,
            "name": candidate.name,
            "path": str(candidate),
            "size": stat.st_size,
            "mtime": datetime.datetime.fromtimestamp(stat.st_mtime).isoformat(timespec="seconds"),
        })
    return items

def restore_backup(target, backup_name, expected_name, stamp):
    if not isinstance(backup_name, str) or not backup_name:
        raise ValueError("未指定备份文件")
    if os.path.basename(backup_name) != backup_name:
        raise ValueError("备份文件名无效")
    if not (backup_name.startswith(expected_name + ".") and backup_name.endswith(".bak")):
        raise ValueError("备份文件不属于目标配置文件")
    source = target.parent / backup_name
    if not source.is_file():
        raise ValueError("备份文件不存在：" + backup_name)
    previous = backup(target, stamp)
    write_bytes(target, source.read_bytes())
    return previous

def verify(data):
    # One minimal request to the provider, to see whether the key and the model are accepted.
    # The credential goes only in a header; nothing of it is printed.
    import urllib.error
    import urllib.request
    base = str(data.get("base_url") or "").rstrip("/")
    model = str(data.get("model") or "")
    if model.endswith("[1m]"):
        model = model[:-4]
    headers = {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        "user-agent": "claude-switch-verify",
    }
    if data.get("credential_key") == "ANTHROPIC_API_KEY":
        headers["x-api-key"] = str(data.get("credential") or "")
    else:
        headers["authorization"] = "Bearer " + str(data.get("credential") or "")
    body = json.dumps({
        "model": model,
        "max_tokens": 1,
        "messages": [{"role": "user", "content": "ping"}],
    }).encode("utf-8")
    request = urllib.request.Request(base + "/v1/messages", data=body, headers=headers, method="POST")
    # Straight to the provider, as Claude Code itself connects: no proxy from the environment
    # or the Windows proxy settings comes between the check and the endpoint.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=20) as response:
            return {"ok": True, "status": response.status, "detail": ""}
    except urllib.error.HTTPError as error:
        detail = ""
        try:
            detail = error.read().decode("utf-8", "replace")[:200]
        except Exception:
            pass
        return {"ok": False, "status": error.code, "detail": detail}
    except Exception as error:
        return {"ok": False, "status": 0, "detail": str(error)[:200]}

def scalar(value):
    # A setting as text, the way the plugin's Node side prints it (False is "false", not "False").
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, float):
        return str(value)
    return ""

def credential_digest(value):
    # A one-way digest of the credential, so the plugin can tell two templates that differ
    # only by their key apart. The key itself never leaves the node in the answer.
    if not isinstance(value, str) or not value:
        return ""
    return hashlib.sha256(value.encode("utf-8")).hexdigest()

def main():
    data = json.load(sys.stdin)
    root = Path(data.get("root") or str(Path.home())).expanduser()
    claude_dir = root / ".claude"
    # A config that is a symlink (a dotfile manager's, say) is written through, not replaced.
    settings_path = Path(os.path.realpath(str(claude_dir / "settings.json")))
    claude_json_path = Path(os.path.realpath(str(root / ".claude.json")))
    action = data.get("action")

    if action == "show":
        settings = load_json(settings_path)
        env = settings.get("env", {})
        if not isinstance(env, dict):
            raise ValueError(str(settings_path) + " 的 env 必须是 JSON 对象")
        credential = "未配置"
        api_key = env.get("ANTHROPIC_API_KEY", "")
        if api_key:
            credential = "API Key（已隐藏）"
        elif env.get("ANTHROPIC_AUTH_TOKEN"):
            credential = "Auth Token（已隐藏）"
        # Only for telling templates apart; not something a key can be recovered from.
        credential_hash = credential_digest(api_key if api_key else env.get("ANTHROPIC_AUTH_TOKEN", ""))
        claude_json = load_json(claude_json_path)
        responses = claude_json.get("customApiKeyResponses", {})
        if not isinstance(responses, dict):
            responses = {}
        approved = responses.get("approved", [])
        rejected = responses.get("rejected", [])
        suffix = api_key[-20:] if api_key else ""
        safe_settings = copy.deepcopy(settings)
        safe_env = safe_settings.get("env", {})
        if isinstance(safe_env, dict):
            for key in CREDENTIAL_KEYS:
                if key in safe_env:
                    safe_env[key] = PLACEHOLDER
        emit({
            "exists": settings_path.exists(),
            "path": str(settings_path),
            "hostname": socket.gethostname(),
            "user": getpass.getuser(),
            "base_url": env.get("ANTHROPIC_BASE_URL", ""),
            # The model in effect: Claude Code lets ANTHROPIC_MODEL win over the "model" key.
            "model": env.get("ANTHROPIC_MODEL") or settings.get("model") or "",
            "credential": credential,
            "credential_type": "ANTHROPIC_API_KEY" if api_key else ("ANTHROPIC_AUTH_TOKEN" if env.get("ANTHROPIC_AUTH_TOKEN") else ""),
            "credential_hash": credential_hash,
            "context": env.get("CLAUDE_CODE_MAX_CONTEXT_TOKENS", ""),
            "effort_level": settings.get("effortLevel", ""),
            # What the names Opus, Sonnet and Haiku resolve to here. Orca starts its chats with
            # one of these names, and Claude Code's "Default (recommended)" is the Opus one.
            "opus_model": scalar(env.get("ANTHROPIC_DEFAULT_OPUS_MODEL")),
            "sonnet_model": scalar(env.get("ANTHROPIC_DEFAULT_SONNET_MODEL")),
            "haiku_model": scalar(env.get("ANTHROPIC_DEFAULT_HAIKU_MODEL")),
            "hooks_present": bool(settings.get("hooks")),
            "env_keys": sorted(env.keys()),
            "onboarding": claude_json.get("hasCompletedOnboarding", False),
            "api_key_approved": bool(suffix and suffix in approved),
            "api_key_rejected": bool(suffix and suffix in rejected),
            "settings": safe_settings,
            "claude_json_size": claude_json_path.stat().st_size if claude_json_path.exists() else 0,
        })
        return

    if action == "list_backups":
        items = list_backups_for(settings_path, "settings") + list_backups_for(claude_json_path, "claude_json")
        items.sort(key=lambda item: item.get("mtime", ""), reverse=True)
        emit({
            "backups": items,
            "settings_path": str(settings_path),
            "claude_json_path": str(claude_json_path),
        })
        return

    if action == "restore":
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        restored = []
        previous = []
        settings_backup = data.get("settings_backup")
        claude_json_backup = data.get("claude_json_backup")
        if not settings_backup and not claude_json_backup:
            raise ValueError("请至少选择一个要恢复的备份")
        if settings_backup:
            before = restore_backup(settings_path, settings_backup, "settings.json", stamp)
            restored.append("settings.json")
            if before:
                previous.append(before)
        if claude_json_backup:
            before = restore_backup(claude_json_path, claude_json_backup, ".claude.json", stamp)
            restored.append(".claude.json")
            if before:
                previous.append(before)
        settings = load_json(settings_path)
        emit({
            "restored": restored,
            "previous_backups": previous,
            "path": str(settings_path),
            "base_url": settings.get("env", {}).get("ANTHROPIC_BASE_URL", ""),
            "model": settings.get("model", ""),
        })
        return

    if action == "verify":
        emit(verify(data))
        return

    if action != "apply":
        raise ValueError("不支持的操作：" + str(action))

    incoming = data["settings"]
    if not isinstance(incoming, dict) or not isinstance(incoming.get("env"), dict):
        raise ValueError("模板 settings/env 格式无效")
    claude_dir.mkdir(parents=True, exist_ok=True)
    current = load_json(settings_path)
    # .claude.json is Claude Code's own file: its onboarding flag and its record of approved
    # API keys are its consent. It is written only when the person asked for that; otherwise
    # it is not even read, and Claude Code asks about a new key itself. When it is going to be
    # written it is read first: an unreadable one must not leave settings.json switched alone.
    approve = data.get("approve_claude_json") is True
    claude_json = load_json(claude_json_path) if approve else None
    if data.get("preserve_remote", True):
        settings = current
        for key in MANAGED_TOP_LEVEL_KEYS:
            settings.pop(key, None)
        env = settings.setdefault("env", {})
        if not isinstance(env, dict):
            raise ValueError(str(settings_path) + " 的 env 必须是 JSON 对象")
        for key in MANAGED_ENV_KEYS:
            env.pop(key, None)
        env.update(incoming["env"])
        # Top-level sections the caller asked to leave alone (hooks, statusLine, modelSettings).
        skip = data.get("skip_top_level") or []
        if not isinstance(skip, list):
            raise ValueError("skip_top_level 必须是数组")
        for key, value in incoming.items():
            if key != "env" and key not in skip:
                settings[key] = copy.deepcopy(value)
    else:
        settings = copy.deepcopy(incoming)

    if claude_json is not None:
        claude_json["penguinModeOrgEnabled"] = True
        claude_json["hasCompletedOnboarding"] = True
        # Claude Code asks for approval before using an env-provided API key. Its
        # standard approval record is the last 20 characters, not the full secret.
        api_key = settings.get("env", {}).get("ANTHROPIC_API_KEY", "")
        if api_key:
            responses = claude_json.setdefault("customApiKeyResponses", {})
            if not isinstance(responses, dict):
                responses = {}
                claude_json["customApiKeyResponses"] = responses
            approved = responses.setdefault("approved", [])
            rejected = responses.setdefault("rejected", [])
            if not isinstance(approved, list) or not isinstance(rejected, list):
                raise ValueError(".claude.json 的 customApiKeyResponses 格式无效")
            suffix = api_key[-20:]
            if suffix not in approved:
                approved.append(suffix)
            responses["rejected"] = [item for item in rejected if item != suffix]

    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    settings_backup = backup(settings_path, stamp)
    write_json(settings_path, settings)

    claude_json_backup = None
    if claude_json is not None:
        claude_json_backup = backup(claude_json_path, stamp)
        try:
            write_json(claude_json_path, claude_json)
        except OSError:
            # settings.json is already switched: put it back, so a failed switch leaves nothing
            # half-applied. The backup stays, as it would after any switch.
            if settings_backup:
                shutil.copy2(settings_backup, str(settings_path))
            elif settings_path.exists():
                settings_path.unlink()
            raise
    emit({
        "path": str(settings_path),
        "base_url": settings.get("env", {}).get("ANTHROPIC_BASE_URL", ""),
        "model": settings.get("model", ""),
        "settings_backup": settings_backup,
        "claude_json_backup": claude_json_backup,
    })

main()
