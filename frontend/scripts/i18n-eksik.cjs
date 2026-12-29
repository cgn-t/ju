const fs = require('fs'), path = require('path');
// İngilizce sözlükte (src/i18n/en.ts) karşılığı olmayan ekran metinlerini listeler.
// Kullanım: npm run i18n:eksik   (yeni ekran metni eklendikten sonra en.ts'ye İngilizcesini ekleyin)
const ts = require('typescript');
const root = path.join(__dirname, '..', 'src');
const files = [];
(function walk(d){ for (const f of fs.readdirSync(d)) { const p = path.join(d,f); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f) && !/\.test\./.test(f) && !p.includes(path.sep + 'test' + path.sep) && !p.includes(path.sep + 'i18n' + path.sep)) files.push(p);} })(root);
const out = new Map(); // text -> file
const TR = /[çğıöşüÇĞİÖŞÜ]/;
const looksUi = s => {
  const t = s.trim(); if (!t || !/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(t)) return false;
  if (TR.test(t)) return true;
  if (/^[a-z_][a-z0-9_.\-\/]*$/.test(t)) return false; // identifiers, keys
  if (/^(https?:|\/|#|\.|@)/.test(t)) return false;
  if (/^[A-Z][a-z]+$/.test(t)) return true;
  if (/\s/.test(t) && /[a-zA-Z]{2,}/.test(t)) return true;
  return false;
};
for (const f of files) {
  const src = ts.createSourceFile(f, fs.readFileSync(f,'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const add = (s) => { s = s.replace(/\s+/g,' ').trim(); if (looksUi(s) && !out.has(s)) out.set(s, path.relative(root,f)); };
  (function visit(n){
    if (ts.isImportDeclaration(n)) return;
    if (ts.isJsxText(n)) add(n.text);
    else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      const p = n.parent;
      if (!(p && (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p) && p.argumentExpression===n))) add(n.text);
    } else if (ts.isTemplateExpression(n)) {
      let s = n.head.text; n.templateSpans.forEach((sp,i)=>{ s += '{'+i+'}' + sp.literal.text; });
      add(s);
    }
    ts.forEachChild(n, visit);
  })(src);
}
const enSrc = fs.readFileSync(path.join(root, 'i18n', 'en.ts'), 'utf8');
const dec = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
const missing = [...out.entries()].filter(([s]) => TR.test(s) && !enSrc.includes(JSON.stringify(dec(s)) + ':'));
for (const [s, f] of missing) console.log(`${f}\t${s}`);
console.log(`\n${missing.length} Türkçe ekran metninin İngilizcesi yok.`);
