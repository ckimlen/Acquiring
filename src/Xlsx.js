/** Minimal .xlsx reader and writer (named Excel Tables, text/number/date cells). No third-party code. */

const XLSX_MIME_ = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function xmlEsc_(s) { return String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function xmlUnesc_(s) {
  return String(s).replace(/&(#x?[0-9a-f]+|lt|gt|quot|apos|amp);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[e.toLowerCase()];
  });
}
function dateToSerial_(iso) { return Math.round((Date.parse(iso + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000); }
function serialToDate_(n) { return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000).toISOString().slice(0, 10); }

/** sheets: [{ name, table, cols: [{ h, type: 'text'|'number'|'date' }], rows: [[...]] }] */
function writeXlsx_(fileName, sheets) {
  const strings = [], seen = new Map(), files = [];
  const str = s => { if (!seen.has(s)) { seen.set(s, strings.length); strings.push(s); } return seen.get(s); };
  const add = (name, xml) => files.push(Utilities.newBlob('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + xml, 'application/xml', name));
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pkg = 'http://schemas.openxmlformats.org/package/2006/';
  const style = { text: 1, number: 0, date: 2 };

  sheets.forEach((s, i) => {
    const n = i + 1, last = colLetter_(s.cols.length), rowsOut = [];
    rowsOut.push('<row r="1">' + s.cols.map((c, k) => '<c r="' + colLetter_(k + 1) + '1" s="3" t="s"><v>' + str(c.h) + '</v></c>').join('') + '</row>');
    s.rows.forEach((r, ri) => {
      rowsOut.push('<row r="' + (ri + 2) + '">' + s.cols.map((c, k) => {
        const v = r[k], at = colLetter_(k + 1) + (ri + 2);
        if (v === '' || v === null || v === undefined) return '';
        if (c.type === 'number' && typeof v === 'number') return '<c r="' + at + '"><v>' + v + '</v></c>';
        if (c.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return '<c r="' + at + '" s="2"><v>' + dateToSerial_(v) + '</v></c>';
        return '<c r="' + at + '" s="1" t="s"><v>' + str(String(v).slice(0, 32000)) + '</v></c>';
      }).join('') + '</row>');
    });
    const ref = 'A1:' + last + Math.max(s.rows.length + 1, 2);
    add('xl/worksheets/sheet' + n + '.xml', '<worksheet xmlns="' + main + '" xmlns:r="' + rel + '"><sheetViews><sheetView workbookViewId="0"' + (i ? '' : ' tabSelected="1"') + '><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' +
      s.cols.map((c, k) => '<col min="' + (k + 1) + '" max="' + (k + 1) + '" width="' + Math.max(14, Math.min(c.h.length + 6, 30)) + '" customWidth="1" style="' + style[c.type || 'text'] + '"/>').join('') + '</cols><sheetData>' + rowsOut.join('') + '</sheetData><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>');
    add('xl/worksheets/_rels/sheet' + n + '.xml.rels', '<Relationships xmlns="' + pkg + 'relationships"><Relationship Id="rId1" Type="' + rel + '/table" Target="../tables/table' + n + '.xml"/></Relationships>');
    add('xl/tables/table' + n + '.xml', '<table xmlns="' + main + '" id="' + n + '" name="' + s.table + '" displayName="' + s.table + '" ref="' + ref + '" totalsRowShown="0"><autoFilter ref="' + ref + '"/><tableColumns count="' + s.cols.length + '">' + s.cols.map((c, k) => '<tableColumn id="' + (k + 1) + '" name="' + xmlEsc_(c.h) + '"/>').join('') + '</tableColumns><tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>');
  });
  add('xl/sharedStrings.xml', '<sst xmlns="' + main + '" uniqueCount="' + strings.length + '">' + strings.map(s => '<si><t xml:space="preserve">' + xmlEsc_(s) + '</t></si>').join('') + '</sst>');
  add('xl/styles.xml', '<styleSheet xmlns="' + main + '"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  add('xl/workbook.xml', '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' + sheets.map((s, i) => '<sheet name="' + xmlEsc_(s.name.slice(0, 31)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>');
  add('xl/_rels/workbook.xml.rels', '<Relationships xmlns="' + pkg + 'relationships">' + sheets.map((s, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') +
    '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + rel + '/styles" Target="styles.xml"/><Relationship Id="rId' + (sheets.length + 2) + '" Type="' + rel + '/sharedStrings" Target="sharedStrings.xml"/></Relationships>');
  add('_rels/.rels', '<Relationships xmlns="' + pkg + 'relationships"><Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  add('[Content_Types].xml', '<Types xmlns="' + pkg + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' + ct + 'sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="' + ct + 'styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="' + ct + 'sharedStrings+xml"/>' +
    sheets.map((s, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="' + ct + 'worksheet+xml"/><Override PartName="/xl/tables/table' + (i + 1) + '.xml" ContentType="' + ct + 'table+xml"/>').join('') + '</Types>');
  return Utilities.zip(files.reverse(), fileName).setContentType(XLSX_MIME_);
}

/** Returns the named Excel Table as [[header...], [row...]...], or throws a readable error. */
function readXlsxTable_(bytes, tableName) {
  let parts;
  try { parts = Utilities.unzip(Utilities.newBlob(bytes, 'application/zip', 'import.zip')); } catch (e) { throw appError_('VALIDATION', 'The file is not a valid .xlsx workbook.'); }
  const files = {};
  parts.forEach(b => { files[b.getName().replace(/\\/g, '/').replace(/^\//, '')] = b; });
  const text = n => files[n] ? files[n].getDataAsString('UTF-8') : '';
  check_(files['xl/workbook.xml'], 'The file is not a valid .xlsx workbook.');

  const names = Object.keys(files).filter(n => /^xl\/tables\/[^/]+\.xml$/.test(n));
  const tableFile = names.find(n => { const m = text(n).match(/<(?:\w+:)?table\b[^>]*?\sdisplayName="([^"]*)"/); return m && m[1].toLowerCase() === tableName.toLowerCase(); });
  check_(tableFile, 'The workbook has no Excel Table named "' + tableName + '". Use the template for this import type.');
  const ref = text(tableFile).match(/<(?:\w+:)?table\b[^>]*?\sref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/);
  check_(ref, 'The table "' + tableName + '" could not be read.');
  const relFile = Object.keys(files).find(n => /^xl\/worksheets\/_rels\//.test(n) && text(n).indexOf('/' + tableFile.split('/').pop() + '"') >= 0);
  check_(relFile, 'The worksheet for "' + tableName + '" could not be found.');
  const sheet = text(relFile.replace('_rels/', '').replace(/\.rels$/, ''));

  const runs = s => { let out = ''; s.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '').replace(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g, (m, t) => { out += xmlUnesc_(t); return ''; }); return out; };
  const shared = [];
  text('xl/sharedStrings.xml').replace(/<(?:\w+:)?si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g, (m, si) => { shared.push(si ? runs(si) : ''); return ''; });

  const colNo = s => s.split('').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const c0 = colNo(ref[1]), c1 = colNo(ref[3]), r0 = Number(ref[2]), r1 = Number(ref[4]), grid = [];
  sheet.replace(/<(?:\w+:)?c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g, (m, attrs, body) => {
    const at = attrs.match(/\br="([A-Z]+)(\d+)"/);
    if (!at || !body) return '';
    const c = colNo(at[1]), r = Number(at[2]);
    if (r < r0 || r > r1 || c < c0 || c > c1) return '';
    const type = (attrs.match(/\bt="(\w+)"/) || [])[1], raw = (body.match(/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/) || [])[1];
    let v = '';
    if (type === 's') v = shared[Number(raw)] || '';
    else if (type === 'inlineStr') v = runs(body);
    else if (type === 'b') v = raw === '1';
    else if (type === 'str') v = xmlUnesc_(raw || '');
    else if (type === 'e') v = '#ERROR';
    else if (raw !== undefined) v = Number(raw);
    (grid[r - r0] = grid[r - r0] || [])[c - c0] = v;
    return '';
  });
  const width = c1 - c0 + 1, out = [];
  for (let r = 0; r <= r1 - r0; r++) { const row = grid[r] || [], line = []; for (let c = 0; c < width; c++) line.push(row[c] === undefined ? '' : row[c]); out.push(line); }
  return out;
}
