#!/usr/bin/env python3
"""Enable one WhatsApp test group for the existing Samudra staging tester."""

import argparse
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import runpy
import tempfile
import time

staging = runpy.run_path(str(Path(__file__).with_name("connect-whatsapp.py")))
STAGING = staging["STAGING"]
GATEWAY = staging["GATEWAY"]
CONFIG = staging["CONFIG"]
GATEWAY_CONFIG = staging["STATE"] / "openclaw.json"
HOOK = staging["HOOK"]
MODULES = staging["MODULES"]
run = staging["run"]
inspect = staging["inspect"]
save_private = staging["save_private"]
verify_mounted_config = staging["verify_mounted_config"]
PREVIOUS_MODULES = {
    "pilot-relay.mjs": "ccdf833e9dbc54106a43d7ce97e11161cc4a133fec153f8a28d1f0c1b97b62be",
    "voice-adapter.mjs": "6e0579105063cfd8a12510ec1ce7a2689830c191682aab3fba93efe43824e0e1",
}
GROUP_MODULES = {
    "pilot-relay.mjs": "68209d4ebbce4974135b5527f143f3c96801ebf3c853473a5aa045a35e8ff3e9",
    "voice-adapter.mjs": "5a0f1e196b5cef3c221c51b3913cd3348b87db840e22de2aa6b852f22b7e3dbe",
}
RECEIVER_RELATIVE = Path("extensions/whatsapp/dist/monitor-CmK0ER1u.js")
RECEIVER = staging["STATE"] / RECEIVER_RELATIVE


def phone(value):
    match = re.fullmatch(r"(?:whatsapp:)?\+?(\d{7,20})(?::\d+)?(?:@(?:s\.whatsapp\.net|c\.us))?", str(value).strip(), re.I)
    return match[1] if match else None


def allow_test_group(config, group_id, tester):
    channels = config["channels"]
    channel = channels["whatsapp"]
    account = channel.get("accounts", {}).get("default", {})
    policy = account.get("groupPolicy", channel.get("groupPolicy", channels.get("defaults", {}).get("groupPolicy", "allowlist")))
    allowed = account.get("groupAllowFrom", channel.get("groupAllowFrom"))
    if allowed is None:
        allowed = account.get("allowFrom", channel.get("allowFrom", []))
    if policy != "open" and (policy != "allowlist" or ("*" not in allowed and tester not in map(phone, allowed))):
        raise ValueError("WhatsApp group policy does not currently admit the staging tester.")

    # The existing default-account binding provides silent agent handling for raw relay replies.
    bindings = [binding for binding in config.get("bindings", [])
                if binding.get("match", {}).get("channel") == "whatsapp"
                and binding["match"].get("accountId", "default") in ("default", "*")]
    exact_group = {"kind": "group", "id": group_id}
    selected = [binding for binding in bindings if binding["match"].get("peer") == exact_group]
    relevant = selected or [binding for binding in bindings if binding["match"].get("peer") is None]
    agent = next((entry for entry in config.get("agents", {}).get("list", []) if entry.get("id") == "samudra-reporting"), {})
    model = agent.get("model")
    primary = model.get("primary") if isinstance(model, dict) else model
    if (not relevant or any(binding.get("agentId") != "samudra-reporting" for binding in relevant)
            or primary != "reporting-cli/silent"):
        raise ValueError("The default WhatsApp account has a different reporting agent binding.")

    owner = account if "groups" in account else channel
    # An absent map previously admitted all groups that passed sender policy.
    groups = owner.setdefault("groups", {"*": {}})
    group = groups.setdefault(group_id, dict(groups.get("*", {})))
    if group.get("enabled") is False:
        raise ValueError("This group has an explicit disabled setting.")
    group["requireMention"] = False


def verify_gateway(gateway_id, token):
    health = json.loads(run("docker", "exec", "-i", gateway_id, "node", "-e", staging["PROBE"],
                            staging["TARGET_URL"], input_text=token))
    if not all(health.get(key) is True for key in ("health", "voice", "isolated", "authenticated")):
        raise ValueError("The staging backend did not pass the private relay checks.")


def wait_for_hook(gateway_id):
    end = time.monotonic() + 90
    while time.monotonic() < end:
        try:
            state = inspect(gateway_id)["State"]
            if state["Running"] and state.get("Health", {}).get("Status", "healthy") == "healthy":
                info = run("docker", "exec", gateway_id, "node", "dist/index.js", "hooks", "info", "webhook-relay")
                if "message:received" in info and "message:transcribed" in info:
                    return
        except RuntimeError:
            pass
        time.sleep(2)
    raise RuntimeError("OpenClaw did not become ready with both reporting hooks.")


