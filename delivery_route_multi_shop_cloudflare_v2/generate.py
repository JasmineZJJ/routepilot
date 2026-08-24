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
        out=BUILDS/site_name
        shutil.copytree(TEMPLATE,out)

        vals={
            "SHOP_ID":sid,
            "SHOP_NAME":row["shop_name"].strip(),
            "SHOP_EIRCODE":clean_eircode(row["eircode"]),
            "SITE_NAME":row["site_name"].strip(),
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
        print(f"Generated {sid}: {vals['SHOP_NAME']} · {vals['SHOP_EIRCODE']}")

    cards=[]
    for shop in generated:
        cards.append(
            f'<a class="shop" href="/{shop["SITE_NAME"]}/">'
            f'<strong>{shop["SHOP_NAME"]}</strong>'
            f'<span>{shop["SHOP_ID"]} · {shop["SHOP_EIRCODE"]}</span>'
            f'</a>'
        )

    landing = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>RoutePilot</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f4f5f7;color:#111;font-family:Arial,sans-serif}
main{max-width:720px;margin:auto;padding:34px 20px}
h1{font-size:38px;margin:0 0 8px}
p{color:#667085;margin:0 0 26px}
.shop{display:flex;flex-direction:column;gap:5px;background:#fff;color:#111;text-decoration:none;border-radius:20px;padding:20px;margin:12px 0;box-shadow:0 2px 10px rgba(0,0,0,.05)}
.shop strong{font-size:21px}
.shop span{color:#667085}
</style>
</head>
<body>
<main>
<h1>RoutePilot</h1>
<p>Delivery route tools</p>
""" + ("".join(cards) if cards else "<p>No shops configured.</p>") + """
</main>
</body>
</html>"""

    (BUILDS/"index.html").write_text(landing,encoding="utf-8")

if __name__=="__main__":
    main()
