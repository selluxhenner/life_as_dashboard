// "Needs you": the one list of everything that waits for Kevin's yes (GET /api/zentrale/waiting). Pure logic, no
// imports, no DOM. Nothing here throws, and nothing branches on the kind of an item: it all passes as it comes.
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const FIELDS = ['id', 'source', 'app', 'title', 'detail', 'risk', 'by', 'at', 'expiresAt', 'href'];

export function needsRows(data) {
  const items = isObj(data) && Array.isArray(data.items) ? data.items : [];
  return items.filter(isObj).map(it => {
    const row = {};
    for (const k of FIELDS) row[k] = it[k] === undefined ? null : it[k];
    row.options = Array.isArray(it.options) ? it.options : [];
    return row;
  });
}

export function optionRequest(item, option, text) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (option && option.text === 'required' && !t) return null;
  const body = { option: option.id };
  if (t) body.text = t;
  return { path: '/api/zentrale/waiting/' + encodeURIComponent(item.id) + '/decide', body };
}

export const needsCount = data => needsRows(data).length;
