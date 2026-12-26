'use strict';
const app = document.getElementById('app');
const sheet = document.getElementById('sheet');
const KINDS = [['rating','Rating'],['warning','Archive Warning'],['category','Category'],['fandom','Fandom'],
  ['relationship','Relationship'],['character','Character'],['freeform','Additional Tags']];
const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,pre,hr';
const filter = { q: '', source: 'all', tags: new Map() }; // tags: key -> 'on' (include) or 'off' (exclude)
const SORTS = { added: 'Recently added', title: 'Title', author: 'Author', words: 'Word count', series: 'Series', chapters: 'Chapters' };
const sourceOf = b => b.source || (b.tags.rating.length || b.tags.warning.length ? 'ao3' : 'other'); // older imports have no source saved
const STATUS = { unread: '○ Unread', reading: '◐ Reading', finished: '✓ Finished' };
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
const STORES = ['books', 'content', 'places', 'notes', 'collections'];
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('shelf', 2);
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
const btn = (label, onclick, cls = '') => el('button', { type: 'button', onclick, className: cls }, label);
function openSheet(...kids) {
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
    if (!kind || !dd) continue;
    const links = [...dd.querySelectorAll('a')].map(text);
    const values = (links.length ? links : text(dd).split(',')).map(s => s.trim()).filter(Boolean);
    book.tags[kind[0]] = [...new Set([...book.tags[kind[0]], ...values])];
    found = true;
  }
  for (const p of doc.querySelectorAll('p')) {
    if (text(p) === 'Summary' && p.nextElementSibling?.tagName === 'BLOCKQUOTE') book.summary = text(p.nextElementSibling);
  }
  return found;
}

