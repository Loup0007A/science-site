#!/usr/bin/env node
// Génère une vraie page HTML par expérience (experience/<slug>.html) et par catégorie
// (categorie/<slug>.html), ainsi que _redirects.
//
//   node scripts/build-pages.mjs          → (ré)écrit les pages et _redirects
//   node scripts/build-pages.mjs --check  → échoue si une page n'est pas à jour
//
// Pourquoi : auparavant, toutes les adresses /experience/… et /categorie/… renvoyaient une copie
// de index.html, avec la balise canonique de l'accueil. Google les classait donc en « Autre page
// avec balise canonique correcte » et ne les indexait pas. Chaque page générée a désormais son
// propre <title>, sa description, sa balise canonique, ses balises Open Graph / Twitter, ses
// données structurées (fil d'Ariane…) et son contenu visible (titre, explication, liens).
//
// Source unique : index.html (gabarit, cartes), js/app.js (catégories, descriptions, liens)
// et js/exp-*.js (titre, étiquette et explication de chaque expérience). Après avoir modifié
// l'un de ces fichiers, relancez ce script (Netlify le relance aussi à chaque déploiement).
import { readFileSync, writeFileSync, readdirSync, mkdirSync, unlinkSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://nexploria-2.netlify.app';
const CHECK = process.argv.includes('--check');
const read = f => readFileSync(join(ROOT, f), 'utf8');

const index = read('index.html');
const app = read('js/app.js');

// ── Outils texte ──
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
const decode = s => s.replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (m, e) =>
  e[0] === '#' ? (ENT[e] || String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1))) : (ENT[e] ?? m));
