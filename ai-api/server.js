const express = require("express");
const cors = require("cors");
const multer = require("multer");
const rateLimit = require("express-rate-limit");
const OpenAI = require("openai");
const { toFile } = require("openai/uploads");

const app = express();
// Render runs the app behind its trusted reverse proxy; honor forwarded client IPs.
app.set("trust proxy", 1);
const PORT = process.env.PORT || 10000;
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "https://stk-leader-pro-estimate-ai.onrender.com,https://stklider.site,https://www.stklider.site").split(",").map(x => x.trim());
app.use(cors({ origin(origin, cb) { if (!origin || allowedOrigins.includes(origin)) return cb(null, true); cb(new Error("Origin not allowed")); } }));
app.use(express.json({ limit: "32kb" }));
app.use("/api/", rateLimit({ windowMs: 60 * 60 * 1000, limit: 12, standardHeaders: "draft-7", legacyHeaders: false, skip: req => req.path === "/reviews" && req.method === "GET" }));

// Customer reviews: pending by default; only approved records are public.
let reviewPool;
function getReviewPool() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured");
  if (!reviewPool) {
    const { Pool } = require("pg");
    reviewPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL.includes("render.com") ? { rejectUnauthorized: false } : undefined,
      max: 3,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 8000
    });
  }
  return reviewPool;
}
let reviewSchemaReady;
async function ensureReviewSchema() {
  if (!reviewSchemaReady) reviewSchemaReady = getReviewPool().query(`
    CREATE TABLE IF NOT EXISTS stk_customer_reviews (
      id BIGSERIAL PRIMARY KEY,
      author_name VARCHAR(100) NOT NULL,
      company_name VARCHAR(150),
      work_type VARCHAR(180) NOT NULL,
      rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
      review_text TEXT NOT NULL CHECK (char_length(review_text) BETWEEN 20 AND 3000),
      consent BOOLEAN NOT NULL DEFAULT FALSE,
      status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      moderated_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS stk_customer_reviews_public_idx
      ON stk_customer_reviews (created_at DESC) WHERE status = 'approved';
    CREATE INDEX IF NOT EXISTS stk_customer_reviews_pending_idx
      ON stk_customer_reviews (created_at DESC) WHERE status = 'pending';
  `);
  return reviewSchemaReady;
}
function cleanReviewText(value, max) {
  return typeof value === "string" ? value.trim().replace(/\\s+/g, " ").slice(0, max) : "";
}
app.get("/api/reviews", async (_req, res) => {
  try {
    await ensureReviewSchema();
    const result = await getReviewPool().query(
      "SELECT id, author_name, company_name, work_type, rating, review_text, created_at FROM stk_customer_reviews WHERE status = 'approved' ORDER BY created_at DESC LIMIT 50"
    );
    res.json({ ok: true, reviews: result.rows });
  } catch (e) {
    console.error("public reviews", e.message);
    res.status(503).json({ error: "Отзывы временно недоступны." });
  }
});
app.post("/api/reviews", async (req, res) => {
  const name = cleanReviewText(req.body && req.body.name, 100);
  const company = cleanReviewText(req.body && req.body.company, 150);
  const workType = cleanReviewText(req.body && req.body.workType, 180);
  const review = cleanReviewText(req.body && req.body.review, 3000);
  const rating = Number(req.body && req.body.rating);
  const consent = req.body && req.body.consent === true;
  // Honeypot field for basic bot filtering.
  if (req.body && req.body.website) return res.status(200).json({ ok: true, message: "Спасибо! Отзыв отправлен на проверку." });
  if (name.length < 2 || workType.length < 2 || review.length < 20 || !Number.isInteger(rating) || rating < 1 || rating > 5 || !consent) {
    return res.status(400).json({ error: "Проверьте имя, вид работ, оценку, текст отзыва (не менее 20 символов) и согласие на обработку и публикацию отзыва." });
  }
  try {
    await ensureReviewSchema();
    await getReviewPool().query(
      "INSERT INTO stk_customer_reviews (author_name, company_name, work_type, rating, review_text, consent) VALUES ($1,$2,$3,$4,$5,$6)",
      [name, company || null, workType, rating, review, consent]
    );
    res.status(201).json({ ok: true, message: "Спасибо! Отзыв отправлен на проверку. После модерации он появится на сайте." });
  } catch (e) {
    console.error("save review", e.message);
    res.status(503).json({ error: "Не удалось сохранить отзыв. Попробуйте позже или свяжитесь с нами по телефону." });
  }
});
function requireReviewAdmin(req, res, next) {
  const token = process.env.REVIEW_ADMIN_TOKEN;
  if (!token) return res.status(503).json({ error: "REVIEW_ADMIN_TOKEN is not configured." });
  if (req.get("X-Review-Admin") !== token) return res.status(401).json({ error: "Неверный код администратора." });
  next();
}
app.get("/api/admin/reviews", requireReviewAdmin, async (req, res) => {
  try {
    await ensureReviewSchema();
    const status = ["pending", "approved", "rejected"].includes(req.query.status) ? req.query.status : "pending";
    const result = await getReviewPool().query(
      "SELECT id, author_name, company_name, work_type, rating, review_text, status, created_at FROM stk_customer_reviews WHERE status = $1 ORDER BY created_at DESC LIMIT 100",
      [status]
    );
    res.json({ ok: true, reviews: result.rows });
  } catch (e) {
    console.error("admin reviews", e.message);
    res.status(503).json({ error: "Не удалось загрузить отзывы." });
  }
});
app.patch("/api/admin/reviews/:id", requireReviewAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const status = req.body && req.body.status;
  if (!Number.isSafeInteger(id) || id < 1 || !["approved", "rejected", "pending"].includes(status)) {
    return res.status(400).json({ error: "Некорректный ID или статус." });
  }
  try {
    await ensureReviewSchema();
    const result = await getReviewPool().query(
      "UPDATE stk_customer_reviews SET status = $1, moderated_at = NOW() WHERE id = $2 RETURNING id, status",
      [status, id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Отзыв не найден." });
    res.json({ ok: true, review: result.rows[0] });
  } catch (e) {
    console.error("moderate review", e.message);
    res.status(503).json({ error: "Не удалось изменить статус отзыва." });
  }
});
app.get("/health", (_req, res) => res.json({ ok: true, service: "STK LEADER PRO AI", model: process.env.OPENAI_MODEL || "gpt-4.1", configured: Boolean(process.env.OPENAI_API_KEY) }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 12 } });
const allowed = new Set([".pdf",".xlsx",".xls",".csv",".tsv",".docx",".doc",".rtf",".txt",".md",".pptx",".ppt"]);
const instructions = `Ты — ведущий инженер-сметчик и технический аудитор строительной компании ООО «СТК-ЛИДЕР». Анализируй приложенные файлы как единый комплект: смета заказчика, ТЗ, РД, ведомости, спецификации, PDF-чертежи и таблицы.
Правила:
1) Не выдумывай размеры, нормы, цены, листы, пункты и факты. Если данных нет — так и укажи.
2) Разделяй подтверждённую ошибку, вероятный риск и вопрос на уточнение.
3) Для каждого замечания укажи файл-источник, лист/страницу/лист Excel/строку или позицию, точную цитату/исходные значения, расчёт расхождения, влияние на стоимость если можно посчитать, почему это важно и конкретное действие.
4) Сверяй количества сметы с РД/ВОР: площади, длины, объёмы, толщины, слои, зоны, проёмы, рампы, примыкания, швы, дренаж и спецификации. Покажи формулу пересчёта и единицы.
5) Ищи пропущенные операции/ресурсы только относительно фактического состава ТЗ/РД/технологии в документах. Не объявляй работу пропущенной, если она может быть включена в комплексную расценку — отметь это как вопрос.
6) Проверяй арифметику строк и итогов, единицы измерения, дубли, несоответствие марки/класса/толщины/производителя, расхождения между текстом, чертежом и спецификацией.
7) Проверка цены: оценивай рыночность только если в файлах есть сопоставимая база/дата/регион/НДС/доставка либо пользователь приложил прайсы. Иначе укажи, что рыночная проверка не выполнена.
8) Учитывай дату, регион и условия цены. Не смешивай цену с НДС и без НДС, доставку и самовывоз.
9) Если чертёж нечитаем, масштаб не указан или нет привязки — не делай точный обмер, укажи ограничение.
10) В конце дай резюме, список недостающих документов и приоритеты проверки.
Ответ только JSON с ключами summary, documents_reviewed, findings, missing_inputs, checks_not_performed. findings — массив объектов с keys: severity (critical/high/medium/low/info), type (quantity_over/quantity_under/omission/rate/arithmetic/duplicate/specification/coordination/clarification), title, evidence (строгое указание источника), facts, calculation, impact_rub, confidence (0..1), recommendation, status (confirmed/probable/question). Если суммы нет — impact_rub=null.`;

