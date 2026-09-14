import { SHOPS } from "./worker-shop-config.js";

const json=(data,status=200)=>new Response(JSON.stringify(data),{
  status,
  headers:{
    "Content-Type":"application/json; charset=utf-8",
    "Cache-Control":"no-store"
  }
});

const DRIVER_SESSION_SECONDS=12*60*60;
const MANAGER_SESSION_SECONDS=30*24*60*60;
const DEFAULT_MAX_DRIVER_SLOTS=5;

function cookieValue(request,name){
  const raw=request.headers.get("Cookie")||"";
  for(const part of raw.split(";")){
    const [key,...rest]=part.trim().split("=");
    if(key===name)return decodeURIComponent(rest.join("="));
  }
  return "";
}

function cookieHeader(name,value,maxAge){
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function jsonWithCookie(data,status,name,value,maxAge){
  const response=json(data,status);
  response.headers.set("Set-Cookie",cookieHeader(name,value,maxAge));
  return response;
}

function bytesToBase64Url(bytes){
  let raw="";
  for(const byte of bytes)raw+=String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
}

function base64UrlToBytes(value){
  const normal=value.replace(/-/g,"+").replace(/_/g,"/");
  const padded=normal+"=".repeat((4-normal.length%4)%4);
  const raw=atob(padded);
  return Uint8Array.from(raw,ch=>ch.charCodeAt(0));
}

function randomToken(size=32){
  const bytes=new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

async function hmacHex(secret,value){
  if(!secret)throw new Error("AUTH_SIGNING_SECRET_MISSING");
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const signed=await crypto.subtle.sign("HMAC",key,enc.encode(value));
  return [...new Uint8Array(signed)].map(x=>x.toString(16).padStart(2,"0")).join("");
}

async function encryptionKey(secret){
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw",digest,{name:"AES-GCM"},false,["encrypt","decrypt"]);
}

async function encryptCode(secret,value){
  const iv=new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv},await encryptionKey(secret),new TextEncoder().encode(value));
  return `${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(encrypted))}`;
}

async function decryptCode(secret,value){
  if(!value || !value.includes("."))return null;
  const [iv,ciphertext]=value.split(".");
  try{
    const decrypted=await crypto.subtle.decrypt({name:"AES-GCM",iv:base64UrlToBytes(iv)},await encryptionKey(secret),base64UrlToBytes(ciphertext));
    return new TextDecoder().decode(decrypted);
  }catch(e){return null}
}

function requireAuthStorage(env){
  if(!env.AUTH_KV)throw new Error("AUTH_KV_MISSING");
  if(!env.ROUTEPILOT_DB)throw new Error("ROUTEPILOT_DB_MISSING");
  if(!env.AUTH_SIGNING_SECRET)throw new Error("AUTH_SIGNING_SECRET_MISSING");
}

function parseJsonArray(value){
  if(!value)return [];
  try{const parsed=JSON.parse(value);return Array.isArray(parsed)?parsed:[]}catch(e){return []}
}

function slotFromRow(row){
  if(!row)return null;
  return {
    status:row.status,sessionHash:row.session_hash||null,driverName:row.driver_name||null,
    deliveredCount:Number(row.delivered_count||0),remainingCount:Number(row.remaining_count||0),
    remainingOrders:parseJsonArray(row.remaining_orders_json),orderAssignments:parseJsonArray(row.order_assignments_json),
    location:row.latitude===null||row.latitude===undefined||row.longitude===null||row.longitude===undefined?null:{latitude:Number(row.latitude),longitude:Number(row.longitude),accuracy:row.accuracy===null||row.accuracy===undefined?null:Number(row.accuracy)},
    locationUpdatedAt:row.location_updated_at===null||row.location_updated_at===undefined?null:Number(row.location_updated_at),
    createdAt:Number(row.created_at||0),expiresAt:Number(row.expires_at||0)
  };
}

function shopAccessRequired(shop){
  return (shop?.accessMode||"protected")==="protected";
}

function maxDriverSlots(shop){
  const value=Number(shop?.maxDriverSlots||DEFAULT_MAX_DRIVER_SLOTS);
  return Number.isInteger(value)&&value>=1&&value<=20?value:DEFAULT_MAX_DRIVER_SLOTS;
}

async function readJsonKV(env,key){
  const value=await env.AUTH_KV.get(key,"json");
  return value||null;
}

async function getSlot(env,shopId,slot){
  const row=await env.ROUTEPILOT_DB.prepare(`SELECT * FROM driver_slots WHERE shop_id=? AND slot=?`).bind(shopId,slot).first();
  if(!row)return null;
  if(Number(row.expires_at)<=Date.now()){
    await env.ROUTEPILOT_DB.prepare(`DELETE FROM driver_slots WHERE shop_id=? AND slot=?`).bind(shopId,slot).run();
    return null;
  }
  return slotFromRow(row);
}

async function verifyDriver(request,env,shopId){
  const shop=SHOPS[shopId];
  if(!shop || !shopAccessRequired(shop))return Boolean(shop);
  requireAuthStorage(env);
  const token=cookieValue(request,"rp_driver");
  if(!token)return false;
  const tokenHash=await hmacHex(env.AUTH_SIGNING_SECRET,`driver-session|${token}`);
  const session=await readJsonKV(env,`driver_session:${tokenHash}`);
  if(!session || session.shopId!==shopId || Number(session.expiresAt)<=Date.now())return false;
  if(Number(session.slot)<1 || Number(session.slot)>maxDriverSlots(shop))return false;
  const slot=await getSlot(env,shopId,Number(session.slot));
  return Boolean(slot && slot.sessionHash===tokenHash);
}

async function verifiedDriverContext(request,env,shopId){
  const shop=SHOPS[shopId];
  if(!shop || !shopAccessRequired(shop))return null;
  requireAuthStorage(env);
  const token=cookieValue(request,"rp_driver");if(!token)return null;
  const tokenHash=await hmacHex(env.AUTH_SIGNING_SECRET,`driver-session|${token}`);
  const session=await readJsonKV(env,`driver_session:${tokenHash}`);
  if(!session || session.shopId!==shopId || Number(session.expiresAt)<=Date.now())return null;
  if(Number(session.slot)<1 || Number(session.slot)>maxDriverSlots(shop))return null;
  const slot=await getSlot(env,shopId,Number(session.slot));
  if(!slot || slot.sessionHash!==tokenHash)return null;
  return {tokenHash,session,slot};
}