function parseHTML(source, name) {
  const doc = new DOMParser().parseFromString(source, 'text/html');
  const book = { title: name.replace(/\.[^.]+$/, ''), author: '', summary: '', series: [], tags: emptyTags(), chapters: [] };
  const isAO3 = readAO3Meta(doc, book);
  book.source = isAO3 ? 'ao3' : 'other';
  const root = doc.querySelector('#chapters');
  book.title = text(isAO3 && doc.querySelector('#preface h1')) || text(doc.querySelector('h1')) || text(doc.querySelector('title')) || book.title;
  book.author = text(doc.querySelector('.byline a, a[rel=author]')) || text(doc.querySelector('.byline')).replace(/^by /i, '');
  if (!root) {
    book.chapters.push({ title: book.title, html: cleanHTML(doc.body) });
    return book;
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
  const book = { title: dc('title')[0] || name.replace(/\.epub$/i, ''), author: dc('creator').join(', '), summary: '', series: [], tags: emptyTags(), chapters: [] };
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
  return book;
}

function countWords(book) {
  const d = el('div');
  d.innerHTML = book.chapters.map(c => c.html.replace(/>/g, '> ')).join(' ');
  return (d.textContent.match(/\S+/g) || []).length;
}
// Two copies count as the same book when title, author and length all match.
const bookKey = (b, words) => JSON.stringify([b.title.toLowerCase(), b.author.toLowerCase(), words]);

// Returns the new id, or null if "known" shows the book is already on the shelf.
async function saveBook(book, known) {
  const words = countWords(book);
  if (known) {
    const key = bookKey(book, words);
    if (known.has(key)) {
      const old = known.get(key);
      if (old && !old.series && book.series?.length) await put('books', { ...old, series: book.series, source: book.source });
      return null;
    }
    known.set(key, null);
  }
  const id = uid();
  const { chapters, ...meta } = book;
  await put('content', { id, chapters });
  await put('books', { ...meta, id, words, count: chapters.length, added: Date.now() });
  navigator.storage?.persist?.();
  return id;
}

async function importFiles(files, fromFolder) {
  const failed = [];
  let known, added = 0, skipped = 0;
  if (fromFolder) {
    // A folder can hold anything, so take only story files (backups go through "Import file").
    files = files.filter(f => /\.(epub|html?|txt|md)$/i.test(f.name));
    known = new Map((await all('books')).map(b => [bookKey(b, b.words), b]));
  }
  const save = async book => { if (await saveBook(book, known)) added++; else skipped++; };
  for (const f of files) {
    try {
      if (/\.json$/i.test(f.name)) await restore(JSON.parse(await f.text()));
      else if (/\.epub$/i.test(f.name)) await save(await parseEPUB(await f.arrayBuffer(), f.name));
      else if (/\.html?$/i.test(f.name)) await save(parseHTML(await f.text(), f.name));
      else if (/\.(txt|md)$/i.test(f.name)) {
        const title = f.name.replace(/\.[^.]+$/, '');
        await save({ title, author: '', summary: '', source: 'other', tags: emptyTags(), chapters: [{ title, html: textToHTML(await f.text()) }] });
      } else throw new Error('Use an EPUB, HTML, TXT or MD file (AO3 offers EPUB and HTML).');
    } catch (e) { failed.push(f.name + ': ' + e.message); }
  }
  await showLibrary();
  const errors = failed.length ? [el('h2', {}, 'Could not import'), ...failed.map(m => el('p', {}, m))] : [];
  if (fromFolder) openSheet(el('h2', {}, 'Folder import'),
    el('p', {}, files.length ? `Added ${added}. Skipped ${skipped} already on your shelf.` : 'No story files found in that folder.'), errors);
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
  await shareFile('shelf-backup.json', JSON.stringify(data), 'application/json');
}
async function restore(data) {
  if (data.app !== 'shelf') throw new Error('This is not a Shelf backup.');
  for (const c of data.content) c.chapters = c.chapters.map(ch => ({
    title: String(ch.title), html: cleanHTML(new DOMParser().parseFromString(ch.html, 'text/html').body) }));
  for (const s of STORES) for (const v of data[s] || []) await put(s, v); // older backups have no collections
}

/* ---------- library ---------- */
const bookTags = b => KINDS.flatMap(([k]) => b.tags[k].map(t => k + '|' + t));

let addOpen = false;
let back = { label: 'Library', go: () => showLibrary() }; // where the book page returns to

function bookCard(b, places, from) {
  return el('div', { className: 'card', onclick: () => {
    back = { label: from === showLibrary ? 'Library' : 'Collection', go: from };
    showBook(b.id);
  } },
    el('h2', {}, b.title),
    el('span', { className: 'status ' + statusOf(b, places.get(b.id)) }, STATUS[statusOf(b, places.get(b.id))]),
    el('div', { className: 'muted' }, [b.author, b.words.toLocaleString() + ' words'].filter(Boolean).join(' · ')),
    el('div', { className: 'muted' }, ['fandom', 'relationship'].flatMap(k => b.tags[k]).join(', ')),
    b.series?.length > 0 && el('div', { className: 'muted' }, seriesText(b)),
    places.has(b.id) && statusOf(b, places.get(b.id)) !== 'unread' && el('div', {}, `Last opened: chapter ${places.get(b.id).ch + 1} of ${b.count}`));
}
const tabs = active => el('div', { className: 'tabs' },
  btn('Library', showLibrary, active === 'library' ? 'on' : ''),
  btn('Collections', showCollections, active === 'collections' ? 'on' : ''));

async function showLibrary() {
  history.replaceState(null, '', '#');
  stopTracking();
  const books = await all('books');
  const places = new Map((await all('places')).map(p => [p.id, p]));
  const list = el('div');
  const draw = () => {
    const q = filter.q.toLowerCase();
    const shown = books.filter(b => {
      if (filter.source !== 'all' && sourceOf(b) !== filter.source) return false;
      const tags = bookTags(b);
      for (const [key, mode] of filter.tags) if (tags.includes(key) !== (mode === 'on')) return false;
      return !q || [b.title, b.author, b.summary, seriesText(b), ...tags].join(' ').toLowerCase().includes(q);
    });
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
  app.replaceChildren(el('div', { className: 'head' }, el('h1', {}, 'Shelf'), plus), adding, tabs('library'),
    el('div', { className: 'row' },
      btn(activeFilters() ? `Filter (${activeFilters()})` : 'Filter', () => filterSheet(books)), btn('Back up', backup)),
    picker, folder, search, el('div', { className: 'row sort' }, sort, flip), list);
  draw();
}

const activeFilters = () => filter.tags.size + (filter.source === 'all' ? 0 : 1);

function filterSheet(books) {
  const sources = [['all', 'All'], ['ao3', 'AO3'], ['other', 'Other uploads']].map(([value, label]) => {
    const b = btn(label, () => {
      filter.source = value;
      sources.forEach(x => x.classList.toggle('on', x === b));
      showLibrary();
    }, filter.source === value ? 'tag on' : 'tag');
    return b;
  });
  const sections = KINDS.map(([kind, label]) => {
    const names = [...new Set(books.flatMap(b => b.tags[kind]))].sort((a, b) => a.localeCompare(b));
    if (!names.length) return null;
    const buttons = names.map(n => {
      const key = kind + '|' + n;
      const b = btn(n, () => {
        const mode = filter.tags.get(key);
        if (!mode) filter.tags.set(key, 'on'); else if (mode === 'on') filter.tags.set(key, 'off'); else filter.tags.delete(key);
        b.className = 'tag ' + (filter.tags.get(key) || '');
        showLibrary();
      }, 'tag ' + (filter.tags.get(key) || ''));
      return b;
    });
    return { box: el('section', {}, el('h2', {}, label), el('div', { className: 'row' }, buttons)), buttons };
  }).filter(Boolean);
  const none = el('p', { className: 'muted', hidden: true }, 'No tags match.');
  const search = el('input', { type: 'search', placeholder: 'Search tags', oninput: () => {
    const q = search.value.trim().toLowerCase();
    let any = false;
    for (const { box, buttons } of sections) {
      for (const b of buttons) b.hidden = !b.textContent.toLowerCase().includes(q);
      box.hidden = buttons.every(b => b.hidden);
      any = any || !box.hidden;
    }
    none.hidden = any;
  } });
  openSheet(el('p', { className: 'muted' }, 'Tap once to include, twice to exclude, three times to clear.'),
    el('h2', {}, 'Source'), el('div', { className: 'row' }, sources),
    sections.length ? [search, none, ...sections.map(x => x.box)] : el('p', {}, 'No tags yet.'),
    btn('Clear all', () => { filter.tags.clear(); filter.source = 'all'; showLibrary(); filterSheet(books); }));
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
    const id = await saveBook({ title: name, author: author.value.trim(), summary: '', source: 'other', tags: emptyTags(), chapters });
    sheet.close(); showBook(id);
  }, 'primary'));
}

