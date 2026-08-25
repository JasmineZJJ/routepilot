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

        out=BUILDS/sid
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


if __name__=="__main__":
    main()
