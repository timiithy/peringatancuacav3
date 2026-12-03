#!/usr/bin/env python3
"""Connect only the existing private WhatsApp relay to Samudra's staging backend."""

import hashlib
import json
import os
from pathlib import Path
import secrets
import stat
import subprocess
import tempfile


STAGING = Path(__file__).resolve().parent
PROJECT = "samudra-id-staging"
GATEWAY = "openclaw-openclaw-gateway-1"
NETWORK = "openclaw_default"
HOST = "samudra-id-staging-backend"
PREVIOUS_URL = "http://samudra-staging-backend:3000/api/openclaw/webhook"
TARGET_URL = f"http://{HOST}:3000/api/openclaw/webhook"
STATE = Path("/root/.openclaw")
CONFIG = STATE / "samudra-private-pilot-v1/config.json"
HOOK = STATE / "hooks/webhook-relay"
MODULES = STAGING.parents[1] / "openclaw-hooks/private-voice-pilot"
HANDLER_SHA = "135b14efcccf94ed7a01e5e36da9cddaa2ea9b1d04047bee2dd0b17a8a7abdc6"

OVERRIDE = f"""services:
  backend:
    networks:
      default: {{}}
      openclaw:
        aliases: [{HOST}]
networks:
  openclaw:
    external: true
    name: {NETWORK}
"""

PROBE = """
const [url] = process.argv.slice(1);
const token = require('node:fs').readFileSync(0, 'utf8').trim();
(async () => {
  const healthResponse = await fetch(new URL('/api/health', url), { signal: AbortSignal.timeout(5000) });
  const health = await healthResponse.json();
  const isolated = ['sse', 'ws', 'push', 'iotMqtt', 'whatsappBroadcast']
    .every(key => health.delivery?.[key] === false);
  const probe = headers => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: '{}', signal: AbortSignal.timeout(5000)
  });
  const denied = await probe({});
  const allowed = await probe({ authorization: 'Bearer ' + token });
  const authenticated = denied.status === 401 && allowed.status === 400
    && (await allowed.json()).error === 'Missing direction';
  console.log(JSON.stringify({
    health: healthResponse.ok && health.ok === true && health.redis === 'PONG',
    voice: health.whatsapp?.rawVoiceTranscripts === true,
    isolated, authenticated
  }));
})().catch(() => process.exit(1));
"""


def run(*args, input_text=None):
    result = subprocess.run(args, cwd=STAGING, input=input_text, text=True, capture_output=True)
    if result.returncode:
        raise RuntimeError(f"{' '.join(args[:2])} failed while connecting staging.")
    return result.stdout


def compose(*args):
    return run("docker", "compose", "--project-name", PROJECT, *args)


def inspect(container):
    return json.loads(run("docker", "inspect", container))[0]


def verify_network_aliases(backend_id):
    network = json.loads(run("docker", "network", "inspect", NETWORK))[0]
    members = [member for member in network["Containers"] if member != backend_id]
    if not members:
        return
    reserved = {"backend", HOST, f"{PROJECT}-backend-1"}
    for member in json.loads(run("docker", "inspect", *members)):
        attachment = member["NetworkSettings"]["Networks"][NETWORK]
        if reserved.intersection(attachment.get("Aliases") or []):
            raise ValueError("The OpenClaw network already uses a DNS alias reserved by this backend.")


def digest(file):
    return hashlib.sha256(file.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def save_private(path, content, owner=None):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}-", delete=False) as temp:
        temporary = Path(temp.name)
        try:
            temp.write(content)
            temp.flush()
            os.fsync(temp.fileno())
            if owner is not None:
                os.fchown(temp.fileno(), owner.st_uid, owner.st_gid)
                os.fchmod(temp.fileno(), stat.S_IMODE(owner.st_mode))
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise
    try:
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def gateway_config(previous_modules=None):
    gateway = inspect(GATEWAY)
    labels = gateway["Config"]["Labels"]
    if (labels.get("com.docker.compose.project") != "openclaw"
            or labels.get("com.docker.compose.service") != "openclaw-gateway"
            or not gateway["State"]["Running"] or NETWORK not in gateway["NetworkSettings"]["Networks"]):
        raise ValueError("Expected the running OpenClaw gateway on its own Compose network.")
    if not any(mount["Source"] == str(STATE) and mount["Destination"] == "/home/node/.openclaw"
               for mount in gateway["Mounts"]):
        raise ValueError("The gateway uses a different OpenClaw state mount.")
    if digest(HOOK / "handler.ts") != HANDLER_SHA:
        raise ValueError("The gateway does not use the reviewed private relay handler.")
    names = ("pilot-relay.mjs", "voice-adapter.mjs")
    installed = {name: digest(HOOK / name) for name in names}
    expected = {name: digest(MODULES / name) for name in names}
    if installed != expected and installed != previous_modules:
        raise ValueError("The installed relay modules differ from the reviewed versions.")
    if CONFIG.is_symlink() or not CONFIG.is_file():
        raise ValueError("The private relay config is not a regular file.")
    raw = CONFIG.read_bytes()
    config = json.loads(raw)
    if (config.get("backendUrl") not in (PREVIOUS_URL, TARGET_URL)
            or config.get("enabled") is not True or config.get("readOnlyPilot") is not False
            or config.get("stagingSubmissionPilot") is not True
            or config.get("requireDeliveryIsolation") is not True):
        raise ValueError("The active private relay has a different target or mode.")
    return gateway["Id"], raw, config


