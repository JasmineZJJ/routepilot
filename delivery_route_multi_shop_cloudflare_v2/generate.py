from pathlib import Path
import csv, shutil, os, json, re

ROOT=Path(__file__).resolve().parent
TEMPLATE=ROOT/"template"
SHOPS=ROOT/"shops.csv"
BUILDS=ROOT/"builds"

def clean_eircode(value):
    raw="".join(ch for ch in value.upper() if ch.isalnum())
    return raw[:3]+" "+raw[3:] if len(raw)==7 else value.strip().upper()

def load_api_keys():
    raw=os.environ.get("SHOP_API_KEYS_JSON","").strip()
    if not raw:
        return {}
    try:
        data=json.loads(raw)
    except json.JSONDecodeError as e:
        raise SystemExit(f"SHOP_API_KEYS_JSON is invalid JSON: {e}")
    if not isinstance(data,dict):
        raise SystemExit("SHOP_API_KEYS_JSON must be a JSON object")
    return {str(k):str(v) for k,v in data.items()}

def get_api_key(shop_id, mapping):
    if shop_id in mapping and mapping[shop_id].strip():
        return mapping[shop_id].strip()
    name=f"GOOGLE_API_KEY_{shop_id}"
    value=os.environ.get(name,"").strip()
    if value:
        return value
    raise SystemExit(f"No API key found for {shop_id}. Add it to SHOP_API_KEYS_JSON or set {name}.")

def replace_tokens(path, vals):
    try:
        text=path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return
    for k,v in vals.items():
        text=text.replace("{{"+k+"}}",v)
    path.write_text(text,encoding="utf-8")

def main():
    if not SHOPS.exists():
        raise SystemExit("shops.csv not found")
    keys=load_api_keys()
    if BUILDS.exists():
        shutil.rmtree(BUILDS)
    BUILDS.mkdir()
    with SHOPS.open(newline="",encoding="utf-8-sig") as f:
        rows=list(csv.DictReader(f))

    generated=[]

    for row in rows:
        sid=row["shop_id"].strip()
        if not sid:
            continue

        site_name=row["site_name"].strip()
        if not site_name:
            raise SystemExit(f"Missing site_name for {sid}")
        out=BUILDS/site_name
        shutil.copytree(TEMPLATE,out)

        vals={
            "SHOP_ID":sid,
            "SHOP_NAME":row["shop_name"].strip(),
            "SHOP_EIRCODE":clean_eircode(row["eircode"]),
            "SITE_NAME":site_name,
            "GOOGLE_API_KEY":get_api_key(sid,keys),
        }

        for p in out.rglob("*"):
            if p.is_file():
                replace_tokens(p,vals)

        sw=out/"service-worker.js"
        if sw.exists():
            s=sw.read_text(encoding="utf-8")
            s=re.sub(r"delivery-route-[A-Za-z0-9_-]+",f"delivery-route-{sid}",s)
            sw.write_text(s,encoding="utf-8")

        generated.append(vals)
        print(f"Generated {sid}: {vals['SHOP_NAME']} · {vals['SHOP_EIRCODE']} → /{site_name}/")


    # Generate private admin dashboard at /admin/
    admin_dir = BUILDS / "admin"
    admin_dir.mkdir(parents=True, exist_ok=True)

    shop_cards = []
    for shop in generated:
        sid = shop.get("SHOP_ID", "")
        name = shop.get("SHOP_NAME", "")
        eircode = shop.get("SHOP_EIRCODE", "")
        site = shop.get("SITE_NAME", "")
        if not site:
            continue

        shop_cards.append(f"""
        <article class="shop-card">
          <div class="shop-id">{sid}</div>
          <h2>{name}</h2>
          <div class="meta">{eircode}</div>
          <div class="slug">/{site}/</div>
          <a class="open-btn" href="/{site}/" target="_blank" rel="noopener">OPEN SHOP</a>
        </article>
        """)

    admin_html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Route Pilot Admin</title>
<style>
*{{box-sizing:border-box}}
body{{margin:0;background:#f5f6f8;color:#111;font-family:Inter,Arial,sans-serif}}
.wrap{{max-width:920px;margin:0 auto;padding:42px 20px 70px}}
.header{{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;margin-bottom:30px}}
.eyebrow{{font-size:12px;font-weight:800;letter-spacing:.14em;color:#777;margin-bottom:7px}}
h1{{margin:0;font-size:34px;letter-spacing:-.03em}}
.count{{font-size:14px;color:#666}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}}
.shop-card{{background:#fff;border:1px solid #e2e4e8;border-radius:18px;padding:22px;box-shadow:0 4px 18px rgba(0,0,0,.04)}}
.shop-id{{display:inline-block;font-size:12px;font-weight:800;background:#eef0f3;border-radius:999px;padding:6px 9px;margin-bottom:14px}}
h2{{font-size:20px;margin:0 0 8px}}
.meta{{font-size:15px;color:#555;margin-bottom:6px}}
.slug{{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#888;margin-bottom:20px;word-break:break-all}}
.open-btn{{display:block;text-align:center;text-decoration:none;background:#111;color:#fff;padding:13px 16px;border-radius:12px;font-size:13px;font-weight:800}}
.open-btn:hover{{opacity:.88}}
@media(max-width:600px){{.header{{display:block}}.count{{margin-top:10px}}}}
</style>
</head>
<body>
<main class="wrap">
  <div class="header">
    <div>
      <div class="eyebrow">ROUTE PILOT</div>
      <h1>Admin Dashboard</h1>
    </div>
    <div class="count">{len(shop_cards)} shop{"s" if len(shop_cards) != 1 else ""}</div>
  </div>
  <section class="grid">
    {''.join(shop_cards)}
  </section>
</main>
</body>
</html>
"""
    (admin_dir / "index.html").write_text(admin_html, encoding="utf-8")
    print(f"Generated admin dashboard with {len(shop_cards)} shop(s)")

if __name__=="__main__":
    main()
