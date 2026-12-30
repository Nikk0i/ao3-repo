'use strict';
const app = document.getElementById('app');
const sheet = document.getElementById('sheet');
const KINDS = [['rating','Rating'],['warning','Archive Warning'],['category','Category'],['fandom','Fandom'],
  ['relationship','Relationship'],['character','Character'],['freeform','Additional Tags']];
const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,pre,hr';
const filter = { q: '', source: 'all', status: new Set(), length: 'any', done: 'any', tags: new Map() }; // tags: key -> 'on' (include) or 'off' (exclude)
const SORTS = { added: 'Recently added', title: 'Title', author: 'Author', words: 'Word count', series: 'Series', chapters: 'Chapters' };
const sourceOf = b => b.source || (b.tags.rating.length || b.tags.warning.length ? 'ao3' : 'other'); // older imports have no source saved
const STATUS = { unread: '○ Unread', reading: '◐ Reading', finished: '✓ Finished', dropped: '✕ Dropped' };
const LENGTHS = { any: ['Any', 0, Infinity], xs: ['Under 5k', 0, 5000], s: ['5k–20k', 5000, 20000], m: ['20k–50k', 20000, 50000],
  l: ['50k–100k', 50000, 100000], xl: ['100k+', 100000, Infinity] };
const DONE = { any: 'Any', yes: 'Complete', no: 'In progress' };
const stars = n => '★'.repeat(n) + '☆'.repeat(5 - n);
// Only ever link to a work page on AO3.
function workURL(href) {
  const m = String(href || '').trim().match(/^(?:https?:\/\/)?(?:www\.)?archiveofourown\.org\/(?:collections\/[^/]+\/)?works\/(\d+)/i);
  return m ? 'https://archiveofourown.org/works/' + m[1] : '';
}
const pref = (key, fallback) => localStorage.getItem(key) || fallback;
// Accent colours, each with a matching Home Screen icon.
const COLORS = [['wine','Wine'],['navy','Navy'],['forest','Forest'],['plum','Plum'],['slate','Slate'],['rose','Rose']];
const known = name => COLORS.some(([k]) => k === name) ? name : 'wine';
const iconFile = name => known(name) === 'wine' ? 'icon.png' : `icon-${known(name)}.png`;
const THEMES = [['auto', 'Auto'], ['light', 'Light'], ['sepia', 'Sepia'], ['dark', 'Dark'], ['black', 'Black']];
const PREFS = ['theme', 'accent', 'icon', 'size', 'leading', 'font', 'sort', 'reverse', 'home']; // saved in backups
function applyLook() {
  const root = document.documentElement;
  root.dataset.theme = pref('theme', 'auto');
  root.dataset.accent = known(pref('accent', 'wine'));
  root.dataset.home = pref('home', 'classic');
  // iPhone reads this at the moment you choose "Add to Home Screen".
  document.querySelector('link[rel="apple-touch-icon"]').href = iconFile(pref('icon', 'wine'));
  root.style.setProperty('--size', pref('size', '18') + 'px');
  root.style.setProperty('--leading', pref('leading', '1.7'));
  root.style.setProperty('--font', pref('font', 'serif') === 'sans' ? '-apple-system,system-ui,sans-serif' : 'Georgia,serif');
}
// Books saved before markers existed count as being read if they have a saved place.
const statusOf = (b, place) => b.status || (place ? 'reading' : 'unread');
async function setStatus(id, status) {
  const b = await get('books', id);
  if (b && b.status !== status) await put('books', { ...b, status });
}
const seriesText = b => (b.series || []).map(s => (s.part ? `Part ${s.part} of ` : '') + s.name).join(', ');
function sortBooks(books, key, reverse) {
  const abc = (a, b) => a.localeCompare(b, undefined, { numeric: true });
  const by = {
    added: (a, b) => b.added - a.added,
    title: (a, b) => abc(a.title, b.title),
    author: (a, b) => abc(a.author, b.author) || abc(a.title, b.title),
    words: (a, b) => b.words - a.words,
    chapters: (a, b) => b.count - a.count,
    series: (a, b) => abc(a.series[0].name, b.series[0].name) || (a.series[0].part || 0) - (b.series[0].part || 0),
  }[key];
  const has = b => key === 'series' ? !!b.series?.length : key === 'author' ? !!b.author : true;
  // Books with no series (or author) stay at the end, whichever way you sort.
  return [...books].sort((a, b) => (has(b) - has(a)) || (has(a) ? (reverse ? -by(a, b) : by(a, b)) : abc(a.title, b.title)));
}

