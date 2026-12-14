const corsHeaders = (origin) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Vary": "Origin"
});

const json = (data, status=200, headers={}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type":"application/json; charset=utf-8", ...headers } });

function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin") || "";
  return origin === env.SITE_ORIGIN ? origin : "";
}

async function adminIdentity(ctx, env) {
  if (!ctx.access) return null;
  const identity = await ctx.access.getIdentity();
  const email = String(identity?.email || "").toLowerCase();
  return email && email === String(env.ADMIN_EMAIL || "").toLowerCase() ? email : null;
}

const adminPage = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Модерация отзывов — СТК-ЛИДЕР</title><style>
*{box-sizing:border-box}body{margin:0;background:#f2f4f5;color:#172129;font:15px Arial,sans-serif}.top{background:#111820;color:white;padding:22px max(20px,calc((100% - 1100px)/2))}.top b{font-size:21px}.wrap{max-width:1100px;margin:30px auto;padding:0 18px}.hint{color:#65717a;line-height:1.6}.item{background:white;border:1px solid #dfe4e7;border-radius:12px;padding:22px;margin:16px 0}.meta{color:#65717a;font-size:13px;line-height:1.8}.review{white-space:pre-wrap;line-height:1.6;margin:18px 0}.actions{display:flex;gap:10px;flex-wrap:wrap}.btn{border:0;border-radius:7px;padding:12px 18px;font-weight:700;cursor:pointer}.yes{background:#16834a;color:white}.no{background:#a83232;color:white}.empty{padding:28px;background:white;border-radius:12px}.error{color:#a83232}
</style></head><body><header class="top"><b>СТК-ЛИДЕР · Проверка отзывов</b></header><main class="wrap"><h1>Отзывы на проверке</h1><p class="hint">Публикуйте только после личной проверки, что автор действительно является заказчиком. До подтверждения отзывы не видны посетителям сайта.</p><div id="status" class="hint">Загружаем отзывы…</div><div id="list"></div></main><script>
const statusEl=document.getElementById('status'),list=document.getElementById('list');
async function load(){statusEl.textContent='Загружаем…';try{const r=await fetch('/api/admin/reviews');if(!r.ok)throw new Error('Не удалось получить список ('+r.status+')');const d=await r.json();list.innerHTML='';if(!d.reviews.length){statusEl.textContent='Новых отзывов на проверке нет.';return}statusEl.textContent='На проверке: '+d.reviews.length;for(const x of d.reviews){const el=document.createElement('article');el.className='item';const meta=document.createElement('div');meta.className='meta';meta.textContent='Автор: '+x.name+' · Компания: '+(x.company||'не указана')+' · Объект: '+(x.project||'не указан')+' · Оценка: '+x.rating+' · Дата: '+new Date(x.created_at).toLocaleString('ru-RU')+' · Контакт: '+(x.contact||'не указан');const body=document.createElement('p');body.className='review';body.textContent=x.review;const actions=document.createElement('div');actions.className='actions';for(const [label,action,cls] of [['Подтвердить и опубликовать','approve','yes'],['Отклонить','reject','no']]){const b=document.createElement('button');b.className='btn '+cls;b.textContent=label;b.onclick=()=>moderate(x.id,action,b);actions.append(b)}el.append(meta,body,actions);list.append(el)}}catch(e){statusEl.textContent=e.message;statusEl.className='error'}}
async function moderate(id,action,button){if(action==='approve'&&!confirm('Вы проверили, что автор является заказчиком, и хотите опубликовать отзыв?'))return;if(action==='reject'&&!confirm('Отклонить этот отзыв?'))return;button.disabled=true;try{const r=await fetch('/api/admin/reviews/'+id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action})});if(!r.ok)throw new Error('Ошибка сохранения ('+r.status+')');await load()}catch(e){alert(e.message);button.disabled=false}}
load();
</script></body></html>`;

export default {
 async fetch(request, env, ctx) {
  const url = new URL(request.url);
  const origin = allowedOrigin(request, env);
  const headers = origin ? corsHeaders(origin) : {};
  if (request.method === "OPTIONS") return new Response(null, {status:204, headers});
  try {
   if (url.pathname === "/health") return json({ok:true,service:"stk-leader-reviews"});
   if (url.pathname === "/admin" || url.pathname === "/admin/") {
    if (!await adminIdentity(ctx,env)) return new Response("Доступ запрещён", {status:403});
    return new Response(adminPage,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}});
   }
   if (url.pathname === "/api/reviews" && request.method === "POST") {
    if (!origin) return json({error:"Origin not allowed"},403);
    const data = await request.json();
    if (String(data.website || "").trim()) return json({ok:true});
    const name=String(data.name||"").trim().slice(0,100);
    const review=String(data.review||"").trim().slice(0,4000);
    const rating=String(data.rating||"").trim();
    if (!name || !review || !["5 из 5","4 из 5","3 из 5","2 из 5","1 из 5"].includes(rating) || data.publication_consent !== "yes") return json({error:"Заполните обязательные поля и подтвердите согласие."},400,headers);
    const ip=request.headers.get("CF-Connecting-IP")||"unknown";
    const ipHash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip)))).map(x=>x.toString(16).padStart(2,"0")).join("");
    const recent=await env.DB.prepare("SELECT COUNT(*) AS n FROM reviews WHERE ip_hash=? AND created_at > datetime('now','-1 hour')").bind(ipHash).first();
    if ((recent?.n||0)>=3) return json({error:"Слишком много отправок. Попробуйте позже."},429,headers);
    const id=crypto.randomUUID();
    await env.DB.prepare("INSERT INTO reviews (id,name,company,project,rating,review,contact,status,publication_consent,ip_hash) VALUES (?,?,?,?,?,?,?,'pending',1,?)")
     .bind(id,name,String(data.company||"").trim().slice(0,150),String(data.project||"").trim().slice(0,200),rating,review,String(data.contact||"").trim().slice(0,150),ipHash).run();
    return json({ok:true,message:"Спасибо! Отзыв отправлен на проверку. Публикация возможна только после подтверждения."},201,headers);
   }
   if (url.pathname === "/api/reviews" && request.method === "GET") {
    const {results=[]}=await env.DB.prepare("SELECT id,name,company,project,rating,review,created_at FROM reviews WHERE status='published' ORDER BY published_at DESC LIMIT 100").all();
    return json({reviews:results},200,headers);
   }
   if (url.pathname === "/api/admin/reviews" && request.method === "GET") {
    const email=await adminIdentity(ctx,env); if(!email)return json({error:"Forbidden"},403);
    const {results=[]}=await env.DB.prepare("SELECT id,name,company,project,rating,review,contact,created_at FROM reviews WHERE status='pending' ORDER BY created_at ASC LIMIT 200").all();
    return json({reviews:results});
   }
   const match=url.pathname.match(/^\/api\/admin\/reviews\/([0-9a-f-]{36})$/i);
   if (match && request.method === "PATCH") {
    const email=await adminIdentity(ctx,env); if(!email)return json({error:"Forbidden"},403);
    const data=await request.json(); if(!["approve","reject"].includes(data.action))return json({error:"Invalid action"},400);
    const status=data.action==="approve"?"published":"rejected";
    const result=await env.DB.prepare("UPDATE reviews SET status=?, moderated_at=datetime('now'), moderated_by=?, published_at=CASE WHEN ?='published' THEN datetime('now') ELSE NULL END WHERE id=? AND status='pending'")
      .bind(status,email,status,match[1]).run();
    if(!result.meta.changes)return json({error:"Отзыв уже обработан или не найден."},404);
    return json({ok:true,status});
   }
   return json({error:"Not found"},404);
  } catch(e) { return json({error:"Внутренняя ошибка сервера"},500,headers); }
 }
};