def enable(group_id, require_text_mention=False):
    gateway_id, raw_relay, relay = staging["gateway_config"](PREVIOUS_MODULES, GROUP_MODULES)
    token = relay.get("backendToken")
    tester = phone(relay.get("pilotPhone"))
    if relay["backendUrl"] != staging["TARGET_URL"] or not token or not tester:
        raise ValueError("Connect the private WhatsApp relay to the new staging backend first.")
    if relay.get("testGroupId") not in (None, group_id):
        raise ValueError("The staging relay already has a different test group.")
    verify_mounted_config(gateway_id, raw_relay)
    verify_gateway(gateway_id, token)

    raw_config = GATEWAY_CONFIG.read_bytes()
    config = json.loads(raw_config)
    original = json.loads(raw_config)
    allow_test_group(config, group_id, tester)
    next_config = {
        HOOK / name: (MODULES / name).read_bytes() for name in PREVIOUS_MODULES
    }
    mention_enabled = require_text_mention or relay.get("requireGroupTextMention") is True
    if mention_enabled:
        if RECEIVER.is_symlink() or not RECEIVER.is_file():
            raise ValueError("The reviewed WhatsApp receiver file is unavailable.")
        mentions = runpy.run_path(str(STAGING / "whatsapp-mentions.py"))
        raw_receiver = RECEIVER.read_bytes()
        mentions["verify_receiver_dependencies"](RECEIVER.parent, raw_receiver)
        receiver_hash = relay.get("mentionReceiverOriginalSha256") or sha256(raw_receiver).hexdigest()
        receiver = mentions["patch_receiver"](raw_receiver, group_id, receiver_hash)
        run("docker", "exec", "-i", gateway_id, "node", "--input-type=module", "--check", input_text=receiver.decode())
        next_config[RECEIVER] = receiver
    if config != original:
        next_config[GATEWAY_CONFIG] = (json.dumps(config, indent=2) + "\n").encode()
    updated_relay = {**relay, "testGroupId": group_id}
    if mention_enabled:
        updated_relay["requireGroupTextMention"] = True
        updated_relay["mentionReceiverOriginalSha256"] = receiver_hash
    if updated_relay != relay:
        next_config[CONFIG] = (json.dumps(updated_relay, indent=2) + "\n").encode()
    changes = {}
    for path, content in next_config.items():
        if path.is_symlink():
            raise ValueError("A gateway deployment file is a symbolic link.")
        current = path.read_bytes()
        if current.replace(b"\r\n", b"\n") != content.replace(b"\r\n", b"\n"):
            changes[path] = (current, content, path.stat())

    if changes:
        backup = Path(tempfile.mkdtemp(prefix="group-before-", dir=CONFIG.parent))
        for path, (before, _, _) in changes.items():
            (backup / path.name).write_bytes(before)
        print(f"Private gateway backup saved at {backup}", flush=True)
        if (inspect(GATEWAY)["Id"] != gateway_id or CONFIG.read_bytes() != raw_relay
                or GATEWAY_CONFIG.read_bytes() != raw_config
                or any(path.read_bytes() != before for path, (before, _, _) in changes.items())):
            raise ValueError("The gateway configuration changed during preparation.")

        run("docker", "stop", gateway_id)
        try:
            for path, (_, content, owner) in changes.items():
                save_private(path, content, owner=owner)
            run("docker", "start", gateway_id)
            wait_for_hook(gateway_id)
            loaded_id, loaded, _ = staging["gateway_config"]()
            if loaded_id != gateway_id or json.loads(loaded).get("testGroupId") != group_id:
                raise ValueError("The gateway came back with a different group setting.")
            verify_mounted_config(gateway_id, loaded)
            verify_gateway(gateway_id, token)
            if mention_enabled:
                deployed_hash = run("docker", "exec", gateway_id, "node", "-e",
                                    "const fs=require('node:fs'); const crypto=require('node:crypto');"
                                    "console.log(crypto.createHash('sha256').update(fs.readFileSync(process.argv[1])).digest('hex'));",
                                    str(Path("/home/node/.openclaw") / RECEIVER_RELATIVE)).strip()
                if deployed_hash != sha256(receiver).hexdigest():
                    raise ValueError("The running gateway does not see the verified mention receiver.")
        except BaseException:
            if inspect(gateway_id)["State"]["Running"]:
                run("docker", "stop", gateway_id)
            for path, (before, _, owner) in changes.items():
                save_private(path, before, owner=owner)
            run("docker", "start", gateway_id)
            print("Restored the previous gateway settings.", flush=True)
            raise
    print(f"PRIVATE WHATSAPP TEST GROUP READY {group_id}")
    if mention_enabled:
        print("NATIVE BOT TAG REQUIRED FOR GROUP TEXT")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("group_id", help="Exact WhatsApp group ID ending in @g.us")
    parser.add_argument("--require-text-mention", action="store_true", help="Require a native bot tag on group text")
    args = parser.parse_args()
    if os.geteuid() != 0 or STAGING != Path("/root/samudra-id-staging/deploy/staging"):
        raise ValueError("Run as root from the Samudra staging checkout on the VPS.")
    if not re.fullmatch(r"\d{5,30}(?:-\d{5,20})?@g\.us", args.group_id):
        raise ValueError("Enter the exact WhatsApp group ID ending in @g.us.")
    os.umask(0o077)
    with (STAGING / ".env.whatsapp-lock.local").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("Another private WhatsApp configuration is in progress.") from None
        enable(args.group_id, args.require_text_mention)


if __name__ == "__main__":
    try:
        main()
    except (KeyError, IndexError, TypeError, OSError, RuntimeError, ValueError) as error:
        detail = str(error) if type(error) in (RuntimeError, ValueError) else "A required gateway configuration or file could not be read."
        raise SystemExit(f"STOPPED: {detail}") from None