const text = html => decode(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const jsonLd = obj => JSON.stringify(obj).replace(/</g, '\\u003c');
// Même filtre que sanitizeHTML() dans js/app.js : seules quelques balises de mise en forme passent.
const richText = str => String(str)
  .replace(/&(?!(?:[a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
  .replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/&lt;(\/?)(strong|em|b|i|br|sub|sup|code|small)\s*\/?&gt;/gi, '<$1$2>');

// Remplacement qui doit trouver exactement une occurrence (sinon le gabarit a changé : on s'arrête).
function sub(html, pattern, repl, what) {
  const re = new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g');
  const n = (html.match(re) || []).length;
  if (n !== 1) throw new Error(`build-pages : ${what} trouvé ${n} fois dans index.html (attendu : 1).`);
  return html.replace(re, typeof repl === 'string' ? () => repl : repl);
}

// ── Données de js/app.js (une seule source de vérité) ──
function constFromApp(name) {
  const m = app.match(new RegExp(`const ${name} = (\\{[\\s\\S]*?\\});\\n`));
  if (!m) throw new Error(`build-pages : constante ${name} introuvable dans js/app.js.`);
  return vm.runInNewContext(`(${m[1]})`);
}
const CAT_SLUGS = constFromApp('CAT_SLUGS');
const CAT_META = constFromApp('CAT_META');
const EXP_DESC = constFromApp('EXP_DESC');
const RELATED = constFromApp('RELATED');

// ── Expériences (js/exp-*.js) : seules les données sont lues, aucun code n'est exécuté
//    au-delà des définitions (les fonctions d'aide de app.js sont remplacées par des bouchons). ──
const EXPS = {};
{
  const stub = new Proxy(function () { return stub; }, {
    get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : stub), apply: () => stub, construct: () => stub,
  });
  const base = { EXPS, Math, JSON, Object, Array, Number, String, Boolean, Date, Map, Set, Symbol, Infinity, NaN,
    parseInt, parseFloat, isFinite, Float32Array, Float64Array, Int8Array, Int16Array, Int32Array,
    Uint8Array, Uint8ClampedArray, Uint16Array, Uint32Array };
  const ctx = vm.createContext(new Proxy(base, {
    has: () => true,
    get: (t, k) => (k in t ? t[k] : typeof k === 'string' ? stub : undefined),
  }));
  const files = readdirSync(join(ROOT, 'js')).filter(f => /^exp-\d+\.js$/.test(f)).sort();
  for (const f of files) vm.runInContext(read('js/' + f), ctx, { filename: f });
}

// ── Cartes de index.html ──
const cards = [];
for (const m of index.matchAll(/<li class="card" data-id="([^"]+)" data-cats="([^"]+)">([\s\S]*?)<\/li>/g)) {
  const [, id, cats, body] = m;
  const link = body.match(/<a class="card-link" href="\/experience\/([\w-]+)">([\s\S]*?)<\/a>/);
  const p = body.match(/<p>([\s\S]*?)<\/p>/);
  const diff = body.match(/<span class="card-diff \w+"><span class="sr-only">[^<]*<\/span>([^<]+)<\/span>/);
  if (!link || !p) throw new Error(`build-pages : carte « ${id} » incomplète dans index.html.`);
  if (!EXPS[id]) throw new Error(`build-pages : l'expérience « ${id} » n'existe dans aucun js/exp-*.js.`);
  cards.push({ id, cats: cats.split(' '), slug: link[1], title: text(link[2]), desc: text(p[1]), level: diff ? diff[1].trim() : '' });
}
if (!cards.length) throw new Error('build-pages : aucune carte trouvée dans index.html.');
const byId = Object.fromEntries(cards.map(c => [c.id, c]));
const TOTAL = cards.length;

// Mêmes règles que relatedOf() dans js/app.js
function relatedOf(id) {
  if (RELATED[id]) return RELATED[id].filter(r => byId[r]);
  const i = cards.findIndex(c => c.id === id), cats = cards[i].cats;
  return cards.slice(i + 1).concat(cards.slice(0, i)).filter(c => c.cats.some(k => cats.includes(k))).slice(0, 3).map(c => c.id);
}

// Les valeurs « accueil » codées dans js/app.js (rétablies à la fermeture d'une expérience)
// doivent rester identiques à celles de index.html.
for (const [sel, name] of [[/<meta name="description" content="([^"]*)">/, 'DEFAULT_DESC'],
  [/<meta property="og:description" content="([^"]*)">/, 'DEFAULT_OG_DESC'],
  [/<meta name="twitter:description" content="([^"]*)">/, 'DEFAULT_TW_DESC']]) {
  const home = decode(index.match(sel)[1]);
  const m = app.match(new RegExp(`const ${name} = '((?:[^'\\\\]|\\\\.)*)';`));
  if (!m || vm.runInNewContext(`'${m[1]}'`) !== home) throw new Error(`build-pages : ${name} (js/app.js) ne correspond plus à index.html.`);
}

// ── Données structurées communes (reprises de l'accueil) ──
const homeGraph = (() => {
  for (const m of index.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    const data = JSON.parse(m[1]);
    if (data['@graph']) return data['@graph'];
  }
  throw new Error('build-pages : graphe JSON-LD de l\'accueil introuvable.');
})();
const pick = type => { const n = homeGraph.find(n => n['@type'] === type); if (!n) throw new Error(`build-pages : nœud ${type} absent.`); return n; };
const WEBSITE = (({ potentialAction, ...rest }) => rest)(pick('WebSite'));
const ORG = pick('Organization');

const breadcrumb = (url, items) => ({
  '@type': 'BreadcrumbList', '@id': url + '#breadcrumb',
  itemListElement: [{ name: 'Nexploria', path: '' }, ...items].map((it, i) => ({
    '@type': 'ListItem', position: i + 1, name: it.name, item: `${SITE}/${it.path}`,
  })),
});

// ── Gabarit commun : en-tête <head> propre à la page ──
function withHead(html, { path, title, desc, keywords, alt, graph }) {
  const url = `${SITE}/${path}`;
  html = sub(html, /<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`, '<title>');
  html = sub(html, /<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`, 'meta description');
  html = sub(html, /<meta name="keywords" content="[^"]*">/, `<meta name="keywords" content="${esc(keywords)}">`, 'meta keywords');
  html = sub(html, /<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${url}">`, 'balise canonique');
  html = sub(html, /<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${url}">`, 'og:url');
  html = sub(html, /<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${esc(title)}">`, 'og:title');
  html = sub(html, /<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${esc(desc)}">`, 'og:description');
  html = sub(html, /<meta property="og:image:alt" content="[^"]*">/, `<meta property="og:image:alt" content="${esc(alt)}">`, 'og:image:alt');
  html = sub(html, /<meta name="twitter:title" content="[^"]*">/, `<meta name="twitter:title" content="${esc(title)}">`, 'twitter:title');
  html = sub(html, /<meta name="twitter:description" content="[^"]*">/, `<meta name="twitter:description" content="${esc(desc)}">`, 'twitter:description');
  // Les données structurées de l'accueil (FAQ, liste, recherche) sont remplacées par celles de la page.
  html = sub(html, /(?:<!--[^>]*-->\n)?<script type="application\/ld\+json">[\s\S]*?<\/script>\n<script type="application\/ld\+json">[\s\S]*?<\/script>/,
    `<!-- Données structurées de la page (générées par scripts/build-pages.mjs) -->\n<script type="application/ld+json" id="ld-page" data-path="${path}">\n${jsonLd({ '@context': 'https://schema.org', '@graph': [...graph, WEBSITE, ORG] })}\n</script>`,
    'données structurées');
  return sub(html, /^<!DOCTYPE html>\n/i, m => m + '<!-- Page générée par scripts/build-pages.mjs à partir de index.html — ne pas modifier à la main. -->\n', 'DOCTYPE');
}

// ── Pages d'expérience ──
function experiencePage(c) {
  const e = EXPS[c.id];
  const path = `experience/${c.slug}`, url = `${SITE}/${path}`;
  const title = `${c.title} — Nexploria`;
  const desc = EXP_DESC[c.id] || c.desc;
  const cat = c.cats.find(k => CAT_SLUGS[k]);
  const crumbs = [
    ...(cat ? [{ name: CAT_META[cat].title, path: `categorie/${CAT_SLUGS[cat]}` }] : []),
    { name: c.title, path },
  ];
  const topics = String(e.tag).split('·').map(s => s.trim()).filter(Boolean);
  let html = withHead(index, {
    path, title, desc, alt: `${c.title} — expérience interactive Nexploria`,
    keywords: [c.title, ...topics, 'simulation interactive', 'expérience scientifique', 'Nexploria'].join(', ').toLowerCase(),
    graph: [
      { '@type': 'WebPage', '@id': url + '#webpage', url, name: title, description: desc, inLanguage: 'fr',
        isPartOf: { '@id': WEBSITE['@id'] }, breadcrumb: { '@id': url + '#breadcrumb' }, mainEntity: { '@id': url + '#experience' } },
      { '@type': 'LearningResource', '@id': url + '#experience', name: c.title, description: desc, url, inLanguage: 'fr',
        learningResourceType: 'Simulation interactive', interactivityType: 'active', isAccessibleForFree: true,
        ...(c.level ? { educationalLevel: c.level } : {}), keywords: topics.join(', '),
        provider: { '@id': ORG['@id'] }, isPartOf: { '@id': WEBSITE['@id'] } },
      breadcrumb(url, crumbs),
    ],
  });
  // Un seul titre de niveau 1 : celui de l'expérience (le slogan de l'accueil devient un paragraphe).
  html = sub(html, /<h1 class="hero-title">([\s\S]*?)<\/h1>/, (m, inner) => `<p class="hero-title">${inner}</p>`, 'titre de l\'accueil');
  // L'expérience est ouverte dès le HTML (contenu lisible sans JavaScript, pas de saut à l'ouverture).
  html = sub(html, /<body>/, '<body style="overflow:hidden">', '<body>');
  html = sub(html, /<div class="overlay" id="overlay"/, '<div class="overlay open" id="overlay"', 'boîte de dialogue');
  html = sub(html, /<div class="modal-tag" id="modal-tag-el"><\/div>/, `<div class="modal-tag" id="modal-tag-el">${esc(e.tag)}</div>`, 'étiquette');
  html = sub(html, /<h2 class="modal-title" id="modal-title-el"><\/h2>/, `<h1 class="modal-title" id="modal-title-el">${esc(e.title)}</h1>`, 'titre de la boîte de dialogue');
  html = sub(html, /<h2 class="fs-title" id="fs-title"><\/h2>/, `<h2 class="fs-title" id="fs-title">${esc(e.title)}</h2>`, 'titre plein écran');
  html = sub(html, /<canvas id="exp-canvas" role="img" aria-label="[^"]*"><\/canvas>/,
    `<canvas id="exp-canvas" role="img" aria-label="${esc(`Simulation : ${e.title}` + (e.hint ? ` — ${e.hint}` : ''))}"></canvas>`, 'canvas');
  html = sub(html, /<div class="canvas-overlay-info" id="canvas-info" aria-live="polite"><\/div>/,
    `<div class="canvas-overlay-info" id="canvas-info" aria-live="polite">${esc(e.hint || '')}</div>`, 'indication');
  const related = relatedOf(c.id).map(r => `<a class="related-btn" href="/experience/${byId[r].slug}">${esc(byId[r].title)}</a>`).join('');
  html = sub(html, /<div class="info-box" id="exp-info"><\/div>/,
    `<div class="info-box" id="exp-info">${richText(e.info)}</div>` +
    (related ? `\n      <nav id="related-panel" class="related-panel" aria-labelledby="related-title"><h2 id="related-title" class="related-title">Expériences liées</h2><div class="related-list">${related}</div></nav>` : ''),
    'explication');
  return html;
}

// ── Pages de catégorie ──
function categoryPage(f) {
  const slug = CAT_SLUGS[f], m = CAT_META[f];
  const path = `categorie/${slug}`, url = `${SITE}/${path}`;
  const title = `${m.title} — Nexploria`;
  const list = cards.filter(c => c.cats.includes(f));
  const chipLabel = text((index.match(new RegExp(`data-filter="${f}" aria-pressed="false">([^<]*)<`)) || [, m.title])[1]);
  let html = withHead(index, {
    path, title, desc: m.desc, alt: `${m.title} — Nexploria`,
    keywords: [m.title, chipLabel, ...list.slice(0, 8).map(c => c.title), 'simulation interactive', 'Nexploria'].join(', ').toLowerCase(),
    graph: [
      { '@type': 'CollectionPage', '@id': url + '#webpage', url, name: title, description: m.desc, inLanguage: 'fr',
        isPartOf: { '@id': WEBSITE['@id'] }, breadcrumb: { '@id': url + '#breadcrumb' }, mainEntity: { '@id': url + '#list' } },
      { '@type': 'ItemList', '@id': url + '#list', name: m.title, numberOfItems: list.length,
        itemListElement: list.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.title, url: `${SITE}/experience/${c.slug}` })) },
      breadcrumb(url, [{ name: m.title, path }]),
    ],
  });
  // Filtre déjà appliqué dans le HTML (identique à ce que fait setFilter() au chargement).
  html = sub(html, /<button type="button" class="filter-chip active" data-filter="all" aria-pressed="true">/,
    '<button type="button" class="filter-chip" data-filter="all" aria-pressed="false">', 'filtre « Toutes »');
  html = sub(html, new RegExp(`<button type="button" class="filter-chip" data-filter="${f}" aria-pressed="false">`),
    `<button type="button" class="filter-chip active" data-filter="${f}" aria-pressed="true">`, `filtre « ${f} »`);
  html = html.replace(/<li class="card" data-id="([^"]+)" data-cats="([^"]+)">/g,
    (all, id, cats) => (cats.split(' ').includes(f) ? all : `<li class="card" data-id="${id}" data-cats="${cats}" hidden>`));
  html = sub(html, /<span class="section-count" id="exp-count" aria-live="polite">[^<]*<\/span>/,
    `<span class="section-count" id="exp-count" aria-live="polite">${list.length} / ${TOTAL}</span>`, 'compteur');
  html = sub(html, /<h2 id="exp-h2">[^<]*<\/h2>/, `<h2 id="exp-h2">${esc(m.title)}</h2>`, 'titre de section');
  return html;
}

// ── Écriture (ou vérification) ──
const outputs = new Map();
for (const c of cards) outputs.set(`experience/${c.slug}.html`, experiencePage(c));
for (const f of Object.keys(CAT_SLUGS)) outputs.set(`categorie/${CAT_SLUGS[f]}.html`, categoryPage(f));
outputs.set('_redirects', `# Fichier généré par scripts/build-pages.mjs — ne pas modifier à la main.
# Chaque expérience et chaque catégorie a sa propre page HTML (titre, description et balise
# canonique propres). L'adresse propre (sans .html) est servie par cette page (200 = réécriture).
${[...outputs.keys()].map(f => { const u = '/' + f.replace(/\.html$/, ''); return `${u.padEnd(42)} /${f}  200`; }).join('\n')}

# Toute autre adresse : page 404 personnalisée (vrai code 404, pas de « soft 404 »)
/*                                         /404.html  404
`);

const stale = [];
for (const dir of ['experience', 'categorie']) {
  if (!existsSync(join(ROOT, dir))) continue;
  for (const f of readdirSync(join(ROOT, dir))) if (f.endsWith('.html') && !outputs.has(`${dir}/${f}`)) stale.push(`${dir}/${f}`);
}

if (CHECK) {
  const bad = [...outputs].filter(([f, html]) => { try { return read(f) !== html; } catch { return true; } }).map(([f]) => f);
  if (bad.length || stale.length) {
    console.error(`Pages pas à jour (${[...bad, ...stale].slice(0, 5).join(', ')}${bad.length + stale.length > 5 ? '…' : ''}) : lancez node scripts/build-pages.mjs`);
    process.exit(1);
  }
  console.log(`${outputs.size - 1} pages et _redirects sont à jour.`);
} else {
  for (const dir of ['experience', 'categorie']) mkdirSync(join(ROOT, dir), { recursive: true });
  for (const f of stale) unlinkSync(join(ROOT, f));
  for (const [f, html] of outputs) writeFileSync(join(ROOT, f), html);
  console.log(`${cards.length} pages d'expérience, ${Object.keys(CAT_SLUGS).length} pages de catégorie et _redirects écrits` +
    (stale.length ? ` (${stale.length} page(s) obsolète(s) supprimée(s))` : '') + '.');
}