def verify_mounted_config(gateway_id, content):
    run("docker", "exec", "-i", gateway_id, "node", "-e", """
const fs = require('node:fs');
const current = fs.readFileSync('/home/node/.openclaw/samudra-private-pilot-v1/config.json', 'utf8');
if (current !== fs.readFileSync(0, 'utf8')) process.exit(1);
""", input_text=content.decode())


def prepare_backend():
    original = json.loads(compose("-f", "compose.yaml", "config", "--format", "json"))
    backend = original["services"]["backend"]
    override = STAGING / "compose.override.yaml"
    if override.is_symlink() or (override.exists() and override.read_text() != OVERRIDE):
        raise ValueError("This staging directory already has a different Compose override.")
    env_file = STAGING / ".env"
    if env_file.is_symlink():
        raise ValueError("The staging .env file is a symbolic link.")
    credentials = {key: backend["environment"].get(key) or secrets.token_hex(32)
                   for key in ("OPENCLAW_WEBHOOK_TOKEN", "REPORTER_HMAC_SECRET")}
    if len(credentials["REPORTER_HMAC_SECRET"]) < 32:
        raise ValueError("The staging reporter secret must contain at least 32 characters.")
    additions = [f"{key}={value}" for key, value in credentials.items() if not backend["environment"].get(key)]
    if additions:
        existing = env_file.read_text() if env_file.exists() else ""
        save_private(env_file, (existing.rstrip("\n") + "\n" + "\n".join(additions) + "\n").encode())
    if not override.exists():
        save_private(override, OVERRIDE.encode())

    plan = json.loads(compose("config", "--format", "json"))
    # Compose versions serialize empty network settings as either null or an empty object.
    configured = plan["services"]["backend"]["networks"]
    if configured.get("default") == {}:
        configured["default"] = backend["networks"]["default"]
    network = plan["networks"].get("openclaw", {})
    if network.get("ipam") == {}:
        network.pop("ipam")
    backend["environment"].update(credentials)
    backend["networks"]["openclaw"] = {"aliases": [HOST]}
    original["networks"]["openclaw"] = {"name": NETWORK, "external": True}
    if plan != original:
        raise ValueError("The staging override changes more than the backend link and credentials.")
    return credentials["OPENCLAW_WEBHOOK_TOKEN"]


def connect():
    gateway_id, raw, config = gateway_config()
    verify_mounted_config(gateway_id, raw)
    backend = inspect(compose("ps", "-q", "backend").strip())
    labels = backend["Config"]["Labels"]
    if (labels.get("com.docker.compose.project") != PROJECT
            or labels.get("com.docker.compose.service") != "backend"
            or labels.get("com.docker.compose.project.working_dir") != str(STAGING)):
        raise ValueError("The backend is outside the Samudra staging project.")
    verify_network_aliases(backend["Id"])
    token = prepare_backend()
    print("Connecting the Samudra staging backend to the OpenClaw network.", flush=True)
    compose("up", "-d", "--no-deps", "--no-build", "--pull", "never", "--wait", "backend")
    health = json.loads(run("docker", "exec", "-i", gateway_id, "node", "-e", PROBE, TARGET_URL, input_text=token))
    if not all(health.get(key) is True for key in ("health", "voice", "isolated", "authenticated")):
        raise ValueError("The backend failed the gateway health, isolation, or authentication check.")

    if CONFIG.read_bytes() != raw or inspect(GATEWAY)["Id"] != gateway_id:
        raise ValueError("The gateway or private relay configuration changed during preparation.")
    if config.get("backendUrl") != TARGET_URL or config.get("backendToken") != token:
        with tempfile.NamedTemporaryFile(dir=CONFIG.parent, prefix="config.before-samudra-id-staging-",
                                         suffix=".json", delete=False) as backup:
            backup.write(raw)
        updated = {**config, "backendUrl": TARGET_URL, "backendToken": token}
        content = (json.dumps(updated, indent=2) + "\n").encode()
        owner = CONFIG.stat()
        save_private(CONFIG, content, owner=owner)
        try:
            verify_mounted_config(gateway_id, content)
        except RuntimeError:
            if CONFIG.read_bytes() == content:
                save_private(CONFIG, raw, owner=owner)
            raise
        print(f"Private relay backup saved at {backup.name}")
    print(json.dumps(health))
    print("PRIVATE WHATSAPP STAGING CONNECTED")


def main():
    import fcntl

    if os.geteuid() != 0 or STAGING != Path("/root/samudra-id-staging/deploy/staging"):
        raise ValueError("Run as root from the Samudra staging checkout on the VPS.")
    os.umask(0o077)
    for key in ("COMPOSE_FILE", "COMPOSE_ENV_FILES", "OPENCLAW_WEBHOOK_TOKEN", "REPORTER_HMAC_SECRET"):
        os.environ.pop(key, None)
    with (STAGING / ".env.whatsapp-lock.local").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("Another private relay connection is in progress.") from None
        connect()


if __name__ == "__main__":
    try:
        main()
    except (KeyError, IndexError, OSError, RuntimeError, ValueError) as error:
        detail = str(error) if type(error) in (RuntimeError, ValueError) else "A required staging or relay file could not be read."
        raise SystemExit(f"STOPPED: {detail}") from None