async function verifyManager(request,env,shopId){
  requireAuthStorage(env);
  const token=cookieValue(request,"rp_manager");
  if(!token)return false;
  const tokenHash=await hmacHex(env.AUTH_SIGNING_SECRET,`manager-session|${token}`);
  const session=await readJsonKV(env,`manager_session:${tokenHash}`);
  if(!session || session.shopId!==shopId || Number(session.expiresAt)<=Date.now())return false;
  const record=await readJsonKV(env,`manager:${shopId}`);
  return Boolean(record && Number(record.version)===Number(session.version));
}

async function handleDriverSession(request,env,url){
  const shopId=String(url.searchParams.get("shopId")||"").trim();
  const shop=SHOPS[shopId];
  if(!shop)return json({code:"UNKNOWN_SHOP"},404);
  if(shop.status!=="active")return json({code:"SHOP_INACTIVE",authenticated:false},403);
  if(!shopAccessRequired(shop))return json({authenticated:true,accessMode:"open",shopId},200);
  try{
    return json({authenticated:await verifyDriver(request,env,shopId),accessMode:"protected",shopId},200);
  }catch(e){
    return json({code:e.message||"AUTH_CONFIGURATION_ERROR",authenticated:false},500);
  }
}

async function handleCurrentDriverSession(request,env){
  try{requireAuthStorage(env)}catch(e){return json({code:e.message,authenticated:false},500)}
  const token=cookieValue(request,"rp_driver");
  if(!token)return json({authenticated:false},200);
  const tokenHash=await hmacHex(env.AUTH_SIGNING_SECRET,`driver-session|${token}`);
  const session=await readJsonKV(env,`driver_session:${tokenHash}`);
  if(!session||Number(session.expiresAt)<=Date.now())return json({authenticated:false},200);
  const shop=SHOPS[session.shopId];
  if(!shop||shop.status!=="active")return json({authenticated:false},200);
  const slot=await getSlot(env,session.shopId,Number(session.slot));
  if(!slot||slot.sessionHash!==tokenHash)return json({authenticated:false},200);
  return json({authenticated:true,shopId:session.shopId,siteName:shop.siteName,shopName:shop.name,expiresAt:session.expiresAt},200);
}

async function handleDriverLogin(request,env){
  try{requireAuthStorage(env)}catch(e){return json({code:e.message},500)}
  let payload;
  try{payload=await request.json()}catch(e){return json({code:"INVALID_JSON"},400)}
  const shopId=String(payload?.shopId||"").trim();
  const driverName=String(payload?.driverName||"").trim().replace(/[\u0000-\u001f\u007f]/g,"").slice(0,40);
  const latitude=Number(payload?.location?.latitude);
  const longitude=Number(payload?.location?.longitude);
  const accuracy=Number(payload?.location?.accuracy);
  const shop=SHOPS[shopId];
  if(!shop)return json({code:"UNKNOWN_SHOP"},404);
  if(shop.status!=="active")return json({code:"SHOP_INACTIVE"},403);
  if(!shopAccessRequired(shop))return json({ok:true,accessMode:"open"},200);
  if(!driverName)return json({code:"INVALID_DRIVER_NAME"},400);
  if(!Number.isFinite(latitude)||latitude < -90||latitude > 90||!Number.isFinite(longitude)||longitude < -180||longitude > 180)return json({code:"SHOP_LOCATION_REQUIRED"},400);
  if(Number.isFinite(accuracy)&&accuracy>750)return json({code:"LOCATION_NOT_ACCURATE"},400);

  const ip=request.headers.get("CF-Connecting-IP")||"unknown";
  const attemptKey=`login_attempt:${shopId}:${ip}`;
  const attempts=Number(await env.AUTH_KV.get(attemptKey)||0);
  if(attempts>=20)return json({code:"TOO_MANY_ATTEMPTS"},429);
  await env.AUTH_KV.put(attemptKey,String(attempts+1),{expirationTtl:600});

  const now=Date.now();
  // Clear expired live rows in one D1 statement before checking availability.
  await env.ROUTEPILOT_DB.prepare(`DELETE FROM driver_slots WHERE shop_id=? AND expires_at<=?`).bind(shopId,now).run();

  const duplicate=await env.ROUTEPILOT_DB.prepare(`SELECT slot FROM driver_slots WHERE shop_id=? AND status='active' AND lower(trim(driver_name))=lower(trim(?)) LIMIT 1`).bind(shopId,driverName).first();
  if(duplicate)return json({code:"DRIVER_NAME_IN_USE"},409);

  const apiKey=apiKeyForShop(env,shopId);
  if(!apiKey)return json({code:"API_KEY_MISSING"},500);
  let distanceMeters;
  try{distanceMeters=await googleDistanceFromLocation(apiKey,latitude,longitude,shop.eircode)}
  catch(e){console.error("Shop proximity check failed",shopId,e?.message||e);return json({code:"LOCATION_CHECK_FAILED"},502)}
  if(!Number.isFinite(distanceMeters)||distanceMeters>1000+(Number.isFinite(accuracy)?Math.max(0,Math.min(accuracy,750)):0))return json({code:"OUTSIDE_SHOP_AREA",distanceMeters:Math.round(distanceMeters||0)},403);

  const usedRows=await env.ROUTEPILOT_DB.prepare(`SELECT slot FROM driver_slots WHERE shop_id=?`).bind(shopId).all();
  const used=new Set((usedRows.results||[]).map(row=>Number(row.slot)));
  let slotNumber=null;
  for(let slot=1;slot<=maxDriverSlots(shop);slot++){if(!used.has(slot)){slotNumber=slot;break}}
  if(slotNumber===null)return json({code:"NO_DRIVER_SLOTS"},409);

  const token=randomToken();
  const tokenHash=await hmacHex(env.AUTH_SIGNING_SECRET,`driver-session|${token}`);
  const expiresAt=now+DRIVER_SESSION_SECONDS*1000;
  const session={shopId,slot:slotNumber,driverName,createdAt:now,expiresAt};
  await env.AUTH_KV.put(`driver_session:${tokenHash}`,JSON.stringify(session),{expirationTtl:DRIVER_SESSION_SECONDS});
  await env.ROUTEPILOT_DB.prepare(`INSERT INTO driver_slots (shop_id,slot,status,session_hash,driver_name,delivered_count,remaining_count,remaining_orders_json,order_assignments_json,latitude,longitude,accuracy,location_updated_at,created_at,expires_at) VALUES (?,?,?,?,?,0,0,'[]','[]',NULL,NULL,NULL,NULL,?,?)`).bind(shopId,slotNumber,"active",tokenHash,driverName,now,expiresAt).run();
  await env.AUTH_KV.delete(attemptKey);
  return jsonWithCookie({ok:true,shopId,slot:slotNumber,expiresAt},200,"rp_driver",token,DRIVER_SESSION_SECONDS);
}

