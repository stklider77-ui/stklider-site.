const express = require("express");
const cors = require("cors");
const multer = require("multer");
const rateLimit = require("express-rate-limit");
const OpenAI = require("openai");
const { toFile } = require("openai/uploads");

const app = express();
const PORT = process.env.PORT || 10000;
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "https://stk-leader-pro-estimate-ai.onrender.com").split(",").map(x => x.trim());
app.use(cors({ origin(origin, cb) { if (!origin || allowedOrigins.includes(origin)) return cb(null, true); cb(new Error("Origin not allowed")); } }));
app.use("/api/", rateLimit({ windowMs: 60 * 60 * 1000, limit: 12, standardHeaders: "draft-7", legacyHeaders: false }));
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

app.listen(PORT, "0.0.0.0", () => console.log("STK LEADER PRO AI listening on " + PORT));
