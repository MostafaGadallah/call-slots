function parseCsv(text) {
  text = String(text || '').replace(/^\uFEFF/, '');
  const rows = []; let row = [], cur = '', q = false;
  // auto-detect delimiter from first line
  const first = text.split(/\r?\n/)[0] || '';
  const delim = (first.split(';').length > first.split(',').length) ? ';' : (first.includes('\t') && !first.includes(',') ? '\t' : ',');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some(x => x.trim() !== '')) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows;
}

const NAME_KEYS = ['name', 'full name', 'fullname', 'اسم', 'الاسم'];
const PHONE_KEYS = ['phone', 'mobile', 'number', 'phone number', 'tel', 'whatsapp', 'رقم', 'الموبايل', 'رقم الموبايل', 'التليفون'];

function normalizePhones(raw) {
  let digits = String(raw || '').replace(/[^\d+]/g, '');
  const plus = digits.startsWith('+');
  digits = digits.replace(/\D/g, '');
  if (!digits) return null;
  let wa = digits;
  if (digits.startsWith('00')) wa = digits.slice(2);
  else if (!plus && digits.startsWith('0') && digits.length === 11) wa = '2' + digits; // Egypt 01xxxxxxxxx -> 201xxxxxxxxx
  else if (!plus && digits.length === 10 && digits.startsWith('1')) wa = '20' + digits;
  return { phone: (plus || wa.length > 11 && !digits.startsWith('0')) ? '+' + wa : digits, wa_phone: wa };
}

function contactsFromCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return { contacts: [], skipped: 0, error: 'CSV is empty' };
  const header = rows[0].map(h => h.trim().toLowerCase());
  let ni = header.findIndex(h => NAME_KEYS.includes(h));
  let pi = header.findIndex(h => PHONE_KEYS.includes(h));
  let body = rows.slice(1);
  if (ni < 0 || pi < 0) {
    return { contacts: [], skipped: 0, error: 'CSV needs a header row with "name" and "phone" columns' };
  }
  const contacts = []; let skipped = 0;
  for (const r of body) {
    const name = (r[ni] || '').trim();
    const ph = normalizePhones(r[pi]);
    if (!name || !ph) { skipped++; continue; }
    const extra = {};
    header.forEach((h, i) => { if (i !== ni && i !== pi && h && (r[i] || '').trim()) extra[rows[0][i].trim()] = r[i].trim(); });
    contacts.push({ name, ...ph, extra: Object.keys(extra).length ? JSON.stringify(extra) : null });
  }
  return { contacts, skipped };
}
module.exports = { parseCsv, contactsFromCsv, normalizePhones };