async function handleDriverLogout(request,env){
  const token=cookieValue(request,"rp_driver");
  if(token && env.AUTH_KV && env.AUTH_SIGNING_SECRET){
    const tokenHash=await hmacHex(env.AUTH_SIGNING_SECRET,`driver-session|${token}`);
    const session=await readJsonKV(env,`driver_session:${tokenHash}`);
    if(session){
      if(env.ROUTEPILOT_DB)await env.ROUTEPILOT_DB.prepare(`DELETE FROM driver_slots WHERE shop_id=? AND slot=? AND session_hash=?`).bind(session.shopId,Number(session.slot),tokenHash).run();
      await env.AUTH_KV.delete(`driver_session:${tokenHash}`);
    }
  }
  return jsonWithCookie({ok:true},200,"rp_driver","",0);
}

async function handleDriverActivity(request,env){
  let payload;try{payload=await request.json()}catch(e){return json({code:"INVALID_JSON"},400)}
  const shopId=String(payload?.shopId||"").trim();
  if(!SHOPS[shopId])return json({code:"UNKNOWN_SHOP"},404);
  let context;try{context=await verifiedDriverContext(request,env,shopId)}catch(e){return json({code:e.message},500)}
  if(!context)return json({code:"DRIVER_AUTH_REQUIRED"},401);
  const {session,slot}=context;
  const updated={...slot};
  if(payload.deliveredDelta!==undefined){
    const delta=Number(payload.deliveredDelta);
    if(!Number.isInteger(delta)||Math.abs(delta)>100)return json({code:"INVALID_DELIVERY_DELTA"},400);
    updated.deliveredCount=Math.max(0,Number(updated.deliveredCount||0)+delta);
  }
  if(payload.remainingCount!==undefined){
    const remainingCount=Number(payload.remainingCount);
    if(!Number.isInteger(remainingCount)||remainingCount<0||remainingCount>500)return json({code:"INVALID_REMAINING_COUNT"},400);
    updated.remainingCount=remainingCount;
  }
  let remainingOrdersForAssignment=null;
  let deliveredOrdersForAssignment=null;
  if(payload.remainingOrders!==undefined){
    if(!Array.isArray(payload.remainingOrders)||payload.remainingOrders.length>100)return json({code:"INVALID_REMAINING_ORDERS"},400);
    const remainingOrders=[];
    for(const raw of payload.remainingOrders){const id=Number(raw?.id),code=normaliseEircode(raw?.code);if(!Number.isFinite(id)||!code)return json({code:"INVALID_REMAINING_ORDERS"},400);remainingOrders.push({id,code})}
    updated.remainingOrders=remainingOrders;updated.remainingCount=remainingOrders.length;remainingOrdersForAssignment=remainingOrders;
  }
  if(payload.deliveredOrders!==undefined){
    if(!Array.isArray(payload.deliveredOrders)||payload.deliveredOrders.length>100)return json({code:"INVALID_DELIVERED_ORDERS"},400);
    const deliveredOrders=[];
    for(const raw of payload.deliveredOrders){const id=Number(raw?.id),code=normaliseEircode(raw?.code);if(!Number.isFinite(id)||!code)return json({code:"INVALID_DELIVERED_ORDERS"},400);deliveredOrders.push({id,code})}
    deliveredOrdersForAssignment=deliveredOrders;
  }
  if(remainingOrdersForAssignment!==null||deliveredOrdersForAssignment!==null){
    const assignments=Array.isArray(updated.orderAssignments)?updated.orderAssignments.slice(-300):[];
    const byKey=new Map(assignments.map(order=>[`${order.id}|${normaliseEircode(order.code)}`,order]));
    const now=Date.now();
    for(const order of deliveredOrdersForAssignment||[])byKey.set(`${order.id}|${order.code}`,{...order,status:"delivered",updatedAt:now});
    for(const order of remainingOrdersForAssignment||[])byKey.set(`${order.id}|${order.code}`,{...order,status:"pending",updatedAt:now});
    updated.orderAssignments=Array.from(byKey.values()).sort((a,b)=>Number(a.updatedAt||0)-Number(b.updatedAt||0)).slice(-300);
  }
  if(payload.location!==undefined){
    const latitude=Number(payload.location?.latitude),longitude=Number(payload.location?.longitude),accuracy=Number(payload.location?.accuracy);
    if(!Number.isFinite(latitude)||latitude < -90||latitude > 90||!Number.isFinite(longitude)||longitude < -180||longitude > 180)return json({code:"INVALID_LOCATION"},400);
    updated.location={latitude,longitude,accuracy:Number.isFinite(accuracy)?Math.max(0,Math.round(accuracy)):null};updated.locationUpdatedAt=Date.now();
  }
  const loc=updated.location;
  await env.ROUTEPILOT_DB.prepare(`UPDATE driver_slots SET delivered_count=?,remaining_count=?,remaining_orders_json=?,order_assignments_json=?,latitude=?,longitude=?,accuracy=?,location_updated_at=? WHERE shop_id=? AND slot=? AND session_hash=?`).bind(
    Number(updated.deliveredCount||0),Number(updated.remainingCount||0),JSON.stringify(updated.remainingOrders||[]),JSON.stringify(updated.orderAssignments||[]),
    loc?Number(loc.latitude):null,loc?Number(loc.longitude):null,loc?.accuracy??null,updated.locationUpdatedAt||null,shopId,Number(session.slot),context.tokenHash
  ).run();
  return json({ok:true,deliveredCount:Number(updated.deliveredCount||0),locationUpdatedAt:updated.locationUpdatedAt||null});
}

