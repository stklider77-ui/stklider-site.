import fs from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const config = JSON.parse(await fs.readFile(path.join(root, "site-update/gallery.json"), "utf8"));
const galleryDir = path.join(root, "gallery");
await fs.mkdir(galleryDir, { recursive: true });

for (const photo of config.photos) {
  const response = await fetch(photo.url);
  if (!response.ok) throw new Error(`Could not download ${photo.url}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error(`Empty image: ${photo.url}`);
  await fs.writeFile(path.join(galleryDir, photo.file), bytes);
}

let html = await fs.readFile(path.join(root, "index.html"), "utf8");

const galleryCards = config.photos.map((photo, index) => {
  const file = `/gallery/${photo.file}`;
  return `<figure class="photo-gallery-card"><img src="${file}" alt="${photo.alt}" loading="lazy" decoding="async"><figcaption>${photo.caption}</figcaption></figure>`;
}).join("\n");

const galleryMarkup = `
<!-- STKLIDER_GALLERY_START -->
<div class="photo-gallery-heading"><span>ФОТОГАЛЕРЕЯ</span><strong>Фото работ, объектов и оборудования</strong></div>
<div class="photo-gallery" aria-label="Фотогалерея СТК-ЛИДЕР">
${galleryCards}
</div>
<!-- STKLIDER_GALLERY_END -->
`;

const projectsStart = html.indexOf('id="projects"');
if (projectsStart < 0) throw new Error('Projects section not found');
const projectsEnd = html.indexOf("</section>", projectsStart);
if (projectsEnd < 0) throw new Error('Projects section end not found');
const projectsSection = html.slice(projectsStart, projectsEnd);
let updatedProjects = projectsSection.replace(/<!-- STKLIDER_GALLERY_START -->[\s\S]*?<!-- STKLIDER_GALLERY_END -->/g, "");
updatedProjects += galleryMarkup;
html = html.slice(0, projectsStart) + updatedProjects + html.slice(projectsEnd);

const galleryCss = `
/* STKLIDER photo gallery */
.photo-gallery-heading{display:flex;align-items:baseline;gap:18px;margin:34px 0 16px;color:#fff;flex-wrap:wrap}
.photo-gallery-heading span{font-size:11px;font-weight:800;letter-spacing:.14em;color:var(--orange)}
.photo-gallery-heading strong{font-size:19px}
.photo-gallery{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
.photo-gallery-card{margin:0;overflow:hidden;border:1px solid #394149;border-radius:8px;background:#252d33}
.photo-gallery-card img{display:block;width:100%;height:190px;object-fit:cover}
.photo-gallery-card figcaption{padding:11px 13px;color:#eef1f3;font-size:13px;line-height:1.35}
.contact-list .contact-map{grid-column:1/-1;margin-top:2px;overflow:hidden;border-radius:9px;border:1px solid #dfe2e3;background:#fff}
.contact-map iframe{display:block;width:100%;height:300px;border:0}
@media(max-width:1050px){.photo-gallery{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:720px){.photo-gallery{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.photo-gallery-card img{height:150px}.photo-gallery-card figcaption{font-size:12px;padding:9px}.photo-gallery-heading{margin-top:26px}.contact-map iframe{height:260px}}
`;
if (!html.includes("STKLIDER photo gallery")) {
  const styleEnd = html.indexOf("</style>");
  if (styleEnd < 0) throw new Error("Stylesheet end not found");
  html = html.slice(0, styleEnd) + galleryCss + html.slice(styleEnd);
}

// Every prominent CTA becomes a direct phone call. Section navigation links remain unchanged.
html = html.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, (anchor) => {
  const opening = anchor.match(/^<a\b[^>]*>/i)?.[0] ?? "";
  const classes = opening.match(/\bclass=["']([^"']*)["']/i)?.[1] ?? "";
  if (!/(^|\s)(cta|btn|navcta)(\s|$)/i.test(classes)) return anchor;
  const newOpening = opening.match(/\bhref=["'][^"']*["']/i)
    ? opening.replace(/\bhref=["'][^"']*["']/i, 'href="tel:+79670088818"')
    : opening.replace(/>$/, ' href="tel:+79670088818">');
  return `${newOpening}Позвонить</a>`;
});

// Remove any old lead forms; the site now uses direct calls only.
html = html.replace(/<form\b[\s\S]*?<\/form>/gi, '<a class="cta" href="tel:+79670088818">Позвонить</a>');

const contactStart = html.indexOf('<section class="contact" id="contacts">');
if (contactStart < 0) throw new Error("Contacts section not found");
const contactEnd = html.indexOf("</section>", contactStart);
if (contactEnd < 0) throw new Error("Contacts section end not found");
let contact = html.slice(contactStart, contactEnd + "</section>".length);

const companyItem = '<div class="contact-item"><small>Компания</small><b>ООО «СТК-ЛИДЕР»</b></div>';
const addressItem = '<div class="contact-item"><small>Адрес</small><b>143002, Московская область, г. Одинцово, Западная ул., д. 22, строение 3</b></div>';
const mapBlock = '<div class="contact-map"><iframe title="Карта проезда к ООО СТК-ЛИДЕР" src="https://yandex.ru/map-widget/v1/?text=143002%2C%20%D0%9C%D0%BE%D1%81%D0%BA%D0%BE%D0%B2%D1%81%D0%BA%D0%B0%D1%8F%20%D0%BE%D0%B1%D0%BB%D0%B0%D1%81%D1%82%D1%8C%2C%20%D0%B3.%20%D0%9E%D0%B4%D0%B8%D0%BD%D1%86%D0%BE%D0%B2%D0%BE%2C%20%D0%97%D0%B0%D0%BF%D0%B0%D0%B4%D0%BD%D0%B0%D1%8F%20%D1%83%D0%BB.%2C%20%D0%B4.%2022%2C%20%D1%81%D1%82%D1%80%D0%BE%D0%B5%D0%BD%D0%B8%D0%B5%203&z=16" loading="lazy" allowfullscreen></iframe></div>';
if (!contact.includes('contact-map')) {
  if (!contact.includes(companyItem)) throw new Error("Expected company contact item not found");
  contact = contact.replace(companyItem, companyItem + addressItem + mapBlock);
}
html = html.slice(0, contactStart) + contact + html.slice(contactEnd + "</section>".length);

await fs.writeFile(path.join(root, "index.html"), html, "utf8");
console.log(`Prepared ${config.photos.length} gallery photos, phone-only CTA buttons, and the contacts map.`);
