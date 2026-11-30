#!/usr/bin/env python3
"""End-to-end CSV import check against a running dev server (http://localhost:3202) and the ob_csv database.
Usage: python3 scripts/csv-e2e.py  (needs `curl`; uses the preview endpoint's detected mapping)."""
import json, subprocess, sys

BASE = "http://localhost:3202"

def curl(path, file, options=None):
    cmd = ["curl", "-s", "-F", f"file=@{file}"]
    if options is not None:
        cmd += ["--form-string", "options=" + json.dumps(options)]
    return json.loads(subprocess.check_output(cmd + [BASE + path]))

def do(file, target, dry=False, mapping_patch=None):
    m = curl("/api/csv/preview", file)["mapping"]
    m.update(mapping_patch or {})
    return curl("/api/csv/import", file, {"mapping": m, "target": target, "dryRun": dry})

if __name__ == "__main__":
    bank, card = "docs/samples/bank-debit-credit.csv", "docs/samples/card-positive-spend.csv"
    r1 = do(bank, {"kind": "new", "account": {"name": "Sample Checking", "kind": "checking", "currency": "USD"}})
    print("bank first import:", r1)
    cid = r1["summary"]["connectionId"]
    r2 = do(bank, {"kind": "existing", "connectionId": cid})
    print("bank re-import:", r2)
    r3 = do(card, {"kind": "new", "account": {"name": "Sample Card", "kind": "credit", "currency": "USD"}})
    print("card first import:", r3)
    r4 = do(card, {"kind": "existing", "connectionId": r3["summary"]["connectionId"]})
    print("card re-import:", r4)
    ok = (r1["summary"]["imported"] == 10 and r2["summary"]["imported"] == 0 and r2["summary"]["duplicates"] == 10
          and r3["summary"]["imported"] == 11 and r4["summary"]["imported"] == 0)
    sys.exit(0 if ok else 1)