async function handleManagerLogin(request,env){
  try{requireAuthStorage(env)}catch(e){return json({code:e.message},500)}
  let payload;
  try{payload=await request.json()}catch(e){return json({code:"INVALID_JSON"},400)}
  const shopId=String(payload?.shopId||"").trim();
  const code=String(payload?.code||"").toUpperCase().replace(/[^A-Z0-9]/g,"");
  const shop=SHOPS[shopId];
  if(!shop)return json({code:"UNKNOWN_SHOP"},404);
  const record=await readJsonKV(env,`manager:${shopId}`);
  if(!record)return json({code:"MANAGER_NOT_CONFIGURED"},403);
  const hash=await hmacHex(env.AUTH_SIGNING_SECRET,`manager-code|${shopId}|${code}`);
  if(hash!==record.codeHash)return json({code:"INVALID_MANAGER_CODE"},401);
  const token=randomToken();
  const tokenHash=await hmacHex(env.AUTH_SIGNING_SECRET,`manager-session|${token}`);
  const now=Date.now();
  const expiresAt=now+MANAGER_SESSION_SECONDS*1000;
  await env.AUTH_KV.put(`manager_session:${tokenHash}`,JSON.stringify({shopId,version:record.version,createdAt:now,expiresAt}),{expirationTtl:MANAGER_SESSION_SECONDS});
  return jsonWithCookie({ok:true,shopId,expiresAt},200,"rp_manager",token,MANAGER_SESSION_SECONDS);
}

async function managerStatus(env,shopId){
  const now=Date.now();
  await env.ROUTEPILOT_DB.prepare(`DELETE FROM driver_slots WHERE shop_id=? AND expires_at<=?`).bind(shopId,now).run();
  const result=await env.ROUTEPILOT_DB.prepare(`SELECT slot,status,driver_name,delivered_count,remaining_count,remaining_orders_json,order_assignments_json,created_at,expires_at FROM driver_slots WHERE shop_id=? ORDER BY slot`).bind(shopId).all();
  const bySlot=new Map((result.results||[]).map(row=>[Number(row.slot),row]));
  const slots=[];
  for(let slot=1;slot<=maxDriverSlots(SHOPS[shopId]);slot++){
    const row=bySlot.get(slot);
    slots.push(row?{slot,status:row.status,driverName:row.driver_name||null,deliveredCount:Number(row.delivered_count||0),remainingCount:Number(row.remaining_count||0),remainingOrders:parseJsonArray(row.remaining_orders_json),orderAssignments:parseJsonArray(row.order_assignments_json),createdAt:Number(row.created_at||0),expiresAt:Number(row.expires_at||0)}:{slot,status:"available",driverName:null,deliveredCount:0,remainingCount:0,remainingOrders:[],orderAssignments:[],createdAt:null,expiresAt:null});
  }
  return slots;
}

async function managerLocation(env,shopId,slotNumber){
  const row=await env.ROUTEPILOT_DB.prepare(`SELECT status,latitude,longitude,accuracy,location_updated_at,expires_at FROM driver_slots WHERE shop_id=? AND slot=?`).bind(shopId,slotNumber).first();
  if(!row||row.status!=="active"||Number(row.expires_at)<=Date.now())return null;
  if(row.latitude===null||row.latitude===undefined||row.longitude===null||row.longitude===undefined)return {location:null,locationUpdatedAt:null};
  return {location:{latitude:Number(row.latitude),longitude:Number(row.longitude),accuracy:row.accuracy===null||row.accuracy===undefined?null:Number(row.accuracy)},locationUpdatedAt:row.location_updated_at===null||row.location_updated_at===undefined?null:Number(row.location_updated_at)};
}

async function handleManagerApi(request,env,url){
  try{requireAuthStorage(env)}catch(e){return json({code:e.message},500)}
  let payload={};
  if(request.method==="POST"){try{payload=await request.json()}catch(e){return json({code:"INVALID_JSON"},400)}}
  const shopId=String(payload.shopId||url.searchParams.get("shopId")||"").trim();
  const shop=SHOPS[shopId];
  if(!shop)return json({code:"UNKNOWN_SHOP"},404);
  if(!await verifyManager(request,env,shopId))return json({code:"MANAGER_AUTH_REQUIRED"},401);

  if(url.pathname==="/api/manager/status")return json({ok:true,shopId,shopName:shop.name,status:shop.status,accessMode:shop.accessMode||"protected",slots:await managerStatus(env,shopId)});
  if(url.pathname==="/api/manager/location"){
    const slotNumber=Number(url.searchParams.get("slot"));
    if(!Number.isInteger(slotNumber)||slotNumber<1||slotNumber>maxDriverSlots(shop))return json({code:"INVALID_SLOT"},400);
    const result=await managerLocation(env,shopId,slotNumber);
    if(!result)return json({code:"DRIVER_NOT_ACTIVE"},404);
    return json({ok:true,slot:slotNumber,...result});
  }
  if(url.pathname==="/api/manager/revoke"){
    const slotNumber=Number(payload.slot);
    if(slotNumber<1||slotNumber>maxDriverSlots(shop))return json({code:"INVALID_SLOT"},400);
    const row=await env.ROUTEPILOT_DB.prepare(`SELECT session_hash,created_at FROM driver_slots WHERE shop_id=? AND slot=?`).bind(shopId,slotNumber).first();
    const expectedCreatedAt=Number(payload.expectedCreatedAt);
    if(!row||!Number.isFinite(expectedCreatedAt)||Number(row.created_at)!==expectedCreatedAt)return json({code:"SLOT_CHANGED"},409);
    if(row.session_hash)await env.AUTH_KV.delete(`driver_session:${row.session_hash}`);
    await env.ROUTEPILOT_DB.prepare(`DELETE FROM driver_slots WHERE shop_id=? AND slot=?`).bind(shopId,slotNumber).run();
    return json({ok:true,slots:await managerStatus(env,shopId)});
  }
  if(url.pathname==="/api/manager/revoke-all"){
    const rows=await env.ROUTEPILOT_DB.prepare(`SELECT session_hash FROM driver_slots WHERE shop_id=?`).bind(shopId).all();
    for(const row of rows.results||[]){if(row.session_hash)await env.AUTH_KV.delete(`driver_session:${row.session_hash}`)}
    await env.ROUTEPILOT_DB.prepare(`DELETE FROM driver_slots WHERE shop_id=?`).bind(shopId).run();
    return json({ok:true,slots:await managerStatus(env,shopId)});
  }
  return json({code:"NOT_FOUND"},404);
}