const procurementPriceSources = [
 {id:"beton-fenix",name:"Феникс Бетон",url:"https://beton-fenix.ru/price/",type:"concrete",note:"Прайс на сайте; доставка рассчитывается отдельно."},
 {id:"betondelivery",name:"БетонДоставка",url:"https://betondelivery.ru/",type:"concrete",note:"Опубликованная цена без доставки."},
 {id:"komplexbeton",name:"КомплексБетон",url:"https://komplexbeton.ru/price.html",type:"concrete",note:"На странице указано: цены с НДС, доставка отдельно."},
 {id:"rbubeton",name:"РБУБЕТОН.РУ",url:"https://rbubeton.ru/",type:"concrete",note:"Прайс производителя; условия и доставку уточнить."},
 {id:"stroyline",name:"Стройлайн",url:"https://stroyline.su/master-builders-solutions-basf/",type:"mastertop",note:"Каталог Master Builders Solutions; наличие/доставку уточнить."}
];
const procurementCache=new Map();
function htmlText(v){return String(v||"").replace(/<script[\s\S]*?<\/script>/gi," ").replace(/<style[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," ").replace(/&nbsp;|&#160;/gi," ").replace(/&amp;/gi,"&").replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&mdash;|&ndash;/gi,"-").replace(/\s+/g," ").trim()}
function priceFromText(t){const m=[...String(t).matchAll(/(?:₽|руб\.?|р\.?)(?:\s*)?([0-9][0-9\s\u00a0]*(?:[.,][0-9]{1,2})?)|([0-9][0-9\s\u00a0]*(?:[.,][0-9]{1,2})?)\s*(?:₽|руб\.?|р\.?)/gi)];for(const x of m){const raw=(x[1]||x[2]||"").replace(/[\s\u00a0]/g,"").replace(",",".");const n=Number(raw);if(n>=100&&n<=10000000)return n}return null}
function rowTexts(html){const rows=[...String(html).matchAll(/<(?:tr|li)[^>]*>([\s\S]*?)<\/(?:tr|li)>/gi)].map(x=>htmlText(x[1])).filter(Boolean);return rows.length?rows:htmlText(html).split(/(?=М\s?\d{2,4}|MasterTop)/i).filter(Boolean)}
function findConcreteQuote(html,material){
 const m=String(material).match(/м\s?(100|150|200|250|300|350|400|450|500|550|600)|в\s?(7\.5|10|12\.5|15|20|22\.5|25|30|35|40)/i);if(!m)return null;
 const grade=m[1]||({"7.5":"100","10":"150","12.5":"150","15":"200","20":"250","22.5":"300","25":"350","30":"400","35":"450","40":"550"}[m[2]]);
 const classes={"100":"7\\.5","150":"10|12\\.5","200":"15","250":"20","300":"22\\.5","350":"25","400":"30","450":"35","550":"40"};
 const pattern="(?:м\\s?"+grade+"\\b|в\\s?("+(classes[grade]||"")+" )\\b)";
 const rows=rowTexts(html),row=rows.find(x=>new RegExp("(?:м\\s?"+grade+"\\b|в\\s?"+(classes[grade]||"")+"\\b)","i").test(x));
 if(row){const price=priceFromText(row);if(price)return {price,matched:row.slice(0,240)}}
 const text=htmlText(html),re=new RegExp("(?:м\\s?"+grade+"\\b|в\\s?"+(classes[grade]||"")+"\\b)","i"),hit=re.exec(text);if(hit){const ctx=text.slice(Math.max(0,hit.index-50),hit.index+180),price=priceFromText(ctx);if(price)return {price,matched:ctx.slice(0,240)}}return null
}
function findMastertopQuote(html){const rows=rowTexts(html),row=rows.find(x=>/master\s?top\s?450/i.test(x));if(row){const price=priceFromText(row);if(price)return {price,matched:row.slice(0,240)}}const text=htmlText(html),i=text.search(/master\s?top\s?450/i);if(i>=0){const ctx=text.slice(Math.max(0,i-80),i+240),price=priceFromText(ctx);if(price)return {price,matched:ctx.slice(0,240)}}return null}
async function fetchProcurementSource(source,material){
 const cacheKey=source.id+"|"+material.name.toLowerCase(),cached=procurementCache.get(cacheKey);if(cached&&Date.now()-cached.time<30*60*1000)return cached.value;
 try{const response=await fetch(source.url,{headers:{"User-Agent":"Mozilla/5.0 (compatible; STKLeaderPriceBot/1.0; +https://stk-leader-pro-estimate-ai.onrender.com)","Accept":"text/html,application/xhtml+xml"}});if(!response.ok)throw new Error("HTTP "+response.status);const html=await response.text();const hit=source.type==="concrete"?findConcreteQuote(html,material.name):findMastertopQuote(html);const value=hit?{supplier:source.name,source:source.url,price:hit.price,unit:source.type==="concrete"?"м³":"шт.",currency:"RUB",fetchedAt:new Date().toISOString(),status:"published",evidence:hit.matched,note:source.note}:{supplier:source.name,source:source.url,fetchedAt:new Date().toISOString(),status:"not_found",note:"На странице не удалось надёжно извлечь цену для точного совпадения. Запросите предложение у поставщика."};procurementCache.set(cacheKey,{time:Date.now(),value});return value}catch(e){return {supplier:source.name,source:source.url,fetchedAt:new Date().toISOString(),status:"unavailable",note:"Источник временно недоступен: "+e.message}}
}
app.post("/api/procurement/prices",async(req,res)=>{
 const materials=req.body&&req.body.materials;if(!Array.isArray(materials)||!materials.length)return res.status(400).json({error:"Передайте список материалов."});if(materials.length>50)return res.status(413).json({error:"Максимум 50 материалов за запрос."});
 const result=[];for(const raw of materials){const name=String(raw&&raw.name||"").trim().slice(0,180),unit=String(raw&&raw.unit||"").trim().slice(0,20);if(!name)continue;let sources=[];if(/бетон|м\s?(100|150|200|250|300|350|400|450|500|550|600)|в\s?(7\.5|10|12\.5|15|20|22\.5|25|30|35|40)/i.test(name))sources=procurementPriceSources.filter(x=>x.type==="concrete");if(/master\s?top\s?450/i.test(name))sources=procurementPriceSources.filter(x=>x.type==="mastertop");const quotes=await Promise.all(sources.map(src=>fetchProcurementSource(src,{name,unit})));result.push({name,unit,quotes})}
 res.json({ok:true,region:"Москва и Московская область",fetchedAt:new Date().toISOString(),cacheMinutes:30,results:result,disclaimer:"Публичные цены с сайтов поставщиков. Цена может не включать доставку, разгрузку, сезонные добавки или оптовую скидку. Перед заказом подтвердите наличие, НДС, адрес доставки и итоговую стоимость у поставщика."})
});


app.post("/api/procurement/recommend",async(req,res)=>{
 if(!process.env.OPENAI_API_KEY)return res.status(503).json({error:"OPENAI_API_KEY не настроен."});
 const items=req.body&&req.body.items;
 if(!Array.isArray(items)||!items.length)return res.status(400).json({error:"Нет предложений."});
 if(items.length>100)return res.status(413).json({error:"Максимум 100 материалов."});
 const prompt="Сравни предложения поставщиков для строительных закупок. Используй только предоставленные факты. Не выдумывай качество, сертификаты, наличие, репутацию, сроки или историю. Неизвестное обозначай как не подтверждено и не начисляй положительные баллы. Веса: цена 30%, срок и доставка 25%, подтвержденное качество 20%, надежность по фактам 15%, полнота данных 10%. Судебные сведения учитывай только если courtStatus/courtNote/courtCaseCount введены пользователем после проверки КАД: роль ответчика и банкротство — существенные риски, роль истца сама по себе не доказывает ненадежность. Статус not_checked означает, что судебная проверка не проводилась; никогда не трактуй его как отсутствие дел. Не делай юридический вывод и не считай одно дело доказательством недобросовестности. Не выбирай победителя при критичных пробелах. Рассчитай полную стоимость только из известной цены, количества и явно указанной доставки. Верни JSON {summary,items:[{material,unit,recommendation,status,confidence,score,explanation,criteria:{price,delivery,quality,reliability,dataCompleteness},ranked:[{supplier,score,totalCost,risks,missingEvidence}],checksBeforeOrder}]}. Статусы recommended, conditional, insufficient_data, no_quotes. Рекомендация предварительная.";
 const client=new OpenAI({apiKey:process.env.OPENAI_API_KEY});
 try{
 const response=await client.responses.create({model:process.env.OPENAI_MODEL||"gpt-4.1",input:[{role:"user",content:[{type:"input_text",text:prompt+"\nДАННЫЕ:\n"+JSON.stringify(items)}]}],text:{format:{type:"json_object"}},max_output_tokens:9000});
 res.json({ok:true,result:JSON.parse(response.output_text),disclaimer:"AI анализирует только переданные данные; репутация и качество не проверяются независимо."});
 }catch(e){console.error("supplier AI",e);res.status(502).json({error:"AI-анализ не выполнен: "+e.message});}
});

app.post("/api/audit", (req,res,next)=>{ if (!process.env.AI_ACCESS_CODE) return res.status(503).json({error:"Администратор ещё не настроил AI_ACCESS_CODE на сервере."}); if (req.get("X-Audit-Code") !== process.env.AI_ACCESS_CODE) return res.status(401).json({error:"Неверный код доступа."}); next(); }, upload.array("files", 12), async (req, res) => {
  if (!process.env.OPENAI_API_KEY) return res.status(503).json({ error: "AI не подключён: добавьте OPENAI_API_KEY в Environment сервера STK LEADER PRO AI." });
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: "Прикрепите хотя бы один файл." });
  const total = files.reduce((s, f) => s + f.size, 0);
  if (total > 50 * 1024 * 1024) return res.status(413).json({ error: "Общий размер файлов превышает 50 МБ." });
  const unsupported = files.filter(f => !allowed.has(require("path").extname(f.originalname).toLowerCase()));
  if (unsupported.length) return res.status(415).json({ error: "Формат не поддержан напрямую: " + unsupported.map(f=>f.originalname).join(", ") + ". DWG/DXF экспортируйте в PDF; сканы и чертежи лучше передавать в PDF с читаемым разрешением." });
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const uploaded = [];
  try {
    const input = [{ type: "input_text", text: instructions + "\n\nЗадача пользователя: " + (req.body.task || "Проведи комплексный аудит сметы, ТЗ, РД и приложенных чертежей. Сопоставь документы между собой.") }];
    for (const f of files) {
      const file = await client.files.create({ file: await toFile(f.buffer, f.originalname, { type: f.mimetype }), purpose: "user_data" });
      uploaded.push(file.id);
      input.push({ type: "input_file", file_id: file.id });
    }
    const response = await client.responses.create({
      model: process.env.OPENAI_MODEL || "gpt-4.1",
      input: [{ role: "user", content: input }],
      text: { format: { type: "json_object" } },
      max_output_tokens: 12000
    });
    let result;
    try { result = JSON.parse(response.output_text); }
    catch { return res.status(502).json({ error: "Модель вернула ответ, который не удалось разобрать как JSON.", raw: response.output_text }); }
    res.json({ ok: true, model: process.env.OPENAI_MODEL || "gpt-4.1", result });
  } catch (e) {
    console.error("audit error", e);
    res.status(502).json({ error: "Ошибка анализа AI: " + (e.status === 401 ? "проверьте API-ключ." : (e.message || "неизвестная ошибка")) });
  } finally {
    for (const id of uploaded) { try { await client.files.delete(id); } catch (e) { console.error("file cleanup", e.message); } }
  }
});

app.post("/api/takeoff", (req,res,next)=>{ if (!process.env.AI_ACCESS_CODE) return res.status(503).json({error:"AI_ACCESS_CODE не настроен на сервере."}); if (req.get("X-Audit-Code") !== process.env.AI_ACCESS_CODE) return res.status(401).json({error:"Неверный код доступа."}); next(); }, upload.single("pdf"), async (req,res)=>{
 if (!process.env.OPENAI_API_KEY) return res.status(503).json({error:"OPENAI_API_KEY не настроен."});
 if (!req.file || require("path").extname(req.file.originalname).toLowerCase()!==".pdf") return res.status(400).json({error:"Загрузите PDF-чертёж."});
 const client=new OpenAI({apiKey:process.env.OPENAI_API_KEY}); let fileId;
 try {
  const f=await client.files.create({file:await toFile(req.file.buffer,req.file.originalname,{type:"application/pdf"}),purpose:"user_data"}); fileId=f.id;
  const prompt=`Ты — инженер-обмерщик строительной компании. Изучи PDF-чертёж. Найди замкнутые контуры помещений/зон/плит для площади, осевые или линейные элементы для длины, и участки с указанной толщиной для объёма. Используй координаты на каждой странице в нормализованной системе 0..1000: x слева направо, y сверху вниз. Не придумывай контуры, которые не видны. Для каждого измеряемого объекта верни тип area|length|volume, название/маркировку, страницу PDF (начиная с 1), единицу, confidence 0..1, точки контура или линию. Поля geometry.points — массив [x,y], у длины ровно две точки. Для каждого листа верни reference: endpoints [[x1,y1],[x2,y2]] и known_length_mm только если на самом чертеже есть однозначно читаемый размер, который точно соответствует этой линии. Иначе reference=null. Укажи видимые размерные надписи и предупреждения. Не используй масштаб из штампа как точную калибровку, если это скан/изменённый размер листа. JSON: { "pages":[{"page":1,"reference":{"endpoints":[[0,0],[100,0]],"known_length_mm":1000},"scale_note":"..."}], "measurements":[{"page":1,"kind":"area","label":"...","geometry":{"points":[[0,0],[100,0],[100,100],[0,100]]},"thickness_mm":100,"confidence":0.8,"evidence":"Размерная надпись/обозначение..."}], "dimension_texts":[{"page":1,"text":"...","meaning":"..."}], "warnings":["..."] }. Если данных недостаточно, оставь measurements пустым и объясни почему.`;
  const response=await client.responses.create({model:process.env.OPENAI_MODEL||"gpt-4.1",input:[{role:"user",content:[{type:"input_text",text:prompt},{type:"input_file",file_id:fileId}]}],text:{format:{type:"json_object"}},max_output_tokens:10000});
  const data=JSON.parse(response.output_text); const pageMap=new Map((data.pages||[]).map(p=>[p.page,p]));
  const results=(data.measurements||[]).map(m=>{
   const pts=m.geometry&&m.geometry.points||[]; const ref=pageMap.get(m.page)?.reference; let mmPerUnit=null;
   if(ref&&ref.endpoints&&ref.known_length_mm>0){const [a,b]=ref.endpoints;const dx=b[0]-a[0],dy=b[1]-a[1],d=Math.hypot(dx,dy);if(d>0)mmPerUnit=ref.known_length_mm/d}
   let value=null,unit=null,areaMm2=null,lengthMm=null;
   if(mmPerUnit&&pts.length>=2&&m.kind==="length"){lengthMm=Math.hypot(pts[1][0]-pts[0][0],pts[1][1]-pts[0][1])*mmPerUnit;value=lengthMm/1000;unit="м"}
   if(mmPerUnit&&pts.length>=3&&m.kind==="area"){let s=0;for(let i=0;i<pts.length;i++){const a=pts[i],b=pts[(i+1)%pts.length];s+=a[0]*b[1]-b[0]*a[1]}areaMm2=Math.abs(s)/2*mmPerUnit*mmPerUnit;value=areaMm2/1e6;unit="м²"}
   if(mmPerUnit&&pts.length>=3&&m.kind==="volume"&&Number(m.thickness_mm)>0){let s=0;for(let i=0;i<pts.length;i++){const a=pts[i],b=pts[(i+1)%pts.length];s+=a[0]*b[1]-b[0]*a[1]}areaMm2=Math.abs(s)/2*mmPerUnit*mmPerUnit;value=areaMm2/1e6*Number(m.thickness_mm)/1000;unit="м³"}
   return {...m,calculated_value:value,calculated_unit:unit,calibration_status:mmPerUnit?"calibrated_from_drawing_dimension":"unscaled_visual_estimate",area_m2:areaMm2?areaMm2/1e6:null,length_m:lengthMm?lengthMm/1000:null};
  });
  res.json({ok:true,model:process.env.OPENAI_MODEL||"gpt-4.1",result:{...data,measurements:results,disclaimer:"AI-координаты контуров являются предварительным распознаванием. Проверяйте по размерным цепям и CAD/РД. Без читаемого размера на листе точные единицы не рассчитываются."}});
 } catch(e){console.error("takeoff error",e);res.status(502).json({error:"Ошибка обмера: "+(e.message||"неизвестная ошибка")});}
 finally{if(fileId){try{await client.files.delete(fileId)}catch(e){console.error("cleanup",e.message)}}}
});


app.post("/api/boq-check", (req,res,next)=>{ if (!process.env.AI_ACCESS_CODE) return res.status(503).json({error:"AI_ACCESS_CODE не настроен на сервере."}); if (req.get("X-Audit-Code") !== process.env.AI_ACCESS_CODE) return res.status(401).json({error:"Неверный код доступа."}); next(); }, upload.array("files",12), async (req,res)=>{
 if(!process.env.OPENAI_API_KEY)return res.status(503).json({error:"OPENAI_API_KEY не настроен."});
 const files=req.files||[];if(!files.length)return res.status(400).json({error:"Прикрепите ТЗ и/или рабочую документацию."});
 const total=files.reduce((s,f)=>s+f.size,0);if(total>50*1024*1024)return res.status(413).json({error:"Общий размер файлов превышает 50 МБ."});
 const unsupported=files.filter(f=>!allowed.has(require("path").extname(f.originalname).toLowerCase()));if(unsupported.length)return res.status(415).json({error:"Неподдерживаемые форматы: "+unsupported.map(f=>f.originalname).join(", ")+". DWG/DXF экспортируйте в PDF."});
 let boq;try{boq=JSON.parse(req.body.boq||"[]")}catch{return res.status(400).json({error:"Не удалось прочитать ведомость объёмов."})}
 if(!Array.isArray(boq)||!boq.length)return res.status(400).json({error:"Нет подтверждённых позиций ВОР."});
 if(boq.length>500)return res.status(413).json({error:"Слишком много позиций ВОР для одной проверки (максимум 500)."});
 const client=new OpenAI({apiKey:process.env.OPENAI_API_KEY}),uploaded=[];
 const prompt=`Ты — независимый инженер ПТО/сметчик. Проведи документальную проверку ведомости объёмов работ (ВОР) против приложенных ТЗ и рабочей документации (РД). ВОР сформирована из обмеров PDF, подтверждённых инженером. Это исходные данные для проверки, а не доказательство соответствия проекту.
СТРОГИЕ ПРАВИЛА:
1. Используй только сведения из приложенных документов и переданной ВОР. Не выдумывай листы, оси, размеры, пункты, толщины, марки и количества.
2. Для каждой позиции ВОР проверь назначение работ, зону/помещение/оси, единицы, объём и размерные цепи, толщины/слои/марки материалов, проёмы, вычеты, рампы, примыкания, швы, каналы и иные элементы, если они относятся к предмету работ.
3. Проверь полноту ВОР относительно ТЗ/РД: выявляй только работы, прямо предусмотренные документами и отсутствующие в ВОР. Не выводи необходимость работ из общих строительных практик.
4. Для каждого замечания укажи точный документ, лист/страницу/пункт/позицию/спецификацию и исходные значения. Если точная ссылка недоступна, прямо напиши, что локализация не установлена.
5. Разделяй подтверждённое несоответствие (confirmed), вероятный риск (probable) и вопрос (question). Не называй несоответствие подтверждённым, если чертёж нечитаем, лист отсутствует или размеры нельзя однозначно сопоставить.
6. Сравнивай одинаковые единицы и одинаковые границы измерения. Показывай расчёт расхождения и единицы, если возможно.
7. Не изменяй ВОР автоматически. Дай рекомендации, требующие решения инженера.
8. Фиксируй противоречия между ТЗ, планами, разрезами и спецификациями. Указывай приоритет документа только если он прямо установлен договором/ТЗ.
9. Учитывай редакцию и дату документа, если указаны.
10. Если приложено только ТЗ без комплектной РД, отметь, что проверка по РД не выполнена, и перечисли конкретные отсутствующие разделы/листы.
УКАЗАНИЯ ПОЛЬЗОВАТЕЛЯ: ${req.body.task||"Полная проверка ВОР по приложенным ТЗ и РД."}
ВОР:
${JSON.stringify(boq)}
Верни ТОЛЬКО JSON с ключами summary, documents_reviewed (массив), findings (массив), missing_inputs (массив), checks_not_performed (массив). Каждый finding: severity (critical/high/medium/low/info), type (quantity_over/quantity_under/omission/specification/coordination/unit/clarification), title, boq_item, evidence, facts, calculation, recommendation, confidence (0..1), status (confirmed/probable/question). Не придумывай точные объёмы при недостатке информации.`;
 try{
  const input=[{type:"input_text",text:prompt}];
  for(const f of files){const up=await client.files.create({file:await toFile(f.buffer,f.originalname,{type:f.mimetype}),purpose:"user_data"});uploaded.push(up.id);input.push({type:"input_file",file_id:up.id});}
  const response=await client.responses.create({model:process.env.OPENAI_MODEL||"gpt-4.1",input:[{role:"user",content:input}],text:{format:{type:"json_object"}},max_output_tokens:14000});
  const result=JSON.parse(response.output_text);res.json({ok:true,model:process.env.OPENAI_MODEL||"gpt-4.1",result});
 }catch(e){console.error("boq check error",e);res.status(502).json({error:"Ошибка проверки ВОР: "+(e.message||"неизвестная ошибка")});}
 finally{for(const id of uploaded){try{await client.files.delete(id)}catch(e){console.error("cleanup",e.message)}}}
});

app.listen(PORT, "0.0.0.0", () => console.log("STK LEADER PRO AI listening on " + PORT));
