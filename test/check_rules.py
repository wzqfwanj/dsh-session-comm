"""Static rule checks for the session-comm client bundle (read-only)."""
import json
import os
import re
import sys
import xml.etree.ElementTree as ET

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(name):
    with open(os.path.join(BASE, name), encoding="utf-8") as handle:
        return handle.read()


failures = []


def check(ok, message):
    print(("PASS " if ok else "FAIL ") + message)
    if not ok:
        failures.append(message)


# --- manifest -------------------------------------------------------------
pkg = json.loads(read("package.json"))
check(pkg["name"] == "@local/session-comm", "package name is @local/session-comm")
check(pkg["type"] == "module", "package is an ES module")
check(pkg["exports"].get("./client") == "./client.js", "exports ./client")
check(pkg["exports"].get("./icon") == "./icon.svg", "exports ./icon")
check("./locale/*.json" in pkg["exports"], "exports locale JSON")
check(pkg["dsh"]["bundle"]["patch"] == "./cordis.patch.yml", "bundle patch declared")
client = pkg["dsh"]["client"]
check(client["platform"] == "web", "client platform is web")
check(client.get("immediately") is True, "client immediate load")
check("react" not in client.get("external", []), "no new external runtime imports declared")
for entry in pkg["files"]:
    if "*" in entry:
        folder, pattern = os.path.split(entry)
        folder_path = os.path.join(BASE, folder)
        regex = re.escape(pattern).replace(r"\*", ".*")
        matches = sorted(f for f in os.listdir(folder_path) if re.fullmatch(regex, f))
        check(bool(matches), f"files pattern {entry} matches {matches}")
    else:
        check(os.path.exists(os.path.join(BASE, entry)), f"files entry {entry} exists")

# --- patch ----------------------------------------------------------------
patch = read("cordis.patch.yml")
check("insert:" in patch and "id: session-comm" in patch and "@local/session-comm" in patch, "patch inserts the session-comm row")

# --- module id ------------------------------------------------------------
src = read("client.js")
fid = re.search(r"id:\s*'([^']+)'", src)
check(fid is not None and fid.group(1) == pkg["name"], "module loader id equals package name")

# --- requires -------------------------------------------------------------
requires = re.findall(r"require\(\s*'([^']+)'\s*\)", src)
check(requires == ["react"], f"only react is required (got {requires})")

# --- DOM / rules ----------------------------------------------------------
check("document.body" not in src, "does not touch document.body")
check("appendChild" in src and "style.remove()" in src, "stylesheet appended and removed")
check(src.count("addEventListener") == src.count("removeEventListener"), "addEventListener/removeEventListener balanced")
check("__ModuleLoader__.load" in src, "registers through the module loader")

# --- CSS tokens -----------------------------------------------------------
css = src[src.index("const CSS = ["): src.index("].join")]
tokens = sorted(set(re.findall(r"var\((--[a-z0-9-]+)", css)))
# shipped non-alias tokens verified in the installed client bundles
SHIPPED_TOKENS = {
    "--dsw-elevation-panel",
    "--dsw-elevation-prominent",
    "--dsw-menu-surface-fill",
    "--dsw-menu-backdrop-filter",
    "--dsw-mask-blur",
    "--dsw-radius-lg",
}
non_alias = [token for token in tokens if not token.startswith("--dsw-alias-") and token not in SHIPPED_TOKENS]
check(not non_alias, f"only theme tokens ({non_alias})")
literal_colors = re.findall(r"#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)", css)
allowed = {"rgba(0,0,0,.45)", "rgba(0,0,0,.4)"}
extra = [color for color in literal_colors if color not in allowed]
check(not extra, f"no unexpected literal colors in CSS ({extra})")
check(
    "--dsw-menu-surface-fill" in css
    and "--dsw-menu-backdrop-filter" in css
    and "--dsw-elevation-prominent" in css
    and "--dsw-radius-lg" in css
    and "--dsw-elevation-stroke-color:var(--dsw-alias-border-l1)" in css,
    "panel material matches the official MenuSurface recipe",
)
check("--dsw-alias-bg-mask-1" in css, "backdrop mask matches the host Modal mask token")
check(
    "conversation.chat.commandview" in src and "key: 'sessioncomm'" in src,
    "the /sessioncomm command rows are hidden via commandview",
)

# --- locale dictionaries --------------------------------------------------
def dict_keys(block_name):
    start = src.index("const " + block_name + " = {")
    end = src.index("\n    };", start)
    block = src[start:end]
    return sorted(re.findall(r"'([a-zA-Z0-9.]+)':", block))


zh_keys = dict_keys("zh")
en_keys = dict_keys("en")
check(len(zh_keys) >= 40, f"zh dictionary has {len(zh_keys)} keys")
check(zh_keys == en_keys, f"zh/en dictionary keys aligned (zh-only {set(zh_keys) - set(en_keys)}, en-only {set(en_keys) - set(zh_keys)})")

# every t('key') literal exists in the dictionaries
used = sorted(set(re.findall(r"(?<![A-Za-z0-9_$])t\('([a-zA-Z0-9.]+)'\)", src)))
missing = [key for key in used if key not in zh_keys]
check(not missing, f"every t() key exists in dictionaries ({missing})")

# --- display resources ----------------------------------------------------
zh_meta = json.loads(read("locale/zh.json"))["meta"]
en_meta = json.loads(read("locale/en.json"))["meta"]
check(bool(zh_meta.get("title")) and bool(zh_meta.get("description")), "zh meta title/description")
check(bool(en_meta.get("title")) and bool(en_meta.get("description")), "en meta title/description")
check("session" in (zh_meta["description"] + en_meta["description"]).lower(), "meta description names the capability")
root = ET.parse(os.path.join(BASE, "icon.svg")).getroot()
check(root.tag.endswith("svg") and root.get("viewBox") == "0 0 64 64", "icon.svg is a valid SVG")
check(os.path.getsize(os.path.join(BASE, "icon.svg")) <= 256 * 1024, "icon under 256 KiB")

# --- host half ------------------------------------------------------------
index_src = read("index.js")
check("export function apply" in index_src, "host half exports apply")
check("controller.prompt(request, promptSignalOf(exec.signal))" in index_src, "prompt passes an AbortSignal, not a source object")
check("loadToolState" in index_src and "saveToolState" in index_src, "switch state is persisted across reloads")
check("disabledSessionIds" in index_src, "explicit switch-off overrides are persisted (default-on semantics)")

# --- source encoding (Chinese messages must stay readable) ----------------
MOJIBAKE = ["浼氳瘽", "鍙傛暟", "锛", "銆", "闃叉", "锛?"]


def check_encoding(name):
    raw = open(os.path.join(BASE, name), "rb").read()
    check(not raw.startswith(b"\xef\xbb\xbf"), f"{name} has no UTF-8 BOM")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        check(False, f"{name} is valid UTF-8")
        return
    check("\ufffd" not in text, f"{name} contains no U+FFFD replacement characters")
    for bad in MOJIBAKE:
        check(bad not in text, f"{name} has no mojibake sequence {bad!r}")


check_encoding("index.js")
check_encoding("client.js")
check_encoding("README.md")

print()
if failures:
    print(f"{len(failures)} rule check(s) failed")
    sys.exit(1)
print("session-comm rule checks: OK")
