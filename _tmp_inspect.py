import json
import sqlite3
from pathlib import Path

p = Path(__file__).resolve().parent / "shoes.json"
d = json.loads(p.read_text(encoding="utf-8"))
print("shoes", len(d))
keys = set()
for s in d:
    keys |= set(s.keys())
print("all keys", sorted(keys))
print("sports", sorted({s.get("sport") for s in d}))
print("brands", sorted({s.get("brand") for s in d}))

c = sqlite3.connect(Path(__file__).resolve().parent / "data" / "performance_scale.db")
tables = c.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
print("tables", tables)
for (t,) in tables:
    print("==", t)
    print(c.execute(f"PRAGMA table_info({t})").fetchall())
    print("rows", c.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0])
