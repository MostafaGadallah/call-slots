// Message templates: {column} placeholders are filled from the contact's CSV row.
// Matching ignores case, spaces and symbols: {Interview Time} = {interview_time} = {interviewtime}.
const norm = k => String(k || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function varsFor(c) {
  const v = { name: c.name, phone: c.phone, day: c.day };
  const extra = typeof c.extra === 'string' ? JSON.parse(c.extra || 'null') : c.extra;
  const m = {};
  for (const [k, val] of Object.entries({ ...(extra || {}), ...v })) m[norm(k)] = val;
  return m;
}
function fillTemplate(tpl, c) {
  const m = varsFor(c);
  return String(tpl || '').replace(/\{\s*([^{}]+?)\s*\}/g, (_, k) => (m[norm(k)] ?? ''));
}
function placeholdersIn(tpl) {
  return [...String(tpl || '').matchAll(/\{\s*([^{}]+?)\s*\}/g)].map(x => x[1]);
}
module.exports = { fillTemplate, placeholdersIn, norm };