/* ---------- book page ---------- */
async function showBook(id) {
  stopTracking();
  const [b, content, place, notes] = [await get('books', id), await get('content', id), await get('places', id), await all('notes')];
  const mine = notes.filter(n => n.bookId === id).sort((x, y) => x.ch - y.ch || x.para - y.para);
  app.replaceChildren(
    el('div', { className: 'row' }, btn('‹ ' + back.label, back.go)),
    el('h1', {}, b.title), el('div', { className: 'muted' }, b.author),
    el('div', { className: 'row' }, Object.entries(STATUS).map(([value, label]) =>
      btn(label, async () => { await setStatus(id, value); showBook(id); }, statusOf(b, place) === value ? 'tag on' : 'tag'))),
    el('p', {}, b.summary),
    el('div', { className: 'row' },
      btn(place ? `Continue chapter ${place.ch + 1}` : 'Start reading', () => showReader(id, place?.ch || 0, place?.para || 0), 'primary'),
      btn(b.pinned ? 'Unpin' : 'Pin to top', async () => { b.pinned = !b.pinned; await put('books', b); showBook(id); }),
      btn('Collections', () => chooseCollections(b)),
      btn('Edit details', () => editTags(b)),
      btn('Save a copy', () => shareFile(b.title.replace(/[^\p{L}\p{N} _-]/gu, '') + '.html',
        `<!DOCTYPE html><meta charset="utf-8"><title>${esc(b.title)}</title><h1>${esc(b.title)}</h1>` +
        content.chapters.map(c => `<h2>${esc(c.title)}</h2>${c.html}`).join(''), 'text/html'))),
    b.series?.length > 0 && el('p', {}, el('strong', {}, 'Series: '), seriesText(b)),
    ...KINDS.filter(([k]) => b.tags[k].length).map(([k, label]) =>
      el('p', {}, el('strong', {}, label + ': '), b.tags[k].join(', '))),
    el('h2', {}, 'Chapters'),
    ...content.chapters.map((c, i) => {
      const last = place?.ch === i;
      return el('div', { className: last ? 'card last' : 'card', onclick: () => showReader(id, i, last ? place.para : 0) },
        c.title, last && el('div', { className: 'muted' }, 'Last opened'));
    }),
    el('h2', {}, 'Bookmarks and comments'),
    ...(mine.length ? mine.map(n => el('div', { className: 'card' },
      el('div', { onclick: () => showReader(id, n.ch, n.para) },
        el('div', { className: 'muted' }, content.chapters[n.ch].title + ' · “' + n.snippet + '”'),
        el('div', {}, n.text || 'Bookmark')),
      btn('Remove', async () => { await del('notes', n.id); showBook(id); }, 'tag'))) : [el('p', { className: 'muted' }, 'Tap a paragraph while reading to add one.')]),
    el('div', { className: 'row' }, btn('Delete book', async () => {
      if (!confirm(`Delete "${b.title}" and its bookmarks and comments?`)) return;
      for (const n of mine) await del('notes', n.id);
      for (const s of ['books', 'content', 'places']) await del(s, id);
      for (const c of await all('collections')) if (c.books.includes(id)) await put('collections', { ...c, books: c.books.filter(x => x !== id) });
      back.go();
    })));
  scrollTo(0, 0);
}

