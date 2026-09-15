from pathlib import Path
import csv, shutil, os, json, re, html

ROOT=Path(__file__).resolve().parent
TEMPLATE=ROOT/"template"
MANAGER_TEMPLATE=ROOT/"manager-template"
APP_TEMPLATE=ROOT/"app-template"
SHOPS=ROOT/"shops.csv"
BUILDS=ROOT/"builds"

def clean_eircode(value):
    raw="".join(ch for ch in value.upper() if ch.isalnum())
    return raw[:3]+" "+raw[3:] if len(raw)==7 else value.strip().upper()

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
    if BUILDS.exists():
        shutil.rmtree(BUILDS)
    BUILDS.mkdir()

    with SHOPS.open(newline="",encoding="utf-8-sig") as f:
        rows=list(csv.DictReader(f))

    shops=[]
    active_count=0
    seen_shop_ids=set()
    seen_site_names=set()
    seen_eircodes=set()

    for row in rows:
        sid=row.get("shop_id","").strip()
        if not sid:
            continue

        site_name=row.get("site_name","").strip()
        if not site_name:
            raise SystemExit(f"Missing site_name for {sid}")

        if sid in seen_shop_ids:
            raise SystemExit(f"Duplicate shop_id in shops.csv: {sid}")
        if site_name in seen_site_names:
            raise SystemExit(f"Duplicate site_name in shops.csv: {site_name}")
        seen_shop_ids.add(sid)
        seen_site_names.add(site_name)

        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*",site_name):
            raise SystemExit(f"Invalid site_name for {sid}: {site_name}. Use letters, numbers, hyphens or underscores only.")

        status=(row.get("status") or "active").strip().lower()
        if status not in {"active","inactive"}:
            raise SystemExit(f"Invalid status for {sid}: {status}. Use active or inactive.")

        access_mode=(row.get("access_mode") or "protected").strip().lower()
        if access_mode not in {"protected","open"}:
            raise SystemExit(f"Invalid access_mode for {sid}: {access_mode}. Use protected or open.")

        try:
            max_driver_slots=int((row.get("max_driver_slots") or "5").strip())
        except ValueError:
            raise SystemExit(f"Invalid max_driver_slots for {sid}. Use a whole number from 1 to 20.")
        if max_driver_slots<1 or max_driver_slots>20:
            raise SystemExit(f"Invalid max_driver_slots for {sid}: {max_driver_slots}. Use 1 to 20.")

        shop_eircode=clean_eircode(row.get("eircode",""))
        if not shop_eircode:
            raise SystemExit(f"Missing Eircode for {sid}")
        if shop_eircode in seen_eircodes:
            raise SystemExit(f"Duplicate Eircode in shops.csv: {shop_eircode}")
        seen_eircodes.add(shop_eircode)
        shop={
            "SHOP_ID":sid,
            "SHOP_NAME":row.get("shop_name","").strip(),
            "SHOP_EIRCODE":shop_eircode,
            "SITE_NAME":site_name,
            "STATUS":status,
            "ACCESS_MODE":access_mode,
            "MAX_DRIVER_SLOTS":str(max_driver_slots),
        }
        shops.append(shop)

        # Inactive shops remain visible in Admin, but no public shop site is generated.
        if status != "active":
            print(f"Inactive {sid}: {shop['SHOP_NAME']} → /{site_name}/ not generated")
            continue

        vals=dict(shop)

        out=BUILDS/site_name
        shutil.copytree(TEMPLATE,out)

        for p in out.rglob("*"):
            if p.is_file():
                replace_tokens(p,vals)

        active_count += 1
        print(f"Generated {sid}: {vals['SHOP_NAME']} · {vals['SHOP_EIRCODE']} → /{site_name}/")

    # Generate non-secret shop registry for the Worker backend.
    # API keys are NOT written here; they stay as Cloudflare runtime secrets.
    worker_registry={
        shop["SHOP_ID"]:{
            "name":shop["SHOP_NAME"],
            "eircode":shop["SHOP_EIRCODE"],
            "siteName":shop["SITE_NAME"],
            "status":shop["STATUS"],
            "accessMode":shop["ACCESS_MODE"],
            "maxDriverSlots":int(shop["MAX_DRIVER_SLOTS"]),
        }
        for shop in shops
    }
    registry_js="export const SHOPS = Object.freeze(" + json.dumps(worker_registry,ensure_ascii=False,separators=(",",":")) + ");\n"
    (ROOT/"worker-shop-config.js").write_text(registry_js,encoding="utf-8")
    print(f"Generated Worker shop registry with {len(worker_registry)} shop(s)")

    expected_ids={shop["SHOP_ID"] for shop in shops}
    generated_ids=set(worker_registry.keys())
    if expected_ids != generated_ids:
        missing=sorted(expected_ids-generated_ids)
        extra=sorted(generated_ids-expected_ids)
        raise SystemExit(f"Worker registry mismatch. Missing={missing} Extra={extra}")

    # Validate that the generated registry file can be read back and contains every Shop ID.
    registry_path=ROOT/"worker-shop-config.js"
    registry_text=registry_path.read_text(encoding="utf-8")
    for shop_id in sorted(expected_ids):
        if json.dumps(shop_id) not in registry_text:
            raise SystemExit(f"Generated worker-shop-config.js is missing {shop_id}")

    print("Worker registry validation passed: " + ", ".join(sorted(expected_ids)))

    # Generate private admin dashboard at /admin/
    admin_dir=BUILDS/"admin"
    admin_dir.mkdir(parents=True,exist_ok=True)

    # Generate the shared mobile-app entry page at /app/.
    app_dir=BUILDS/"app"
    shutil.copytree(APP_TEMPLATE,app_dir)

    # One manager portal design is generated per shop, with a fixed immutable Shop ID.
    for shop in shops:
        manager_out=BUILDS/"manage"/shop["SITE_NAME"]
        shutil.copytree(MANAGER_TEMPLATE,manager_out)
        for p in manager_out.rglob("*"):
            if p.is_file():
                replace_tokens(p,shop)

    shop_cards=[]
    for shop in shops:
        sid=shop["SHOP_ID"]
        name=shop["SHOP_NAME"]
        eircode=shop["SHOP_EIRCODE"]
        site=shop["SITE_NAME"]
        status=shop["STATUS"]
        max_driver_slots=shop["MAX_DRIVER_SLOTS"]

        safe_sid=html.escape(sid)
        safe_name=html.escape(name)
        safe_eircode=html.escape(eircode)
        safe_site=html.escape(site)
        search_text=html.escape(f"{sid} {name} {eircode} {site}".lower(), quote=True)

        if status=="active":
            action=f'''<div class="actions">
              <a class="open-btn" href="/{safe_site}/" target="_blank" rel="noopener">OPEN SHOP</a>
              <a class="manage-btn" href="/manage/{safe_site}/" target="_blank" rel="noopener">SHOP MANAGER</a>
              <button class="code-btn" type="button" data-shop-id="{safe_sid}" data-shop-name="{safe_name}">SET / CHANGE MANAGER CODE</button>
            </div>'''
        else:
            action='<div class="inactive-note">PUBLIC SITE DISABLED</div>'

        shop_cards.append(f"""
        <article class="shop-card" data-shop-id="{safe_sid}" data-search="{search_text}" data-status="{status}">
          <div class="card-top">
            <div class="shop-id">{safe_sid}</div>
            <div class="status {status}">{status.upper()}</div>
          </div>
          <h2>{safe_name}</h2>
          <div class="meta">{safe_eircode}</div>
          <div class="slug">/{safe_site}/</div>
          <div class="driver-limit">Driver slots: {max_driver_slots}</div>
          <div class="usage-row">Google elements (30d): <strong class="shop-google-30d" data-shop-id="{safe_sid}">—</strong></div>
          <div class="manager-code-row">Manager Code: <strong class="manager-code-value" data-shop-id="{safe_sid}">LOADING…</strong> <button class="show-code-btn" type="button" data-shop-id="{safe_sid}">SHOW</button></div>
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
.usage-panel{{background:#111;color:#fff;border-radius:18px;padding:20px;margin-bottom:18px}}
.usage-title{{font-size:12px;font-weight:900;letter-spacing:.12em;color:#bbb;margin-bottom:14px}}
.usage-grid{{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px}}
.usage-stat{{background:#1d1d1f;border:1px solid #303034;border-radius:13px;padding:13px}}
.usage-label{{font-size:10px;font-weight:800;color:#aaa;text-transform:uppercase;letter-spacing:.06em;margin-bottom:7px}}
.usage-value{{font-size:24px;font-weight:900;letter-spacing:-.03em}}
.usage-note{{font-size:11px;color:#999;margin-top:10px}}
.usage-row{{font-size:13px;color:#555;margin:8px 0}}
@media(max-width:760px){{.usage-grid{{grid-template-columns:repeat(2,minmax(0,1fr))}}}}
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
.driver-limit,.manager-code-row{{font-size:13px;color:#555;margin:8px 0}}.manager-code-value{{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#111}}.show-code-btn{{border:0;background:#eef0f3;border-radius:7px;padding:5px 8px;font-size:10px;font-weight:900;cursor:pointer}}
.open-btn{{display:block;text-align:center;text-decoration:none;background:#111;color:#fff;padding:13px 16px;border-radius:12px;font-size:13px;font-weight:800}}
.open-btn:hover{{opacity:.88}}
.actions{{display:grid;gap:8px}}
.manage-btn,.code-btn{{display:block;width:100%;text-align:center;text-decoration:none;padding:12px 14px;border-radius:12px;font-size:12px;font-weight:800}}
.manage-btn{{background:#e8f7ed;color:#176b37}}
.code-btn{{border:1px solid #d8dbe0;background:#fff;color:#111;cursor:pointer}}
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

  <section class="usage-panel" aria-label="Google usage summary">
    <div class="usage-title">GOOGLE ROUTE MATRIX USAGE</div>
    <div class="usage-grid">
      <div class="usage-stat"><div class="usage-label">Today</div><div class="usage-value" id="googleToday">—</div></div>
      <div class="usage-stat"><div class="usage-label">Last 7 days</div><div class="usage-value" id="google7d">—</div></div>
      <div class="usage-stat"><div class="usage-label">Last 30 days</div><div class="usage-value" id="google30d">—</div></div>
      <div class="usage-stat"><div class="usage-label">All time</div><div class="usage-value" id="googleAll">—</div></div>
      <div class="usage-stat"><div class="usage-label">30d avg / plan</div><div class="usage-value" id="googleAvg">—</div></div>
    </div>
    <div class="usage-note" id="googleUsageNote">Recorded Route Pilot planning elements. Updates after each successful plan.</div>
  </section>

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
const managerCodes={{}};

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

function renderManagerCode(shopId,show=false){{
  const value=document.querySelector(`.manager-code-value[data-shop-id="${{shopId}}"]`);
  const button=document.querySelector(`.show-code-btn[data-shop-id="${{shopId}}"]`);
  const code=managerCodes[shopId];
  if(!value||!button)return;
  value.textContent=code?(show?code:"••••••"):"SET CODE TO DISPLAY";
  button.hidden=!code;button.textContent=show?"HIDE":"SHOW";button.dataset.visible=show?"true":"false";
}}

document.querySelectorAll(".show-code-btn").forEach(btn=>btn.addEventListener("click",()=>renderManagerCode(btn.dataset.shopId,btn.dataset.visible!=="true")));

async function loadGoogleUsage(){{
  const fmt=value=>Number(value||0).toLocaleString();
  try{{
    const response=await fetch("/admin/api/google-usage",{{cache:"no-store"}});
    const data=await response.json();
    if(!response.ok)throw new Error(data.code||"Could not load usage");
    document.getElementById("googleToday").textContent=fmt(data.today);
    document.getElementById("google7d").textContent=fmt(data.last7Days);
    document.getElementById("google30d").textContent=fmt(data.last30Days);
    document.getElementById("googleAll").textContent=fmt(data.allTime);
    document.getElementById("googleAvg").textContent=Number(data.avgElementsPerPlan30d||0).toFixed(1);
    document.getElementById("googleUsageNote").textContent=`${{fmt(data.last30DaysPlans)}} plans in the last 30 days · recorded Google Matrix elements`;
    const byShop=Object.fromEntries((data.shops||[]).map(row=>[row.shopId,row]));
    document.querySelectorAll(".shop-google-30d").forEach(el=>{{
      el.textContent=fmt(byShop[el.dataset.shopId]?.last30Days||0);
    }});
  }}catch(error){{
    document.getElementById("googleUsageNote").textContent="Usage statistics unavailable. Check the routing_usage D1 table.";
    document.querySelectorAll(".shop-google-30d").forEach(el=>el.textContent="UNAVAILABLE");
  }}
}}

async function loadManagerCodes(){{
  try{{
    const response=await fetch("/admin/api/manager-codes",{{cache:"no-store"}});
    const data=await response.json();if(!response.ok)throw new Error(data.code||"Could not load codes");
    Object.assign(managerCodes,data.codes||{{}});cards.forEach(card=>renderManagerCode(card.querySelector(".shop-id").textContent));
  }}catch(error){{document.querySelectorAll(".manager-code-value").forEach(el=>el.textContent="UNAVAILABLE")}}
}}

document.querySelectorAll(".code-btn").forEach(btn=>btn.addEventListener("click",async()=>{{
  const entered=prompt(`Enter the manager code chosen by ${{btn.dataset.shopName}}. Use 6–20 letters or numbers:`);
  if(entered===null)return;
  const managerCode=entered.toUpperCase().replace(/[^A-Z0-9]/g,"");
  if(managerCode.length<6 || managerCode.length>20){{alert("Manager code must contain 6–20 letters or numbers.");return}}
  if(!confirm(`Save ${{managerCode}} as the manager code for ${{btn.dataset.shopName}}? The previous code and manager sessions will stop working.`))return;
  btn.disabled=true;
  const original=btn.textContent;
  btn.textContent="SAVING…";
  try{{
    const response=await fetch("/admin/api/manager-code",{{
      method:"POST",
      headers:{{"Content-Type":"application/json"}},
      body:JSON.stringify({{shopId:btn.dataset.shopId,managerCode}})
    }});
    const data=await response.json();
    if(!response.ok)throw new Error(data.code||"Could not save code");
    managerCodes[btn.dataset.shopId]=managerCode;renderManagerCode(btn.dataset.shopId,true);
    alert("Manager code saved. The shop owner can now use their chosen code.");
  }}catch(error){{
    alert(error.message||"Could not save manager code.");
  }}finally{{
    btn.disabled=false;
    btn.textContent=original;
  }}
}}));
loadGoogleUsage();
loadManagerCodes();
</script>
</body>
</html>
"""
    (admin_dir/"index.html").write_text(admin_html,encoding="utf-8")
    print(f"Generated admin dashboard with {len(shops)} shop(s), {active_count} active")

if __name__=="__main__":
    main()
