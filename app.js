'use strict';
const RELAY='https://script.google.com/macros/s/AKfycbzjwaRdYUA-AyQca2-jkxEzdkmKUidUJoNbYnHWe6q23kWW5pMY6pgYReX1pSqkjSKN/exec';
const $=id=>document.getElementById(id);
const APP_VERSION='v26 (chapter marquee)';
const store={get(k,d){try{const v=localStorage.getItem('sr.'+k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){localStorage.setItem('sr.'+k,JSON.stringify(v))}};

/* library-pure-start */
/* Shared library logic (2026-12-20): virtual part grouping, per-book
 * status meta, aggregate progress, sorts/filters. This exact block is
 * embedded verbatim in BOTH the relay Code.gs and the phone PWA app.js
 * (between the library-pure markers) so grouping/status rules can never
 * drift between them. ES5 only: Apps Script has no arrow functions in
 * some runtimes and this must parse everywhere. Pure: no I/O, no Date.now
 * except where a caller passes timestamps in.
 *
 * Book convention for grouping/aggregation (callers enrich raw records):
 *   {id,title,author,tags,words,pct,status,addedAt,lastReadAt}
 *   pct 0..100, status 'unread'|'reading'|'completed',
 *   addedAt/lastReadAt ISO strings or null.
 *
 * Virtual grouping algorithm (deterministic, title-only):
 *  1. Strip a trailing duplicate-copy suffix " (2)"/" (3)" (the reader's
 *     de-dup naming for a second copy of the same file). It is kept as
 *     `copy` so copies stay individually listed/openable.
 *  2. A title is a part iff it ends with one of:
 *     a. "(Part N of M)", "Part N", "Pt. N", "Segment N" (also without
 *        parentheses, after -, :, or whitespace; N may be roman I..XII).
 *        "Book N"/"Vol N" deliberately do NOT count: series volumes are
 *        separate works, not split files.
 *     b. A range suffix naming the covered span, e.g. the 48 Laws split
 *        "(Preface-Law 24)" / "(PrefaceLaw 24)" (first chunk, ends at 24)
 *        and "(Law 25-48)" (second chunk). Keyword must be law/chapter/
 *        section. The hyphen-stripped form "(Law 2548)" counts as 25-48
 *        ONLY when the end number also appears in the base title
 *        ("The 48 Laws..."), so "(Law 2026)" can never parse as a range.
 *  3. Parts group by normalized base title (lowercase alphanumerics).
 *     A group forms only with >=2 DISTINCT part numbers (or distinct
 *     ranges); a lone "Part 1 of 3" stays a single entry. Duplicate
 *     copies of the same part stay in the group as extra rows; the
 *     representative copy (highest pct, then earliest addedAt) drives
 *     progress/continue. Range parts are ordered by range start and
 *     numbered 1..K in that order.
 *  4. Aggregate status: completed iff a FINAL part copy is completed
 *     (completion belongs to the final part only); else reading iff any
 *     part is reading or pct>0; else unread. Aggregate pct is the
 *     word-weighted mean of representative parts (equal weights when any
 *     part lacks a word count). Continue = earliest representative part
 *     neither completed nor at 100%; if all are done, the final part.
 *  5. Dates never parse as parts: "Daily Paper 2026-12-20" has no part
 *     keyword/parenthesized range, so each day stays its own entry.
 */
function libNormKey(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function libIsoMs(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return v;
  var t = Date.parse(String(v));
  return isNaN(t) ? 0 : t;
}
function libEarliestIso(list) {
  var best = null, bestMs = 0;
  (list || []).forEach(function (v) {
    var ms = libIsoMs(v);
    if (ms > 0 && (!best || ms < bestMs)) { best = new Date(ms).toISOString(); bestMs = ms; }
  });
  return best;
}
function libLatestIso(list) {
  var best = null, bestMs = 0;
  (list || []).forEach(function (v) {
    var ms = libIsoMs(v);
    if (ms > bestMs) { best = new Date(ms).toISOString(); bestMs = ms; }
  });
  return best;
}
/* "Daily Paper 2026-12-20" -> that date at noon UTC (credible addedAt
 * candidate; noon avoids timezone day-shift). */
function libDailyDateIso(title) {
  var m = String(title || '').match(/daily paper\D*(\d{4})-(\d{2})-(\d{2})/i);
  if (!m) return null;
  var ms = Date.parse(m[1] + '-' + m[2] + '-' + m[3] + 'T12:00:00Z');
  return isNaN(ms) ? null : new Date(ms).toISOString();
}
var LIB_ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8,
  ix: 9, x: 10, xi: 11, xii: 12 };
function libPartNumber(s) {
  s = String(s || '').toLowerCase();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  return LIB_ROMAN[s] || 0;
}
/* Parse a part suffix. Returns {base,baseKey,part,total,rangeStart,
 * rangeEnd,copy} or null. `part` is null for range splits (numbered
 * during grouping once siblings are known). */
function libParsePart(title) {
  var t = String(title || '').trim();
  var copy = 1, m = t.match(/^(.*?)\s*\((\d{1,2})\)\s*$/);
  if (m && m[1].trim()) { copy = parseInt(m[2], 10); t = m[1].trim(); }
  var base = null, part = null, total = null, rStart = null, rEnd = null;
  m = t.match(/^(.*?)[\s\-–—:(]*\b(?:part|pt\.?|segment)\s*(\d{1,2}|xii|xi|ix|iv|viii|vii|vi|iii|ii|i|v|x)(?:\s*(?:of|\/)\s*(\d{1,2}))?\s*\)?\s*$/i);
  if (m && m[1].trim().length >= 3) {
    base = m[1].replace(/[\s\-–—:(]+$/, '').trim();
    part = libPartNumber(m[2]);
    total = m[3] ? parseInt(m[3], 10) : null;
    if (!part || (total && (part > total || total < 2))) return null;
  } else {
    /* Range suffix: "(Preface-Law 24)", "(Law 25-48)", "(Law 2548)". */
    m = t.match(/^(.*?)\s*\(\s*(preface)?[\s\-–—]*(law|chapter|section)s?\s*(\d{1,6})(?:\s*[-–—]\s*(\d{1,3}))?\s*\)\s*$/i);
    if (!m || m[1].trim().length < 3) return null;
    base = m[1].trim();
    var a = parseInt(m[4], 10), b = m[5] ? parseInt(m[5], 10) : null;
    if (b != null) {
      if (b <= a) return null;
      rStart = a; rEnd = b;
    } else if (m[2]) {           /* preface chunk: starts at 0, ends at a */
      rStart = 0; rEnd = a;
    } else if (String(m[4]).length >= 4) {
      /* Hyphen-stripped range, e.g. 2548 -> 25-48. Only when the end
       * number appears in the base title ("48 Laws"), never a year. */
      var digits = String(m[4]), half = Math.floor(digits.length / 2);
      var lo = parseInt(digits.slice(0, half), 10);
      var hi = parseInt(digits.slice(half), 10);
      if (!(lo > 0 && hi > lo)) return null;
      if (!new RegExp('\\b' + hi + '\\b').test(base)) return null;
      rStart = lo; rEnd = hi;
    } else return null;
  }
  if (!base || libNormKey(base).length < 3) return null;
  return { base: base, baseKey: libNormKey(base), part: part, total: total,
    rangeStart: rStart, rangeEnd: rEnd, copy: copy };
}
/* Group enriched books into library entries (singles + virtual groups).
 * Entry: {key,title,isGroup,totalParts,parts:[{book,part,total,copy,
 * isFinal,representative}],status,pct,addedAt,lastReadAt,tags,author,
 * continueBook,finalBooks}. */
function libGroupBooks(books) {
  var byKey = {}, order = [];
  (books || []).forEach(function (b) {
    var p = libParsePart(b.title);
    var key = p ? 'grp:' + p.baseKey : 'one:' + b.id;
    if (!byKey[key]) { byKey[key] = { key: key, parsed: [], singles: [] }; order.push(key); }
    if (p) byKey[key].parsed.push({ book: b, parse: p });
    else byKey[key].singles.push(b);
  });
  var entries = [];
  order.forEach(function (key) {
    var g = byKey[key];
    if (g.singles.length) { entries.push(libEntry_(key, g.singles[0], null)); return; }
    /* Distinct part identities: part number, or range start-end. */
    var distinct = {};
    g.parsed.forEach(function (x) {
      distinct[x.parse.part != null ? 'p' + x.parse.part
        : 'r' + x.parse.rangeStart + '-' + x.parse.rangeEnd] = 1;
    });
    if (Object.keys(distinct).length < 2) {
      g.parsed.forEach(function (x) {
        entries.push(libEntry_('one:' + x.book.id, x.book, x.parse));
      });
      return;
    }
    /* Number range parts by range order; keep stated totals. */
    var ranges = [];
    g.parsed.forEach(function (x) {
      if (x.parse.part == null) {
        var rk = x.parse.rangeStart + '-' + x.parse.rangeEnd;
        if (ranges.indexOf(rk) < 0) ranges.push(rk);
      }
    });
    ranges.sort(function (a, b) {
      return parseInt(a, 10) - parseInt(b, 10) ||
        parseInt(a.split('-')[1], 10) - parseInt(b.split('-')[1], 10);
    });
    var statedTotal = null;
    g.parsed.forEach(function (x) {
      if (x.parse.total) statedTotal = Math.max(statedTotal || 0, x.parse.total);
      if (x.parse.part == null) {
        x.parse.part = ranges.indexOf(x.parse.rangeStart + '-' + x.parse.rangeEnd) + 1;
      }
    });
    var maxPart = 0;
    g.parsed.forEach(function (x) { maxPart = Math.max(maxPart, x.parse.part); });
    var totalParts = statedTotal || maxPart;
    var parts = g.parsed.map(function (x) {
      return { book: x.book, part: x.parse.part, total: totalParts,
        copy: x.parse.copy, isFinal: x.parse.part === maxPart,
        representative: false };
    }).sort(function (a, b) {
      if (a.part !== b.part) return a.part - b.part;
      if (a.copy !== b.copy) return a.copy - b.copy;
      return String(a.book.id) < String(b.book.id) ? -1 : 1;
    });
    /* Representative per part: highest pct, then earliest addedAt. */
    var reps = {};
    parts.forEach(function (pt) {
      var cur = reps[pt.part];
      if (!cur || (pt.book.pct || 0) > (cur.book.pct || 0) ||
          ((pt.book.pct || 0) === (cur.book.pct || 0) &&
           libIsoMs(pt.book.addedAt) < libIsoMs(cur.book.addedAt))) {
        reps[pt.part] = pt;
      }
    });
    Object.keys(reps).forEach(function (k) { reps[k].representative = true; });
    var repList = Object.keys(reps).map(function (k) { return reps[k]; })
      .sort(function (a, b) { return a.part - b.part; });
    var title = g.parsed[0].parse.base;
    entries.push(libAggregate_({ key: key, title: title, isGroup: true,
      totalParts: totalParts, parts: parts, reps: repList }));
  });
  return entries;
}
function libEntry_(key, book, parse) {
  var pt = { book: book, part: parse ? parse.part : 1,
    total: parse ? parse.total : null, copy: parse ? parse.copy : 1,
    isFinal: true, representative: true };
  return libAggregate_({ key: key, title: book.title, isGroup: false,
    totalParts: 1, parts: [pt], reps: [pt] });
}
function libAggregate_(e) {
  var finalBooks = e.parts.filter(function (p) { return p.isFinal; })
    .map(function (p) { return p.book; });
  var anyReading = e.parts.some(function (p) {
    return p.book.status === 'reading' || (p.book.pct || 0) > 0;
  });
  e.status = finalBooks.some(function (b) { return b.status === 'completed'; })
    ? 'completed' : (anyReading ? 'reading' : 'unread');
  var equal = e.reps.some(function (p) { return !(p.book.words > 0); });
  var wSum = 0, pSum = 0;
  e.reps.forEach(function (p) {
    var w = equal ? 1 : p.book.words;
    wSum += w; pSum += w * Math.max(0, Math.min(100, p.book.pct || 0));
  });
  e.pct = e.status === 'completed' ? 100
    : (wSum ? Math.round(pSum / wSum) : 0);
  e.addedAt = libEarliestIso(e.parts.map(function (p) { return p.book.addedAt; }));
  e.lastReadAt = libLatestIso(e.parts.map(function (p) { return p.book.lastReadAt; }));
  var tags = {};
  e.parts.forEach(function (p) {
    (p.book.tags || []).forEach(function (t) { tags[t] = 1; });
  });
  e.tags = Object.keys(tags).sort();
  e.author = '';
  e.parts.forEach(function (p) { if (!e.author && p.book.author) e.author = p.book.author; });
  var cont = null;
  e.reps.forEach(function (p) {
    if (!cont && p.book.status !== 'completed' && (p.book.pct || 0) < 100) cont = p;
  });
  if (!cont) cont = e.reps[e.reps.length - 1];
  e.continueBook = cont ? cont.book : null;
  e.continuePart = cont ? cont.part : 1;
  e.finalBooks = finalBooks;
  return e;
}
/* Is this book the final part of its work (or a standalone)? Used for
 * auto-complete at end of text: finishing Part 1 of 3 must NOT complete
 * the work. If siblings are missing from the list, a stated total still
 * decides ("Part 1 of 3" alone is not final). */
function libIsFinalPart(book, allBooks) {
  var p = libParsePart(book.title);
  if (!p) return true;
  if (p.total) return p.part === p.total;
  var entries = libGroupBooks(allBooks || [book]);
  for (var i = 0; i < entries.length; i++) {
    var hit = entries[i].parts.filter(function (x) { return x.book.id === book.id; });
    if (hit.length) return hit[0].isFinal;
  }
  return true;
}
/* ---- Per-book meta: {title,addedAt,status,completedAt,
 * statusUpdatedAt,statusSource,lastReadAt,hash} ----
 * Merge is last-writer-wins on statusUpdatedAt for the status fields,
 * earliest-wins for addedAt (never reset), latest for lastReadAt.
 * Ties: completed > reading > unread, then manual > reached-end. */
var LIB_STATUS_RANK = { unread: 1, reading: 2, completed: 3 };
function libCleanMeta(m) {
  if (!m || typeof m !== 'object') return null;
  var status = LIB_STATUS_RANK[m.status] ? m.status : null;
  var out = {
    title: String(m.title || '').slice(0, 200),
    addedAt: libEarliestIso([m.addedAt]),
    status: status,
    completedAt: status === 'completed'
      ? (libEarliestIso([m.completedAt]) || libEarliestIso([m.statusUpdatedAt])) : null,
    statusUpdatedAt: status ? libEarliestIso([m.statusUpdatedAt]) : null,
    statusSource: status
      ? (m.statusSource === 'reached-end' ? 'reached-end' : 'manual') : null,
    lastReadAt: libLatestIso([m.lastReadAt]),
    hash: String(m.hash || '').slice(0, 128)
  };
  return out;
}
function libMergeMeta(curRaw, incRaw) {
  var cur = libCleanMeta(curRaw), inc = libCleanMeta(incRaw);
  if (!cur) return inc;
  if (!inc) return cur;
  var curMs = libIsoMs(cur.statusUpdatedAt), incMs = libIsoMs(inc.statusUpdatedAt);
  var winner = cur;
  if (inc.status && (!cur.status || incMs > curMs ||
      (incMs === curMs && (LIB_STATUS_RANK[inc.status] > LIB_STATUS_RANK[cur.status] ||
        (LIB_STATUS_RANK[inc.status] === LIB_STATUS_RANK[cur.status] &&
         inc.statusSource === 'manual' && cur.statusSource !== 'manual'))))) {
    winner = inc;
  }
  return {
    title: winner.title || cur.title || inc.title,
    addedAt: libEarliestIso([cur.addedAt, inc.addedAt]),
    status: winner.status,
    completedAt: winner.status === 'completed' ? winner.completedAt : null,
    statusUpdatedAt: winner.statusUpdatedAt,
    statusSource: winner.statusSource,
    lastReadAt: libLatestIso([cur.lastReadAt, inc.lastReadAt]),
    hash: inc.hash || cur.hash
  };
}
/* Effective status for display. Explicit meta wins, except real reading
 * activity (a position newer than the status write, mid-book) flips a
 * manual completed/unread back to reading. With no meta, pct>0 reads as
 * reading. pct alone never auto-completes (100 can be rounding); only an
 * explicit reached-end/manual write completes a book. */
function libDeriveStatus(meta, pct, positionUpdatedMs) {
  var m = libCleanMeta(meta);
  pct = Number(pct) || 0;
  if (m && m.status) {
    if (pct > 0 && pct < 100 && positionUpdatedMs &&
        positionUpdatedMs > libIsoMs(m.statusUpdatedAt)) return 'reading';
    return m.status;
  }
  return pct > 0 ? 'reading' : 'unread';
}
function libAuthorTitle(title, author) {
  var t = String(title || ''), a = String(author || '');
  var m = t.match(/^(.{2,40}?)\s+-\s+(.+)$/);
  if (m && !/^(daily paper|discussion companion|welcome|mast-cell)/i.test(m[1]) &&
      m[1].split(/\s+/).length <= 3 && /^[A-Z]/.test(m[1]) && !/\d/.test(m[1])) {
    if (!a) a = m[1].trim();
    t = m[2].trim();
  }
  return { author: a, title: t };
}
function libTitleKey(e) {
  return libAuthorTitle(e.title, e.author).title
    .replace(/^(the|a|an)\s+/i, '').toLowerCase();
}
function libAuthorKey(e) {
  var a = libAuthorTitle(e.title, e.author).author;
  return a ? a.toLowerCase() : '\uffff'; /* unknown author last */
}
/* Sort modes: 'newest' (newest added), 'recent' (recently read, never
 * read last), 'author', 'title'. Ties fall back to title A-Z. */
function libSortEntries(entries, mode) {
  var out = (entries || []).slice();
  out.sort(function (a, b) {
    var d = 0;
    if (mode === 'author') {
      d = libAuthorKey(a) < libAuthorKey(b) ? -1
        : libAuthorKey(a) > libAuthorKey(b) ? 1 : 0;
    } else if (mode === 'title') {
      d = 0;
    } else if (mode === 'recent') {
      d = libIsoMs(b.lastReadAt) - libIsoMs(a.lastReadAt);
      if (!d) d = libIsoMs(b.addedAt) - libIsoMs(a.addedAt);
    } else { /* newest */
      d = libIsoMs(b.addedAt) - libIsoMs(a.addedAt);
    }
    if (d) return d;
    return libTitleKey(a) < libTitleKey(b) ? -1
      : libTitleKey(a) > libTitleKey(b) ? 1 : 0;
  });
  return out;
}
function libFilterEntries(entries, statusFilter) {
  if (!statusFilter || statusFilter === 'all') return (entries || []).slice();
  return (entries || []).filter(function (e) { return e.status === statusFilter; });
}
/* Ingestion dedupe identity: exact normalized title + content hash.
 * Same title with different text is NOT a duplicate. */
function libDedupeKey(title, hash) {
  if (!hash) return '';
  return libNormKey(title) + '|' + String(hash);
}
/* library-pure-end */

// IndexedDB texts
function idb(){return new Promise((res,rej)=>{const r=indexedDB.open('speedreader',2);r.onupgradeneeded=()=>{const db=r.result;if(!db.objectStoreNames.contains('texts'))db.createObjectStore('texts',{keyPath:'id'});if(!db.objectStoreNames.contains('audio'))db.createObjectStore('audio',{keyPath:'name'})};r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)})}
async function dbPut(v){const db=await idb();return new Promise((res,rej)=>{const t=db.transaction('texts','readwrite');t.objectStore('texts').put(v);t.oncomplete=res;t.onerror=()=>rej(t.error)})}
async function dbAll(){const db=await idb();return new Promise((res,rej)=>{const q=db.transaction('texts').objectStore('texts').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)})}
// Tokenizer / pacing (v19: parity with firmware v1.5.13 --
// clause x1.5 / sentence x2.2 / paragraph floor x2.8; length +12%/letter
// over 7 capped +84%; proper max(punct,1.15xlength), acronym
// max(punct,1.10xlength), opener x1.10 plain non-common only; no common/
// short discounts and NO punctuation lead-in (v17 draft superseded).
// Em/en-dash splitting, BOM/ZW strip, 13+ letter compound splitting kept).
// pacing-pure-start
const COMMON_WORDS=new Set('the of and a an in to is was he for it with as his on be at by i this had not are but from or have they which one you were her all she there would their we him been has when who will no more if out so what up its about into than them can only other some could these two may then next do first any my now such like our me even most also did many before must through back where much your well down should because each just those how too very still own here between both being under never same another while last might us since against over after am isn\'t aren\'t wasn\'t weren\'t don\'t doesn\'t didn\'t can\'t couldn\'t won\'t wouldn\'t shouldn\'t i\'m i\'ll i\'d i\'ve you\'re you\'ll you\'ve he\'s she\'s it\'s we\'re we\'ve they\'re they\'ve that\'s there\'s what\'s let\'s does done having get gets got make makes made go goes went come came see saw know knew take took say said says think thought look looked want wanted give gave use used find found tell told ask asked seem seemed feel felt try tried leave left call called keep kept let begin began show showed hear heard play run move live bring happen write sit stand lose pay meet set learn change lead watch follow stop speak read allow add spend grow open walk win offer remember love consider appear buy wait serve die send build stay fall cut reach kill remain suggest raise pass sell require report decide pull again once twice always often sometimes ever already yet almost quite rather perhaps maybe probably really actually simply however therefore thus hence instead otherwise besides moreover meanwhile finally indeed certainly possibly clearly obviously exactly generally usually recently currently initially suddenly gradually carefully quickly slowly easily hardly nearly mostly mainly largely lately soon later today tomorrow yesterday why few'.split(' '));
function orpIndex(word){const letters=[...word].filter(c=>/[A-Za-zÀ-ÿ]/.test(c)).length;let target=letters<=1?0:letters<=5?1:letters<=9?2:letters<=13?3:4;let seen=-1;for(let i=0;i<word.length;i++){if(/[A-Za-zÀ-ÿ]/.test(word[i])){seen++;if(seen===target)return i}}return 0}
function letterCount(w){return (w.match(/[A-Za-zÀ-ÿ]/g)||[]).length}
// Split a raw token into display parts: em/en dash between letters always
// splits (dash stays on the first part, which keeps its dash pause; the
// next part is a plain token). Hyphen compounds split only at 13+
// letters (short compounds like "well-known" stay whole). BOM/zero-width
// (Holmes: "observer<BOM>—excellent") is stripped before splitting.
function splitToken(raw){
 const tok=raw.replace(/[\uFEFF\u200B\u200C\u200D\u2060]/g,'');
 if(!tok)return[];
 let segs=[tok];
 if(/[\u2014\u2013]/.test(tok)){
  segs=[];let cur='';
  for(let i=0;i<tok.length;i++){
   cur+=tok[i];
   if((tok[i]==='\u2014'||tok[i]==='\u2013')&&/[A-Za-zÀ-ÿ]/.test(cur.slice(0,-1))&&/[A-Za-zÀ-ÿ]/.test(tok.slice(i+1))){segs.push(cur);cur=''}
  }
  if(cur)segs.push(cur);
 }
 const parts=[];
 for(const seg of segs){
  if(seg.includes('-')&&letterCount(seg)>=13){
   const subs=[];let cur='';
   for(let i=0;i<seg.length;i++){cur+=seg[i];if(seg[i]==='-'&&/[A-Za-zÀ-ÿ0-9]/.test(cur.slice(0,-1))&&/[A-Za-zÀ-ÿ0-9]/.test(seg.slice(i+1))){subs.push(cur);cur=''}}
   if(cur)subs.push(cur);
   subs.forEach((w,i)=>parts.push({w,compound:i<subs.length-1}));
  }else parts.push({w:seg,compound:false});
 }
 return parts.filter(p=>p.w);
}
const PACING_ABBR=new Set('mr mrs ms dr st mt jr sr prof rev capt col gen lt sgt hon messrs mme mlle gov sen rep fr'.split(' '));
function sentenceEndWord(w){
 const e=String(w||'').replace(/["'”’)]+$/,'');
 if(/[!?]$/.test(e))return true;
 if(!/\.$/.test(e))return false;
 const m=e.match(/([A-Za-zÀ-ÿ]+)\.$/);
 if(m&&PACING_ABBR.has(m[1].toLowerCase()))return false;
 if(/(^|[^A-Za-zÀ-ÿ])[A-ZÀ-Þ]\.$/.test(e))return false;
 return true;
}
function tokenize(text){
 const chapters=[];const tokens=[];let paraNext=false,sentenceStart=true,prevW=null;
 for(const rawLine of String(text).replace(/[\uFEFF\u200B\u200C\u200D\u2060]/g,'').split(/\r?\n/)){ // strip ZW first: JS \s treats BOM as whitespace
  const m=rawLine.trim().match(/^\[\[CHAPTER:\s*(.+?)\]\]$/i);
  if(m){chapters.push({title:m[1],index:tokens.length});if(tokens.length)tokens[tokens.length-1].para=true;paraNext=true;sentenceStart=true;continue}
  if(!rawLine.trim()){if(tokens.length)tokens[tokens.length-1].para=true;paraNext=true;continue}
  for(const raw of rawLine.trim().split(/\s+/)){
   const parts=splitToken(raw);
   parts.forEach((part,pi)=>{
    const last=pi===parts.length-1;
    const paraStart=paraNext&&pi===0&&tokens.length>0;
    tokens.push({w:part.w,para:false,paraStart,sentenceStart:sentenceStart&&pi===0,compoundPart:part.compound,chapter:chapters.length-1});
    if(last){paraNext=false;sentenceStart=sentenceEndWord(part.w)||paraStart;prevW=part.w}
   });
  }
 }
 return{tokens,chapters};
}
function dwellMs(tok,wpm,resume){
 const w=tok.w;
 let punct=1;
 if(/[.!?]["'”’)]?$/.test(w))punct=2.2;
 else if(/[,;:]["'”’)]?$/.test(w)||(/[\u2014\u2013-]$/.test(w)&&!tok.compoundPart))punct=1.5;
 const letters=letterCount(w);
 const length=letters>7?1+Math.min(.84,(letters-7)*.12):1; // +12%/letter over 7, cap +84% (11=1.48, 12=1.60, 14+=1.84)
 const core=w.replace(/^[^A-Za-zÀ-ÿ]+/,'');
 const coreLetters=(core.match(/[A-Za-zÀ-ÿ]/g)||[]).length;
 const plain=!/([.!?,;:\u2014\u2013-])["'”’)]?$/.test(w);
 const bare=core.replace(/[^A-Za-zÀ-ÿ']+$/,'').toLowerCase();
 let mult;
 if(coreLetters>=2&&/^[A-ZÀ-Þ]/.test(core)&&core===core.toUpperCase()&&!/[a-zà-ÿ]/.test(core))
  mult=Math.max(punct,1.10*length); // acronym, non-stacking
 else if(!tok.sentenceStart&&/^[A-ZÀ-Þ][a-zà-ÿ]/.test(core)&&coreLetters>=2)
  mult=Math.max(punct,1.15*length); // proper noun, non-stacking ("'Yes,"=1.5, "McCarthy."=2.2)
 else if(tok.sentenceStart&&!tok.compoundPart&&plain&&/^[A-ZÀ-Þ][a-zà-ÿ]/.test(core)&&coreLetters>=2&&!COMMON_WORDS.has(bare))
  mult=1.10*length; // name-like sentence opener, plain only
 else mult=punct*length;
 if(tok.para)mult=Math.max(mult,2.8); // last word before a paragraph break
 if(resume)mult=Math.max(mult,2);
 return 60000/wpm*mult;
}
// pacing-pure-end
// chapter-card-pure-start
// Phone chapter marquee (v26), matching firmware v1.5.22: on reading
// into a chapter start, and on play from a chapter start, the numbered
// title scrolls in, holds/scrolls across, exits; 3.0-6.5s by length
// (2800 + 35ms/char, clamped). First word then gets full dwell.
function chapterCardDurationMs(numberedTitle){
 return Math.max(3000,Math.min(6500,2800+35*String(numberedTitle||'').length));
}
function chapterStartAt(chapters,idx){
 for(let i=0;i<(chapters||[]).length;i++)
  if(chapters[i].index===idx&&String(chapters[i].title||'').trim())return i;
 return -1;
}
function chapterCardTitle(chapters,i){return (i+1)+'. '+chapters[i].title}
// chapter-card-pure-end
// Listen mode (v12): Web Speech system voice reads sentence-sized
// chunks while RSVP follows. iOS gives no reliable word timestamps, so
// position inside a chunk is estimated from elapsed time and corrected
// by boundary events when the browser provides them. Own-voice audio
// (desktop-generated, privately synced) will replace this fallback;
// no voice data ever lives in this public repo.
// speech-chunk-pure-start
function speechChunkFrom(toks,start){
 if(!toks.length||start>=toks.length)return{start,end:start-1,text:'',offsets:[]};
 let end=start,text='',offsets=[];
 while(end<toks.length){
  const t=toks[end];
  const sep=end===start?'':(t.paraStart?' ':/[-\u2014\u2013]$/.test(toks[end-1].w)?'':' ');
  if(end>start&&t.chapter!==toks[start].chapter)break; // chapter marquee between chunks
  if(end>start&&(text.length+sep.length+t.w.length>220||end-start>=42))break;
  offsets.push(text.length+sep.length);text+=sep+t.w;
  const sentenceEnd=/[.!?]["'”’)]?$/.test(t.w);
  end++;
  if(sentenceEnd||t.para)break;
 }
 return{start,end:end-1,text:text.trim(),offsets};
}
// speech-chunk-pure-end
let voiceOn=store.get('voiceOn',false),voiceRate=store.get('voiceRate',1),voiceURI=store.get('voiceURI','');
let speechSession=0,speechTimer=null,speechBoundaryIdx=-1;
const synth=()=>('speechSynthesis'in window)?window.speechSynthesis:null;
function pickVoice(){
 const s=synth();if(!s)return null;
 const vs=s.getVoices();if(!vs.length)return null;
 return vs.find(v=>v.voiceURI===voiceURI)||vs.find(v=>v.default&&/^en/i.test(v.lang))||vs.find(v=>/^en[-_]US/i.test(v.lang))||vs.find(v=>/^en/i.test(v.lang))||vs[0];
}
function populateVoices(){
 const sel=$('voiceSelect');if(!sel)return;
 const s=synth();
 if(!s){sel.innerHTML='<option>Speech not supported in this browser</option>';sel.disabled=true;$('testVoice').disabled=true;return}
 const vs=s.getVoices().filter(v=>/^en/i.test(v.lang));
 const list=vs.length?vs:s.getVoices();
 sel.innerHTML='';
 const def=document.createElement('option');def.value='';def.textContent='System default voice';sel.appendChild(def);
 for(const v of list){const o=document.createElement('option');o.value=v.voiceURI;o.textContent=v.name+' ('+v.lang+')'+(v.localService?'':' · online');sel.appendChild(o)}
 sel.value=[...sel.options].some(o=>o.value===voiceURI)?voiceURI:'';
}
function syncListenUI(){
 const b=$('listenBtn');if(!b)return;
 const supported=!!synth();
 b.disabled=!supported;
 b.textContent=!supported?'🔊 Listen: unavailable':voiceOn?'🔊 Listen: on':'🔊 Listen: off';
 b.classList.toggle('on',voiceOn&&supported);
 b.setAttribute('aria-pressed',String(voiceOn&&supported));
 $('voiceRate').value=String(voiceRate);
 if(!supported)$('voiceStatus').textContent='This browser has no speech synthesis.';
}
function stopSpeech(){
 speechSession++;clearInterval(speechTimer);speechTimer=null;speechBoundaryIdx=-1;
 const s=synth();if(s)s.cancel();
}
function speechAdvanceTo(target){
 target=Math.max(idx,Math.min(target,tokens.length-1));
 while(idx<target){idx++;readTimes.push(readAccum+(readStart?performance.now()-readStart:0))}
 renderWord();if(idx%20===0)savePos();
}
function speakChunk(start,session){
 if(session!==speechSession||!playing||!voiceOn)return;
 if(chapterCardBypass!==start&&chapterStartAt(chapters,start)>=0){
  startChapterCard(()=>{chapterCardBypass=start;if(voiceOn)speakChunk(start,session);else{resumeBeat=true;nextAt=0;schedule()}});return}
 if(start>=tokens.length){idx=tokens.length-1;pause();renderWord();savePos();reachedEnd();return}
 idx=start;renderWord();
 const chunk=speechChunkFrom(tokens,start);
 if(!chunk.text){speakChunk(start+1,session);return}
 const u=new SpeechSynthesisUtterance(chunk.text);
 const v=pickVoice();if(v){u.voice=v;u.lang=v.lang}else u.lang='en-US';
 u.rate=voiceRate;u.pitch=1;
 speechBoundaryIdx=-1;
 const words=chunk.end-chunk.start+1;
 // ~165 wpm at rate 1 for typical system voices; sentence-final
 // pause allowance included. Boundary events override when present.
 const estMs=Math.max(700,words/(165*voiceRate)*60000+300);
 const t0=performance.now();
 clearInterval(speechTimer);
 speechTimer=setInterval(()=>{
  if(session!==speechSession||!playing){clearInterval(speechTimer);return}
  const s=synth();if(s&&s.paused&&s.speaking)s.resume(); // iOS stall guard
  const frac=Math.min(1,(performance.now()-t0)/estMs);
  const est=chunk.start+Math.floor(frac*words);
  speechAdvanceTo(Math.max(est,Math.min(speechBoundaryIdx,chunk.end)));
 },200);
 u.onboundary=e=>{
  if(session!==speechSession||e.charIndex==null)return;
  let k=0;while(k+1<chunk.offsets.length&&chunk.offsets[k+1]<=e.charIndex)k++;
  speechBoundaryIdx=chunk.start+k;
 };
 u.onend=()=>{
  if(session!==speechSession||!playing)return;
  clearInterval(speechTimer);
  if(chunk.end>=tokens.length-1){idx=tokens.length-1;pause();renderWord();savePos();reachedEnd();return}
  idx=chunk.end+1;renderWord();savePos();
  speakChunk(idx,session);
 };
 u.onerror=e=>{
  if(session!==speechSession||e.error==='interrupted'||e.error==='canceled')return;
  $('voiceStatus').textContent='Speech stopped ('+(e.error||'error')+'). Tap play to retry, or turn Listen off.';
  pause();
 };
 $('voiceStatus').textContent='Reading aloud'+(v?' · '+v.name:'')+' · '+voiceRate+'×';
 synth().speak(u);
}
function startSpeech(){
 if(!synth()){$('voiceStatus').textContent='Speech unavailable here — silent RSVP.';schedule();return}
 stopSpeech();const session=speechSession;
 speakChunk(idx,session);
}
function restartSpeechIfPlaying(){if(playing&&voiceOn)startSpeech()}
// Quote clips: walk back from the current token, summing dwell at the
// current WPM, until the requested window is covered. Works the same
// playing or paused (paused: the equivalent tokens before/at position).
// Then round both ends out to the nearest sentence boundaries (v15):
// start back to its sentence's start, end forward to its sentence's
// end (past the current position if needed to finish that sentence).
// Paragraph starts and chapter changes are boundaries too, so a clip
// never expands across them. Expansion is capped at 60 tokens a side;
// hitting the cap (pathological no-punctuation text) keeps the
// original boundary on that side.
// clip-range-pure-start
const SENT_ABBR=new Set('dr mr mrs ms mx prof hon rev fr sr jr st mt vs viz cf ca approx appt dept est fig figs vol pp ed al jan feb mar apr jun jul aug sep sept oct nov dec'.split(' '));
function isSentenceEnd(tok){
 const w=String((tok&&tok.w)||tok||'').replace(/["'”’)\]}»]+$/,'');
 if(/[!?]$/.test(w))return true;
 if(!/\.$/.test(w))return false; // incl. decimals like 3.5
 const core=w.replace(/^[^A-Za-zÀ-ÿ]+/,'');
 if(/^[A-ZÀ-Þ]\.$/.test(core))return false; // initial: J.
 if(/^([A-Za-z]\.){2,}$/.test(core))return false; // U.S. e.g. i.e. a.m.
 if(/^[A-Za-z]+\.[A-Za-z]\.$/.test(core))return false; // Ph.D. Ed.D.
 return !SENT_ABBR.has(core.slice(0,-1).toLowerCase());
}
function clipStartBoundary(toks,i){return i<=0||!!toks[i].paraStart||toks[i].chapter!==toks[i-1].chapter||isSentenceEnd(toks[i-1])}
function clipEndBoundary(toks,i){return i>=toks.length-1||isSentenceEnd(toks[i])||!!toks[i+1].paraStart||toks[i+1].chapter!==toks[i].chapter}
function roundClipToSentences(toks,start,end){
 let s=start;while(!clipStartBoundary(toks,s)&&start-s<60)s--;
 if(!clipStartBoundary(toks,s))s=start;
 let e=end;while(!clipEndBoundary(toks,e)&&e-end<60)e++;
 if(!clipEndBoundary(toks,e))e=end;
 return{start:s,end:e};
}
function clipRange(toks,endIdx,seconds,wpm){
 if(!toks.length)return{start:0,end:-1,text:''};
 let end=Math.max(0,Math.min(endIdx,toks.length-1));let start=end,acc=0;
 while(start>0&&acc<seconds*1000){acc+=dwellMs(toks[start],wpm,false);if(acc>=seconds*1000)break;start--}
 ({start,end}=roundClipToSentences(toks,start,end));
 let text='';
 for(let i=start;i<=end;i++){
  if(i>start)text+=toks[i].paraStart?'\n\n':(/[-\u2014\u2013]$/.test(toks[i-1].w)?'':' ');
  text+=toks[i].w;
 }
 return{start,end,text:text.trim()};
}
// clip-range-pure-end
// Journal comments (v16): each comment is its own timestamped record.
// Schema (shared with the extension + relay):
//   entry.comments: [{id,text,at,updatedAt}] sorted by at ascending
//   entry.commentsDeleted: [{id,deletedAt}] tombstones
//   entry.commentary: DERIVED — comment texts joined "\n\n", cap 5000
// Legacy entries (no comments array, non-empty commentary) migrate to
// one deterministic comment so every client derives the same id.
// journal-comments-pure-start
function stableHash(s){
 s=String(s==null?'':s);
 let h=5381;for(let i=0;i<s.length;i++)h=((h*33)^s.charCodeAt(i))>>>0;
 let h2=52711;for(let i=s.length-1;i>=0;i--)h2=((h2*31)^s.charCodeAt(i))>>>0;
 return h.toString(36)+h2.toString(36);
}
function validDateMs(v){const t=Date.parse(v);return Number.isFinite(t)?t:null}
function isoOr(v,fallback){const t=validDateMs(v);return t==null?fallback:new Date(t).toISOString()}
function deriveCommentary(comments){return comments.map(c=>c.text).join('\n\n').slice(0,5000)}
function normalizeEntryComments(entry){
 const e=(entry&&typeof entry==='object')?entry:{};
 const entryAt=validDateMs(e.at),entryUpdated=validDateMs(e.updatedAt);
 const fallbackAt=new Date(entryAt!=null?entryAt:(entryUpdated!=null?entryUpdated:0)).toISOString();
 // Tombstones: dedupe by id (latest deletedAt wins), sorted for stability.
 const tomb=new Map();
 for(const d of Array.isArray(e.commentsDeleted)?e.commentsDeleted:[]){
  if(!d||typeof d!=='object'||!d.id)continue;
  const id=String(d.id),deletedAt=isoOr(d.deletedAt,fallbackAt);
  if(!tomb.has(id)||deletedAt>tomb.get(id).deletedAt)tomb.set(id,{id,deletedAt});
 }
 const commentsDeleted=[...tomb.values()].sort((a,b)=>a.deletedAt.localeCompare(b.deletedAt)||a.id.localeCompare(b.id));
 let comments=[];
 if(Array.isArray(e.comments)){
  const byId=new Map();
  for(const c of e.comments){
   if(!c||typeof c!=='object'||!c.id||typeof c.text!=='string'||!c.text.trim())continue;
   const id=String(c.id);if(tomb.has(id))continue;
   const at=isoOr(c.at,fallbackAt);
   let updatedAt=isoOr(c.updatedAt,at);if(updatedAt<at)updatedAt=at;
   const comment={id,text:c.text.trim(),at,updatedAt};
   if(!byId.has(id)||updatedAt>=byId.get(id).updatedAt)byId.set(id,comment);
  }
  comments=[...byId.values()];
 }else if(typeof e.commentary==='string'&&e.commentary.trim()){
  const id='c-legacy-'+stableHash(e.id);
  if(!tomb.has(id)){
   // at/updatedAt = max(entry.at, entry.updatedAt if its year > 2001)
   const upd=(entryUpdated!=null&&new Date(entryUpdated).getUTCFullYear()>2001)?entryUpdated:null;
   const t=Math.max(entryAt!=null?entryAt:-Infinity,upd!=null?upd:-Infinity);
   const at=new Date(Number.isFinite(t)?t:0).toISOString();
   comments=[{id,text:e.commentary.trim(),at,updatedAt:at}];
  }
 }
 comments.sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
 return{...e,comments,commentsDeleted,commentary:deriveCommentary(comments)};
}
function normalizeQuoteList(list){return(Array.isArray(list)?list:[]).filter(x=>x&&typeof x==='object').map(normalizeEntryComments)}
function newCommentId(nowMs){return 'c-'+nowMs.toString(36)+'-'+(Math.random().toString(36).slice(2)+'000000').slice(0,6)}
function commentNow(now){const t=now==null?Date.now():(now instanceof Date?now.getTime():validDateMs(now));return Number.isFinite(t)?t:Date.now()}
function addCommentTo(entry,text,now){
 const e=normalizeEntryComments(entry),clean=String(text||'').trim();
 if(!clean)return e;
 const t=commentNow(now),at=new Date(t).toISOString();
 const comments=[...e.comments,{id:newCommentId(t),text:clean,at,updatedAt:at}]
  .sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
 return{...e,comments,commentary:deriveCommentary(comments),updatedAt:at};
}
function editCommentIn(entry,commentId,text,now){
 const e=normalizeEntryComments(entry),clean=String(text||'').trim();
 if(!clean||!e.comments.some(c=>c.id===commentId))return e;
 const at=new Date(commentNow(now)).toISOString();
 const comments=e.comments.map(c=>c.id===commentId?{...c,text:clean,updatedAt:at}:c);
 return{...e,comments,commentary:deriveCommentary(comments),updatedAt:at};
}
function deleteCommentFrom(entry,commentId,now){
 const e=normalizeEntryComments(entry);
 if(!e.comments.some(c=>c.id===commentId))return e;
 const deletedAt=new Date(commentNow(now)).toISOString();
 const comments=e.comments.filter(c=>c.id!==commentId);
 const commentsDeleted=[...e.commentsDeleted.filter(d=>d.id!==commentId),{id:commentId,deletedAt}]
  .sort((a,b)=>a.deletedAt.localeCompare(b.deletedAt)||a.id.localeCompare(b.id));
 return{...e,comments,commentsDeleted,commentary:deriveCommentary(comments),updatedAt:deletedAt};
}
// journal-comments-pure-end
function commentTimeLabel(c){
 const at=new Date(c.at),label=isNaN(at)?String(c.at||''):at.toLocaleString();
 return label+(c.updatedAt&&c.updatedAt!==c.at?' · edited '+new Date(c.updatedAt).toLocaleString():'');
}
function quoteToMarkdown(raw){
 const q=normalizeEntryComments(raw);
 const meta=[q.title,q.author&&q.author!=='Unknown'?q.author:'',q.chapter||'',q.url||'',new Date(q.at).toLocaleString(),q.pct!=null?q.pct+'%':'',q.wpm?q.wpm+' wpm':'',q.seconds?'clip '+q.seconds+'s':''].filter(Boolean).join(' · ');
 const comments=q.comments.map(c=>'\n\nComment · '+commentTimeLabel(c)+':\n'+c.text).join('');
 return String(q.text||'').split(/\n\n+/).map(p=>'> '+p).join('\n>\n')+comments+'\n\n— '+meta+((q.tags&&q.tags.length)?' · '+q.tags.map(t=>'#'+t).join(' '):'');
}
function quotesToMarkdown(list){return '# Speed Reader Quotes\n\n'+normalizeQuoteList(list).map(quoteToMarkdown).join('\n\n---\n\n')+'\n'}
function quotesToText(list){return normalizeQuoteList(list).map(q=>'"'+q.text+'"'+q.comments.map(c=>'\n\nComment · '+commentTimeLabel(c)+':\n'+c.text).join('')+'\n— '+[q.title,q.author&&q.author!=='Unknown'?q.author:'',q.chapter||'',new Date(q.at).toLocaleString(),(q.tags&&q.tags.length)?q.tags.map(t=>'#'+t).join(' '):''].filter(Boolean).join(', ')).join('\n\n')+'\n'}
// State
let localBooks=[],remoteBooks=[],queued=[],storedTexts=[],remotePositions={},remoteMeta={},indexUpdated=null,sort=store.get('sort','newest'),tagFilter=null,statusFilter=store.get('statusFilter','all');
if(!['newest','recent','author','title'].includes(sort))sort='newest';
if(!['all','unread','reading','completed'].includes(statusFilter))statusFilter='all';
// v25: per-book meta cache (status/addedAt), merged LWW with the relay
// registry on every sync; writes apply locally first, then POST, and
// queue in pendingStatusWrites when offline/no token.
let localMeta=store.get('bookMeta',{});
const deviceSendStatus={}; // bookId -> {state:'sending'|'sent'|'error',text}; kept across library re-renders
let cur=null,tokens=[],chapters=[],idx=0,playing=false,timer=null,nextAt=0,resumeBeat=false,backSeq=0,lastBack=0;
let chapterCard=null,chapterCardBypass=-1; // {chapter,remaining,startedAt,timer,anim,onDone}
let wpm=store.get('wpm',350),readTimes=[],readStart=null,readAccum=0;
function authorOf(b){if(b.author)return b.author;const m=(b.title||'').match(/^(.+?)\s+-\s+(.+)$/);return m?m[1]:'Unknown'}
function applyTheme(){document.body.classList.toggle('dark',store.get('theme','auto')==='dark'||(store.get('theme','auto')==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches))}
$('themeBtn').onclick=()=>{const t=store.get('theme','auto');store.set('theme',t==='dark'?'light':'dark');applyTheme()};applyTheme();
function show(v){for(const id of['libraryView','readerView','settingsView','quotesView'])$(id).hidden=id!==v;document.body.classList.toggle('reader-mode',v==='readerView');if(v!=='readerView')document.body.classList.remove('playing')}
$('settingsBtn').onclick=()=>show('settingsView');$('settingsBack').onclick=()=>show('libraryView');
$('quotesBtn').onclick=()=>{renderQuotes();show('quotesView')};
$('readerQuotesBtn').onclick=()=>{pause();renderQuotes();show('quotesView')};
$('quotesBack').onclick=()=>show(cur?'readerView':'libraryView');
$('backBtn').onclick=()=>{pause();savePos();show('libraryView');renderLibrary()};
async function relay(params){const token=store.get('token','');if(!token)throw new Error('no token');const r=await fetch(RELAY+'?'+new URLSearchParams({...params,token}));const j=await r.json();if(!j.ok)throw new Error(j.error||'relay error');return j}
// POST as text/plain: a JSON content-type would trigger a CORS preflight
// Apps Script can't answer; the relay parses the body as JSON regardless.
async function relayPost(body){const token=store.get('token','');if(!token)throw new Error('no token');const r=await fetch(RELAY,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({...body,token}),keepalive:true});const j=await r.json();if(!j.ok)throw new Error(j.error||'relay error');return j}
const normTitle=t=>String(t||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
// A hardware book's text is downloadable iff the relay retained a copy
// (queued since 2026-12-12, acked with bookId, or pushed via storeText),
// matched by exact bookId or normalized title.
function hasStoredText(b){return storedTexts.some(t=>t.bookId===b.id||normTitle(t.title)===normTitle(b.title))}

// Own-voice audio (v21): private MP3 segments in Drive via relay
// audioList/audioChunk (token-auth). Click downloads in 4MB chunks,
// caches blob in IndexedDB for offline car/plane playback, resumes.
const AUDIO_LABELS={
 'berkeley-segment1.mp3':'Berkeley 1 · Preface–Introduction §7 · 8:58',
 'berkeley-segment2.mp3':'Berkeley 2 · Introduction §8–Part I §10 · 43:47',
 'berkeley-segment2-1.5x.mp3':'Berkeley 2 · Introduction §8–Part I §10 · 29:11',
 'berkeley-segment3.mp3':'Berkeley 3 · Part I §11–52 · 44:27',
 'berkeley-segment3-1.5x.mp3':'Berkeley 3 · Part I §11–52 · 29:38',
 'berkeley-segment4.mp3':'Berkeley 4 · Part I §53–91',
 'berkeley-segment4-1.5x.mp3':'Berkeley 4 · Part I §53–91',
 'berkeley-segment5.mp3':'Berkeley 5 · Part I §92–130',
 'berkeley-segment5-1.5x.mp3':'Berkeley 5 · Part I §92–130',
 'berkeley-segment6.mp3':'Berkeley 6 · Part I §131–156',
 'berkeley-segment6-1.5x.mp3':'Berkeley 6 · Part I §131–156',
 'berkeley-gielgud-first30.mp3':'Berkeley · Gielgud-style · Preface–Introduction §18 · 27:03',
 'berkeley-attenborough-first30.mp3':'Berkeley · David-style · Preface–Introduction §16 · 31:01',
 'berkeley-attenborough-intro17-part1-12.mp3':'Berkeley · David-style · Introduction §17–Part I §12 · 29:34',
 'berkeley-attenborough-preface-part1-12.mp3':'Berkeley · David-style · Preface–Part I §12 · 60:36'};
let audioFiles=[];
async function audioDbPut(v){const db=await idb();return new Promise((res,rej)=>{const t=db.transaction('audio','readwrite');t.objectStore('audio').put(v);t.oncomplete=res;t.onerror=()=>rej(t.error)})}
async function audioDbGet(name){const db=await idb();return new Promise((res,rej)=>{const q=db.transaction('audio').objectStore('audio').get(name);q.onsuccess=()=>res(q.result||null);q.onerror=()=>rej(q.error)})}
async function syncAudio(){
 const box=$('audioList');if(!box)return;
 if(!store.get('token','')){box.innerHTML='<p class="muted">Add relay token in Settings to load private audio.</p>';return}
 try{const j=await relay({action:'audioList'});audioFiles=j.audio||[];renderAudio()}
 catch(e){box.innerHTML='<p class="muted">Audio sync failed: '+e.message+'</p>'}
}
function renderAudio(){
 const box=$('audioList');box.innerHTML='';
 if(!audioFiles.length){box.innerHTML='<p class="muted">No audio segments yet.</p>';return}
 const groups={};
 for(const f of audioFiles){
  const m=f.name.match(/^(.*?segment\d+)(-1\.5x)?\.mp3$/i);
  const key=m?m[1]:f.name;
  (groups[key]=groups[key]||[]).push(f);
 }
 for(const key of Object.keys(groups).sort()){
  const files=groups[key].sort((a,b)=>a.name.localeCompare(b.name));
  const d=document.createElement('div');d.className='book audioBook';
  const title=(AUDIO_LABELS[files[0].name]||files[0].name).replace(/ · [\d:]+$/,'');
  const voice=/gielgud/i.test(files[0].name)?'Gielgud-style synthetic voice':/attenborough/i.test(files[0].name)?'David-style synthetic voice':'Own voice';
  d.innerHTML='<h3></h3><div class="muted">'+voice+' · tap speed to download/cache &amp; play</div><div class="bookActions"></div><p class="audioStatus muted" aria-live="polite"></p>';
  d.querySelector('h3').textContent=title;
  const actions=d.querySelector('.bookActions'),status=d.querySelector('.audioStatus');
  for(const f of files){
   const speed=/1\.5x/.test(f.name)?'1.5×':'1×';
   const btn=document.createElement('button');btn.type='button';btn.className='deviceBtn';
   btn.textContent='▶ '+speed+' · '+Math.round(f.bytes/1048576)+' MB';
   btn.onclick=()=>playAudioFile(f,btn,status);
   actions.appendChild(btn);
  }
  box.appendChild(d);
 }
}
async function playAudioFile(f,btn,status){
 const player=$('audioPlayer');
 try{
  btn.disabled=true;
  let rec=await audioDbGet(f.name).catch(()=>null);
  if(!rec||!rec.blob||rec.bytes!==f.bytes){
   const parts=[];const CH=4194304;
   for(let off=0;off<f.bytes;off+=CH){
    status.textContent='Downloading '+Math.round(100*off/f.bytes)+'% …';
    const j=await relay({action:'audioChunk',id:f.id,offset:off,length:CH});
    const bin=atob(j.data);const arr=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
    parts.push(arr);
   }
   const blob=new Blob(parts,{type:'audio/mpeg'});
   rec={name:f.name,bytes:f.bytes,blob};
   await audioDbPut(rec).catch(()=>{});
   status.textContent='Cached on this phone for offline playback.';
  }else status.textContent='Playing cached copy (offline-ready).';
  if(player.dataset.url)URL.revokeObjectURL(player.dataset.url);
  const url=URL.createObjectURL(rec.blob);
  player.dataset.url=url;player.dataset.name=f.name;player.src=url;
  player.hidden=false;
  const saved=store.get('audioPos.'+f.name,0);
  player.onloadedmetadata=()=>{if(saved>5&&saved<player.duration-10)player.currentTime=saved};
  await player.play();
 }catch(e){status.textContent='Audio failed: '+e.message}
 finally{btn.disabled=false}
}

async function syncLibrary(){
 if(!store.get('token','')){$('status').textContent='Local books only. Add relay token in Settings to sync library.';return}
 $('status').textContent='Syncing…';
 try{const lib=await relay({action:'library'});remoteBooks=(lib.index&&lib.index.items)||[];
  storedTexts=lib.texts||[];remotePositions=lib.positions||{};remoteMeta=lib.bookMeta||{};indexUpdated=lib.index&&lib.index.updated;
  for(const[id,m]of Object.entries(remoteMeta))localMeta[id]=libMergeMeta(localMeta[id],m);
  store.set('bookMeta',localMeta);flushStatusWrites();
  const q=await relay({action:'list'});queued=(q.items||[]).filter(i=>i.type!=='command');
  const dl=remoteBooks.filter(hasStoredText).length;
  $('status').textContent=`Synced ${remoteBooks.length} library books (${dl} downloadable) · ${queued.length} queued texts.`;
 }catch(e){$('status').textContent='Sync failed: '+e.message}
 renderLibrary();syncAudio();
}
function allBooks(){
 const localIds=new Set(localBooks.map(b=>b.id));
 const local=localBooks.map(b=>{const rb=remoteBooks.find(x=>x.id===b.id||normTitle(x.title)===normTitle(b.title));return{...b,onDevice:!!rb,deviceBookId:rb?rb.id:null}});
 const remote=remoteBooks.filter(b=>!localIds.has(b.id)&&!local.some(x=>x.deviceBookId===b.id)).map(b=>({...b,remote:true,onDevice:true,deviceBookId:b.id}));
 const q=queued.filter(i=>!localIds.has('queue:'+i.id)).map(i=>({id:'queue:'+i.id,queueId:i.id,title:i.title,tags:i.tags||[],added:i.created,queued:true}));
 // Completed books the reader index currently omits stay visible (the
 // relay registry is durable; omission must not erase a finished book).
 const known=new Set([...local,...q,...remote].flatMap(b=>[b.id,b.deviceBookId].filter(Boolean)));
 const ghosts=Object.entries(remoteMeta)
  .filter(([id,m])=>m&&m.status==='completed'&&m.title&&!known.has(id))
  .map(([id,m])=>({id,title:m.title,tags:[],added:m.addedAt,remote:true,onDevice:false,deviceBookId:id,registryOnly:true}));
 return[...local,...q,...remote,...ghosts];
}
async function sendToReader(b,btn,status){
 const deviceId=b.deviceBookId||b.id;const prior=deviceSendStatus[deviceId];
 if(prior&&prior.state==='sending')return;
 deviceSendStatus[deviceId]={state:'sending',text:'Sending to reader…'};
 btn.disabled=true;btn.textContent='Sending…';status.className='deviceStatus sending';status.textContent=deviceSendStatus[deviceId].text;
 try{
  await relayPost({action:'command',cmd:'open',bookId:deviceId,chapter:-1});
  deviceSendStatus[deviceId]={state:'sent',text:'✓ Sent — wake reader or Menu → Check queue now'};
 }catch(e){
  deviceSendStatus[deviceId]={state:'error',text:'Failed: '+e.message};
 }
 // Update this exact row in place: no scroll-to-top status hunt. If the
 // list re-rendered meanwhile, deviceSendStatus repaints it there too.
 const done=deviceSendStatus[deviceId];
 btn.disabled=false;btn.textContent=done.state==='sent'?'Sent ✓ — send again':'Open on reader';
 status.className='deviceStatus '+done.state;status.textContent=done.text;
}
// v25 enrichment: attach meta/status/dates/progress to a raw book record
// in the shared-core convention, without mutating the source record.
function enrichBook(b){
 const canon=b.deviceBookId||b.id;
 const meta=libMergeMeta(libMergeMeta(localMeta[b.id],localMeta[canon]),
   libMergeMeta(remoteMeta[canon],b.meta));
 const pos=store.get('pos.'+b.id,null),posC=canon!==b.id?store.get('pos.'+canon,null):null;
 const rp=remotePositions[canon]||remotePositions[b.id];
 let pct=b.percent||0,posMs=0;
 const localBest=[pos,posC].filter(x=>x&&x.total).sort((x,y)=>(y.at||0)-(x.at||0))[0];
 if(localBest){pct=Math.round(100*localBest.idx/localBest.total);posMs=localBest.at||0}
 if(rp&&Date.parse(rp.updated)>posMs){pct=Math.round(rp.pct);posMs=Date.parse(rp.updated)||0}
 else if(rp&&!localBest&&!(b.percent>0)){pct=Math.round(rp.pct);posMs=Date.parse(rp.updated)||0}
 const status=libDeriveStatus(meta,pct,posMs);
 const addedAt=libEarliestIso([meta&&meta.addedAt,b.addedAt,b.added,libDailyDateIso(b.title)]);
 const lastReadAt=libLatestIso([meta&&meta.lastReadAt,pct>0?posMs:null]);
 return{...b,canonId:canon,meta,pct,status,addedAt,lastReadAt,words:b.words||0,
  author:authorOf(b)!=='Unknown'?authorOf(b):(b.author||'')};
}
function libraryEntries(){return libGroupBooks(allBooks().map(enrichBook))}
// Manual mark / reached-end auto-complete. Optimistic local merge first
// (works offline), then relay POST; failures queue for the next sync.
// Group completion writes only the final-part copies (callers pass them).
async function setBookStatus(books,status,source){
 const now=new Date().toISOString(),ids=[];
 for(const b of books){const id=b.canonId||b.deviceBookId||b.id;ids.push(id);
  if(b.id!==id)ids.push(b.id);
  for(const k of new Set([id,b.id]))
   localMeta[k]=libMergeMeta(localMeta[k],{title:b.title,status,
    completedAt:status==='completed'?now:null,statusUpdatedAt:now,
    statusSource:source,addedAt:b.addedAt||b.added||null});}
 store.set('bookMeta',localMeta);renderLibrary();
 if(!store.get('token',''))return;
 try{const j=await relayPost({action:'setStatus',bookIds:[...new Set(ids)],
   status,source,updatedAt:now,title:books[0]&&books[0].title});
  if(j.bookMeta)for(const[id,m]of Object.entries(j.bookMeta))localMeta[id]=libMergeMeta(localMeta[id],m);
  store.set('bookMeta',localMeta);
 }catch(e){const pend=store.get('pendingStatusWrites',[]);
  pend.push({bookIds:[...new Set(ids)],status,source,updatedAt:now,
   title:books[0]&&books[0].title});store.set('pendingStatusWrites',pend)}
}
async function flushStatusWrites(){
 const pend=store.get('pendingStatusWrites',[]);
 if(!pend.length||!store.get('token',''))return;
 const keep=[];
 for(const w of pend){try{await relayPost({action:'setStatus',...w})}catch(e){keep.push(w)}}
 store.set('pendingStatusWrites',keep);
}
// Reached the end of the open text (RSVP or Listen). Auto-complete only
// a standalone or the FINAL part; finishing Part 1 of 3 just notes it.
function reachedEnd(){
 if(!cur)return;
 const curEnriched=enrichBook({...cur,deviceBookId:(allBooks().find(b=>b.id===cur.id)||{}).deviceBookId});
 if(curEnriched.status==='completed')return;
 if(libIsFinalPart(cur,allBooks())){setBookStatus([curEnriched],'completed','reached-end');
  $('clipStatus').textContent='✓ Finished — marked completed.'}
 else{const p=libParsePart(cur.title);
  $('clipStatus').textContent='Part '+(p?p.part:'')+' finished — continue with the next part from the Library.'}
}
function renderLibrary(){
 document.querySelectorAll('#sortSeg button').forEach(b=>b.classList.toggle('on',b.dataset.sort===sort));
 document.querySelectorAll('#statusSeg button').forEach(b=>b.classList.toggle('on',b.dataset.status===statusFilter));
 const entries=libraryEntries();
 const tags=[...new Set(entries.flatMap(e=>e.tags||[]))].sort();
 $('chips').innerHTML='';const mk=(label,val)=>{const c=document.createElement('button');c.className='chip'+(tagFilter===val?' on':'');c.textContent=label;c.onclick=()=>{tagFilter=val;renderLibrary()};$('chips').appendChild(c)};
 mk('All tags',null);tags.forEach(t=>mk(t,t));
 const q=$('search').value.toLowerCase();
 let list=libFilterEntries(entries,statusFilter).filter(e=>
  (!tagFilter||(e.tags||[]).includes(tagFilter))&&
  (!q||(e.title+' '+e.author+' '+(e.tags||[]).join(' ')+' '+
   e.parts.map(p=>p.book.title).join(' ')).toLowerCase().includes(q)));
 list=libSortEntries(list,sort);
 $('books').innerHTML=list.length?'':'<p class="muted">No books match. Clear the search/filter, or paste/upload a text below.</p>';
 for(const e of list){const d=document.createElement('div');d.className='book';
  const cont=e.continueBook;
  d.innerHTML=`<h3></h3><div class="muted"></div>`;
  const h=d.querySelector('h3');
  if(e.status==='completed'){const ck=document.createElement('span');ck.className='doneCheck';ck.textContent='✓ ';h.appendChild(ck)}
  h.appendChild(document.createTextNode(e.title));
  d.querySelector('.muted').textContent=[
   e.author&&e.title.indexOf(e.author)!==0?e.author:'',
   (e.tags||[]).join(', '),
   e.isGroup?e.totalParts+' parts':'',
   e.status==='completed'?'completed':e.pct?e.pct+'% read':e.status,
   sort==='newest'&&e.addedAt?'added '+e.addedAt.slice(0,10):'',
   sort==='recent'&&e.lastReadAt?'read '+e.lastReadAt.slice(0,10):'',
   cont.queued?'queued — tap to download':cont.registryOnly?'completed (not in reader index now)':cont.remote?(hasStoredText(cont)?'tap card to read on phone':'on hardware reader (phone text not in relay yet)'):'downloaded'
  ].filter(Boolean).join(' · ');
  if(e.isGroup){const parts=document.createElement('div');parts.className='parts';
   for(const p of e.parts){const b=document.createElement('button');b.type='button';b.className='partRow';
    b.textContent=(p.book.status==='completed'?'✓ ':'')+'Part '+p.part+
     (p.copy>1?' (copy '+p.copy+')':'')+
     (p.book.pct&&p.book.status!=='completed'?' · '+p.book.pct+'%':'');
    b.onclick=ev=>{ev.stopPropagation();openBook(p.book)};parts.appendChild(b)}
   d.appendChild(parts)}
  const actions=document.createElement('div');actions.className='bookActions';
  if(cont.onDevice){
   const btn=document.createElement('button');btn.type='button';btn.className='deviceBtn';
   const status=document.createElement('span');status.setAttribute('aria-live','polite');
   const saved=deviceSendStatus[cont.deviceBookId||cont.id];
   btn.disabled=!!saved&&saved.state==='sending';
   btn.textContent=saved&&saved.state==='sending'?'Sending…':saved&&saved.state==='sent'?'Sent ✓ — send again':
    e.isGroup&&e.status!=='completed'?'Continue Part '+e.continuePart+' on reader':'Open on reader';
   status.className='deviceStatus'+(saved?' '+saved.state:'');
   status.textContent=saved?saved.text:'';
   btn.onclick=ev=>{ev.stopPropagation();sendToReader(cont,btn,status)};
   actions.append(btn,status);
  }
  const mark=document.createElement('button');mark.type='button';mark.className='markBtn';
  mark.textContent=e.status==='completed'?'Mark unread':'Mark completed';
  mark.onclick=ev=>{ev.stopPropagation();
   setBookStatus(e.finalBooks,e.status==='completed'?'unread':'completed','manual')};
  actions.appendChild(mark);d.appendChild(actions);
  d.onclick=()=>openBook(cont);$('books').appendChild(d)}
}
document.querySelectorAll('#sortSeg button').forEach(b=>b.onclick=()=>{sort=b.dataset.sort;store.set('sort',sort);renderLibrary()});
document.querySelectorAll('#statusSeg button').forEach(b=>b.onclick=()=>{statusFilter=b.dataset.status;store.set('statusFilter',statusFilter);renderLibrary()});
$('search').oninput=renderLibrary;
async function openBook(b){
 cancelChapterCard();
 if(playing)pause();else stopSpeech();
 let book=b;
 if(b.remote){
  if(!hasStoredText(b)){alert('This book lives on the hardware reader and its text is not in the relay yet. Re-queue it via the extension (queued texts are now retained in the relay), or paste/upload the text here — either way it becomes downloadable and position-synced.');return}
  $('status').textContent='Downloading from relay…';
  try{const j=await relay({action:'bookText',bookId:b.id,title:b.title});
   // Store under the hardware bookId so positions key matches the reader.
   book={id:b.id,title:j.title||b.title,text:j.text,tags:j.tags&&j.tags.length?j.tags:(b.tags||[]),added:b.added||new Date().toISOString()};
   await dbPut(book);localBooks=await dbAll();
  }catch(e){$('status').textContent='Download failed: '+e.message;return}
 }
 if(b.queued){$('status').textContent='Downloading…';const j=await relay({action:'get',id:b.queueId});
  book={id:'queue:'+b.queueId,title:j.title,text:j.text,tags:j.tags||[],added:new Date().toISOString()};await dbPut(book);localBooks=await dbAll();
  // Backfill the relay's retained copy (covers items queued before
  // queue-time retention shipped); best-effort.
  relayPost({action:'storeText',bookId:book.id,title:book.title,text:book.text,tags:book.tags,source:'pwa'}).catch(()=>{})}
 cur=book;const parsed=tokenize(book.text||'');tokens=parsed.tokens;chapters=parsed.chapters;
 await refreshRemotePosition(book.id); // v20: fresh LWW pull before resolving place
 idx=resolvePos(book);
 readTimes=[];readAccum=0;$('bookTitle').textContent=book.title;$('chapterList').hidden=true;show('readerView');syncPlayUI();renderWord();renderChapters();
}
// Last-writer-wins across: this device, relay position record, and the
// hardware index percent (timestamped by the last index sync).
function resolvePos(book){
 const cands=[];
 const local=store.get('pos.'+book.id,null);
 if(local&&local.total)cands.push({at:local.at||0,idx:local.total===tokens.length?local.idx:Math.round(local.idx/local.total*tokens.length)});
 const rp=remotePositions[book.id];
 if(rp)cands.push({at:Date.parse(rp.updated)||0,idx:rp.total===tokens.length?rp.idx:Math.round((rp.pct||0)/100*tokens.length)});
 const rb=remoteBooks.find(x=>x.id===book.id);
 if(rb&&rb.percent>0&&indexUpdated)cands.push({at:Date.parse(indexUpdated)||0,idx:Math.round(rb.percent/100*tokens.length)});
 if(!cands.length)return 0;
 cands.sort((a,b)=>b.at-a.at);
 return Math.max(0,Math.min(cands[0].idx,tokens.length-1));
}
// v20 position sync: pull the relay's record for one book (reader pushes
// there too now) so resolvePos/apply use fresh LWW data, not the last
// library sync. Best-effort: offline keeps the cached record.
async function refreshRemotePosition(bookId){
 if(!store.get('token',''))return null;
 try{const j=await relay({action:'position',bookId});
  if(j.position)remotePositions[bookId]=j.position;else delete remotePositions[bookId];
  return j.position||null}catch(e){return null}
}
// If the relay (e.g. hardware reader) wrote a newer place for the open book
// and we are paused, move to it. Local copy keeps the remote timestamp so
// it is never re-pushed as a newer write.
async function applyRemoteIfNewer(){
 if(!cur||playing)return;
 const rp=await refreshRemotePosition(cur.id);if(!rp||playing)return;
 const local=store.get('pos.'+cur.id,null);
 if(Date.parse(rp.updated)<=(local?local.at||0:0))return;
 cancelChapterCard();
 idx=Math.max(0,Math.min(rp.total===tokens.length?rp.idx:Math.round((rp.pct||0)/100*tokens.length),tokens.length-1));
 store.set('pos.'+cur.id,{idx,total:tokens.length,at:Date.parse(rp.updated)||Date.now()});
 renderWord();
}
let posPushTimer=null;
function savePos(){if(!cur)return;const at=Date.now();store.set('pos.'+cur.id,{idx,total:tokens.length,at});
 if(!store.get('token',''))return;
 // v20: capture the write now; the debounced push must not pick up a
 // different book/idx if the user moves on before the timer fires.
 const snap={bookId:cur.id,idx,total:tokens.length,at};
 clearTimeout(posPushTimer);
 posPushTimer=setTimeout(()=>{
  relayPost({action:'position',bookId:snap.bookId,idx:snap.idx,total:snap.total,
   pct:snap.total?100*snap.idx/snap.total:0,updated:snap.at,source:'pwa'})
   .then(j=>{if(j.position)remotePositions[snap.bookId]=j.position}).catch(()=>{})},1500)}
function measured(){const now=readAccum+(playing&&readStart?performance.now()-readStart:0);const win=readTimes.filter(t=>now-t<=60000);if(now<5000||win.length<5)return null;const span=Math.min(now,60000);return Math.round(win.length/(span/60000))}
function renderWord(){
 const t=tokens[idx];if(!t){$('wPre').textContent='';$('wOrp').textContent='THE END';$('wPost').textContent='';return}
 const oi=orpIndex(t.w);$('wPre').textContent=t.w.slice(0,oi);$('wOrp').textContent=t.w[oi]||'';$('wPost').textContent=t.w.slice(oi+1);
 layoutWord();
 const pct=tokens.length?Math.round(100*idx/tokens.length):0;$('bar').style.width=pct+'%';
 const left=tokens.length-idx,m=measured();
 $('meta').textContent=`${pct}% · ${left.toLocaleString()} words left · ~${Math.ceil(left/(m||wpm))} min · ${wpm} set${m?' · '+m+' actual':''}`;
 $('chapterTitle').textContent=t.chapter>=0&&chapters[t.chapter]?chapters[t.chapter].title:'';
 $('wpmLabel').textContent=wpm+' wpm';$('wpm').value=wpm;
}

function layoutWord(){
 const stage=$('stage'),word=$('word');if(!stage||!word)return;
 const W=stage.clientWidth,H=stage.clientHeight;if(!W||H<40){requestAnimationFrame(()=>layoutWord());return}
 const focal=W*0.38;
 let fs=Math.max(28,Math.min(120,H*0.52,W*0.22,H/1.28)); // v7: bigger base, long words shrink below
 word.style.fontSize=fs+'px';word.style.transform='translateY(-50%)';
 const pre=$('wPre').offsetWidth,orp=$('wOrp').offsetWidth,post=$('wPost').offsetWidth;
 const needL=pre+orp/2,needR=post+orp/2;
 const scale=Math.min(1,(focal-8)/Math.max(1,needL),(W-focal-8)/Math.max(1,needR));
 if(scale<1){fs=Math.max(14,Math.floor(fs*scale));word.style.fontSize=fs+'px'}
 stage.style.setProperty('--guideOff',Math.round(fs*0.72+10)+'px');
 const pre2=$('wPre').offsetWidth,orp2=$('wOrp').offsetWidth;
 word.style.transform=`translate(${Math.round(focal-(pre2+orp2/2))}px,-50%)`;
}
window.addEventListener('resize',()=>{if(!$('readerView').hidden)layoutWord()});
window.addEventListener('orientationchange',()=>{[50,150,350,700].forEach(ms=>setTimeout(layoutWord,ms))});
if(window.visualViewport)visualViewport.addEventListener('resize',()=>{if(!$('readerView').hidden)layoutWord()});
function schedule(){
 if(!playing)return;const now=performance.now();if(!nextAt)nextAt=now;
 const d=dwellMs(tokens[idx],wpm,resumeBeat);resumeBeat=false;nextAt+=d;
 const floor=letterCount(tokens[idx].w)>=8?.9:.6;let delay=nextAt-now;if(delay<d*floor){nextAt=now+d*floor;delay=nextAt-now} // catch-up floor: 8+ letter words keep >=90% nominal visible dwell
 timer=setTimeout(()=>{readTimes.push(readAccum+(performance.now()-readStart));idx++;if(idx>=tokens.length){idx=tokens.length-1;pause();renderWord();savePos();reachedEnd();return}renderWord();if(idx%20===0)savePos();
  if(chapterStartAt(chapters,idx)>=0){startChapterCard(()=>{resumeBeat=true;nextAt=0;chapterCardBypass=idx;if(voiceOn)startSpeech();else schedule()});return}
  schedule()},Math.max(0,delay));
}
// Minimal reader: while playing only word+focal ticks, clip rail and
// the play/pause icon show; pausing reveals all chrome/controls.
function syncPlayUI(){document.body.classList.toggle('playing',playing);const b=$('playBtn');b.textContent=playing?'⏸':'▶';b.setAttribute('aria-label',playing?'Pause':'Play');requestAnimationFrame(()=>layoutWord())}
// Chapter marquee card: shown instead of the word while it runs; idx
// stays on the chapter's first word, which then gets its full dwell
// (resumeBeat). Pause freezes remaining time + animation; seek/jump/
// open cancels. onDone resumes RSVP schedule or speech chunk.
function startChapterCard(onDone){
 const ci=chapterStartAt(chapters,idx);if(ci<0){onDone&&onDone();return}
 cancelChapterCard();
 const title=chapterCardTitle(chapters,ci);
 chapterCard={chapter:ci,idx,remaining:chapterCardDurationMs(title),startedAt:0,timer:null,anim:null,onDone};
 const card=$('chapterCard'),label=$('ccLabel'),titleEl=$('ccTitle');
 if(card){label.textContent='CHAPTER '+(ci+1);titleEl.textContent=title;card.hidden=false;
  document.body.classList.add('chapter-card-on');
  const stage=$('stage'),W=stage?stage.clientWidth:0;
  const reduced=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  card.classList.toggle('static',!!reduced||!W);
  if(!reduced&&W&&titleEl.animate){
   const tw=titleEl.scrollWidth||titleEl.offsetWidth||W;
   const holdA=tw<=W?(W-tw)/2:0,holdB=tw<=W?(W-tw)/2:W-tw;
   chapterCard.anim=titleEl.animate([
    {transform:`translateX(${W}px)`,offset:0},
    {transform:`translateX(${holdA}px)`,offset:.22},
    {transform:`translateX(${holdB}px)`,offset:.78},
    {transform:`translateX(${-tw}px)`,offset:1}],
    {duration:chapterCard.remaining,easing:'linear',fill:'forwards'});
  }}
 resumeChapterCardTimer();
}
function resumeChapterCardTimer(){
 if(!chapterCard)return;
 chapterCard.startedAt=performance.now();
 if(chapterCard.anim&&chapterCard.anim.play)chapterCard.anim.play();
 clearTimeout(chapterCard.timer);
 chapterCard.timer=setTimeout(finishChapterCard,chapterCard.remaining);
}
function freezeChapterCard(){
 if(!chapterCard||!chapterCard.startedAt)return;
 chapterCard.remaining=Math.max(0,chapterCard.remaining-(performance.now()-chapterCard.startedAt));
 chapterCard.startedAt=0;clearTimeout(chapterCard.timer);
 if(chapterCard.anim&&chapterCard.anim.pause)chapterCard.anim.pause();
}
function hideChapterCard(){
 const card=$('chapterCard');if(card)card.hidden=true;
 document.body.classList.remove('chapter-card-on');
}
function finishChapterCard(){
 if(!chapterCard)return;
 const done=chapterCard.onDone;chapterCard=null;hideChapterCard();
 if(playing&&done)done();
}
function cancelChapterCard(){
 if(chapterCard){clearTimeout(chapterCard.timer);
  if(chapterCard.anim&&chapterCard.anim.cancel)chapterCard.anim.cancel();chapterCard=null}
 chapterCardBypass=-1;hideChapterCard();
}
function play(){if(playing||!tokens.length)return;playing=true;resumeBeat=true;readStart=performance.now();nextAt=0;$('chapterList').hidden=true;syncPlayUI();
 if(chapterCard&&chapterCard.idx===idx){chapterCard.onDone=()=>{resumeBeat=true;nextAt=0;chapterCardBypass=idx;if(voiceOn)startSpeech();else schedule()};resumeChapterCardTimer();return} // paused mid-card: remaining time, fresh resume (speech session may have been stopped by pause)
 if(chapterStartAt(chapters,idx)>=0){startChapterCard(()=>{resumeBeat=true;nextAt=0;chapterCardBypass=idx;if(voiceOn)startSpeech();else schedule()});return}
 if(voiceOn)startSpeech();else schedule()}
function pause(){stopSpeech();freezeChapterCard();if(!playing){syncPlayUI();return}playing=false;clearTimeout(timer);if(readStart)readAccum+=performance.now()-readStart;readStart=null;syncPlayUI();savePos();renderWord()}
$('playBtn').onclick=()=>playing?pause():play();
$('listenBtn').onclick=()=>{
 voiceOn=!voiceOn;store.set('voiceOn',voiceOn);syncListenUI();
 if(!playing){$('voiceStatus').textContent=voiceOn?'Listen on — tap play and it reads from here.':'';return}
 if(chapterCard){/* card onDone resumes in the new mode */}
 else if(voiceOn){clearTimeout(timer);startSpeech()}
 else{stopSpeech();nextAt=0;$('voiceStatus').textContent='';schedule()}
};
$('voiceRate').onchange=e=>{voiceRate=+e.target.value;store.set('voiceRate',voiceRate);syncListenUI();restartSpeechIfPlaying()};
$('voiceSelect').onchange=e=>{voiceURI=e.target.value;store.set('voiceURI',voiceURI);restartSpeechIfPlaying()};
$('testVoice').onclick=()=>{
 const s=synth();if(!s)return;
 if(playing)pause();else stopSpeech();
 const u=new SpeechSynthesisUtterance('This is the listen voice. It reads from wherever you left off, and the word on screen follows along.');
 const v=pickVoice();if(v){u.voice=v;u.lang=v.lang}
 u.rate=voiceRate;s.speak(u);
};
if(synth()){populateVoices();synth().onvoiceschanged=populateVoices}
syncListenUI();
// Quotes journal: localStorage + relay sync (unified with web extension
// highlights and hardware reader clips). Merge by id; deletions tombstoned.
// Normalize (and persist migration) on every local read, so legacy
// entries gain comments[]/commentsDeleted[]/derived commentary before
// render, search, export, or sync — without bumping entry updatedAt.
const getQuotes=()=>{
 const raw=store.get('quotes',[]),list=normalizeQuoteList(raw);
 if(JSON.stringify(list)!==JSON.stringify(raw))store.set('quotes',list);
 return list;
};
let quotesSyncing=false;
async function syncQuotes(){
 if(quotesSyncing||!store.get('token',''))return;quotesSyncing=true;
 try{
  const deleted=store.get('quotesDeleted',[]);
  const r=await relayPost({action:'syncQuotes',quotes:getQuotes(),deleted});
  if(Array.isArray(r.quotes))store.set('quotes',normalizeQuoteList(r.quotes));
  if(Array.isArray(r.deleted))store.set('quotesDeleted',r.deleted);
  if(!$('quotesView').hidden)renderQuotes(true);
 }catch(e){/* offline: local journal still works */}
 quotesSyncing=false;
}
function clipQuote(seconds){
 if(!cur||!tokens.length)return;
 const c=clipRange(tokens,idx,seconds,wpm);if(!c.text)return;
 const t=tokens[idx];
 const q={id:'q'+Date.now(),text:c.text,title:cur.title,author:authorOf(cur),
  chapter:t&&t.chapter>=0&&chapters[t.chapter]?chapters[t.chapter].title:'',
  at:new Date().toISOString(),pct:tokens.length?Math.round(100*idx/tokens.length):0,
  wpm,seconds,bookId:cur.id,idx,comments:[],commentsDeleted:[],commentary:'',tags:[],updatedAt:new Date().toISOString()};
 const list=getQuotes();list.unshift(q);store.set('quotes',list);syncQuotes();
 $('clipStatus').textContent=`Saved ${seconds}s clip (${c.end-c.start+1} words) to Quotes ✓`;
 const btn=$(seconds===10?'clip10':'clip30'),label=btn.innerHTML;btn.innerHTML='✓ Saved';
 setTimeout(()=>{$('clipStatus').textContent='';btn.innerHTML=label},1600);
}
$('clip10').onclick=()=>clipQuote(10);
$('clip30').onclick=()=>clipQuote(30);
async function shareText(title,text,copyOnly){
 if(!copyOnly&&navigator.share){try{await navigator.share({title,text});return}catch(e){if(e.name==='AbortError')return}}
 try{await navigator.clipboard.writeText(text);$('quotesStatus').textContent='Copied to clipboard ✓'}catch(e){$('quotesStatus').textContent='Copy failed — use Export instead'}
}
function download(name,text,type){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)}
function quoteTags(q){return Array.isArray(q.tags)?q.tags:[]}
const isQuestion=q=>quoteTags(q).some(t=>t.toLowerCase()==='discussion question')||String(q.source||'').startsWith('discussion');
let journalKind='all';
function fillQuoteFilters(){
 const all=getQuotes();
 const fill=(id,vals,label)=>{const sel=$(id);if(!sel)return;const cur=sel.value;
  sel.innerHTML='';const o=document.createElement('option');o.value='';o.textContent=label;sel.appendChild(o);
  for(const v of vals){const op=document.createElement('option');op.value=v;op.textContent=v;sel.appendChild(op)}
  sel.value=vals.includes(cur)?cur:''};
 fill('quoteTitleFilter',[...new Set(all.map(x=>x.title).filter(Boolean))].sort(),'All titles');
 fill('quoteTagFilter',[...new Set(all.flatMap(quoteTags))].sort(),'All tags');
}
function filteredQuotes(){
 const q=($('quoteSearch').value||'').toLowerCase();
 const title=$('quoteTitleFilter')?$('quoteTitleFilter').value:'';
 const tag=$('quoteTagFilter')?$('quoteTagFilter').value:'';
 return getQuotes().slice().sort((a,b)=>String(b.at||'').localeCompare(String(a.at||'')))
  .filter(x=>(journalKind==='all'||(journalKind==='questions')===isQuestion(x))&&(!title||x.title===title)&&(!tag||quoteTags(x).includes(tag))&&
   (!q||(x.text+' '+x.title+' '+(x.author||'')+' '+(x.chapter||'')+' '+(x.url||'')+' '+(x.commentary||'')+' '+x.comments.map(c=>c.text).join(' ')+' '+quoteTags(x).join(' ')).toLowerCase().includes(q)));
}
function persistQuoteEntry(edited,status){
 store.set('quotes',getQuotes().map(y=>y.id===edited.id?edited:y));
 syncQuotes();renderQuotes(true);
 if(status)$('quotesStatus').textContent=status;
}
function saveQuoteEdit(x,text,tagsRaw){
 const clean=text.trim();if(!clean){$('quotesStatus').textContent='Quote text cannot be empty.';return false}
 // Text/tags only — comments are edited separately, per comment.
 // Re-read the freshest local copy so a sync meanwhile isn't clobbered.
 const cur=getQuotes().find(y=>y.id===x.id)||x;
 const edited={...normalizeEntryComments(cur),text:clean,
  tags:[...new Set(tagsRaw.split(',').map(t=>t.trim()).filter(Boolean))].slice(0,12),
  updatedAt:new Date().toISOString()};
 persistQuoteEntry(edited,'Quote updated ✓ (syncs to extension)');
 return true;
}
function renderQuotes(fromSync){
 if(!fromSync)syncQuotes();
 // Preserve unsaved add-comment drafts across sync re-renders.
 const drafts={};
 document.querySelectorAll('#quoteList .quote[data-entry-id]').forEach(el=>{
  const ta=el.querySelector('.qaddcomment textarea');
  if(ta&&ta.value)drafts[el.dataset.entryId]=ta.value;
 });
 fillQuoteFilters();
 const list=filteredQuotes();
 $('quotesStatus').textContent=getQuotes().length?`${list.length} of ${getQuotes().length} journal entries`:'No journal entries yet — clip while reading or add a discussion question.';
 $('quoteList').innerHTML='';
 let lastDate='';
 for(const x of list){
  const date=String(x.at||'').slice(0,10)||'Unknown date';
  if(date!==lastDate){lastDate=date;const h=document.createElement('h3');h.className='qdate';h.dataset.date=date;h.textContent=date;$('quoteList').appendChild(h)}
  const d=document.createElement('div');d.className='book quote';d.dataset.date=date;d.dataset.entryId=x.id;d.style.cursor='default';
  d.innerHTML='<blockquote></blockquote><div class="qcomments"></div><div class="muted qmeta"></div><div class="row"><button data-a="edit">Edit</button><button data-a="copy">Copy</button><button data-a="share">Share</button><button data-a="del">Delete</button></div><div class="qaddcomment"><textarea rows="2" placeholder="Add a comment…" aria-label="Add a comment"></textarea><div class="row"><button data-a="addcomment" class="primary">Add comment</button></div></div><div class="qedit" hidden><textarea data-f="text" rows="5" aria-label="Quote text (trim/edit)"></textarea><button data-a="keep">Keep selection (trim)</button><input data-f="tags" placeholder="Tags, comma-separated" aria-label="Tags"><div class="row"><button data-a="save" class="primary">Save edit</button><button data-a="cancel">Cancel</button></div></div>';
  d.querySelector('blockquote').textContent=x.text;
  const fresh=()=>getQuotes().find(y=>y.id===x.id);
  const commentsEl=d.querySelector('.qcomments');
  for(const c of x.comments){
   const cd=document.createElement('div');cd.className='qcomment';
   cd.innerHTML='<div class="qcommentText"></div><div class="muted qcommentMeta"></div><div class="row qcommentActions"><button data-ca="edit">Edit comment</button><button data-ca="del">Delete comment</button></div><div class="qcommentEdit" hidden><textarea rows="3" aria-label="Edit comment"></textarea><div class="row"><button data-ca="save" class="primary">Save comment</button><button data-ca="cancel">Cancel</button></div></div>';
   cd.querySelector('.qcommentText').textContent=c.text;
   cd.querySelector('.qcommentMeta').textContent=commentTimeLabel(c);
   const ced=cd.querySelector('.qcommentEdit'),cta=ced.querySelector('textarea');
   cd.querySelector('[data-ca=edit]').onclick=()=>{ced.hidden=!ced.hidden;if(!ced.hidden){cta.value=c.text;cta.focus()}};
   cd.querySelector('[data-ca=cancel]').onclick=()=>{ced.hidden=true};
   cd.querySelector('[data-ca=save]').onclick=()=>{
    if(!cta.value.trim()){$('quotesStatus').textContent='Comment cannot be empty — use Delete comment to remove it.';return}
    const cur=fresh();if(!cur){renderQuotes(true);$('quotesStatus').textContent='That entry is no longer in the journal.';return}
    persistQuoteEntry(editCommentIn(cur,c.id,cta.value),'Comment updated ✓ (syncs to extension)');
   };
   cd.querySelector('[data-ca=del]').onclick=()=>{
    if(!confirm('Delete this comment?'))return;
    const cur=fresh();if(!cur){renderQuotes(true);$('quotesStatus').textContent='That entry is no longer in the journal.';return}
    persistQuoteEntry(deleteCommentFrom(cur,c.id),'Comment deleted ✓ (syncs to extension)');
   };
   commentsEl.appendChild(cd);
  }
  d.querySelector('.qmeta').textContent=[isQuestion(x)?'❓ Discussion question':'',x.title,x.author&&x.author!=='Unknown'?x.author:'',x.chapter||'',x.url||'',new Date(x.at).toLocaleString(),x.pct!=null?x.pct+'%':'',x.wpm?x.wpm+' wpm':'',quoteTags(x).map(t=>'#'+t).join(' ')].filter(Boolean).join(' · ');
  const addTa=d.querySelector('.qaddcomment textarea');
  if(drafts[x.id])addTa.value=drafts[x.id];
  d.querySelector('[data-a=addcomment]').onclick=()=>{
   if(!addTa.value.trim()){$('quotesStatus').textContent='Write a comment first.';addTa.focus();return}
   const cur=fresh();if(!cur){renderQuotes(true);$('quotesStatus').textContent='That entry is no longer in the journal.';return}
   const text=addTa.value;addTa.value=''; // clear so draft-restore doesn't resurrect it
   persistQuoteEntry(addCommentTo(cur,text),'Comment added ✓ (syncs to extension)');
  };
  d.querySelector('[data-a=copy]').onclick=()=>shareText(x.title,quoteToMarkdown(x),true);
  d.querySelector('[data-a=share]').onclick=()=>shareText(x.title,quoteToMarkdown(x));
  d.querySelector('[data-a=del]').onclick=()=>{if(confirm('Delete this quote?')){store.set('quotes',getQuotes().filter(y=>y.id!==x.id));const del=store.get('quotesDeleted',[]);del.push({id:x.id});store.set('quotesDeleted',del);syncQuotes();renderQuotes(true)}};
  const ed=d.querySelector('.qedit');
  d.querySelector('[data-a=edit]').onclick=()=>{ed.hidden=!ed.hidden;
   ed.querySelector('[data-f=text]').value=x.text;
   ed.querySelector('[data-f=tags]').value=quoteTags(x).join(', ')};
  d.querySelector('[data-a=keep]').onclick=()=>{const ta=ed.querySelector('[data-f=text]');
   const sel=ta.value.slice(ta.selectionStart,ta.selectionEnd).trim();
   if(sel)ta.value=sel;else $('quotesStatus').textContent='Select the part to keep first.'};
  d.querySelector('[data-a=cancel]').onclick=()=>{ed.hidden=true};
  d.querySelector('[data-a=save]').onclick=()=>saveQuoteEdit(x,
   ed.querySelector('[data-f=text]').value,
   ed.querySelector('[data-f=tags]').value);
  $('quoteList').appendChild(d)}
}
document.querySelectorAll('#journalKind button').forEach(b=>b.onclick=()=>{journalKind=b.dataset.kind;document.querySelectorAll('#journalKind button').forEach(x=>x.classList.toggle('on',x===b));renderQuotes(true)});
$('dqAdd').onclick=()=>{const text=$('dqText').value.trim();if(!text){$('quotesStatus').textContent='Write a question first.';return}
 const tags=[...new Set(['Discussion Question',...$('dqTags').value.split(',').map(t=>t.trim()).filter(Boolean)])].slice(0,12);
 const now=new Date().toISOString();const note=$('dqCommentary').value.trim();
 // Initial notes/answer becomes the first timestamped comment.
 const comments=note?[{id:newCommentId(Date.now()),text:note,at:now,updatedAt:now}]:[];
 const q={id:'dq'+Date.now().toString(36)+Math.random().toString(36).slice(2,7),text,title:$('dqTitle').value.trim(),author:'',chapter:'',url:'',source:'discussion',at:now,pct:null,wpm:null,seconds:null,bookId:'',comments,commentsDeleted:[],commentary:deriveCommentary(comments),tags,updatedAt:now};
 const list=getQuotes();list.unshift(q);store.set('quotes',list);syncQuotes();journalKind='questions';document.querySelectorAll('#journalKind button').forEach(x=>x.classList.toggle('on',x.dataset.kind==='questions'));$('dqText').value='';$('dqCommentary').value='';renderQuotes(true);$('quotesStatus').textContent='Discussion question added ✓ (syncs to extension)'};
$('quoteSearch').oninput=()=>renderQuotes(true);
$('quoteTitleFilter').onchange=()=>renderQuotes(true);
$('quoteTagFilter').onchange=()=>renderQuotes(true);
$('quoteJump').onclick=()=>{const date=$('quoteDate').value;
 if(!date){$('quotesStatus').textContent='Pick a date first.';return}
 const t=[...document.querySelectorAll('#quoteList [data-date]')].find(el=>el.dataset.date<=date);
 if(t){t.scrollIntoView({block:'start'});$('quotesStatus').textContent='Jumped to '+t.dataset.date}
 else $('quotesStatus').textContent='No quotes saved on or before that date (in the current filter).'};
$('exportMd').onclick=()=>download('speed-reader-quotes.md',quotesToMarkdown(getQuotes()),'text/markdown');
$('exportTxt').onclick=()=>download('speed-reader-quotes.txt',quotesToText(getQuotes()),'text/plain');
$('shareQuotes').onclick=()=>shareText('Speed Reader Quotes',quotesToMarkdown(getQuotes()));
$('copyQuotes').onclick=async()=>{try{await navigator.clipboard.writeText(quotesToMarkdown(getQuotes()));$('quotesStatus').textContent='All quotes copied ✓'}catch(e){$('quotesStatus').textContent='Copy failed — use Export'}};
function setWpm(v){wpm=Math.min(1000,Math.max(100,v));store.set('wpm',wpm);readTimes=[];readAccum=playing?0:readAccum;if(playing)readStart=performance.now();renderWord()}
$('wpm').oninput=e=>setWpm(+e.target.value);$('slower').onclick=()=>setWpm(wpm-25);$('faster').onclick=()=>setWpm(wpm+25);
function seekSeconds(sec){cancelChapterCard();const words=Math.round(sec*(voiceOn?165*voiceRate:wpm)/60);idx=Math.min(tokens.length-1,Math.max(0,idx+words));nextAt=0;renderWord();savePos();restartSpeechIfPlaying()}
// gestures: swipe seek; while playing, tap left/right edge of stage
// -25/+25 WPM (outer 28% each side), tap center pauses. Paused: tap resumes.
let tx=0,ty=0,tt=0,wpmToastTimer=null;
function showWpmToast(delta,before){
 const t=$('wpmToast');if(!t)return;
 t.textContent=wpm===before?`${wpm} wpm · ${delta<0?'min':'max'}`:`${delta>0?'+':'−'}25 · ${wpm} wpm`;
 t.classList.add('show');clearTimeout(wpmToastTimer);
 wpmToastTimer=setTimeout(()=>t.classList.remove('show'),900);
}
function stageTap(clientX){
 if(!playing){play();return}
 const r=$('stage').getBoundingClientRect(),rel=r.width?(clientX-r.left)/r.width:.5;
 if(rel<.28||rel>.72){
  if(voiceOn){ // tap edges step voice speed while listening
   const rates=[0.75,0.9,1,1.15,1.3,1.5,1.75];
   let i=rates.indexOf(voiceRate);if(i<0)i=2;
   i=Math.max(0,Math.min(rates.length-1,i+(rel<.28?-1:1)));
   voiceRate=rates[i];store.set('voiceRate',voiceRate);syncListenUI();restartSpeechIfPlaying();
   const t=$('wpmToast');t.textContent='🔊 '+voiceRate+'×';t.classList.add('show');
   clearTimeout(wpmToastTimer);wpmToastTimer=setTimeout(()=>t.classList.remove('show'),900);
  }else{const delta=rel<.28?-25:25,before=wpm;setWpm(wpm+delta);showWpmToast(delta,before)}
 }
 else pause();
}
$('stage').addEventListener('touchstart',e=>{tx=e.touches[0].clientX;ty=e.touches[0].clientY;tt=Date.now()},{passive:true});
$('stage').addEventListener('touchend',e=>{const dx=e.changedTouches[0].clientX-tx,dy=e.changedTouches[0].clientY-ty;
 if(Math.abs(dx)>50&&Math.abs(dx)>Math.abs(dy)){if(dx>0){const now=Date.now();backSeq=(now-lastBack<2000)?backSeq+1:0;lastBack=now;seekSeconds(backSeq===0?-10:-30)}else{backSeq=0;seekSeconds(60)}}
 else if(Date.now()-tt<400&&Math.abs(dx)<30&&Math.abs(dy)<30){stageTap(e.changedTouches[0].clientX)}},{passive:true});
$('stage').addEventListener('click',e=>{if(!('ontouchstart'in window))stageTap(e.clientX)});
let armedChapter=-1,armedTimer=null,undoIdx=null;
function renderChapters(){$('chapterList').innerHTML='';armedChapter=-1;chapters.forEach((c,i)=>{const b=document.createElement('button');b.className='chap';b.textContent=(i+1)+'. '+c.title;b.onclick=()=>{
 if(armedChapter!==i){armedChapter=i;renderChapterArm();clearTimeout(armedTimer);armedTimer=setTimeout(()=>{armedChapter=-1;renderChapterArm()},3000);return}
 clearTimeout(armedTimer);armedChapter=-1;undoIdx=idx;cancelChapterCard();pause();$('chapterList').hidden=true;idx=c.index;renderWord();savePos();renderChapterArm();
 $('clipStatus').innerHTML='Chapter opened. <button id="undoChapter">Undo — back to previous place</button>';
 $('undoChapter').onclick=()=>{if(undoIdx!=null){cancelChapterCard();idx=undoIdx;undoIdx=null;renderWord();savePos();$('clipStatus').textContent=''}};
};$('chapterList').appendChild(b)})}
function renderChapterArm(){[...$('chapterList').children].forEach((b,i)=>{const c=chapters[i];if(!c)return;b.textContent=(armedChapter===i?'Tap again to open: ':'')+(i+1)+'. '+c.title;b.classList.toggle('armed',armedChapter===i)})}
$('chaptersBtn').onclick=()=>{const l=$('chapterList');l.hidden=!l.hidden;if(!l.hidden)l.scrollIntoView({behavior:'smooth'})};
async function addLocal(title,text){
 title=title||'Untitled';
 const hash=stableHash(text)+':'+text.length;
 const dup=localBooks.find(b=>normTitle(b.title)===normTitle(title)&&
  (b.hash||(stableHash(b.text||'')+':'+(b.text||'').length))===hash);
 if(dup){$('status').textContent='Already in library: '+dup.title+' (exact duplicate not added).';openBook(dup);return}
 const book={id:'local:'+Date.now(),title,text,tags:['Local'],added:new Date().toISOString(),hash};await dbPut(book);localBooks=await dbAll();
 // Push to the relay so the text is downloadable elsewhere and matches
 // the hardware book by title; best-effort, only with a token set.
 if(store.get('token',''))relayPost({action:'storeText',bookId:book.id,title:book.title,text,tags:book.tags,source:'pwa'}).then(()=>syncLibrary()).catch(()=>{});
 openBook(book)}
$('addPaste').onclick=()=>{if($('pasteText').value.trim())addLocal($('pasteTitle').value.trim(),$('pasteText').value)};
$('fileInput').onchange=async e=>{const f=e.target.files[0];if(f)addLocal(f.name.replace(/\.txt$/i,''),await f.text())};
$('saveToken').onclick=async()=>{store.set('token',$('tokenInput').value.trim());show('libraryView');await syncLibrary()};
$('clearToken').onclick=()=>{store.set('token','');$('tokenInput').value='';remoteBooks=[];queued=[];storedTexts=[];remotePositions={};remoteMeta={};renderLibrary()};
document.addEventListener('visibilitychange',()=>{if(document.hidden){pause();savePos()}else{syncLibrary();applyRemoteIfNewer()}});
(async()=>{const ap=$('audioPlayer');if(ap){ap.addEventListener('timeupdate',()=>{if(ap.dataset.name&&Math.floor(ap.currentTime)%5===0)store.set('audioPos.'+ap.dataset.name,ap.currentTime)});ap.addEventListener('pause',()=>{if(ap.dataset.name)store.set('audioPos.'+ap.dataset.name,ap.currentTime)})}for(const id of['appVersion','versionLine']){const e=$(id);if(e)e.textContent='Speed Reader '+APP_VERSION}getQuotes();localBooks=await dbAll();renderLibrary();syncLibrary();
 if('serviceWorker'in navigator){
  let refreshing=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(refreshing||sessionStorage.getItem('sr.swReloaded')===APP_VERSION)return;
    refreshing=true;sessionStorage.setItem('sr.swReloaded',APP_VERSION);location.reload();
  });
  navigator.serviceWorker.register('sw.js',{updateViaCache:'none'}).then(reg=>{
    reg.update().catch(()=>{});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)reg.update().catch(()=>{})});
    setInterval(()=>reg.update().catch(()=>{}),60000);
  }).catch(()=>{});
 }
})();
