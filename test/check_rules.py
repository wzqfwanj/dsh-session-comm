"""Static rule checks for the minimal (Host-only) session-comm bundle.

Run with: python test/check_rules.py
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
failures: list[str] = []


def check(condition: bool, label: str) -> None:
    if condition:
        print(f"PASS {label}")
    else:
        failures.append(label)
        print(f"FAIL {label}")


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


manifest = json.loads(read("package.json"))
check(manifest.get("name") == "@local/session-comm", "package name is @local/session-comm")
check(manifest.get("version") == "1.7.6", "version is 1.7.6")
check(manifest.get("type") == "module", "package is an ES module")
check(manifest.get("license") == "MIT", "license is MIT")
check(bool(manifest.get("repository", {}).get("url")), "repository field is present")
check(manifest.get("private") is True, "package stays private")
check(not (ROOT / "client.js").exists(), "client half is removed (no client.js)")
check("client" not in manifest.get("dsh", {}), "no dsh.client wiring remains")
check("./client" not in manifest.get("exports", {}), "no ./client export remains")
check("client.js" not in manifest.get("files", []), "files list has no client.js")
for entry in manifest.get("files", []):
    if entry.startswith("locale/"):
        continue
    check((ROOT / entry).exists(), f"files entry {entry} exists")
check(manifest.get("dsh", {}).get("bundle", {}).get("patch") == "./cordis.patch.yml", "bundle patch declared")

patch = read("cordis.patch.yml")
check("id: session-comm" in patch and "name: '@local/session-comm'" in patch, "patch inserts the session-comm row")

src = read("index.js")
check("export function apply" in src, "host half exports apply")
check("export const inject = ['tools', 'commands'];" in src, "host injects tools and commands")
check("controller.prompt(request, promptSignalOf(exec.signal))" in src, "prompt passes an AbortSignal")
for tool in [
    "session_comm_list",
    "session_comm_ensure",
    "session_comm_send",
    "session_comm_delete",
    "session_comm_rename",
    "session_comm_fork",
    "session_comm_workspace_create",
    "session_comm_workspace_rename",
    "session_comm_workspace_delete",
    "session_comm_reorder_session",
    "session_comm_detach_session",
    "session_comm_interrupt",
]:
    check(f"'{tool}'" in src or f'"{tool}"' in src, f"tool {tool} is defined")
check("systemPrompt" not in src, "host does not touch systemPrompt")
check("conversation.input.left" not in src and "shell.overlay" not in src, "host registers no client slots")
check("conversation.chat.commandview" not in src, "host does not hide command rows via client slots")
check("developer/message" not in src, "host never appends developer messages")

for path in ["index.js", "README.md"]:
    raw = (ROOT / path).read_bytes()
    check(not raw.startswith(b"\xef\xbb\xbf"), f"{path} has no UTF-8 BOM")
    text = raw.decode("utf-8")
    check("\ufffd" not in text, f"{path} contains no U+FFFD replacement characters")
    for mojibake in ["浼氳瘽", "鍙傛暟", "锛", "銆", "闃叉", "锛?"]:
        check(mojibake not in text, f"{path} has no mojibake sequence {mojibake!r}")

zh = json.loads(read("locale/zh.json"))
en = json.loads(read("locale/en.json"))
check(bool(zh.get("meta", {}).get("title")), "zh locale meta title present")
check(bool(en.get("meta", {}).get("title")), "en locale meta title present")

if failures:
    print(f"\n{len(failures)} rule check(s) failed")
    sys.exit(1)
print("\nsession-comm rule checks: OK")