async function handleAdminManagerCode(request,env){
  if(!request.headers.get("Cf-Access-Jwt-Assertion"))return json({code:"ADMIN_ACCESS_REQUIRED"},401);
  try{requireAuthStorage(env)}catch(e){return json({code:e.message},500)}
  if(request.method==="GET"){
    const codes={};
    for(const shopId of Object.keys(SHOPS)){
      const record=await readJsonKV(env,`manager:${shopId}`);
      codes[shopId]=record?.encryptedCode?await decryptCode(env.AUTH_SIGNING_SECRET,record.encryptedCode):null;
    }
    return json({ok:true,codes});
  }
  let payload;
  try{payload=await request.json()}catch(e){return json({code:"INVALID_JSON"},400)}
  const shopId=String(payload?.shopId||"").trim();
  if(!SHOPS[shopId])return json({code:"UNKNOWN_SHOP"},404);
  const code=String(payload?.managerCode||"").toUpperCase().replace(/[^A-Z0-9]/g,"");
  if(code.length<6 || code.length>20)return json({code:"INVALID_MANAGER_CODE_FORMAT"},400);
  const existing=await readJsonKV(env,`manager:${shopId}`);
  const codeHash=await hmacHex(env.AUTH_SIGNING_SECRET,`manager-code|${shopId}|${code}`);
  const encryptedCode=await encryptCode(env.AUTH_SIGNING_SECRET,code);
  const version=Number(existing?.version||0)+1;
  await env.AUTH_KV.put(`manager:${shopId}`,JSON.stringify({codeHash,encryptedCode,version,updatedAt:Date.now()}));
  return json({ok:true,shopId,version});
}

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
  // Prefer a per-shop key, but allow one shared Google key for all shops.
  // This keeps shop registration independent from whether a shop-specific secret exists.
  return env[`GOOGLE_API_KEY_${shopId}`] || env.GOOGLE_API_KEY || "";
}

async function googleDistanceFromLocation(apiKey,latitude,longitude,destination){
  const body={
    origin:{location:{latLng:{latitude,longitude}}},
    destination:{address:`${destination}, Ireland`},
    travelMode:"DRIVE"
  };
  const response=await fetch("https://routes.googleapis.com/directions/v2:computeRoutes",{
    method:"POST",
    headers:{"Content-Type":"application/json","X-Goog-Api-Key":apiKey,"X-Goog-FieldMask":"routes.distanceMeters"},
    body:JSON.stringify(body)
  });
  let data=null;try{data=await response.json()}catch(e){}
  if(!response.ok)throw new Error(data?.error?.message||`Google status ${response.status}`);
  const distance=Number(data?.routes?.[0]?.distanceMeters);
  if(!Number.isFinite(distance))throw new Error("ROUTE_MISSING");
  return distance;
}


async function geocodeIrishEircode(apiKey,eircode,env,usage){
  const normalized=normaliseEircode(eircode);
  const cacheKey=`eircode_geocode_v1:${normalized.replace(/\s/g,"")}`;

  if(env.AUTH_KV){
    const cached=await env.AUTH_KV.get(cacheKey,"json");
    if(cached){
      usage.geocodingCacheHits += 1;
      return cached;
    }
  }

  usage.geocodingRequests += 1;
  const components=`postal_code:${normalized}|country:IE`;
  const url=`https://maps.googleapis.com/maps/api/geocode/json?components=${encodeURIComponent(components)}&language=en&region=ie&key=${encodeURIComponent(apiKey)}`;
  const response=await fetch(url);
  let data=null;try{data=await response.json()}catch(e){}

  if(!response.ok||!["OK","ZERO_RESULTS"].includes(data?.status)){
    throw Object.assign(new Error("EIRCODE_VALIDATION_UNAVAILABLE"),{detail:data?.error_message||`Google Geocoding status ${data?.status||response.status}`});
  }

  const target=normalized;
  let result=null;
  for(const candidate of (data.results||[])){
    if(candidate.partial_match)continue;
    const components=Array.isArray(candidate.address_components)?candidate.address_components:[];
    const postal=components.find(part=>part.types?.includes("postal_code"));
    const country=components.find(part=>part.types?.includes("country"));
    if(normaliseEircode(postal?.long_name)!==target||String(country?.short_name||"").toUpperCase()!=="IE")continue;
    const lat=Number(candidate?.geometry?.location?.lat);
    const lon=Number(candidate?.geometry?.location?.lng);
    if(Number.isFinite(lat)&&Number.isFinite(lon)){
      result={valid:true,lat,lon};
      break;
    }
  }

  if(!result)result={valid:false};

  // Google EEA terms allow temporary caching of Geocoding lat/lng for up to 30 days.
  if(env.AUTH_KV)await env.AUTH_KV.put(cacheKey,JSON.stringify(result),{expirationTtl:30*24*60*60});
  return result;
}

function valhallaBaseUrl(env){
  return String(env.VALHALLA_BASE_URL||"https://valhalla1.openstreetmap.de").replace(/\/$/,"");
}

async function fetchWithTimeout(url,options={},timeoutMs=4500){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort("timeout"),timeoutMs);
  try{return await fetch(url,{...options,signal:controller.signal})}
  finally{clearTimeout(timer)}
}

async function valhallaMatrix(points,env,usage){
  const body={
    sources:points.map(p=>({lat:p.lat,lon:p.lon})),
    targets:points.map(p=>({lat:p.lat,lon:p.lon})),
    costing:"auto",
    units:"kilometers",
    verbose:true
  };

  const url=`${valhallaBaseUrl(env)}/sources_to_targets`;
  const retryableStatuses=new Set([429,502,503,504]);
  let lastDetail="unknown";

  // Public Valhalla demo servers can occasionally return a transient 502/503.
  // Retry once before falling back to Google so a brief upstream hiccup does not
  // immediately consume Google Matrix elements.
  for(let attempt=1;attempt<=2;attempt++){
    usage.valhallaRequests += 1;
    let response;
    try{
      response=await fetchWithTimeout(url,{
        method:"POST",
        headers:{"Content-Type":"application/json","X-Client-Id":"routepilot"},
        body:JSON.stringify(body)
      },4500);
    }catch(e){
      lastDetail=e?.name==="AbortError"?"timeout":String(e?.message||e);
      if(attempt<2)continue;
      throw Object.assign(new Error("VALHALLA_UNAVAILABLE"),{detail:lastDetail});
    }

    let data=null;
    try{data=await response.json()}catch(e){}
    if(response.ok&&Array.isArray(data?.sources_to_targets))return data.sources_to_targets;

    lastDetail=`HTTP ${response.status}`;
    if(attempt<2&&retryableStatuses.has(response.status))continue;
    throw Object.assign(new Error("VALHALLA_UNAVAILABLE"),{detail:lastDetail});
  }

  throw Object.assign(new Error("VALHALLA_UNAVAILABLE"),{detail:lastDetail});
}

