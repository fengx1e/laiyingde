"""Keep the three most recently published stable CNB mirrors. Dry run by default."""
import argparse
import base64
from datetime import datetime
import re
from urllib.request import urlopen

import sync_release as s

KEEP = 3
OFFICIAL = "https://laiyingde.fengxie.top/"


def releases():
    rows = []
    seen = set()
    for page in range(1, 101):
        batch = s.api(f"{s.CNB}?page={page}&page_size=30")
        if not isinstance(batch, list):
            raise ValueError("Invalid CNB response")
        for row in batch:
            tag = row["tag_name"]
            if row["draft"] or row["prerelease"] or not re.fullmatch("v" + s.VERSION, tag):
                continue
            if tag in seen or not re.fullmatch("[0-9]+", str(row["id"])):
                raise ValueError("Duplicate tag or invalid release ID")
            rows.append(row)
            seen.add(tag)
        if len(batch) < 30:
            return sorted(rows, key=lambda r: (datetime.fromisoformat(r["published_at"].replace("Z", "+00:00")),
                                               int(r["id"])), reverse=True)
    raise RuntimeError("Incomplete CNB pagination")


def fingerprint(asset):
    if (asset.get("hash_algo") != "sha256" or not re.fullmatch("[0-9a-f]{64}", asset.get("hash_value", ""))
            or asset["size"] <= 0 or asset.get("expired_at")):
        raise ValueError("Unverified or expiring asset: " + asset["name"])
    return asset["name"], asset["size"], asset["hash_value"]


def inventory(row):
    return sorted(fingerprint(a) for a in row["assets"])


def validate_backup(row):
    """Every deleted file needs the same name, length and SHA-256 on GitHub."""
    tag = row["tag_name"]
    gh = s.api(f"{s.GH}/releases/tags/{tag}")
    if gh["draft"] or gh["prerelease"] or gh["tag_name"] != tag:
        raise ValueError(f"{tag}: no stable backup")
    archived = {(a["name"], a["size"], a.get("digest")) for a in gh["assets"] if a["state"] == "uploaded"}
    # An older wrist package can be carried forward from its original GitHub tag.
    # v0.6.1 also included the previous Vela package on CNB only.
    for name, size, sha in inventory(row):
        if (name, size, "sha256:" + sha) in archived:
            continue
        if not (re.fullmatch(s.PACKAGES["wrist"], name) or re.fullmatch(s.PACKAGES["vela"], name)):
            raise ValueError(f"{tag}: missing GitHub backup for {name}")
        for page in range(1, 51):
            history = s.api(f"{s.GH}/releases?per_page=50&page={page}")
            if any(a["name"] == name and a["size"] == size and a.get("digest") == "sha256:" + sha
                   and a["state"] == "uploaded" for r in history if not r["draft"] and not r["prerelease"]
                   for a in r["assets"]):
                break
            if len(history) < 50:
                raise ValueError(f"{tag}: no matching watch backup for {name}")
        else:
            raise RuntimeError("Incomplete GitHub history")


def check_latest(latest, page):
    gh = s.api(s.GH + "/releases/latest")
    current = s.api(s.CNB + "/latest")
    tag = latest["tag_name"]
    if (current["id"] != latest["id"] or gh["tag_name"] != tag or current["tag_name"] != tag
            or current["draft"] or current["prerelease"]):
        raise RuntimeError("Latest release changed or differs between GitHub and CNB")
    packages = s.site_packages(gh, page)
    if s.render(page, packages) != page:
        raise ValueError("Published download links are stale")
    expected = list(packages.values()) + list(s.patches(gh, packages["phone"]).values())
    found = set(inventory(current))
    for f in expected:
        if (f["name"], f["size"], f["sha256"]) not in found:
            raise ValueError(f"{tag}: incomplete CNB mirror: {f['name']}")
    return gh["id"], current["id"], inventory(current)


def linked_tags(html):
    for device in s.PACKAGES:
        if f'data-file="{device}" href="{s.MIRROR}/' not in html:
            raise ValueError("Cannot verify download links for " + device)
    return set(re.findall(re.escape(s.MIRROR) + rf"/(v{s.VERSION})/", html))


def published():
    page = s.api(s.GH + "/contents/index.html?ref=gh-pages")
    html = base64.b64decode(page["content"]).decode()
    linked = linked_tags(html)
    for site in (s.SITE, OFFICIAL):
        with urlopen(site, timeout=35) as response:
            if response.status != 200 or not response.url.startswith(site):
                raise ValueError("Cannot verify download site")
            linked.update(linked_tags(response.read().decode()))
    return html, linked


def detail(row):
    live = s.api(f"{s.CNB}/{row['id']}")
    if (live["id"] != row["id"] or live["tag_name"] != row["tag_name"] or live.get("is_latest")
            or live["draft"] or live["prerelease"] or not live["assets"]):
        raise RuntimeError("Unsafe CNB deletion target")
    return live


def run(apply=False):
    rows = releases()
    kept = rows[:KEEP]
    print("Keep:", ", ".join(r["tag_name"] for r in kept))
    if len(rows) <= KEEP:
        return
    page, linked = published()
    snapshot = check_latest(rows[0], page)
    plan = []
    for row in reversed(rows[KEEP:]):
        tag = row["tag_name"]
        if tag in linked:
            print(f"Defer {tag}: still linked by a live website")
            continue
        target = detail(row)
        validate_backup(target)
        print(f"Verified GitHub backups for {tag}: {len(target['assets'])} files, "
              f"{sum(a['size'] for a in target['assets'])} bytes")
        plan.append(target)
    if not apply:
        print("Preview only. Would remove from CNB:", [r["tag_name"] for r in plan])
        return
    for target in plan:
        tag = target["tag_name"]
        # Re-read immediately before each delete. A new release, rollback, site
        # change, extra attachment or missing backup must stop the operation.
        fresh = releases()
        current_page, protected = published()
        if ([r["id"] for r in fresh[:KEEP]] != [r["id"] for r in kept]
                or target["id"] not in {r["id"] for r in fresh[KEEP:]}
                or tag in protected or check_latest(kept[0], current_page) != snapshot
                or inventory(detail(target)) != inventory(target)):
            raise RuntimeError(f"Release or site changed before deleting {tag}")
        validate_backup(target)
        s.api(f"{s.CNB}/{target['id']}", method="DELETE")
        print(f"Removed CNB release {tag} only")
    if plan:
        remaining = releases()
        removed = {r["id"] for r in plan}
        if ([r["id"] for r in remaining] != [r["id"] for r in rows if r["id"] not in removed]
                or check_latest(kept[0], page) != snapshot):
            raise RuntimeError("Review CNB state after cleanup")
        print("Remaining:", [r["tag_name"] for r in remaining])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="delete verified surplus CNB releases")
    run(parser.parse_args().apply)
