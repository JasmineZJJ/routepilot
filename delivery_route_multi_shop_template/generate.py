from pathlib import Path
import csv, shutil, re
ROOT=Path(__file__).resolve().parent; TEMPLATE=ROOT/"template"; BUILDS=ROOT/"builds"
def norm_eircode(v):
    x="".join(c for c in v.upper() if c.isalnum())
    return x[:3]+" "+x[3:] if len(x)==7 else v.strip().upper()
def main():
    rows=list(csv.DictReader((ROOT/"shops.csv").open(encoding="utf-8-sig")))
    if BUILDS.exists(): shutil.rmtree(BUILDS)
    BUILDS.mkdir()
    for r in rows:
        sid=r["shop_id"].strip(); out=BUILDS/sid; shutil.copytree(TEMPLATE,out)
        vals={"SHOP_ID":sid,"SHOP_NAME":r["shop_name"].strip(),"SHOP_EIRCODE":norm_eircode(r["eircode"]),"GOOGLE_API_KEY":r["api_key"].strip(),"SITE_NAME":r["site_name"].strip()}
        for p in out.rglob("*"):
            if p.is_file():
                try:s=p.read_text(encoding="utf-8")
                except:continue
                for k,v in vals.items():s=s.replace("{{"+k+"}}",v)
                p.write_text(s,encoding="utf-8")
        print("Generated:",out)
if __name__=="__main__": main()