function buildPlanFromValhallaMatrix(shop,orders,matrix,usage){
  const n=orders.length;
  if(!Array.isArray(matrix)||matrix.length!==n+1)throw new Error("VALHALLA_BAD_MATRIX");

  // Route Pilot's delivery goal is customer-first, not simply the shortest round trip.
  // For normal restaurant batches (<= 8 drops), compare every possible order and score it by:
  //   1) total customer arrival time (primary)
  //   2) last customer's arrival time (secondary)
  //   3) driver's full round-trip time (small tie-break / efficiency factor)
  // This naturally keeps nearby customers early in most cases, while avoiding a greedy
  // nearest-next choice that can create a poor overall delivery sequence.
  // For unusually large batches, fall back to nearest-next to avoid factorial growth.

  const cell=(fromIndex,toIndex)=>{
    const row=matrix[fromIndex];
    const c=Array.isArray(row)?row[toIndex]:null;
    const seconds=Number(c?.time);
    const distanceKm=Number(c?.distance);
    if(!Number.isFinite(seconds)||!Number.isFinite(distanceKm))return null;
    return {seconds,distanceKm};
  };

  const candidates=orders.map((order,index)=>({order,matrixIndex:index+1}));
  // At most one order can be marked priority by the driver UI.
  // A priority order is always delivered first; the remaining stops are then optimized normally.
  const priorityCandidate=candidates.find(x=>x.order.priority===true) || null;
  const normalCandidates=priorityCandidate ? candidates.filter(x=>x!==priorityCandidate) : candidates;

  const evaluateSequence=(sequence)=>{
    let currentIndex=0;
    let elapsedSeconds=0;
    let arrivalSumSeconds=0;
    let maxArrivalSeconds=0;
    let deliverySeconds=0;
    let deliveryKm=0;
    const legDetails=[];
    let currentLabel=shop.eircode;

    for(const stop of sequence){
      const leg=cell(currentIndex,stop.matrixIndex);
      if(!leg)return null;
      elapsedSeconds+=leg.seconds;
      deliverySeconds+=leg.seconds;
      deliveryKm+=leg.distanceKm;
      arrivalSumSeconds+=elapsedSeconds;
      maxArrivalSeconds=Math.max(maxArrivalSeconds,elapsedSeconds);
      legDetails.push({
        from:currentLabel,
        code:stop.order.code,
        minutes:Math.max(1,Math.round(leg.seconds/60)),
        distanceKm:Number(leg.distanceKm.toFixed(1)),
        arrivalMinutes:Math.max(1,Math.round(elapsedSeconds/60))
      });
      currentIndex=stop.matrixIndex;
      currentLabel=stop.order.code;
    }

    const returnLeg=cell(currentIndex,0);
    if(!returnLeg)return null;
    const roundTripSeconds=deliverySeconds+returnLeg.seconds;
    const roundTripKm=deliveryKm+returnLeg.distanceKm;

    // Customer delivery times dominate. The last-drop and driver-efficiency terms are
    // intentionally smaller so Route Pilot does not send a far order first just to save
    // a few minutes of total driving.
    const score = arrivalSumSeconds + (0.35*maxArrivalSeconds) + (0.05*roundTripSeconds);

    return {
      sequence,
      score,
      arrivalSumSeconds,
      maxArrivalSeconds,
      deliverySeconds,
      deliveryKm,
      returnSeconds:returnLeg.seconds,
      returnKm:returnLeg.distanceKm,
      roundTripSeconds,
      roundTripKm,
      legDetails
    };
  };

  let best=null;

  if(n<=8){
    // If a stop is priority, lock it in position 1 and optimize every remaining permutation.
    const pool=normalCandidates;
    const used=new Array(pool.length).fill(false);
    const seq=priorityCandidate ? [priorityCandidate] : [];
    const targetLength=n;
    const search=()=>{
      if(seq.length===targetLength){
        const evaluated=evaluateSequence(seq);
        if(!evaluated)return;
        if(!best||evaluated.score<best.score-0.001||(
          Math.abs(evaluated.score-best.score)<=0.001&&evaluated.maxArrivalSeconds<best.maxArrivalSeconds
        ))best=evaluated;
        return;
      }
      for(let i=0;i<pool.length;i++){
        if(used[i])continue;
        used[i]=true;
        seq.push(pool[i]);
        search();
        seq.pop();
        used[i]=false;
      }
    };
    search();
  }else{
    // Safety path for rare very large batches: priority first, then nearest-next.
    const remaining=[...normalCandidates];
    const seq=priorityCandidate ? [priorityCandidate] : [];
    let currentIndex=priorityCandidate ? priorityCandidate.matrixIndex : 0;
    while(remaining.length){
      let bestIdx=-1;
      let bestSeconds=Infinity;
      for(let i=0;i<remaining.length;i++){
        const leg=cell(currentIndex,remaining[i].matrixIndex);
        if(leg&&leg.seconds<bestSeconds){bestSeconds=leg.seconds;bestIdx=i;}
      }
      if(bestIdx<0)throw new Error("VALHALLA_ROUTE_MISSING");
      const [chosen]=remaining.splice(bestIdx,1);
      seq.push(chosen);
      currentIndex=chosen.matrixIndex;
    }
    best=evaluateSequence(seq);
  }

  if(!best)throw new Error("VALHALLA_ROUTE_MISSING");

  const sorted=best.sequence.map(stop=>({id:stop.order.id,code:stop.order.code}));
  const avgDeliveryMinutes=n?Math.round((best.arrivalSumSeconds/n)/60):0;

  return {
    route:sorted,
    routeStats:{
      deliveryMinutes:Math.round(best.deliverySeconds/60),
      returnMinutes:Math.round(best.returnSeconds/60),
      roundTripMinutes:Math.round(best.roundTripSeconds/60),
      avgDeliveryMinutes,
      maxDeliveryMinutes:Math.round(best.maxArrivalSeconds/60),
      deliveryKm:Number(best.deliveryKm.toFixed(1)),
      roundTripKm:Number(best.roundTripKm.toFixed(1)),
      method:n<=8?"Route Pilot delivery-time optimized · Valhalla":"Route Pilot nearest-next · Valhalla",
      engine:"valhalla",
      optimization:priorityCandidate ? "priority_first_then_customer_delivery_time" : (n<=8?"customer_delivery_time":"nearest_next_large_batch"),
      priorityOrderId:priorityCandidate?.order?.id ?? null,
      fallback:false,
      legDetails:best.legDetails,
      apiElements:0,
      googleMatrixElements:0,
      googleMatrixRequests:0,
      googleGeocodingRequests:usage.geocodingRequests,
      geocodingCacheHits:usage.geocodingCacheHits,
      valhallaRequests:usage.valhallaRequests
    }
  };
}

