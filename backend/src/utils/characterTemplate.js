/**
 * Tiny template language for character prompts. Only three things exist:
 *   {{name}}                          -> the value of `name`
 *   {{#if flag}} ... {{/if}}          -> text shown only when `flag` is true
 *   {{#if flag}} A {{else}} B {{/if}} -> A when true, B when false
 * Nothing else is interpreted: no code runs, values are never re-expanded, and single { } are left alone
 * (prompts contain JSON examples). Unknown names throw, so a typo is caught when a character is SAVED,
 * never in the middle of a child's review.
 */
const TOKEN = /\{\{\s*(?:#if\s+([A-Za-z_]\w*)|(else)|(\/if)|([A-Za-z_]\w*))\s*\}\}/g;

/** Text -> tree. Nodes: {t:'text',v} {t:'var',n} {t:'if',n,yes:[],no:[]}. Throws on bad structure. */
function parse(src) {
  const root = [];
  const stack = [{ list: root }];
  let last = 0, m;
  TOKEN.lastIndex = 0;
  const top = () => stack[stack.length - 1];
  while ((m = TOKEN.exec(src))) {
    if (m.index > last) top().list.push({ t: 'text', v: src.slice(last, m.index) });
    last = TOKEN.lastIndex;
    if (m[1]) {
      const node = { t: 'if', n: m[1], yes: [], no: [] };
      top().list.push(node);
      stack.push({ node, list: node.yes, inElse: false });
    } else if (m[2]) {
      const f = top();
      if (!f.node || f.inElse) throw new Error('Unexpected {{else}}');
      f.inElse = true; f.list = f.node.no;
    } else if (m[3]) {
      if (stack.length === 1) throw new Error('Unexpected {{/if}}');
      stack.pop();
    } else {
      top().list.push({ t: 'var', n: m[4] });
    }
  }
  if (last < src.length) top().list.push({ t: 'text', v: src.slice(last) });
  if (stack.length > 1) throw new Error('Unclosed {{#if}}');
  return root;
}

function walk(list, fn) {
  for (const n of list) {
    fn(n);
    if (n.t === 'if') { walk(n.yes, fn); walk(n.no, fn); }
  }
}

/** Names used by a template (variables and if-flags), without duplicates. */
function variablesIn(src) {
  const names = new Set();
  walk(parse(src), n => { if (n.t !== 'text') names.add(n.n); });
  return [...names];
}

/** Problems with a template: unknown names and bad structure, as plain sentences. Empty = fine. */
function validate(src, allowed) {
  try {
    const ok = new Set(allowed);
    return variablesIn(src).filter(n => !ok.has(n));
  } catch (e) {
    return [e.message];
  }
}

function renderList(list, vars) {
  let out = '';
  for (const n of list) {
    if (n.t === 'text') out += n.v;
    else if (n.t === 'var') {
      if (!(n.n in vars)) throw new Error(`Unknown variable: ${n.n}`);
      out += String(vars[n.n]);
    } else {
      if (!(n.n in vars)) throw new Error(`Unknown variable: ${n.n}`);
      out += renderList(vars[n.n] ? n.yes : n.no, vars);
    }
  }
  return out;
}

function render(src, vars = {}) {
  return renderList(parse(String(src)), vars);
}

module.exports = { render, variablesIn, validate };