/* ---------- storage ---------- */
let db;
const STORES = ['books', 'content', 'places', 'notes', 'collections', 'ideas', 'folders'];
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('shelf', 4);
    r.onupgradeneeded = () => {
      for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' });
    };
    r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); res(r.result); };
    r.onblocked = () => { app.textContent = 'Close any other open copies of Shelf, then reopen it.'; };
    r.onerror = () => rej(r.error);
  });
}
function tx(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => res(r && r.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}
const get = (s, id) => tx(s, 'readonly', o => o.get(id));
const all = s => tx(s, 'readonly', o => o.getAll());
const put = (s, v) => tx(s, 'readwrite', o => o.put(v));
const del = (s, id) => tx(s, 'readwrite', o => o.delete(id));
let saveTimer;
function stopTracking() { clearTimeout(saveTimer); window.onscroll = null; }
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ---------- small DOM helper ---------- */
function el(tag, props, ...kids) {
  const e = Object.assign(document.createElement(tag), props || {});
  e.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
  return e;
}
const btn = (label, onclick, cls = '') => el('button', { type: 'button', onclick, className: cls }, label); // label: text or nodes
let panel = null; // the story pop-up to redraw, if one is showing
function openSheet(...kids) {
  panel = null;
  sheet.className = ''; // the filter pop-up adds its own look
  const x = btn('✕', () => sheet.close(), 'x');
  x.ariaLabel = 'Close';
  sheet.replaceChildren(el('div', { className: 'xbar' }, x), ...kids.flat());
  if (!sheet.open) sheet.showModal();
}

/* ---------- cleaning imported HTML: allowlist tags, drop all attributes ---------- */
const OK = new Set(['P','BR','HR','EM','I','STRONG','B','U','S','STRIKE','DEL','SUB','SUP','SMALL','BIG','H1','H2','H3','H4','H5','H6',
  'BLOCKQUOTE','UL','OL','LI','PRE','CODE','CENTER','TABLE','THEAD','TBODY','TR','TD','TH','DL','DT','DD','A','DIV','SPAN']);
const DROP = new Set(['SCRIPT','STYLE','IFRAME','OBJECT','EMBED','TEMPLATE','NOSCRIPT','HEAD','TITLE','SVG','MATH','FORM','SELECT','TEXTAREA','BUTTON']);
function clean(node) {
  const out = document.createDocumentFragment();
  for (const n of node.childNodes) {
    if (n.nodeType === 3) out.append(n.textContent);
    if (n.nodeType !== 1) continue;
    const name = n.nodeName.toUpperCase();
    if (DROP.has(name)) continue;
    if (!OK.has(name)) { out.append(clean(n)); continue; }
    const c = document.createElement(name);
    const href = name === 'A' && n.getAttribute('href');
    if (href && /^https?:\/\//i.test(href)) { c.href = href; c.target = '_blank'; c.rel = 'noopener noreferrer'; }
    c.append(clean(n));
    out.append(c);
  }
  return out;
}
const cleanHTML = node => { const d = el('div'); d.append(clean(node)); return d.innerHTML; };
const text = n => (n ? n.textContent.replace(/\s+/g, ' ').trim() : '');
const esc = s => el('div', { textContent: s }).innerHTML;
const textToHTML = s => s.replace(/\r/g, '').split(/\n\s*\n/).filter(p => p.trim())
  .map(p => '<p>' + esc(p.trim()).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>').replace(/\n/g, '<br>') + '</p>').join('');
const emptyTags = () => Object.fromEntries(KINDS.map(([k]) => [k, []]));

/* ---------- AO3 parsing (shared by HTML and EPUB) ---------- */
function readAO3Meta(doc, book) {
  let found = false;
  for (const dt of doc.querySelectorAll('dl dt')) {
    const label = text(dt).replace(/:$/, '').toLowerCase().replace(/s$/, '');
    const kind = KINDS.find(([, l]) => l.toLowerCase().replace(/s$/, '') === label);
    const dd = dt.nextElementSibling;
    if (label === 'serie' && dd) { // "series" with its s trimmed
      for (const a of dd.querySelectorAll('a')) {
        const part = a.previousSibling?.textContent.match(/Part\s+(\d+)\s+of/i);
        book.series.push({ name: text(a), part: part ? Number(part[1]) : null });
      }
    }
    if (label === 'stat' && dd) {
      const m = text(dd).match(/Chapters:\s*(\d+)\s*\/\s*(\d+|\?)/i);
      if (m) book.complete = m[1] === m[2];
    }
    if (!kind || !dd) continue;
    const links = [...dd.querySelectorAll('a')].map(text);
    const values = (links.length ? links : text(dd).split(',')).map(s => s.trim()).filter(Boolean);
    book.tags[kind[0]] = [...new Set([...book.tags[kind[0]], ...values])];
    found = true;
  }
  if (found && !book.url) {
    const scope = doc.querySelector('#preface') || doc.body;
    book.url = [...scope.querySelectorAll('a[href]')].map(a => workURL(a.getAttribute('href'))).find(Boolean) || '';
  }
  for (const p of doc.querySelectorAll('p')) {
    if (text(p) === 'Summary' && p.nextElementSibling?.tagName === 'BLOCKQUOTE') book.summary = text(p.nextElementSibling);
  }
  return found;
}

function parseHTML(source, name) {
  const doc = new DOMParser().parseFromString(source, 'text/html');
  const book = { title: name.replace(/\.[^.]+$/, ''), author: '', summary: '', url: '', complete: null, series: [], tags: emptyTags(), chapters: [] };
  const isAO3 = readAO3Meta(doc, book);
  book.source = isAO3 ? 'ao3' : 'other';
  const root = doc.querySelector('#chapters');
  book.title = text(isAO3 && doc.querySelector('#preface h1')) || text(doc.querySelector('h1')) || text(doc.querySelector('title')) || book.title;
  book.author = text(doc.querySelector('.byline a, a[rel=author]')) || text(doc.querySelector('.byline')).replace(/^by /i, '');
  if (!root) {
    book.chapters.push({ title: book.title, html: cleanHTML(doc.body) });
    return isAO3 ? book : applyLabels(book);
  }
  // Multi-chapter downloads alternate heading blocks (.meta) and text blocks (.userstuff).
  let current = null, pending = '';
  for (const node of root.children) {
    if (node.matches('.meta')) {
      const h = text(node.querySelector('h2, h3'));
      if (h) pending = h;
    } else if (node.matches('.userstuff')) {
      current = { title: pending || 'Chapter ' + (book.chapters.length + 1), html: cleanHTML(node) };
      book.chapters.push(current);
      pending = '';
    }
  }
  if (!book.chapters.length) book.chapters.push({ title: book.title, html: cleanHTML(root) });
  return isAO3 ? book : applyLabels(book);
}

/* ---------- tags written as labeled lines (the format of stories written with Claude) ---------- */
// For example "Rating: Teen And Up Audiences" or "Characters: Name, Name".
function readLabels(chapter) {
  const body = new DOMParser().parseFromString(chapter.html, 'text/html').body;
  const tagsPage = /^(tags|story info|info)$/i.test(text(body.querySelector('h1, h2, h3')) || chapter.title);
  const meta = { tags: emptyTags(), summary: [], series: [], complete: null };
  let kinds = 0, other = 0, inSummary = false;
  const blocks = [...body.querySelectorAll('p, li')];
  const lines = (blocks.length ? blocks : [body]).flatMap(p => p.innerHTML.split(/<br\s*\/?>/i))
    .map(h => text(new DOMParser().parseFromString(h, 'text/html').body)).filter(Boolean);
  for (const line of lines) {
    const m = line.match(/^(rating|archive warnings?|category|categories|fandoms?|relationships?|characters?|additional tags|language|series|stats|summary)\s*:\s*(.*)$/i);
    if (!m) {
      if (inSummary && tagsPage) meta.summary.push(line); else other++;
      continue;
    }
    const label = m[1].toLowerCase().replace(/^categories$/, 'category').replace(/s$/, ''), value = m[2].trim();
    inSummary = label === 'summary';
    const kind = KINDS.find(([, l]) => l.toLowerCase().replace(/s$/, '') === label);
    if (kind) {
      kinds++;
      meta.tags[kind[0]] = value.split(',').map(v => v.trim()).filter(Boolean);
    } else if (label === 'summary' && value) meta.summary.push(value);
    else if (label === 'stat') {
      const c = value.match(/Chapters:\s*(\d+)\s*\/\s*(\d+|\?)/i);
      if (c) meta.complete = c[1] === c[2];
    } else if (label === 'serie') {
      const part = value.match(/^Part\s+(\d+)\s+of\s+(.+)$/i);
      if (value) meta.series.push(part ? { name: part[2], part: Number(part[1]) } : { name: value, part: null });
    }
  }
  // Three or more tag labels, so an ordinary sentence with a colon isn't mistaken for tags.
  return kinds >= 3 ? { ...meta, summary: meta.summary.join('\n\n'), onlyTags: !other } : null;
}

function applyLabels(book) {
  for (let i = 0; i < Math.min(3, book.chapters.length); i++) {
    const found = readLabels(book.chapters[i]);
    if (!found) continue;
    Object.assign(book, { labeled: true, tags: found.tags, summary: found.summary || book.summary,
      series: found.series.length ? found.series : book.series, complete: found.complete ?? book.complete });
    // A page that only holds tags isn't a chapter, and neither is a title or contents page before it.
    const isFrontPage = c => {
      const body = new DOMParser().parseFromString(c.html, 'text/html').body;
      const listed = [...body.querySelectorAll('li')].filter(li => !li.parentElement.closest('li')).map(text).join('').length;
      return text(body).split(' ').length < 20 || listed > text(body).length * 0.7; // title page or contents list
    };
    if (found.onlyTags && book.chapters.length > i + 1 && book.chapters.slice(0, i).every(isFrontPage))
      book.front = book.chapters.splice(0, i + 1);
    break;
  }
  return book;
}

/* ---------- minimal zip + EPUB ---------- */
async function unzip(buffer) {
  const v = new DataView(buffer), bytes = new Uint8Array(buffer), dec = new TextDecoder();
  let end = buffer.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This is not a valid EPUB file.');
  let p = v.getUint32(end + 16, true);
  const files = new Map();
  for (let i = 0, n = v.getUint16(end + 10, true); i < n; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nameLen = v.getUint16(p + 28, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    files.set(name, { method, data: bytes.subarray(start, start + size) });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return async name => {
    const f = files.get(name);
    if (!f) return null;
    if (f.method === 0) return dec.decode(f.data);
    const stream = new Blob([f.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return dec.decode(await new Response(stream).arrayBuffer());
  };
}

async function parseEPUB(buffer, name) {
  const read = await unzip(buffer);
  const xml = s => new DOMParser().parseFromString(s, 'application/xml');
  const container = xml(await read('META-INF/container.xml') || '');
  const path = container.getElementsByTagName('rootfile')[0]?.getAttribute('full-path');
  if (!path) throw new Error('This EPUB is missing its table of contents.');
  const opf = xml(await read(path));
  const base = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  const dc = tag => [...opf.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', tag)].map(text).filter(Boolean);
  const book = { title: dc('title')[0] || name.replace(/\.epub$/i, ''), author: dc('creator').join(', '), summary: '', url: '', complete: null, series: [], tags: emptyTags(), chapters: [] };
  const items = new Map([...opf.getElementsByTagName('item')].map(i => [i.getAttribute('id'), i.getAttribute('href')]));
  let isAO3 = false;
  for (const ref of opf.getElementsByTagName('itemref')) {
    const href = items.get(ref.getAttribute('idref'));
    if (!href) continue;
    const source = await read(base + decodeURIComponent(href));
    if (!source) continue;
    const doc = new DOMParser().parseFromString(source.replace(/<\?xml[^>]*\?>/, '').replace(/<title\s*\/>/, ''), 'text/html');
    if (doc.querySelector('dl dt') && readAO3Meta(doc, book)) { isAO3 = true; continue; } // preface page
    if (!text(doc.body)) continue;
    const heading = text(doc.querySelector('h1, h2, h3'));
    book.chapters.push({ title: heading || 'Part ' + (book.chapters.length + 1), html: cleanHTML(doc.body) });
  }
  book.source = isAO3 ? 'ao3' : 'other';
  if (!isAO3) book.tags.freeform = [...new Set(dc('subject'))];
  if (!book.summary && dc('description')[0]) book.summary = text(new DOMParser().parseFromString(dc('description')[0], 'text/html').body);
  if (!book.chapters.length) throw new Error('No readable text found in this EPUB.');
  if (isAO3) return book;
  applyLabels(book);
  if (book.labeled) book.subjects = dc('subject');
  return book;
}

function countWords(book) {
  const d = el('div');
  d.innerHTML = book.chapters.map(c => c.html.replace(/>/g, '> ')).join(' ');
  return (d.textContent.match(/\S+/g) || []).length;
}
// Same work: same AO3 link, or same title and author when a link is missing.
function findExisting(shelf, book, words) {
  const low = v => v.toLowerCase();
  return shelf.find(o => book.url && o.url === book.url) ||
    shelf.find(o => !(book.url && o.url) && low(o.title) === low(book.title) && low(o.author) === low(book.author) &&
      (book.author || (o.srcWords ?? o.words) === words)) ||
    // Stories with no author: match updated versions by title and fandom.
    shelf.find(o => book.labeled && o.labeled && !book.author && !o.author && low(o.title) === low(book.title) &&
      o.tags.fandom.join() === book.tags.fandom.join()) ||
    // Copies imported before tag pages were read still count the tag and title pages as chapters.
    shelf.find(o => book.front && !o.labeled && low(o.title) === low(book.title) && low(o.author) === low(book.author) &&
      (o.srcCount ?? o.count) === book.chapters.length + book.front.length &&
      (o.srcWords ?? o.words) === words + countWords({ chapters: book.front }));
}
const union = (a, b) => [...new Set([...a, ...b])];

// Gives an older copy its proper tags and takes out its tag and title pages.
async function upgradeCopy(old, book) {
  const gone = new Set(old.removed);
  let pages = 0, pageWords = 0;
  for (const page of book.front || []) {
    const mark = fingerprint(page.html);
    const { chapters } = await get('content', old.id);
    const i = chapters.findIndex(c => fingerprint(c.html) === mark);
    if (i >= 0 && chapters.length > 1) await removeChapter(old.id, i);
    else if (!gone.has(mark)) continue;
    pages++; pageWords += countWords({ chapters: [page] });
  }
  const { chapters } = await get('content', old.id);
  const dumped = new Set(book.subjects); // earlier imports put every EPUB subject under Additional Tags
  return { ...old, labeled: true, count: chapters.length, words: countWords({ chapters }),
    srcCount: (old.srcCount ?? old.count) - pages, srcWords: (old.srcWords ?? old.words) - pageWords,
    summary: old.summaryEdited ? old.summary : book.summary || old.summary,
    tags: Object.fromEntries(KINDS.map(([k]) =>
      [k, union(k === 'freeform' ? old.tags[k].filter(t => !dumped.has(t)) : old.tags[k], book.tags[k])])) };
}

// With a "shelf" list, a book that's already there is updated or skipped instead of copied.
async function saveBook(book, shelf) {
  const words = countWords(book);
  const { chapters, front, subjects, ...meta } = book;
  let old = shelf && findExisting(shelf, book, words);
  if (old) {
    let upgraded = false;
    if (book.labeled && !old.labeled) {
      const better = await upgradeCopy(old, book);
      shelf[shelf.indexOf(old)] = old = better;
      upgraded = true;
    }
    const next = { ...old };
    if (!next.url && meta.url) next.url = meta.url;
    if (!next.series?.length && meta.series?.length) next.series = meta.series;
    next.source ??= meta.source;
    // An older download (fewer chapters, or less text) never overwrites a newer one.
    const srcCount = old.srcCount ?? old.count, srcWords = old.srcWords ?? old.words;
    const newer = chapters.length > srcCount || (chapters.length === srcCount && words > srcWords);
    if (newer || (chapters.length === srcCount && words === srcWords)) next.complete = meta.complete ?? old.complete;
    else next.complete ??= meta.complete;
    if (newer) {
      const gone = new Set(old.removed);
      const kept = chapters.filter(c => !gone.has(fingerprint(c.html)));
      Object.assign(next, { srcCount: chapters.length, srcWords: words, count: kept.length, words: countWords({ chapters: kept }),
        summary: old.summaryEdited ? old.summary : meta.summary || old.summary });
      if (meta.series?.length) next.series = meta.series;
      next.tags = Object.fromEntries(KINDS.map(([k]) => [k, [...new Set([...old.tags[k], ...meta.tags[k]])]]));
      if (chapters.length > srcCount && old.status === 'finished') next.status = 'reading';
      await put('content', { id: old.id, chapters: kept });
    }
    await put('books', next);
    shelf[shelf.indexOf(old)] = next;
    return { id: old.id, result: newer || upgraded ? 'updated' : 'skipped' };
  }
  const id = uid();
  const saved = { ...meta, id, words, count: chapters.length, added: Date.now() };
  await put('content', { id, chapters });
  await put('books', saved);
  shelf?.push(saved);
  navigator.storage?.persist?.();
  return { id, result: 'added' };
}

async function importFiles(files, fromFolder) {
  const failed = [], n = { added: 0, updated: 0, skipped: 0 };
  // A folder can hold anything, so take only story files (backups go through "Import file").
  if (fromFolder) files = files.filter(f => /\.(epub|html?|txt|md)$/i.test(f.name));
  let shelf;
  const save = async book => { shelf ??= await all('books'); n[(await saveBook(book, shelf)).result]++; };
  for (const f of files) {
    try {
      if (/\.json$/i.test(f.name)) { await restore(JSON.parse(await f.text())); shelf = undefined; }
      else if (/\.epub$/i.test(f.name)) await save(await parseEPUB(await f.arrayBuffer(), f.name));
      else if (/\.html?$/i.test(f.name)) await save(parseHTML(await f.text(), f.name));
      else if (/\.(txt|md)$/i.test(f.name)) {
        const title = f.name.replace(/\.[^.]+$/, '');
        await save(applyLabels({ title, author: '', summary: '', source: 'other', series: [], tags: emptyTags(), chapters: [{ title, html: textToHTML(await f.text()) }] }));
      } else throw new Error('Use an EPUB, HTML, TXT or MD file (AO3 offers EPUB and HTML).');
    } catch (e) { failed.push(f.name + ': ' + e.message); }
  }
  await showLibrary();
  const errors = failed.length ? [el('h2', {}, 'Could not import'), ...failed.map(m => el('p', {}, m))] : [];
  if (fromFolder || n.updated || n.skipped) openSheet(el('h2', {}, 'Import'),
    el('p', {}, files.length ? `Added ${n.added}. Updated ${n.updated}. Skipped ${n.skipped} already on your shelf.` : 'No story files found in that folder.'), errors);
  else if (failed.length) openSheet(errors);
}

/* ---------- backup ---------- */
async function shareFile(name, data, type) {
  const file = new File([data], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = el('a', { href: URL.createObjectURL(file), download: name });
  document.body.append(a); a.click(); a.remove();
}
async function backup() {
  const data = { app: 'shelf', version: 1 };
  for (const s of STORES) data[s] = await all(s);
  data.prefs = Object.fromEntries(PREFS.filter(k => localStorage.getItem(k)).map(k => [k, localStorage.getItem(k)]));
  await shareFile('shelf-backup.json', JSON.stringify(data), 'application/json');
}
async function restore(data) {
  if (data.app !== 'shelf') throw new Error('This is not a Shelf backup.');
  for (const c of data.content) c.chapters = c.chapters.map(ch => ({
    title: String(ch.title), html: cleanHTML(new DOMParser().parseFromString(ch.html, 'text/html').body) }));
  for (const s of STORES) for (const v of data[s] || []) await put(s, v); // older backups have no collections
  for (const k of PREFS) if (typeof data.prefs?.[k] === 'string') localStorage.setItem(k, data.prefs[k]);
  applyLook();
}

/* ---------- header and settings ---------- */
function drawing(cls, shapes) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', cls); svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of shapes) {
    const shape = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    svg.append(shape);
  }
  return svg;
}
// Three books on a shelf, the same picture as the app icon.
const logo = () => drawing('logo', [
  ['rect', { x: 3.5, y: 5, width: 4.5, height: 14, rx: 1 }], ['rect', { x: 9.5, y: 2, width: 4.5, height: 17, rx: 1, class: 'soft' }],
  ['rect', { x: 15.5, y: 7, width: 4.5, height: 12, rx: 1 }], ['rect', { x: 1, y: 20, width: 22, height: 2, rx: 1 }]]);
const sliders = () => drawing('gear', [
  ['path', { d: 'M3 6h11M18 6h3M3 12h3M10 12h11M3 18h9M16 18h5' }],
  ['circle', { cx: 16, cy: 6, r: 2 }], ['circle', { cx: 8, cy: 12, r: 2 }], ['circle', { cx: 14, cy: 18, r: 2 }]]);
function header(...extra) {
  const settings = btn('', settingsSheet, 'plus');
  settings.append(sliders()); settings.ariaLabel = 'Settings';
  return el('div', { className: 'head' }, el('h1', {}, logo(), 'Shelf'), el('div', { className: 'headbuttons' }, extra, settings));
}

function settingsSheet() {
  const save = (key, value) => { localStorage.setItem(key, value); applyLook(); };
  // A row of tappable pictures or colour dots, with the chosen one outlined.
  const picker = (key, cls, picture) => {
    const buttons = COLORS.map(([value, label]) => {
      const button = btn('', () => { save(key, value); paint(); }, cls);
      button.append(picture(value), el('span', {}, label));
      button.dataset.value = value;
      return button;
    });
    const paint = () => buttons.forEach(x => { x.ariaPressed = String(x.dataset.value === known(pref(key, 'wine'))); });
    paint();
    return el('div', { className: 'swatches' }, buttons);
  };
  const link = () => `${location.origin}${location.pathname}?icon=${known(pref('icon', 'wine'))}`;
  const copy = btn('Copy link', async () => {
    try { await navigator.clipboard.writeText(link()); copy.textContent = 'Copied'; }
    catch { copy.textContent = link(); }
  });
  const home = value => {
    save('home', value);
    // Redraw the screen behind the pop-up in the new layout.
    ({ Library: showLibrary, Collections: showCollections, Ideas: showIdeas })[document.querySelector('.tabs .on')?.textContent]?.();
  };
  openSheet(el('h2', {}, 'Settings'),
    el('h2', {}, 'Home layout'), choice([['classic', 'Classic'], ['tidy', 'Tidy list']], pref('home', 'classic'), home),
    el('h2', {}, 'Theme'), choice(THEMES, pref('theme', 'auto'), v => save('theme', v)),
    el('h2', {}, 'Color'), picker('accent', 'swatch', v => el('i', { className: 'dot ' + v })),
    el('h2', {}, 'App icon'), picker('icon', 'swatch', v => el('img', { src: iconFile(v), alt: '', width: 56, height: 56 })),
    el('details', {}, el('summary', {}, 'How to put this icon on your Home Screen'),
      el('p', {}, 'iPhone can’t change the icon of an app you’ve already added, so you add Shelf again. The new copy starts empty:'),
      el('ol', {},
        el('li', {}, 'Tap Back up and save the file.'),
        el('li', {}, 'Copy the link below and open it in Safari.'),
        el('li', {}, 'Tap Share, then Add to Home Screen.'),
        el('li', {}, 'Open the new icon, then tap + and Import file, and pick your backup.')),
      el('p', {}, el('strong', {}, 'Only delete the old icon after you see your stories in the new one.'), ' Deleting it erases what’s saved in it.'),
      el('div', { className: 'row' }, btn('Back up', backup), copy)));
}

/* ---------- library ---------- */
// One fandom gets written several ways, and the filter treats them as one. The last name
// after any "|" counts, without an anime or manga label. Names that still differ go in this list.
const FANDOM_ALIASES = {
  'my hero academia': 'My Hero Academia', 'boku no hero academia': 'My Hero Academia',
  '僕のヒーローアカデミア': 'My Hero Academia', 'bnha': 'My Hero Academia', 'mha': 'My Hero Academia',
};
function fandomName(n) {
  const name = n.split('|').pop().replace(/\s*\((anime|manga|anime\s*(&|and)\s*manga)\)\s*$/i, '').trim() || n;
  return FANDOM_ALIASES[name.toLowerCase()] || name;
}
const bookTags = b => KINDS.flatMap(([k]) => b.tags[k].map(t => k + '|' + (k === 'fandom' ? fandomName(t) : t)));

let addOpen = false;
let back = { label: 'Library', go: () => showLibrary() }; // where the book page returns to

const mainFirst = b => [...b.tags.character].sort((x, y) => (b.main || []).includes(y) - (b.main || []).includes(x));
const tagRow = (label, kind, items) => items.length ? el('div', { className: 'tagrow ' + kind }, el('span', { className: 'taglabel' }, label), el('div', { className: 'chips' }, items)) : null;
const chip = (name, main) => el('span', { className: main ? 'chip main' : 'chip' }, main ? '★ ' + name : name);

// A short version for library cards: a few of each kind, then "+N".
function cardTags(b) {
  const some = (names, max) => [...names.slice(0, max).map(n => chip(n)), names.length > max ? el('span', { className: 'chip more' }, '+' + (names.length - max)) : null].filter(Boolean);
  const people = mainFirst(b), mains = people.filter(n => (b.main || []).includes(n));
  const max = Math.max(3, mains.length); // every main character always shows
  return el('div', {},
    tagRow('Fandom', 'fandom', some(b.tags.fandom, 2)),
    tagRow('Series', 'series', (b.series || []).map(x => chip((x.part ? `Part ${x.part} of ` : '') + x.name))),
    tagRow('Relationships', 'ship', some(b.tags.relationship, 3)),
    tagRow('Characters', 'char', [...people.slice(0, max).map(n => chip(n, mains.includes(n))),
      people.length > max ? el('span', { className: 'chip more' }, '+' + (people.length - max)) : null].filter(Boolean)),
    tagRow('Other', 'other', some(b.tags.freeform, 4)));
}

// Every tag, for the story page. Tapping a character marks or unmarks them as a main character.
function storyTags(b) {
  const people = mainFirst(b).map(name => {
    const button = btn('', async () => {
      const on = !(b.main || []).includes(name);
      b.main = on ? [...(b.main || []), name] : b.main.filter(n => n !== name);
      paint();
      await put('books', b);
    }, 'chip');
    const paint = () => {
      const on = (b.main || []).includes(name);
      button.className = on ? 'chip main' : 'chip';
      button.textContent = (on ? '★ ' : '') + shortName(name);
      button.ariaPressed = String(on);
    };
    paint();
    return button;
  });
  const chips = (names, f = x => x) => names.map(n => chip(f(n)));
  return el('div', { className: 'storytags' },
    tagRow('Fandom', 'fandom', chips(b.tags.fandom, shortName)),
    tagRow('Series', 'series', (b.series || []).map(x => chip((x.part ? `Part ${x.part} of ` : '') + x.name))),
    tagRow('Bonds', 'ship', chips(b.tags.relationship, shortShip)),
    tagRow('Cast', 'char', people),
    people.length ? el('div', { className: 'muted' }, 'Tap a character to mark them as a main character.') : null,
    tagRow('Tags', 'other', chips(b.tags.freeform)),
    tagRow('Rating', 'plain', chips(b.tags.rating)),
    tagRow('Warning', 'plain', chips(b.tags.warning)),
    tagRow('Type', 'plain', chips(b.tags.category)));
}

// "Yagi Toshinori | All Might" reads as "All Might"; fandoms lose the "(Anime & Manga)" part.
const shortName = n => n.split('|').pop().replace(/\s*\([^)]*\)\s*$/, '').trim() || n;
const splitShip = rel => rel.split(/\s+([\/&])\s+|(?<=\S)(\/)(?=\S)/).filter(x => x !== undefined);
const shortShip = rel => splitShip(rel).map((x, i) => i % 2 ? ` ${x} ` : shortName(x)).join('');
const shortWords = n => n < 1000 ? n + ' words' : Math.round(n / 1000) + 'k words';
// Where you are, counting real chapters only (not the short "Part One" title pages).
function progress(b, content, place) {
  const rows = storyParts({ content }).flatMap(p => p.rows);
  const before = place ? rows.filter(i => i < place.ch).length : 0;
  return { number: Math.min(before + 1, rows.length), total: rows.length,
    percent: statusOf(b, place) === 'finished' ? 100 : Math.round(before / Math.max(1, rows.length) * 100) };
}
const openFrom = (b, from) => () => {
  back = { label: from === showLibrary ? 'Library' : 'Collection', go: from };
  view = {}; // opening from a list starts on the About tab
  showBook(b.id);
};
function track(value) {
  const fill = el('i');
  fill.style.width = value + '%';
  return el('div', { className: 'track' }, fill);
}

// Main characters and who they're paired with, in one line.
function peopleLine(b) {
  const rels = b.tags.relationship, mains = (b.main || []).filter(n => b.tags.character.includes(n));
  const more = n => n > 0 && el('span', { className: 'muted' }, ' +' + n);
  if (mains.length) {
    const withMain = rels.map(splitShip).filter(p => p.some((x, i) => !(i % 2) && x === mains[0])).slice(0, 2);
    const partners = withMain.map((p, i) => (i && p[1] === withMain[0][1] ? '' : p[1] + ' ') +
      p.filter((x, j) => !(j % 2) && x !== mains[0]).map(shortName).join(' & ')).join(', ');
    return el('div', {}, el('strong', {}, mains.map(n => '★ ' + shortName(n)).join(', ')), partners && ' ' + partners, more(rels.length - withMain.length));
  }
  if (rels.length) return el('div', {}, rels.slice(0, 2).map(shortShip).join(' · '), more(rels.length - 2));
  const people = b.tags.character;
  return people.length ? el('div', {}, people.slice(0, 3).map(shortName).join(', '), more(people.length - 3)) : null;
}

function tidyCard(b, places, from) {
  const place = places.get(b.id), status = statusOf(b, place);
  const fandom = b.tags.fandom[0];
  let bar = null;
  if (status === 'reading' && place) {
    bar = el('div', { className: 'progress' });
    get('content', b.id).then(content => {
      const at = progress(b, content, place);
      bar.append(track(at.percent), el('span', { className: 'muted' }, `Ch ${at.number} of ${at.total}`));
    });
  }
  return el('div', { className: 'card tidy', onclick: openFrom(b, from) },
    el('div', { className: 'tidyhead' }, el('h2', {}, b.title), el('span', { className: 'state ' + status }, STATUS[status])),
    el('div', { className: 'muted' }, [b.author, fandom && shortName(fandom), shortWords(b.words),
      b.complete === true ? 'Complete' : b.complete === false ? 'In progress' : '', seriesText(b)].filter(Boolean).join(' · ')),
    peopleLine(b),
    b.tags.freeform.length > 0 && el('div', { className: 'muted oneline' }, b.tags.freeform.join(' · ')),
    b.stars > 0 && el('div', { className: 'stars' }, stars(b.stars)),
    bar);
}

// The banner for the story you opened most recently and haven't finished.
async function continueBanner(books, places) {
  const [b] = books.filter(x => places.has(x.id) && statusOf(x, places.get(x.id)) === 'reading')
    .sort((x, y) => (places.get(y.id).at || 0) - (places.get(x.id).at || 0) || y.added - x.added);
  if (!b) return null;
  const place = places.get(b.id), content = await get('content', b.id), { chapters } = content;
  return el('div', { className: 'banner', onclick: openFrom(b, showLibrary) },
    el('div', { className: 'kicker' }, 'Continue reading'),
    el('h2', {}, b.title),
    el('div', {}, chapters[place.ch]?.title || ''),
    el('div', { className: 'progress' }, track(progress(b, content, place).percent),
      btn('Resume', e => { e.stopPropagation(); showReader(b.id, place.ch, place.para); })));
}

function bookCard(b, places, from) {
  if (pref('home', 'classic') === 'tidy') return tidyCard(b, places, from);
  return el('div', { className: 'card', onclick: openFrom(b, from) },
    el('h2', {}, b.title),
    el('span', { className: 'status ' + statusOf(b, places.get(b.id)) }, STATUS[statusOf(b, places.get(b.id))]),
    el('div', { className: 'muted' }, [b.author, b.words.toLocaleString() + ' words', b.complete === true ? 'Complete' : b.complete === false ? 'In progress' : '']
      .filter(Boolean).join(' · ')),
    b.stars > 0 && el('div', { className: 'stars' }, stars(b.stars)),
    cardTags(b),
    places.has(b.id) && statusOf(b, places.get(b.id)) !== 'unread' && el('div', {}, `Last opened: chapter ${places.get(b.id).ch + 1} of ${b.count}`));
}
const tabs = active => el('div', { className: 'tabs' },
  btn('Library', showLibrary, active === 'library' ? 'on' : ''),
  btn('Collections', showCollections, active === 'collections' ? 'on' : ''),
  btn('Ideas', showIdeas, active === 'ideas' ? 'on' : ''));

async function showLibrary() {
  history.replaceState(null, '', '#');
  stopTracking();
  const books = await all('books');
  const places = new Map((await all('places')).map(p => [p.id, p]));
  const list = el('div');
  const tidy = pref('home', 'classic') === 'tidy';
  const banner = tidy ? await continueBanner(books, places) : null;
  // Quick buttons for the tidy layout; the Filter pop-up can still pick several at once.
  const pills = [['', `All ${books.length}`], ['reading', 'Reading'], ['unread', 'Unread'], ['finished', 'Finished']].map(([value, label]) => {
    const pill = btn(label, () => { filter.status.clear(); if (value) filter.status.add(value); draw(); }, 'pill');
    pill.dataset.value = value;
    return pill;
  });
  const draw = () => {
    for (const x of pills) x.ariaPressed = String(x.dataset.value ? filter.status.size === 1 && filter.status.has(x.dataset.value) : !filter.status.size);
    const shown = books.filter(b => matches(b, places));
    const sorted = sortBooks(shown, sort.value, localStorage.getItem('reverse') === '1');
    const card = b => bookCard(b, places, showLibrary);
    const pinned = sorted.filter(b => b.pinned), rest = sorted.filter(b => !b.pinned);
    list.replaceChildren(...(pinned.length
      ? [el('h2', {}, 'Pinned'), ...pinned.map(card), ...(rest.length ? [el('h2', {}, 'Everything else'), ...rest.map(card)] : [])]
      : rest.map(card)));
    if (!shown.length) list.append(el('p', { className: 'muted' }, books.length ? 'No books match.' : 'No books yet. Import a file or paste a story.'));
  };
  const picker = el('input', { type: 'file', multiple: true, hidden: true, onchange: e => importFiles([...e.target.files]) });
  const folder = el('input', { type: 'file', hidden: true, webkitdirectory: true, onchange: e => importFiles([...e.target.files], true) });
  const sort = el('select', { ariaLabel: 'Sort by', onchange: () => { localStorage.setItem('sort', sort.value); localStorage.removeItem('reverse'); draw(); } },
    Object.entries(SORTS).map(([value, label]) => el('option', { value }, 'Sort: ' + label)));
  sort.value = SORTS[localStorage.getItem('sort')] ? localStorage.getItem('sort') : 'added';
  const flip = btn('⇅ Reverse', () => { localStorage.setItem('reverse', localStorage.getItem('reverse') === '1' ? '0' : '1'); draw(); });
  const search = el('input', { type: 'search', placeholder: 'Search title, author, tag', value: filter.q, oninput: e => { filter.q = e.target.value; draw(); } });
  const adding = el('div', { className: 'row', hidden: !addOpen && books.length > 0 },
    btn('Import file', () => picker.click(), 'primary'), btn('Import folder', () => folder.click()), btn('Paste story', pasteStory));
  const plus = btn('+', () => { adding.hidden = !adding.hidden; addOpen = !adding.hidden; plus.ariaExpanded = String(addOpen); }, 'plus');
  plus.ariaLabel = 'Add stories';
  // The add buttons open below the tabs, so the header and tabs never move.
  const filterButton = () => btn(activeFilters() ? `Filter (${activeFilters()})` : tidy ? 'Sort & filter' : 'Filter',
    () => filterSheet(books, places, tidy));
  // Nodes that aren't there are filtered out, or they would print as "null".
  app.replaceChildren(...(tidy
    ? [header(plus), tabs('library'), adding, picker, folder, banner,
      el('div', { className: 'findrow' }, search, filterButton()), el('div', { className: 'pills' }, pills), list]
    : [header(plus), tabs('library'), adding,
      el('div', { className: 'row' }, filterButton(), btn('Search inside', () => searchSheet()), btn('Back up', backup)),
      picker, folder, search, el('div', { className: 'row sort' }, sort, flip), list]).filter(Boolean));
  draw();
}

function matches(b, places) {
  if (filter.source !== 'all' && sourceOf(b) !== filter.source) return false;
  if (filter.status.size && !filter.status.has(statusOf(b, places.get(b.id)))) return false;
  const [, min, max] = LENGTHS[filter.length];
  if (b.words < min || b.words >= max) return false;
  if (filter.done !== 'any' && b.complete !== (filter.done === 'yes')) return false;
  const tags = bookTags(b);
  for (const [key, mode] of filter.tags) if (tags.includes(key) !== (mode === 'on')) return false;
  const q = filter.q.toLowerCase();
  return !q || [b.title, b.author, b.summary, seriesText(b), b.note || '', ...b.tags.fandom, ...tags].join(' ').toLowerCase().includes(q);
}
const activeFilters = () => filter.tags.size + filter.status.size +
  [filter.source !== 'all', filter.length !== 'any', filter.done !== 'any'].filter(Boolean).length;
// A row of buttons where exactly one is selected.
function choice(options, current, onPick) {
  const buttons = options.map(([value, label]) => {
    const b = btn(label, () => {
      buttons.forEach(x => x.classList.toggle('on', x === b));
      onPick(value);
    }, value === current ? 'tag on' : 'tag');
    return b;
  });
  return el('div', { className: 'row' }, buttons);
}

// The tabs along the bottom of the filter pop-up: a kind of tag each, after the basics.
const FILTER_TABS = [['filters', 'Filters'], ['fandom', 'Fandom'], ['relationship', 'Ships'], ['character', 'People'], ['freeform', 'Tags']];
let filterTab = 'filters';

// Every tag of one kind, the most used first. Long AO3 names are shortened, unless two would
// then look the same. Counts come from `pool`; tags it lacks are left out unless already picked.
function tagList(books, kind, pool = books) {
  let tags;
  if (kind === 'fandom') { // one button however it was written; searching finds any spelling
    const found = new Map();
    for (const n of books.flatMap(b => b.tags.fandom)) found.set(fandomName(n), (found.get(fandomName(n)) || '') + ' ' + n);
    tags = [...found].map(([label, name]) => ({ key: 'fandom|' + label, name, label }));
  } else {
    const short = { relationship: shortShip, character: shortName }[kind] || (n => n);
    const names = [...new Set(books.flatMap(b => b.tags[kind]))];
    const uses = new Map();
    for (const n of names) uses.set(short(n), (uses.get(short(n)) || 0) + 1);
    tags = names.map(name => ({ key: kind + '|' + name, name, label: uses.get(short(name)) > 1 ? name : short(name) }));
  }
  const counts = new Map();
  for (const b of pool) for (const key of new Set(bookTags(b))) counts.set(key, (counts.get(key) || 0) + 1);
  return tags.filter(t => counts.has(t.key) || filter.tags.has(t.key))
    .sort((a, b) => (counts.get(b.key) || 0) - (counts.get(a.key) || 0) || a.label.localeCompare(b.label));
}

// In the tidy layout this also holds sorting, search inside stories and backup.
function filterSheet(books, places, tidy) {
  const labels = new Map(KINDS.flatMap(([kind]) => tagList(books, kind).map(t => [t.key, t.label])));
  const picked = prefix => [...filter.tags.keys()].filter(k => k.startsWith(prefix + '|')).length;
  const basicCount = () => filter.status.size + [filter.source !== 'all', filter.length !== 'any', filter.done !== 'any'].filter(Boolean).length +
    picked('rating') + picked('warning') + picked('category');
  let painters = []; // each keeps one button on the open tab up to date
  const strip = el('div', { className: 'pills fstrip' });
  const body = el('div', { className: 'fbody' });
  const show = btn('', () => sheet.close(), 'primary');
  const nav = el('nav', { className: 'ftabs', ariaLabel: 'Filter sections' });

  const paint = () => {
    painters.forEach(p => p());
    const chosen = [
      ...[...filter.status].map(v => [STATUS[v].slice(2), () => filter.status.delete(v)]),
      ...(filter.length !== 'any' ? [[LENGTHS[filter.length][0], () => { filter.length = 'any'; }]] : []),
      ...(filter.done !== 'any' ? [[DONE[filter.done], () => { filter.done = 'any'; }]] : []),
      ...(filter.source !== 'all' ? [[filter.source === 'ao3' ? 'AO3' : 'Other uploads', () => { filter.source = 'all'; }]] : []),
      ...[...filter.tags].map(([key, mode]) => [(mode === 'off' ? 'Not ' : '') + (labels.get(key) || key.slice(key.indexOf('|') + 1)), () => filter.tags.delete(key)]),
    ];
    strip.replaceChildren(...chosen.map(([label, undo]) => {
      const b = btn(label + ' ✕', () => { undo(); changed(); }, 'pill');
      b.ariaLabel = 'Remove ' + label;
      return b;
    }));
    strip.hidden = !chosen.length;
    [...nav.children].forEach((b, i) => {
      const key = FILTER_TABS[i][0];
      b.classList.toggle('on', key === filterTab);
      b.ariaPressed = String(key === filterTab);
      b.lastChild.textContent = (key === 'filters' ? basicCount() : picked(key)) || '';
    });
    const count = books.filter(b => matches(b, places)).length;
    show.textContent = `Show ${count} ${count === 1 ? 'story' : 'stories'}`;
  };
  const changed = () => {
    // Removing a fandom from another tab (or Clear all) changes what that tab should list.
    if (['relationship', 'character', 'freeform'].includes(filterTab) && String(fandomPicks()) !== shownFor) open();
    else paint();
    showLibrary();
  };

  // A button that shows, and changes, one choice.
  const chip = (label, isOn, toggle, cls = 'pill') => {
    const b = btn(label, () => { toggle(); changed(); }, cls);
    painters.push(() => { b.ariaPressed = String(isOn()); });
    return b;
  };
  // Tags go round: include, exclude, off.
  const tagChip = t => {
    const b = btn('', () => {
      const mode = filter.tags.get(t.key);
      if (!mode) filter.tags.set(t.key, 'on'); else if (mode === 'on') filter.tags.set(t.key, 'off'); else filter.tags.delete(t.key);
      changed();
    }, 'pill');
    painters.push(() => {
      const mode = filter.tags.get(t.key);
      b.textContent = (mode === 'on' ? '✓ ' : mode === 'off' ? '✕ ' : '') + t.label;
      b.className = mode ? 'pill tag' + mode : 'pill';
      b.ariaPressed = String(!!mode);
    });
    return b;
  };
  const section = (title, ...kids) => el('section', {}, el('h3', {}, title), kids);
  const wrap = kids => el('div', { className: 'chipwrap' }, kids);
  const segments = (key, options) => el('div', { className: 'seg' },
    options.map(([value, label]) => chip(label, () => filter[key] === value, () => { filter[key] = value; }, '')));

  const sortRow = () => {
    const sort = el('select', { ariaLabel: 'Sort by', onchange: () => {
      localStorage.setItem('sort', sort.value); localStorage.removeItem('reverse'); changed();
    } }, Object.entries(SORTS).map(([value, label]) => el('option', { value }, label)));
    sort.value = SORTS[localStorage.getItem('sort')] ? localStorage.getItem('sort') : 'added';
    const flip = chip('⇅ Reverse', () => localStorage.getItem('reverse') === '1',
      () => localStorage.setItem('reverse', localStorage.getItem('reverse') === '1' ? '0' : '1'));
    return section('Sort by', el('div', { className: 'row' }, sort, flip));
  };
  const basics = () => [
    tidy && sortRow(),
    section('Status', wrap(Object.entries(STATUS).map(([value, label]) => chip(label.slice(2), () => filter.status.has(value),
      () => { if (!filter.status.delete(value)) filter.status.add(value); })))),
    section('Word count', wrap(Object.entries(LENGTHS).map(([value, [label]]) => chip(label, () => filter.length === value, () => { filter.length = value; })))),
    section('Completion', segments('done', Object.entries(DONE))),
    section('Source', segments('source', [['all', 'All'], ['ao3', 'AO3'], ['other', 'Other uploads']])),
    ...[['rating', 'Rating'], ['warning', 'Warnings'], ['category', 'Category']].map(([kind, title]) => {
      const tags = tagList(books, kind);
      return tags.length > 0 && section(title, wrap(tags.map(tagChip)));
    }),
    tidy && el('div', { className: 'tools' }, btn('Search inside stories', () => searchSheet()), btn('Back up', backup)),
  ];
  const fandomPicks = () => [...filter.tags].filter(([key]) => key.startsWith('fandom|'));
  let shownFor = ''; // the fandom picks the open list was built for
  const tagsOf = (kind, title) => {
    const picks = kind === 'fandom' ? [] : fandomPicks();
    const pool = picks.length ? books.filter(b => {
      const has = bookTags(b);
      return picks.every(([key, mode]) => has.includes(key) === (mode === 'on'));
    }) : books;
    const names = mode => picks.filter(p => p[1] === mode).map(p => p[0].slice('fandom|'.length)).join(' and ');
    const note = picks.length > 0 && el('p', { className: 'muted' }, 'Showing ' + title.toLowerCase() + ' from ' +
      (names('on') ? names('on') + ' stories' : 'all stories') + (names('off') ? ', without ' + names('off') : '') + '.');
    const tags = tagList(books, kind, pool);
    if (!tags.length) return [note, el('p', { className: 'muted' }, picks.length ? 'None for this fandom.' : 'No tags yet.')];
    const chips = tags.map(tagChip);
    const none = el('p', { className: 'muted', hidden: true }, 'No matches.');
    const hint = 'Search ' + title.toLowerCase();
    const search = el('input', { type: 'search', placeholder: hint, ariaLabel: hint, oninput: () => {
      const q = search.value.trim().toLowerCase();
      chips.forEach((b, i) => { b.hidden = !(tags[i].label + ' ' + tags[i].name).toLowerCase().includes(q); });
      none.hidden = chips.some(b => !b.hidden);
    } });
    return [note, search, el('div', { className: 'muted' }, 'Tap once to include, twice to exclude, again to clear.'), wrap(chips), none];
  };
  const open = () => {
    painters = [];
    const [key, title] = FILTER_TABS.find(t => t[0] === filterTab);
    body.replaceChildren(...(key === 'filters' ? basics() : tagsOf(key, title)).filter(Boolean));
    body.scrollTop = 0;
    shownFor = String(fandomPicks());
    paint();
  };
  nav.append(...FILTER_TABS.map(([key, title]) => btn([el('span', {}, title), el('small', {})], () => { filterTab = key; open(); })));

  openSheet(el('h2', {}, tidy ? 'Sort & filter' : 'Filter'), strip, body,
    el('div', { className: 'ffoot' }, btn('Clear all', () => {
      filter.tags.clear(); filter.status.clear(); filter.source = 'all'; filter.length = filter.done = 'any';
      changed();
    }), show), nav);
  sheet.className = 'filter';
  open();
}

function pasteStory() {
  const title = el('input', { placeholder: 'Title' }), author = el('input', { placeholder: 'Author (optional)' });
  const body = el('textarea', { rows: 10, placeholder: 'Paste the story here. Start a line with ## to begin a new chapter.' });
  openSheet(el('h2', {}, 'Paste story'), title, author, body, btn('Save', async () => {
    if (!body.value.trim()) return;
    const name = title.value.trim() || 'Untitled';
    const chapters = body.value.split(/^(?=##\s)/m).filter(s => s.trim()).map(part => {
      const m = part.match(/^##\s+(.*)\n?/);
      return { title: m ? m[1].trim() : name, html: textToHTML(m ? part.slice(m[0].length) : part) };
    });
    const { id } = await saveBook(applyLabels({ title: name, author: author.value.trim(), summary: '', source: 'other', series: [], tags: emptyTags(), chapters }));
    sheet.close(); showBook(id);
  }, 'primary'));
}

/* ---------- book page ---------- */
let view = {}; // which tab is open on the story page
let shownStory; // the story on screen, as last read from storage

async function showBook(id) {
  stopTracking();
  const [b, content, place, notes] = [await get('books', id), await get('content', id), await get('places', id), await all('notes')];
  const mine = notes.filter(n => n.bookId === id).sort((x, y) => x.ch - y.ch || x.para - y.para);
  if (view.id !== id) view = { id, tab: 'About' };
  const story = shownStory = { id, b, content, place, mine };
  app.replaceChildren(...storyPage(story));
  scrollTo(0, 0);
  if (sheet.open && panel?.id === id) { const y = sheet.scrollTop; panel.open(); sheet.scrollTop = y; }
}

/* pieces of the page */
const backRow = (...extra) => el('div', { className: 'topline' }, btn('‹ ' + back.label, back.go), extra);
const statusRow = ({ id, b, place }) => el('div', { className: 'row' }, Object.entries(STATUS).map(([value, label]) =>
  btn(label, async () => { await setStatus(id, value); showBook(id); }, statusOf(b, place) === value ? 'tag on' : 'tag')));
const starRow = ({ id, b }) => el('div', { className: 'row rate' }, [1, 2, 3, 4, 5].map(n => {
  const star = btn(n <= (b.stars || 0) ? '★' : '☆', async () => {
    b.stars = b.stars === n ? 0 : n; // tap the same star again to clear
    await put('books', b); showBook(id);
  }, 'star');
  star.ariaLabel = n + (n === 1 ? ' star' : ' stars');
  return star;
}));
const summaryText = ({ b }) => b.summary ? el('p', { className: 'summary' }, b.summary) : null;
const otherActions = ({ id, b }) => [
  workURL(b.url) && el('a', { className: 'btn', href: workURL(b.url), target: '_blank', rel: 'noopener noreferrer' }, 'Open on AO3'),
  btn('Search this story', () => searchSheet(id))];
const manageButtons = ({ id, b, content, mine }) => [
  btn(b.pinned ? 'Unpin' : 'Pin to top', async () => { b.pinned = !b.pinned; await put('books', b); showBook(id); }),
  btn('Collections', () => chooseCollections(b)),
  btn('Edit details', () => editTags(b)),
  btn('Delete chapters', () => chapterSheet(id)),
  btn('Save a copy', () => shareFile(b.title.replace(/[^\p{L}\p{N} _-]/gu, '') + '.html',
    `<!DOCTYPE html><meta charset="utf-8"><title>${esc(b.title)}</title><h1>${esc(b.title)}</h1>` +
    content.chapters.map(c => `<h2>${esc(c.title)}</h2>${c.html}`).join(''), 'text/html')),
  btn('Delete book', async () => {
    if (!confirm(`Delete "${b.title}" and its bookmarks and comments?`)) return;
    for (const n of mine) await del('notes', n.id);
    for (const s of ['books', 'content', 'places']) await del(s, id);
    for (const c of await all('collections')) if (c.books.includes(id)) await put('collections', { ...c, books: c.books.filter(x => x !== id) });
    sheet.close(); back.go();
  })];
const noteBox = ({ b }) => el('label', {}, 'Private note', el('textarea', { rows: 3, value: b.note || '', placeholder: 'Only you can see this',
  oninput: e => { b.note = e.target.value; put('books', b); } }));
const bookmarkList = ({ id, content, mine }) => mine.length ? mine.map(n => el('div', { className: 'card' },
  el('div', { onclick: () => { sheet.close(); showReader(id, n.ch, n.para); } },
    el('div', { className: 'muted' }, content.chapters[n.ch].title + ' · “' + n.snippet + '”'),
    el('div', {}, n.text || 'Bookmark')),
  btn('Remove', async () => { await del('notes', n.id); showBook(id); }, 'tag'))) : [el('p', { className: 'muted' }, 'Tap a paragraph while reading to add one.')];

// A story pop-up that redraws itself after you change something in it.
function storyPanel(id, title, build) {
  const open = () => { openSheet(el('h2', {}, title), build()); panel = { id, open }; };
  open();
}
function moreButton(story) {
  const more = btn('⋯', () => storyPanel(story.id, 'Edit and manage', () =>
    [el('div', { className: 'row' }, otherActions(shownStory)), el('div', { className: 'row' }, manageButtons(shownStory))]), 'plus');
  more.ariaLabel = 'Edit and manage';
  return more;
}

function chapterRow({ id, b, place }, c, i) {
  const status = statusOf(b, place), here = place?.ch === i && status !== 'finished';
  const read = status === 'finished' || (status !== 'unread' && place && i < place.ch);
  return btn([el('span', {}, c.title), el('small', {}, here ? 'You are here' : read ? '✓' : '')],
    () => showReader(id, i, place?.ch === i ? place.para : 0), here ? 'chline here' : 'chline');
}

// Short "Part One: ..." pages split a story into parts.
function storyParts({ content }) {
  const parts = [];
  content.chapters.forEach((c, i) => {
    const heading = /^(part|book|arc|act|volume)\s+(\d+|[ivxl]+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.test(c.title) &&
      text(new DOMParser().parseFromString(c.html, 'text/html').body).length < 600;
    if (heading) parts.push({ name: c.title, start: i, page: i, rows: [] });
    else {
      if (!parts.length) parts.push({ name: '', start: i, page: null, rows: [] });
      parts[parts.length - 1].rows.push(i);
    }
  });
  return parts;
}
const chapterCount = story => storyParts(story).reduce((n, p) => n + p.rows.length, 0);
const resume = ({ id, b, content, place }) => btn(place ? `Continue chapter ${progress(b, content, place).number}` : 'Start reading',
  () => showReader(id, place?.ch || 0, place?.para || 0), 'primary wide');
const metaLine = ({ b }) => el('div', { className: 'muted' }, [b.author, ...b.tags.fandom.slice(0, 1).map(shortName), ...b.tags.rating, ...b.tags.category,
  b.complete === true ? 'Complete' : b.complete === false ? 'In progress' : ''].filter(Boolean).join(' · '));

function storyPage(story) {
  const { b, content, place } = story;
  const stat = (value, label) => el('div', {}, el('b', {}, value), label);
  const panes = {
    About: el('div', {}, statusRow(story), starRow(story), summaryText(story), storyTags(b), noteBox(story)),
    Chapters: el('div', {}, content.chapters.map((c, i) => chapterRow(story, c, i))),
    Bookmarks: el('div', {}, bookmarkList(story)),
  };
  const buttons = Object.keys(panes).map(name => btn(name, () => { view.tab = name; paint(); }));
  const paint = () => buttons.forEach(x => {
    const on = x.textContent === view.tab;
    x.classList.toggle('on', on); x.ariaPressed = String(on);
    panes[x.textContent].hidden = !on;
  });
  paint();
  return [
    backRow(moreButton(story)),
    el('h1', { className: 'serif' }, b.title), metaLine(story),
    el('div', { className: 'stats' }, stat(shortWords(b.words).replace(' words', ''), 'words'), stat(String(chapterCount(story)), 'chapters'), stat(progress(b, content, place).percent + '%', 'read')),
    resume(story),
    el('div', { className: 'subtabs' }, buttons),
    ...Object.values(panes)];
}

function editTags(b) {
  const fields = KINDS.map(([k]) => el('input', { value: b.tags[k].join(', ') }));
  const series = el('input', { value: b.series?.[0]?.name || '' });
  const part = el('input', { type: 'number', min: 1, value: b.series?.[0]?.part || '' });
  const link = el('input', { type: 'url', value: b.url || '', placeholder: 'https://archiveofourown.org/works/…' });
  const done = el('select', {}, [['', 'Unknown'], ['yes', 'Complete'], ['no', 'In progress']].map(([value, label]) => el('option', { value }, label)));
  done.value = b.complete === true ? 'yes' : b.complete === false ? 'no' : '';
  const summary = el('textarea', { rows: 5, value: b.summary || '' });
  openSheet(el('h2', {}, 'Edit details'), el('label', {}, 'Description', summary), el('label', {}, 'AO3 link', link), el('label', {}, 'Completion', done), el('label', {}, 'Series', series), el('label', {}, 'Part number', part),
    el('p', { className: 'muted' }, 'Separate tags with commas.'),
    KINDS.map(([, label], i) => el('label', {}, label, fields[i])),
    btn('Save', async () => {
      KINDS.forEach(([k], i) => { b.tags[k] = [...new Set(fields[i].value.split(',').map(s => s.trim()).filter(Boolean))]; });
      const first = series.value.trim() ? [{ name: series.value.trim(), part: Number(part.value) || null }] : [];
      b.series = [...first, ...(b.series || []).slice(1)];
      if (link.value.trim() && !workURL(link.value)) { alert('That is not a link to an AO3 work.'); return; }
      b.url = workURL(link.value);
      if (summary.value.trim() !== (b.summary || '')) { b.summary = summary.value.trim(); b.summaryEdited = true; }
      b.complete = done.value ? done.value === 'yes' : null;
      await put('books', b); sheet.close(); showBook(b.id);
    }, 'primary'));
}

/* ---------- delete chapters ---------- */
// A short stand-in for a chapter's text, so a deleted chapter stays deleted when the fic is updated.
function fingerprint(html) {
  const t = text(new DOMParser().parseFromString(html, 'text/html').body);
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (Math.imul(h, 31) + t.charCodeAt(i)) | 0;
  return t.length + ':' + h;
}
async function deleteChapter(id, i) {
  const b = await get('books', id);
  b.srcCount ??= b.count; b.srcWords ??= b.words; // size of the file as imported
  const gone = await removeChapter(id, i);
  const content = await get('content', id);
  b.removed = [...(b.removed || []), fingerprint(gone.html)];
  b.count = content.chapters.length;
  b.words = countWords(content);
  await put('books', b);
}
async function removeChapter(id, i) {
  const content = await get('content', id);
  const [gone] = content.chapters.splice(i, 1);
  await put('content', content);
  // Later chapters move up one, so bookmarks and your place move with them.
  for (const n of await all('notes')) {
    if (n.bookId !== id || n.ch < i) continue;
    if (n.ch === i) await del('notes', n.id); else await put('notes', { ...n, ch: n.ch - 1 });
  }
  const place = await get('places', id);
  if (place && place.ch > i) await put('places', { ...place, ch: place.ch - 1 });
  else if (place && place.ch === i) await put('places', { ...place, ch: Math.min(i, content.chapters.length - 1), para: 0 });
  return gone;
}
async function chapterSheet(id) {
  const { chapters } = await get('content', id);
  openSheet(el('h2', {}, 'Delete chapters'),
    el('p', { className: 'muted' }, chapters.length > 1 ? 'Deleting a chapter also removes its bookmarks and comments.' : 'A story needs at least one chapter.'),
    chapters.map((c, i) => {
      const d = text(new DOMParser().parseFromString(c.html, 'text/html').body);
      return el('div', { className: 'card' }, el('div', {}, c.title), el('div', { className: 'muted' }, d.slice(0, 80)),
        chapters.length > 1 && btn('Delete', async () => {
          if (!confirm(`Delete "${c.title}"? This can't be undone.`)) return;
          await deleteChapter(id, i);
          await showBook(id);
          chapterSheet(id);
        }, 'tag'));
    }));
}

/* ---------- collections ---------- */
const byName = list => list.sort((a, b) => a.name.localeCompare(b.name));
function nameForm(label, value, onSave, hint = 'Collection name') {
  const input = el('input', { value, placeholder: hint });
  return [input, btn(label, () => { const name = input.value.trim(); if (name) onSave(name); }, 'primary')];
}
function checkList(rows) {
  return rows.map(([label, checked, onChange]) => {
    const box = el('input', { type: 'checkbox', checked, onchange: () => onChange(box.checked) });
    return el('label', { className: 'check' }, box, el('span', {}, label));
  });
}
async function setMember(cid, bookId, inIt) {
  const c = await get('collections', cid);
  c.books = c.books.filter(x => x !== bookId);
  if (inIt) c.books.push(bookId);
  await put('collections', c);
}

const countText = n => n === 1 ? '1 story' : n + ' stories';
const wordsIn = books => shortWords(books.reduce((n, b) => n + b.words, 0));
// A collection's stories, in its own reading order.
function membersOf(c, books) {
  const byId = new Map(books.map(b => [b.id, b]));
  return c.books.map(id => byId.get(id)).filter(Boolean);
}
function addButton(label, onclick) {
  const b = btn('+', onclick, 'plus');
  b.ariaLabel = label;
  return b;
}

async function showCollections() {
  stopTracking();
  const list = byName(await all('collections'));
  const books = await all('books');
  const create = () => openSheet(el('h2', {}, 'New collection'),
    nameForm('Create', '', async name => {
      const id = uid();
      await put('collections', { id, name, books: [] });
      sheet.close(); showCollection(id);
    }));
  app.replaceChildren(header(addButton('New collection', create)), tabs('collections'),
    ...list.map(c => {
      const members = membersOf(c, books);
      return btn([
        el('span', { className: 'spines', ariaHidden: 'true' }, members.slice(0, 6).map((b, i) => el('i', { className: 'c' + i % 5 }))),
        el('span', { className: 'collname' }, el('strong', { className: 'serif' }, c.name),
          el('span', { className: 'muted' }, countText(members.length) + (members.length ? ' · ' + wordsIn(members) : ''))),
        el('span', { className: 'muted', ariaHidden: 'true' }, '›')], () => showCollection(c.id), 'collrow');
    }),
    ...(list.length ? [] : [el('p', { className: 'muted' }, 'No collections yet. Tap + to make one.')]));
  scrollTo(0, 0);
}

async function showCollection(cid, reordering = false) {
  stopTracking();
  const c = await get('collections', cid);
  if (!c) return showCollections();
  const books = sortBooks(await all('books'), SORTS[localStorage.getItem('sort')] ? localStorage.getItem('sort') : 'added', localStorage.getItem('reverse') === '1');
  const places = new Map((await all('places')).map(p => [p.id, p]));
  const members = membersOf(c, books);
  const finished = members.filter(b => statusOf(b, places.get(b.id)) === 'finished').length;

  const rename = () => openSheet(el('h2', {}, 'Rename collection'),
    nameForm('Save', c.name, async name => { await put('collections', { ...c, name }); sheet.close(); showCollection(cid); }));
  const remove = async () => {
    if (!confirm(`Delete the collection "${c.name}"? The stories stay in your library.`)) return;
    await del('collections', cid); sheet.close(); showCollections();
  };
  const more = btn('⋯', () => openSheet(el('h2', {}, c.name),
    el('div', { className: 'row' }, btn('Rename', rename), btn('Delete collection', remove))), 'plus');
  more.ariaLabel = 'Rename or delete collection';
  const choose = () => {
    openSheet(el('h2', {}, 'Stories in this collection'),
      books.length ? checkList(books.map(b => [b.title, c.books.includes(b.id), async on => {
        await setMember(cid, b.id, on);
        c.books = (await get('collections', cid)).books;
      }])) : el('p', {}, 'Import a story first.'));
    sheet.onclose = () => { sheet.onclose = null; showCollection(cid); };
  };

  const move = async (i, by) => {
    const ids = members.map(b => b.id);
    [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
    const fresh = await get('collections', cid);
    await put('collections', { ...fresh, books: [...ids, ...fresh.books.filter(x => !ids.includes(x))] });
    showCollection(cid, true);
  };
  const arrow = (i, by, symbol, way) => {
    const b = btn(symbol, () => move(i, by), 'plus');
    b.ariaLabel = `Move ${members[i].title} ${way}`;
    b.disabled = !members[i + by];
    return b;
  };
  const rows = reordering
    ? members.map((b, i) => el('div', { className: 'card orderrow' }, el('strong', { className: 'num serif' }, i + 1),
      el('h2', { className: 'serif' }, b.title), arrow(i, -1, '↑', 'up'), arrow(i, 1, '↓', 'down')))
    : members.map(b => tidyCard(b, places, () => showCollection(cid)));

  app.replaceChildren(...[
    el('div', { className: 'topline' }, btn('‹ Collections', showCollections), more),
    el('h1', { className: 'serif' }, c.name),
    el('div', { className: 'muted' }, countText(members.length) + (members.length ? ' · ' + wordsIn(members) : '')),
    members.length > 0 && el('div', { className: 'progress' }, track(Math.round(finished / members.length * 100)),
      el('span', { className: 'muted' }, `${finished} of ${members.length} finished`)),
    !reordering && el('div', { className: 'row' }, btn('+ Add or remove stories', choose, 'primary wide')),
    members.length > 1 && el('div', { className: 'topline' }, el('h2', {}, 'Reading order'),
      btn(reordering ? 'Done' : 'Reorder', () => showCollection(cid, !reordering), 'link')),
    ...rows,
    members.length === 0 && el('p', { className: 'muted' }, 'Nothing here yet.')].filter(Boolean));
  if (!reordering) scrollTo(0, 0); // stay put while moving stories around
}

async function chooseCollections(b) {
  const list = byName(await all('collections'));
  openSheet(el('h2', {}, 'Collections'),
    checkList(list.map(c => [c.name, c.books.includes(b.id), on => setMember(c.id, b.id, on)])),
    el('p', { className: 'muted' }, 'Or start a new one:'),
    nameForm('Create and add', '', async name => {
      await put('collections', { id: uid(), name, books: [b.id] });
      chooseCollections(b);
    }));
}

/* ---------- story ideas ---------- */
const KIND_OF_IDEA = { write: '✎ To write', find: '⌕ To find' };
const ideaFilter = { kind: 'all', q: '', all: '' }; // q searches one folder, all searches them all

// Ideas live in folders. Unsorted has no record of its own (its id is ''), so it is always there,
// and an idea with no folder, or whose folder is gone, shows up in it.
const UNSORTED = 'Unsorted';
const folderOf = (idea, folders) => folders.some(f => f.id === idea.folder) ? idea.folder : '';
const ideaCount = n => n === 1 ? '1 idea' : n + ' ideas';
const newestFirst = (a, b) => a.done - b.done || b.added - a.added;
const ideaMatches = (i, q) => !q || [i.title, i.text, i.tags].join(' ').toLowerCase().includes(q.toLowerCase());
const folderIcon = () => drawing('foldericon', [['path', { d: 'M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' }]]);
function folderForm(title, button, value, save) {
  openSheet(el('h2', {}, title), nameForm(button, value, name => {
    if (name.toLowerCase() === UNSORTED.toLowerCase()) { alert('There is already an Unsorted folder.'); return; }
    save(name);
  }, 'Folder name'));
}

function ideaCard(i, onclick, folderName) {
  const tags = (i.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  const kind = (i.kind === 'write' ? 'To write' : 'To find') + (i.done ? (i.kind === 'write' ? ' · ✓ Written' : ' · ✓ Found') : '');
  return el('div', { className: i.done ? 'card tidy idea done' : 'card tidy idea', onclick },
    el('div', { className: 'kind ' + i.kind }, kind),
    el('h2', {}, i.title || 'Untitled idea'),
    i.text ? el('div', { className: 'preview muted' }, i.text) : null,
    tags.length ? el('div', { className: 'chips' }, tags.map(t => el('span', { className: 'chip' }, t))) : null,
    folderName ? el('div', { className: 'muted infolder' }, 'In ' + folderName) : null);
}

// The Ideas tab: a page of folders. Searching here looks through every folder.
async function showIdeas() {
  stopTracking();
  const folders = byName(await all('folders'));
  const ideas = (await all('ideas')).sort(newestFirst);
  const list = el('div');
  const open = id => { ideaFilter.kind = 'all'; ideaFilter.q = ''; showFolder(id).then(() => scrollTo(0, 0)); };
  const row = (id, name) => btn([folderIcon(),
    el('span', { className: 'collname' }, el('strong', { className: 'serif' }, name),
      el('span', { className: 'muted' }, ideaCount(ideas.filter(i => folderOf(i, folders) === id).length))),
    el('span', { className: 'muted', ariaHidden: 'true' }, '›')], () => open(id), 'collrow');
  const draw = () => {
    if (!ideaFilter.all) return list.replaceChildren(row('', UNSORTED), ...folders.map(f => row(f.id, f.name)));
    const shown = ideas.filter(i => ideaMatches(i, ideaFilter.all));
    list.replaceChildren(...shown.map(i => ideaCard(i, () => ideaSheet(i, '', showIdeas),
      folders.find(f => f.id === i.folder)?.name || UNSORTED)));
    if (!shown.length) list.append(el('p', { className: 'muted' }, 'No ideas match.'));
  };
  const create = () => folderForm('New folder', 'Create', '', async name => {
    const id = uid();
    await put('folders', { id, name });
    sheet.close(); open(id);
  });
  const search = el('input', { type: 'search', placeholder: 'Search all ideas', ariaLabel: 'Search all ideas', value: ideaFilter.all, oninput: e => { ideaFilter.all = e.target.value; draw(); } });
  app.replaceChildren(header(addButton('New folder', create)), tabs('ideas'),
    el('div', { className: 'findrow' }, search),
    el('div', { className: 'row' }, btn('+ New idea', () => ideaSheet(null, '', showIdeas), 'primary wide')),
    list);
  draw();
}

async function showFolder(id) {
  stopTracking();
  const folders = byName(await all('folders'));
  const folder = folders.find(f => f.id === id);
  if (id && !folder) return showIdeas();
  const name = folder ? folder.name : UNSORTED;
  const ideas = (await all('ideas')).sort(newestFirst);
  const mine = ideas.filter(i => folderOf(i, folders) === id);
  const again = () => showFolder(id);

  const rename = () => folderForm('Rename folder', 'Save', name, async to => {
    await put('folders', { ...folder, name: to }); sheet.close(); again();
  });
  const remove = async () => {
    if (!confirm(`Delete the folder "${name}"?` + (mine.length ? ` Its ${ideaCount(mine.length)} will move to Unsorted.` : ''))) return;
    for (const i of mine) await put('ideas', { ...i, folder: '' }); // move first, so none are left behind
    await del('folders', id); sheet.close(); showIdeas();
  };
  const more = folder && btn('⋯', () => openSheet(el('h2', {}, name),
    el('div', { className: 'row' }, btn('Rename', rename), btn('Delete folder', remove))), 'plus');
  if (more) more.ariaLabel = 'Rename or delete folder';
  // Ticking moves an idea here; unticking puts it back where it was, or in Unsorted.
  const choose = () => {
    openSheet(el('h2', {}, 'Ideas in ' + name),
      el('p', { className: 'muted' }, 'Tick ideas to move them into this folder.'),
      checkList(ideas.map(i => {
        const from = folderOf(i, folders);
        const where = from === id ? '' : ' · in ' + (folders.find(f => f.id === from)?.name || UNSORTED);
        return [(i.title || i.text.split('\n')[0] || 'Untitled idea') + where, from === id,
          on => put('ideas', { ...i, folder: on ? id : from === id ? '' : from })];
      })));
    sheet.onclose = () => { sheet.onclose = null; again(); };
  };

  const list = el('div');
  const pills = [['all', 'All'], ['write', 'To write'], ['find', 'To find']].map(([value, label]) => {
    const pill = btn(label, () => { ideaFilter.kind = value; draw(); }, 'pill');
    pill.dataset.value = value;
    return pill;
  });
  const draw = () => {
    const shown = mine.filter(i => (ideaFilter.kind === 'all' || i.kind === ideaFilter.kind) && ideaMatches(i, ideaFilter.q));
    pills.forEach(x => { x.ariaPressed = String(x.dataset.value === ideaFilter.kind); });
    list.replaceChildren(...shown.map(i => ideaCard(i, () => ideaSheet(i, id, again))));
    if (!shown.length) list.append(el('p', { className: 'muted' }, mine.length ? 'No ideas match.' : 'No ideas in this folder yet.'));
  };
  const search = el('input', { type: 'search', placeholder: 'Search this folder', ariaLabel: 'Search this folder', value: ideaFilter.q, oninput: e => { ideaFilter.q = e.target.value; draw(); } });
  app.replaceChildren(...[
    el('div', { className: 'topline' }, btn('‹ Ideas', showIdeas), more),
    el('h1', { className: 'serif' }, name),
    el('div', { className: 'muted' }, ideaCount(mine.length)),
    el('div', { className: 'row' }, btn('+ New idea', () => ideaSheet(null, id, again), 'primary wide')),
    folder && ideas.length > 0 && el('div', { className: 'row' }, btn('Move ideas here', choose, 'wide')),
    el('div', { className: 'findrow' }, search), el('div', { className: 'pills' }, pills), list].filter(Boolean));
  draw();
}

// Saves as you type, so closing the pop-up never loses anything.
async function ideaSheet(existing, folder, back) {
  const folders = byName(await all('folders'));
  const idea = existing ? { ...existing } : { id: uid(), kind: ideaFilter.kind === 'find' ? 'find' : 'write', title: '', text: '', tags: '', done: false, added: Date.now(), folder };
  const save = () => (idea.title.trim() || idea.text.trim() || idea.tags.trim()) ? put('ideas', idea) : del('ideas', idea.id);
  const field = (tag, key, props) => el(tag, { ...props, value: idea[key], oninput: e => { idea[key] = e.target.value; save(); } });
  const done = el('input', { type: 'checkbox', checked: idea.done, onchange: () => { idea.done = done.checked; save(); } });
  const doneText = el('span', {});
  const label = () => { doneText.textContent = idea.kind === 'write' ? 'Written' : 'Found'; };
  label();
  const where = el('select', { onchange: () => { idea.folder = where.value; save(); } },
    [{ id: '', name: UNSORTED }, ...folders].map(f => el('option', { value: f.id }, f.name)));
  where.value = folderOf(idea, folders);
  openSheet(el('h2', {}, existing ? 'Edit idea' : 'New idea'),
    choice(Object.entries(KIND_OF_IDEA), idea.kind, v => { idea.kind = v; label(); save(); }),
    field('input', 'title', { placeholder: 'Short title' }),
    field('textarea', 'text', { rows: 6, placeholder: 'The idea, or what you remember about the story' }),
    field('input', 'tags', { placeholder: 'Fandom, ship, tropes' }),
    el('label', { className: 'folderpick' }, 'Folder', where),
    el('label', { className: 'check' }, done, doneText),
    el('div', { className: 'row' }, btn('Done', () => sheet.close(), 'primary'),
      existing ? btn('Delete idea', async () => {
        if (!confirm('Delete this idea?')) return;
        await del('ideas', idea.id); sheet.close();
      }) : null));
  sheet.onclose = () => { sheet.onclose = null; back(); };
}

/* ---------- search inside stories ---------- */
// The reader and search must split a chapter the same way, so both use this.
function chapterBody(html) {
  const body = el('article', { id: 'text' });
  body.innerHTML = html;
  if (!body.querySelector(BLOCKS)) body.innerHTML = '<p>' + body.innerHTML + '</p>';
  return { body, blocks: [...body.querySelectorAll(BLOCKS)] };
}
const fold = v => v.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').toLowerCase();

async function findPhrase(phrase, onlyId) {
  const q = fold(phrase.trim()), hits = [];
  const books = onlyId ? [await get('books', onlyId)] : sortBooks(await all('books'), 'title');
  for (const b of books) {
    const { chapters } = await get('content', b.id);
    for (let ch = 0; ch < chapters.length; ch++) {
      const { blocks } = chapterBody(chapters[ch].html);
      for (let para = 0; para < blocks.length; para++) {
        if (blocks[para].querySelector(BLOCKS)) continue; // its inner blocks are searched instead
        const raw = text(blocks[para]), at = fold(raw).indexOf(q);
        if (at < 0) continue;
        hits.push({ b, ch, para, chapter: chapters[ch].title,
          snippet: (at > 40 ? '…' : '') + raw.slice(Math.max(0, at - 40), at + q.length + 60) });
        if (hits.length === 100) return hits;
      }
    }
  }
  return hits;
}

function searchSheet(onlyId) {
  const input = el('input', { type: 'search', placeholder: 'Word or phrase', enterKeyHint: 'search' });
  const results = el('div');
  const run = async () => {
    if (input.value.trim().length < 2) { results.replaceChildren(el('p', { className: 'muted' }, 'Type at least 2 characters.')); return; }
    results.replaceChildren(el('p', { className: 'muted' }, 'Searching…'));
    const hits = await findPhrase(input.value, onlyId);
    results.replaceChildren(
      el('p', { className: 'muted' }, hits.length === 100 ? 'Showing the first 100 matches.' : hits.length === 1 ? '1 match' : hits.length + ' matches'),
      ...hits.map(h => el('div', { className: 'card', onclick: () => {
        sheet.close();
        if (!onlyId) back = { label: 'Library', go: showLibrary };
        showReader(h.b.id, h.ch, h.para, true);
      } }, el('div', { className: 'muted' }, (onlyId ? '' : h.b.title + ' · ') + h.chapter), el('div', {}, h.snippet))));
  };
  input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); run(); } };
  openSheet(el('h2', {}, onlyId ? 'Search this story' : 'Search all stories'), input, btn('Search', run, 'primary'), results);
}

/* ---------- reader ---------- */
function lookSheet() {
  const set = key => value => { localStorage.setItem(key, value); applyLook(); };
  const size = d => () => set('size')(Math.min(28, Math.max(14, Number(pref('size', 18)) + d)));
  openSheet(el('h2', {}, 'Reading settings'),
    el('h2', {}, 'Theme'), choice(THEMES, pref('theme', 'auto'), set('theme')),
    el('h2', {}, 'Text size'), el('div', { className: 'row' }, btn('A−', size(-2)), btn('A+', size(2))),
    el('h2', {}, 'Font'), choice([['serif', 'Serif'], ['sans', 'Sans-serif']], pref('font', 'serif'), set('font')),
    el('h2', {}, 'Line spacing'), choice([['1.4', 'Compact'], ['1.7', 'Normal'], ['2.1', 'Roomy']], pref('leading', '1.7'), set('leading')));
}

async function nextInSeries(book) {
  const others = (await all('books')).filter(b => b.id !== book.id);
  for (const mine of book.series || []) {
    if (!mine.part) continue;
    const later = others.map(b => ({ b, part: b.series?.find(x => x.name === mine.name)?.part }))
      .filter(x => x.part > mine.part).sort((x, y) => x.part - y.part);
    if (later.length) return later[0];
  }
  return null;
}

// "peek" shows a search result without moving your saved place or changing the status.
async function showReader(id, ch, para, peek = false) {
  stopTracking();
  const content = await get('content', id);
  const book = await get('books', id);
  const notes = (await all('notes')).filter(n => n.bookId === id && n.ch === ch);
  const last = ch === content.chapters.length - 1;
  const next = last ? await nextInSeries(book) : null;
  const nextPlace = next && await get('places', next.b.id);
  const { body, blocks } = chapterBody(content.chapters[ch].html);
  notes.forEach(n => blocks[n.para]?.classList.add('marked'));
  if (peek) blocks[para]?.classList.add('hit');
  body.onclick = e => {
    if (e.target.closest('a')) return;
    const block = e.target.closest(BLOCKS);
    const i = blocks.indexOf(block);
    if (i < 0) return;
    const comment = el('textarea', { rows: 4, placeholder: 'Comment (leave empty for a plain bookmark)' });
    openSheet(el('p', { className: 'muted' }, '“' + text(block).slice(0, 80) + '”'), comment, btn('Save', async () => {
      await put('notes', { id: uid(), bookId: id, ch, para: i, text: comment.value.trim(), snippet: text(block).slice(0, 80) });
      block.classList.add('marked'); sheet.close();
    }, 'primary'));
  };
  const bar = el('div', { className: 'bar' }, el('div', { className: 'row' },
    btn('‹ Book', () => showBook(id)), btn('Aa', lookSheet),
    el('span', { className: 'muted' }, `${ch + 1} / ${content.chapters.length}`)));
  const top = () => Math.max(0, blocks.findIndex(x => x.getBoundingClientRect().bottom > bar.getBoundingClientRect().bottom + 8));
  if (peek) bar.append(el('div', { className: 'row' }, el('span', { className: 'muted' }, 'Search result. Your place is unchanged.'),
    btn('Read from here', () => showReader(id, ch, top()), 'tag')));
  const nav = el('div', { className: 'row' },
    ch > 0 && btn('‹ Previous', () => showReader(id, ch - 1, 0, peek)),
    !last && btn('Next ›', () => showReader(id, ch + 1, 0, peek), 'primary'),
    next && btn(`Next in series: ${next.b.title} ›`, () => {
      const resume = statusOf(next.b, nextPlace) !== 'finished' && nextPlace;
      showReader(next.b.id, resume ? resume.ch : 0, resume ? resume.para : 0);
    }, 'primary'));
  app.replaceChildren(bar, el('h2', {}, content.chapters[ch].title), body, nav);

  if (para > 0 && blocks[para]) scrollTo(0, blocks[para].getBoundingClientRect().top + scrollY - bar.offsetHeight - 4);
  else scrollTo(0, 0);
  if (peek) return;
  const checkEnd = () => {
    if (last && body.getBoundingClientRect().bottom <= innerHeight + 10) setStatus(id, 'finished');
  };
  // Finished and dropped stay as they are when you reopen a story.
  if (!['finished', 'dropped'].includes(book.status)) await setStatus(id, 'reading');
  checkEnd();
  put('places', { id, ch, para, at: Date.now() });
  window.onscroll = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { checkEnd(); put('places', { id, ch, para: top(), at: Date.now() }); }, 250);
  };
}

// A link ending in ?icon=navy picks that icon before you add it to the Home Screen.
const linked = new URLSearchParams(location.search).get('icon');
if (linked) localStorage.setItem('icon', known(linked));
applyLook();
openDB().then(d => { db = d; return showLibrary(); })
  .catch(e => { app.textContent = 'Shelf could not open its storage: ' + e.message; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
