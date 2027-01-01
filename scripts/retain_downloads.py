"""Read-only audit. Preserve all releases, including links used by old clients."""
import re
from datetime import datetime

import sync_release as s


def releases(endpoint=s.CNB):
    rows = []
    seen = set()
    for page in range(1, 101):
        batch = s.api(f"{endpoint}?page={page}&page_size=30")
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


def run():
    main, legacy = releases(), releases(s.LEGACY_CNB)
    if not main or not legacy:
        raise ValueError("Expected both CNB mirrors")
    by_tag = {row["tag_name"]: row for row in legacy}
    if set(by_tag) != {row["tag_name"] for row in main}:
        raise ValueError("Release tags differ between mirrors")
    for row in main:
        tag = row["tag_name"]
        if not row.get("assets") or inventory(row) != inventory(by_tag[tag]):
            raise ValueError(f"{tag}: missing or mismatched assets")
    gh = s.api(s.GH + "/releases/latest")
    files = s.packages(gh)
    expected = list(files.values()) + list(s.patches(gh, files["phone"]).values())
    for endpoint in (s.CNB, s.LEGACY_CNB):
        row = s.api(endpoint + "/latest")
        if row["tag_name"] != gh["tag_name"] or row["draft"] or row["prerelease"]:
            raise ValueError("Latest release differs")
        actual = set(inventory(row))
        for f in expected:
            if (f["name"], f["size"], f["sha256"]) not in actual:
                raise ValueError("Incomplete CNB mirror: " + f["name"])
    print("Verified both mirrors:", len(main), "releases,",
          sum(len(row["assets"]) for row in main), "assets each")


if __name__ == "__main__":
    run()
