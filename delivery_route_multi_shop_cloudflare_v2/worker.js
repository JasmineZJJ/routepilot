import { SHOPS } from "./worker-shop-config.js";

const json=(data,status=200)=>new Response(JSON.stringify(data),{
  status,
  headers:{
    "Content-Type":"application/json; charset=utf-8",
    "Cache-Control":"no-store"
  }
});

function normaliseEircode(value){
  const raw=String(value||"").toUpperCase().replace(/[^A-Z0-9]/g,"");
  return raw.length===7 ? raw.slice(0,3)+" "+raw.slice(3) : "";
}

function durationToSeconds(value){
  if(!value)return null;
  const m=String(value).match(/^([0-9.]+)s$/);
  return m ? Number(m[1]) : null;
}

function apiKeyForShop(env,shopId){
  return env[`GOOGLE_API_KEY_${shopId}`] || "";
}

async function googleOneToMany(apiKey,origin,destinations){
  const body={
    origins:[{waypoint:{address:`${origin}, Ireland`}}],
    destinations:destinations.map(code=>({waypoint:{address:`${code}, Ireland`}})),
    travelMode:"DRIVE"
  };

  const response=await fetch(
    "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix",
    {
      method:"POST",
      headers:{
        "Content-Type":"application/json",
        "X-Goog-Api-Key":apiKey,
        "X-Goog-FieldMask":"originIndex,destinationIndex,status,condition,distanceMeters,duration"
      },
      body:JSON.stringify(body)
    }
  );

  let data=null;
  try{
    data=await response.json();
  }catch(e){
    throw Object.assign(new Error("GOOGLE_ERROR"),{detail:"Invalid Google response"});
  }

  if(!response.ok){
    console.error("Google Routes API error",response.status,data);
    throw Object.assign(new Error("GOOGLE_ERROR"),{
      detail:data?.error?.message || `Google status ${response.status}`
    });
  }

  const rows=Array.isArray(data)?data:[];
  const byIndex=new Map();

  for(const item of rows){
    if(item?.destinationIndex===undefined)continue;
    byIndex.set(Number(item.destinationIndex),{
      code:destinations[Number(item.destinationIndex)],
      seconds:durationToSeconds(item.duration),
      distanceMeters:item.distanceMeters ?? null,
      condition:item.condition || "UNKNOWN",
      status:item.status || null
    });
  }

  return destinations.map((code,i)=>byIndex.get(i) || {
    code,
    seconds:null,
    distanceMeters:null,
    condition:"UNKNOWN",
    status:null
  });
}

async function buildPlan(shop,apiKey,orders){
  const remaining=orders.map(o=>o.code);
  const orderByCode=Object.fromEntries(orders.map(o=>[o.code,o]));
  const sorted=[];
  const legDetails=[];
  let currentOrigin=shop.eircode;
  let currentLabel=shop.eircode;
  let apiElements=0;

  // Core route algorithm lives only here on the Worker.
  // Nearest-next: from the current stop, choose the fastest remaining destination.
  while(remaining.length){
    const candidates=await googleOneToMany(apiKey,currentOrigin,remaining);
    apiElements += remaining.length;

    const bad=candidates.filter(x=>x.seconds==null || x.condition!=="ROUTE_EXISTS");
    if(bad.length){
      const err=new Error("GOOGLE_ROUTE_MISSING");
      err.badCodes=bad.map(x=>x.code);
      throw err;
    }

    candidates.sort((a,b)=>a.seconds-b.seconds);
    const chosen=candidates[0];
    const order=orderByCode[chosen.code];

    sorted.push({id:order.id,code:order.code});
    legDetails.push({
      from:currentLabel,
      code:chosen.code,
      minutes:Math.max(1,Math.round(chosen.seconds/60)),
      distanceKm:Number((chosen.distanceMeters/1000).toFixed(1))
    });

    currentOrigin=chosen.code;
    currentLabel=chosen.code;
    remaining.splice(remaining.indexOf(chosen.code),1);
  }

  return {
    route:sorted,
    routeStats:{
      deliveryMinutes:null,
      returnMinutes:null,
      roundTripMinutes:null,
      avgDeliveryMinutes:null,
      deliveryKm:null,
      roundTripKm:null,
      method:"Route Pilot backend nearest-next",
      legDetails,
      apiElements
    }
  };
}


function shopStatus(shopId,env){
  const id=String(shopId||"").trim();
  const shop=SHOPS[id];
  return {
    shopId:id,
    exists:Boolean(shop),
    status:shop?.status || null,
    siteName:shop?.siteName || null,
    secretConfigured:Boolean(shop && apiKeyForShop(env,id))
  };
}

async function handlePlan(request,env){
  let payload;
  try{
    payload=await request.json();
  }catch(e){
    return json({code:"INVALID_JSON"},400);
  }

  const shopId=String(payload?.shopId||"").trim();
  const shop=SHOPS[shopId];

  if(!shop)return json({code:"UNKNOWN_SHOP",shopId,knownShopCount:Object.keys(SHOPS).length},404);
  if(shop.status!=="active")return json({code:"SHOP_INACTIVE"},403);

  // Same-origin browser check + shop-path check.
  const referer=request.headers.get("Referer");
  if(referer){
    try{
      const ref=new URL(referer);
      const requestUrl=new URL(request.url);
      const expectedPrefix=`/${shop.siteName}/`;
      if(ref.host!==requestUrl.host || !ref.pathname.startsWith(expectedPrefix)){
        return json({code:"SHOP_PATH_MISMATCH"},403);
      }
    }catch(e){
      return json({code:"INVALID_REFERER"},403);
    }
  }

  const rawOrders=Array.isArray(payload?.orders)?payload.orders:[];
  if(rawOrders.length<1 || rawOrders.length>20){
    return json({code:"INVALID_ORDER_COUNT"},400);
  }

  const seen=new Set();
  const orders=[];

  for(const raw of rawOrders){
    const code=normaliseEircode(raw?.code);
    const id=Number(raw?.id);
    if(!code || !Number.isFinite(id))return json({code:"INVALID_ORDER"},400);
    if(code===shop.eircode)return json({code:"SHOP_AS_ORDER",badCodes:[code]},400);
    if(seen.has(code))return json({code:"DUPLICATE_ORDER",badCodes:[code]},400);
    seen.add(code);
    orders.push({id,code});
  }

  const apiKey=apiKeyForShop(env,shopId);
  if(!apiKey)return json({code:"API_KEY_MISSING"},500);

  try{
    const result=await buildPlan(shop,apiKey,orders);
    return json(result);
  }catch(e){
    console.error("Route plan error",e);
    if(e?.message==="GOOGLE_ROUTE_MISSING"){
      return json({code:"GOOGLE_ROUTE_MISSING",badCodes:e.badCodes||[]},422);
    }
    return json({code:"GOOGLE_ERROR",detail:e?.detail||""},502);
  }
}

export default {
  async fetch(request,env){
    const url=new URL(request.url);

    if(url.pathname==="/api/shop-status"){
      if(request.method!=="GET")return json({code:"METHOD_NOT_ALLOWED"},405);
      const shopId=url.searchParams.get("shopId")||"";
      const status=shopStatus(shopId,env);
      if(!status.exists)return json({...status,code:"UNKNOWN_SHOP"},404);
      return json(status,200);
    }

    if(url.pathname==="/api/plan"){
      if(request.method!=="POST")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handlePlan(request,env);
    }

    return env.ASSETS.fetch(request);
  }
};