async function googleOneToMany(apiKey,origin,destinations,usage){
  usage.googleMatrixRequests += 1;
  usage.googleMatrixElements += destinations.length;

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
  try{data=await response.json()}catch(e){throw Object.assign(new Error("GOOGLE_ERROR"),{detail:"Invalid Google response"})}
  if(!response.ok){
    console.error("Google Routes API error",response.status,data);
    throw Object.assign(new Error("GOOGLE_ERROR"),{detail:data?.error?.message||`Google status ${response.status}`});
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

  return destinations.map((code,i)=>byIndex.get(i)||{code,seconds:null,distanceMeters:null,condition:"UNKNOWN",status:null});
}

async function buildPlanGoogleFallback(shop,apiKey,orders,usage,fallbackReason){
  const priorityOrder=orders.find(o=>o.priority===true) || null;
  const remaining=orders.map(o=>o.code);
  const orderByCode=Object.fromEntries(orders.map(o=>[o.code,o]));
  const sorted=[];
  const legDetails=[];
  let currentOrigin=shop.eircode;
  let currentLabel=shop.eircode;

  // Honour the same priority-first promise even when Valhalla is unavailable.
  if(priorityOrder){
    const firstCandidates=await googleOneToMany(apiKey,currentOrigin,[priorityOrder.code],usage);
    const first=firstCandidates[0];
    if(!first||first.seconds==null||first.condition!=="ROUTE_EXISTS"){
      const err=new Error("GOOGLE_ROUTE_MISSING");
      err.badCodes=[priorityOrder.code];
      throw err;
    }
    sorted.push({id:priorityOrder.id,code:priorityOrder.code});
    legDetails.push({
      from:currentLabel,
      code:priorityOrder.code,
      minutes:Math.max(1,Math.round(first.seconds/60)),
      distanceKm:Number((first.distanceMeters/1000).toFixed(1))
    });
    currentOrigin=priorityOrder.code;
    currentLabel=priorityOrder.code;
    remaining.splice(remaining.indexOf(priorityOrder.code),1);
  }

  while(remaining.length){
    const candidates=await googleOneToMany(apiKey,currentOrigin,remaining,usage);
    const bad=candidates.filter(x=>x.seconds==null||x.condition!=="ROUTE_EXISTS");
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
      method:priorityOrder?"Route Pilot priority-first · Google fallback":"Route Pilot nearest-next · Google fallback",
      engine:"google",
      priorityOrderId:priorityOrder?.id ?? null,
      fallback:true,
      fallbackReason,
      legDetails,
      apiElements:usage.googleMatrixElements,
      googleMatrixElements:usage.googleMatrixElements,
      googleMatrixRequests:usage.googleMatrixRequests,
      googleGeocodingRequests:usage.geocodingRequests,
      geocodingCacheHits:usage.geocodingCacheHits,
      valhallaRequests:usage.valhallaRequests
    }
  };
}

async function buildPlan(shop,apiKey,orders,env,usage){
  const allCodes=[shop.eircode,...orders.map(o=>o.code)];
  const geocoded=await Promise.all(allCodes.map(code=>geocodeIrishEircode(apiKey,code,env,usage)));
  const badCodes=allCodes.filter((code,index)=>!geocoded[index]?.valid);
  if(badCodes.length){
    const err=new Error("GOOGLE_ROUTE_MISSING");
    err.badCodes=badCodes;
    throw err;
  }

  const points=geocoded.map((item,index)=>({code:allCodes[index],lat:item.lat,lon:item.lon}));

  try{
    const matrix=await valhallaMatrix(points,env,usage);
    return buildPlanFromValhallaMatrix(shop,orders,matrix,usage);
  }catch(e){
    const reason=e?.message||"VALHALLA_UNAVAILABLE";
    console.warn("Valhalla unavailable; using Google fallback",reason,e?.detail||"");
    return buildPlanGoogleFallback(shop,apiKey,orders,usage,reason);
  }
}

