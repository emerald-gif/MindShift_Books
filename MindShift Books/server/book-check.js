// server/book-check.js — rule-based check of a book PDF for the admin review screen. No AI.
// It measures what can be measured. It cannot judge writing quality, safety or who owns the work.
async function checkBook(buffer, title) {
  const done = items => ({ score: items.reduce((t, i) => t + i.got, 0), items, checkedAt: Date.now() });
  let pages;
  try {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    pages = (await extractText(pdf, { mergePages: false })).text;
  } catch (e) {
    return done([{ label: 'PDF opens', got: 0, max: 100, note: 'The file is damaged or locked with a password.' }]);
  }
  const clean = pages.map(p => String(p || '').replace(/\s+/g, ' ').trim());
  const words = clean.map(p => p ? p.split(' ').length : 0);
  const n = clean.length, total = words.reduce((a, b) => a + b, 0);
  const readable = words.filter(w => w >= 30).length / (n || 1);
  const blank = words.map((w, i) => (w < 3 ? i + 1 : 0)).filter(Boolean);
  const seen = new Set(), repeated = [];
  clean.forEach((p, i) => { if (words[i] < 30) return; const k = p.toLowerCase().replace(/\d+/g, ''); if (seen.has(k)) repeated.push(i + 1); else seen.add(k); });
  const norm = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const titleFound = !!norm(title) && norm(clean.slice(0, 5).join(' ')).includes(norm(title));
  const lorem = clean.map((p, i) => (/lorem ipsum|\[insert[^\]]*\]/i.test(p) ? i + 1 : 0)).filter(Boolean);
  const list = a => a.slice(0, 8).join(', ') + (a.length > 8 ? '…' : '');
  const item = (label, max, got, note) => ({ label, max, got, note });
  return done([
    item('Length in pages', 20, n >= 20 ? 20 : n >= 10 ? 12 : n >= 5 ? 6 : 0, `${n} pages`),
    item('Amount of writing', 20, total >= 5000 ? 20 : total >= 2500 ? 12 : total >= 1000 ? 6 : 0, `${total.toLocaleString('en-US')} words`),
    item('Text can be read', 25, Math.round(25 * Math.min(1, readable / 0.8)), readable < 0.3 ? 'Mostly pictures or scanned pages, so check it by eye.' : `${Math.round(readable * 100)}% of pages have real text`),
    item('Blank pages', 10, blank.length <= n * 0.1 ? 10 : blank.length <= n * 0.25 ? 5 : 0, blank.length ? `Pages ${list(blank)}` : 'None'),
    item('Repeated pages', 10, !repeated.length ? 10 : repeated.length <= 2 ? 5 : 0, repeated.length ? `Pages ${list(repeated)}` : 'None'),
    item('Title matches', 10, titleFound ? 10 : 0, titleFound ? 'Found in the first pages' : 'Title not found in the first 5 pages'),
    item('No placeholder text', 5, lorem.length ? 0 : 5, lorem.length ? `Pages ${list(lorem)}` : 'None')
  ]);
}
module.exports = { checkBook };
