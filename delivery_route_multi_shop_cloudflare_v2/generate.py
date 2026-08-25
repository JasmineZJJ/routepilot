from pathlib import Path
import csv, shutil, os, json, re, html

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

    shops=[]
    active_count=0

    for row in rows:
        sid=row.get("shop_id","").strip()
        if not sid:
            continue

        site_name=row.get("site_name","").strip()
        if not site_name:
            raise SystemExit(f"Missing site_name for {sid}")

        status=(row.get("status") or "active").strip().lower()
        if status not in {"active","inactive"}:
            raise SystemExit(f"Invalid status for {sid}: {status}. Use active or inactive.")

        shop={
            "SHOP_ID":sid,
            "SHOP_NAME":row.get("shop_name","").strip(),
            "SHOP_EIRCODE":clean_eircode(row.get("eircode","")),
            "SITE_NAME":site_name,
            "STATUS":status,
        }
        shops.append(shop)

        # Inactive shops remain visible in Admin, but no public shop site is generated.
        if status != "active":
            print(f"Inactive {sid}: {shop['SHOP_NAME']} → /{site_name}/ not generated")
            continue

        vals=dict(shop)
        vals["GOOGLE_API_KEY"]=get_api_key(sid,keys)

        out=BUILDS/site_name
        shutil.copytree(TEMPLATE,out)

        for p in out.rglob("*"):
            if p.is_file():
                replace_tokens(p,vals)

        sw=out/"service-worker.js"
        if sw.exists():
            s=sw.read_text(encoding="utf-8")
            s=re.sub(r"delivery-route-[A-Za-z0-9_-]+",f"delivery-route-{sid}",s)
            sw.write_text(s,encoding="utf-8")

        active_count += 1
        print(f"Generated {sid}: {vals['SHOP_NAME']} · {vals['SHOP_EIRCODE']} → /{site_name}/")

    # Generate private admin dashboard at /admin/
    admin_dir=BUILDS/"admin"
    admin_dir.mkdir(parents=True,exist_ok=True)

    shop_cards=[]
    for shop in shops:
        sid=shop["SHOP_ID"]
        name=shop["SHOP_NAME"]
        eircode=shop["SHOP_EIRCODE"]
        site=shop["SITE_NAME"]
        status=shop["STATUS"]

        safe_sid=html.escape(sid)
        safe_name=html.escape(name)
        safe_eircode=html.escape(eircode)
        safe_site=html.escape(site)
        search_text=html.escape(f"{sid} {name} {eircode} {site}".lower(), quote=True)

        if status=="active":
            action=f'<a class="open-btn" href="/{safe_site}/" target="_blank" rel="noopener">OPEN SHOP</a>'
        else:
            action='<div class="inactive-note">PUBLIC SITE DISABLED</div>'

        shop_cards.append(f"""
        <article class="shop-card" data-search="{search_text}" data-status="{status}">
          <div class="card-top">
            <div class="shop-id">{safe_sid}</div>
            <div class="status {status}">{status.upper()}</div>
          </div>
          <h2>{safe_name}</h2>
          <div class="meta">{safe_eircode}</div>
          <div class="slug">/{safe_site}/</div>
          {action}
        </article>
        """)

    admin_html=f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Route Pilot Admin</title>
<style>
*{{box-sizing:border-box}}
body{{margin:0;background:#f5f6f8;color:#111;font-family:Inter,Arial,sans-serif}}
.wrap{{max-width:920px;margin:0 auto;padding:42px 20px 70px}}
.header{{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;margin-bottom:22px}}
.eyebrow{{font-size:12px;font-weight:800;letter-spacing:.14em;color:#777;margin-bottom:7px}}
h1{{margin:0;font-size:34px;letter-spacing:-.03em}}
.count{{font-size:14px;color:#666}}
.search{{width:100%;padding:15px 17px;border:1px solid #d8dbe0;border-radius:14px;background:#fff;font-size:16px;outline:none;margin-bottom:12px}}
.search:focus{{border-color:#999}}
.filters{{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:22px}}
.filter-btn{{border:1px solid #d8dbe0;background:#fff;border-radius:999px;padding:8px 13px;font-size:12px;font-weight:800;cursor:pointer}}
.filter-btn.active{{background:#111;color:#fff;border-color:#111}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}}
.shop-card{{background:#fff;border:1px solid #e2e4e8;border-radius:18px;padding:22px;box-shadow:0 4px 18px rgba(0,0,0,.04)}}
.card-top{{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:14px}}
.shop-id{{display:inline-block;font-size:12px;font-weight:800;background:#eef0f3;border-radius:999px;padding:6px 9px}}
.status{{font-size:11px;font-weight:900;border-radius:999px;padding:6px 9px}}
.status.active{{background:#e8f7ed;color:#176b37}}
.status.inactive{{background:#f0f0f0;color:#777}}
h2{{font-size:20px;margin:0 0 8px}}
.meta{{font-size:15px;color:#555;margin-bottom:6px}}
.slug{{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#888;margin-bottom:20px;word-break:break-all}}
.open-btn{{display:block;text-align:center;text-decoration:none;background:#111;color:#fff;padding:13px 16px;border-radius:12px;font-size:13px;font-weight:800}}
.open-btn:hover{{opacity:.88}}
.inactive-note{{text-align:center;background:#eee;color:#777;padding:13px 16px;border-radius:12px;font-size:12px;font-weight:800}}
.empty{{display:none;background:#fff;border:1px dashed #ccc;border-radius:18px;padding:28px;text-align:center;color:#777}}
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
    <div class="count"><span id="visibleCount">{len(shops)}</span> of {len(shops)} shops · {active_count} active</div>
  </div>

  <input id="shopSearch" class="search" type="search" placeholder="Search shop name, Shop ID, Eircode or site name…" autocomplete="off">

  <div class="filters">
    <button class="filter-btn active" data-filter="all">ALL</button>
    <button class="filter-btn" data-filter="active">ACTIVE</button>
    <button class="filter-btn" data-filter="inactive">INACTIVE</button>
  </div>

  <section id="shopGrid" class="grid">
    {''.join(shop_cards)}
  </section>
  <div id="emptyState" class="empty">No matching shops.</div>
</main>

<script>
const search=document.getElementById("shopSearch");
const cards=[...document.querySelectorAll(".shop-card")];
const buttons=[...document.querySelectorAll(".filter-btn")];
const visibleCount=document.getElementById("visibleCount");
const emptyState=document.getElementById("emptyState");
let filter="all";

function applyFilters(){{
  const q=search.value.trim().toLowerCase();
  let visible=0;
  cards.forEach(card=>{{
    const matchesText=!q || card.dataset.search.includes(q);
    const matchesStatus=filter==="all" || card.dataset.status===filter;
    const show=matchesText && matchesStatus;
    card.style.display=show?"":"none";
    if(show) visible++;
  }});
  visibleCount.textContent=visible;
  emptyState.style.display=visible===0?"block":"none";
}}

search.addEventListener("input",applyFilters);
buttons.forEach(btn=>btn.addEventListener("click",()=>{{
  filter=btn.dataset.filter;
  buttons.forEach(b=>b.classList.toggle("active",b===btn));
  applyFilters();
}}));
</script>
</body>
</html>
"""
    (admin_dir/"index.html").write_text(admin_html,encoding="utf-8")
    print(f"Generated admin dashboard with {len(shops)} shop(s), {active_count} active")

if __name__=="__main__":
    main()