async function recordRoutingUsage(env,shopId,orderCount,usage,result){
  if(!env.ROUTEPILOT_DB)return;
  try{
    const now=new Date();
    const createdAt=now.toISOString();
    const usageDay=createdAt.slice(0,10);
    await env.ROUTEPILOT_DB.prepare(`
      INSERT INTO routing_usage
      (created_at,usage_day,shop_id,order_count,engine,fallback,fallback_reason,geocoding_requests,geocoding_cache_hits,valhalla_requests,google_matrix_requests,google_matrix_elements,success)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).bind(
      createdAt,usageDay,shopId,orderCount,
      result?.routeStats?.engine||"unknown",
      result?.routeStats?.fallback?1:0,
      result?.routeStats?.fallbackReason||null,
      usage.geocodingRequests,usage.geocodingCacheHits,usage.valhallaRequests,
      usage.googleMatrixRequests,usage.googleMatrixElements,1
    ).run();
  }catch(e){console.error("Routing usage write failed",e?.message||e)}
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

function resolveAppShop(value){
  const eircode=normaliseEircode(value);
  if(!eircode)return null;
  for(const [shopId,shop] of Object.entries(SHOPS)){
    if(normaliseEircode(shop.eircode)===eircode){
      return {shopId,shop};
    }
  }
  return null;
}

async function handleResolveAppShop(request,env){
  try{requireAuthStorage(env)}catch(e){return json({code:e.message},500)}
  let payload;try{payload=await request.json()}catch(e){return json({code:"INVALID_JSON"},400)}
  const match=resolveAppShop(payload?.code);
  if(!match)return json({code:"UNKNOWN_SHOP"},404);
  if(match.shop.status!=="active")return json({code:"SHOP_INACTIVE"},403);
  const latitude=Number(payload?.location?.latitude),longitude=Number(payload?.location?.longitude),accuracy=Number(payload?.location?.accuracy);
  if(!Number.isFinite(latitude)||latitude < -90||latitude > 90||!Number.isFinite(longitude)||longitude < -180||longitude > 180)return json({code:"SHOP_LOCATION_REQUIRED"},400);
  if(Number.isFinite(accuracy)&&accuracy>750)return json({code:"LOCATION_NOT_ACCURATE"},400);
  const ip=request.headers.get("CF-Connecting-IP")||"unknown";
  const attemptKey=`shop_entry_attempt:${match.shopId}:${ip}`;
  const attempts=Number(await env.AUTH_KV.get(attemptKey)||0);
  if(attempts>=20)return json({code:"TOO_MANY_ATTEMPTS"},429);
  await env.AUTH_KV.put(attemptKey,String(attempts+1),{expirationTtl:600});
  const apiKey=apiKeyForShop(env,match.shopId);
  if(!apiKey)return json({code:"API_KEY_MISSING"},500);
  let distanceMeters;
  try{distanceMeters=await googleDistanceFromLocation(apiKey,latitude,longitude,match.shop.eircode)}
  catch(e){console.error("App shop proximity check failed",match.shopId,e?.message||e);return json({code:"LOCATION_CHECK_FAILED"},502)}
  if(!Number.isFinite(distanceMeters)||distanceMeters>1000+(Number.isFinite(accuracy)?Math.max(0,Math.min(accuracy,750)):0))return json({code:"OUTSIDE_SHOP_AREA",distanceMeters:Math.round(distanceMeters||0)},403);
  await env.AUTH_KV.delete(attemptKey);
  return json({ok:true,shopName:match.shop.name,siteName:match.shop.siteName},200);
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

  try{
    if(!await verifyDriver(request,env,shopId))return json({code:"DRIVER_AUTH_REQUIRED"},401);
  }catch(e){
    return json({code:e.message||"AUTH_CONFIGURATION_ERROR"},500);
  }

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
    orders.push({id,code,priority:raw?.priority===true});
  }

  const apiKey=apiKeyForShop(env,shopId);
  if(!apiKey)return json({code:"API_KEY_MISSING"},500);

  const usage={geocodingRequests:0,geocodingCacheHits:0,valhallaRequests:0,googleMatrixRequests:0,googleMatrixElements:0};
  try{
    const result=await buildPlan(shop,apiKey,orders,env,usage);
    await recordRoutingUsage(env,shopId,orders.length,usage,result);
    return json(result);
  }catch(e){
    console.error("Route plan error",e);
    if(e?.message==="GOOGLE_ROUTE_MISSING"){
      return json({code:"GOOGLE_ROUTE_MISSING",badCodes:e.badCodes||[]},422);
    }
    if(e?.message==="EIRCODE_VALIDATION_UNAVAILABLE"){
      return json({code:"EIRCODE_VALIDATION_UNAVAILABLE",detail:e.detail||""},503);
    }
    return json({code:"GOOGLE_ERROR",detail:e?.detail||""},502);
  }
}

async function handleRoutingUsage(request,env){
  if(!env.ROUTEPILOT_DB)return json({code:"ROUTEPILOT_DB_MISSING"},500);
  const url=new URL(request.url);
  const days=Math.min(365,Math.max(1,Number(url.searchParams.get("days")||30)));
  try{
    const result=await env.ROUTEPILOT_DB.prepare(`
      SELECT
        shop_id,
        COUNT(*) AS plans,
        SUM(order_count) AS orders,
        SUM(CASE WHEN engine='valhalla' THEN 1 ELSE 0 END) AS valhalla_plans,
        SUM(fallback) AS google_fallback_plans,
        SUM(geocoding_requests) AS geocoding_requests,
        SUM(geocoding_cache_hits) AS geocoding_cache_hits,
        SUM(valhalla_requests) AS valhalla_requests,
        SUM(google_matrix_requests) AS google_matrix_requests,
        SUM(google_matrix_elements) AS google_matrix_elements
      FROM routing_usage
      WHERE usage_day >= ?
      GROUP BY shop_id
      ORDER BY shop_id
    `).bind(new Date(Date.now()-(days-1)*24*60*60*1000).toISOString().slice(0,10)).all();
    return json({days,shops:result.results||[]});
  }catch(e){return json({code:"ROUTING_USAGE_UNAVAILABLE",detail:e?.message||""},500)}
}

export default {
  async fetch(request,env){
    const url=new URL(request.url);

    if(url.pathname==="/api/driver/session"){
      if(request.method!=="GET")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handleDriverSession(request,env,url);
    }

    if(url.pathname==="/api/driver/current-session"){
      if(request.method!=="GET")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handleCurrentDriverSession(request,env);
    }

    if(url.pathname==="/api/driver/login"){
      if(request.method!=="POST")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handleDriverLogin(request,env);
    }

    if(url.pathname==="/api/driver/logout"){
      if(request.method!=="POST")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handleDriverLogout(request,env);
    }

    if(url.pathname==="/api/driver/activity"){
      if(request.method!=="POST")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handleDriverActivity(request,env);
    }

    if(url.pathname==="/api/manager/login"){
      if(request.method!=="POST")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handleManagerLogin(request,env);
    }

    if(url.pathname.startsWith("/api/manager/")){
      if(!["GET","POST"].includes(request.method))return json({code:"METHOD_NOT_ALLOWED"},405);
      return handleManagerApi(request,env,url);
    }

    if(url.pathname==="/admin/api/manager-code" || url.pathname==="/admin/api/manager-codes"){
      if(!["GET","POST"].includes(request.method))return json({code:"METHOD_NOT_ALLOWED"},405);
      if(url.pathname.endsWith("manager-codes") && request.method!=="GET")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handleAdminManagerCode(request,env);
    }

    if(url.pathname==="/api/shop-status"){
      if(request.method!=="GET")return json({code:"METHOD_NOT_ALLOWED"},405);
      const shopId=url.searchParams.get("shopId")||"";
      const status=shopStatus(shopId,env);
      if(!status.exists)return json({...status,code:"UNKNOWN_SHOP"},404);
      return json(status,200);
    }

    if(url.pathname==="/api/app/resolve-shop"){
      if(request.method!=="POST")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handleResolveAppShop(request,env);
    }

    if(url.pathname==="/api/plan"){
      if(request.method!=="POST")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handlePlan(request,env);
    }

    if(url.pathname==="/admin/api/routing-usage"){
      if(request.method!=="GET")return json({code:"METHOD_NOT_ALLOWED"},405);
      return handleRoutingUsage(request,env);
    }

    return env.ASSETS.fetch(request);
  }
};