function editTags(b) {
  const fields = KINDS.map(([k]) => el('input', { value: b.tags[k].join(', ') }));
  const series = el('input', { value: b.series?.[0]?.name || '' });
  const part = el('input', { type: 'number', min: 1, value: b.series?.[0]?.part || '' });
  openSheet(el('h2', {}, 'Edit details'), el('label', {}, 'Series', series), el('label', {}, 'Part number', part),
    el('p', { className: 'muted' }, 'Separate tags with commas.'),
    KINDS.map(([, label], i) => el('label', {}, label, fields[i])),
    btn('Save', async () => {
      KINDS.forEach(([k], i) => { b.tags[k] = [...new Set(fields[i].value.split(',').map(s => s.trim()).filter(Boolean))]; });
      const first = series.value.trim() ? [{ name: series.value.trim(), part: Number(part.value) || null }] : [];
      b.series = [...first, ...(b.series || []).slice(1)];
      await put('books', b); sheet.close(); showBook(b.id);
    }, 'primary'));
}

/* ---------- collections ---------- */
const byName = list => list.sort((a, b) => a.name.localeCompare(b.name));
function nameForm(label, value, onSave) {
  const input = el('input', { value, placeholder: 'Collection name' });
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

async function showCollections() {
  stopTracking();
  const list = byName(await all('collections'));
  app.replaceChildren(el('div', { className: 'head' }, el('h1', {}, 'Shelf')), tabs('collections'),
    el('div', { className: 'row' }, btn('New collection', () => openSheet(el('h2', {}, 'New collection'),
      nameForm('Create', '', async name => {
        const id = uid();
        await put('collections', { id, name, books: [] });
        sheet.close(); showCollection(id);
      })), 'primary')),
    ...list.map(c => el('div', { className: 'card', onclick: () => showCollection(c.id) },
      el('h2', {}, c.name), el('div', { className: 'muted' }, c.books.length === 1 ? '1 story' : c.books.length + ' stories'))),
    ...(list.length ? [] : [el('p', { className: 'muted' }, 'No collections yet.')]));
  scrollTo(0, 0);
}

async function showCollection(cid) {
  stopTracking();
  const c = await get('collections', cid);
  if (!c) return showCollections();
  const books = sortBooks(await all('books'), SORTS[localStorage.getItem('sort')] ? localStorage.getItem('sort') : 'added', localStorage.getItem('reverse') === '1');
  const places = new Map((await all('places')).map(p => [p.id, p]));
  const members = books.filter(b => c.books.includes(b.id));
  app.replaceChildren(
    el('div', { className: 'row' }, btn('‹ Collections', showCollections)),
    el('h1', {}, c.name),
    el('div', { className: 'row' },
      btn('Add or remove stories', () => {
        openSheet(el('h2', {}, 'Stories in this collection'),
          books.length ? checkList(books.map(b => [b.title, c.books.includes(b.id), async on => {
            await setMember(cid, b.id, on);
            c.books = (await get('collections', cid)).books;
          }])) : el('p', {}, 'Import a story first.'));
        sheet.onclose = () => { sheet.onclose = null; showCollection(cid); };
      }, 'primary'),
      btn('Rename', () => openSheet(el('h2', {}, 'Rename collection'),
        nameForm('Save', c.name, async name => { await put('collections', { ...c, name }); sheet.close(); showCollection(cid); }))),
      btn('Delete', async () => {
        if (!confirm(`Delete the collection "${c.name}"? The stories stay in your library.`)) return;
        await del('collections', cid); showCollections();
      })),
    ...members.map(b => bookCard(b, places, () => showCollection(cid))),
    ...(members.length ? [] : [el('p', { className: 'muted' }, 'Nothing here yet.')]));
  scrollTo(0, 0);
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

/* ---------- reader ---------- */
async function showReader(id, ch, para) {
  stopTracking();
  const content = await get('content', id);
  const notes = (await all('notes')).filter(n => n.bookId === id && n.ch === ch);
  const body = el('article', { id: 'text' });
  body.innerHTML = content.chapters[ch].html;
  // Text that is not wrapped in a block still needs to be tappable.
  if (!body.querySelector(BLOCKS)) body.innerHTML = '<p>' + body.innerHTML + '</p>';
  const blocks = [...body.querySelectorAll(BLOCKS)];
  notes.forEach(n => blocks[n.para]?.classList.add('marked'));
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
  const size = d => {
    const next = Math.min(28, Math.max(14, Number(localStorage.getItem('size') || 18) + d));
    localStorage.setItem('size', next);
    document.documentElement.style.setProperty('--size', next + 'px');
  };
  size(0);
  const nav = () => el('div', { className: 'row' },
    ch > 0 && btn('‹ Previous', () => showReader(id, ch - 1, 0)),
    ch < content.chapters.length - 1 && btn('Next ›', () => showReader(id, ch + 1, 0), 'primary'));
  const bar = el('div', { className: 'bar' }, el('div', { className: 'row' },
    btn('‹ Book', () => showBook(id)), btn('A−', () => size(-2)), btn('A+', () => size(2)),
    el('span', { className: 'muted' }, `${ch + 1} / ${content.chapters.length}`)));
  app.replaceChildren(bar, el('h2', {}, content.chapters[ch].title), body, nav());

  if (para > 0 && blocks[para]) scrollTo(0, blocks[para].getBoundingClientRect().top + scrollY - bar.offsetHeight - 4);
  else scrollTo(0, 0);
  const checkEnd = () => {
    if (ch === content.chapters.length - 1 && body.getBoundingClientRect().bottom <= innerHeight + 10) setStatus(id, 'finished');
  };
  const book = await get('books', id);
  if (book.status !== 'finished') await setStatus(id, 'reading');
  checkEnd();
  const remember = () => {
    checkEnd();
    const top = bar.getBoundingClientRect().bottom;
    const i = blocks.findIndex(x => x.getBoundingClientRect().bottom > top + 8);
    put('places', { id, ch, para: Math.max(0, i) });
  };
  put('places', { id, ch, para });
  window.onscroll = () => { clearTimeout(saveTimer); saveTimer = setTimeout(remember, 250); };
}

openDB().then(d => { db = d; return showLibrary(); })
  .catch(e => { app.textContent = 'Shelf could not open its storage: ' + e.message; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
