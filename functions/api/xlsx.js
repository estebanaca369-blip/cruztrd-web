// Arma un archivo de Excel (.xlsx) sin dependencias. Se usa Excel y no CSV porque cada celda lleva su tipo: una cédula
// conserva el cero inicial, un teléfono no se vuelve 5,93E+11 y un texto que empieza con «=» nunca es una fórmula.
// hojas: [{ nombre, filas: [[celda, ...], ...] }]; un número va como número (2 decimales) y lo demás como texto.
const te = new TextEncoder();
const xml = (v) => String(v).toWellFormed().replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').slice(0, 32000);
const celda = (v) => (typeof v === 'number' ? `<c s="1"><v>${v}</v></c>` : v == null || v === '' ? '<c/>' : `<c t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`);
const CAB = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/', HOJA = `xmlns="${NS}spreadsheetml/2006/main"`, REL = `${NS}officeDocument/2006/relationships`, TIPO = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';

export function xlsx(hojas) {
  return zip([
    ['[Content_Types].xml', `<Types xmlns="${NS}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TIPO}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TIPO}styles+xml"/>${hojas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${TIPO}worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<Relationships xmlns="${NS}package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<workbook ${HOJA} xmlns:r="${REL}"><sheets>${hojas.map((h, i) => `<sheet name="${xml(h.nombre)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<Relationships xmlns="${NS}package/2006/relationships">${hojas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${hojas.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `<styleSheet ${HOJA}><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`],
    ...hojas.map((h, i) => [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet ${HOJA}><cols><col min="1" max="${Math.max(1, ...h.filas.map((f) => f.length))}" width="20" customWidth="1"/></cols><sheetData>${h.filas.map((f) => '<row>' + f.map(celda).join('') + '</row>').join('')}</sheetData></worksheet>`]),
  ].map(([nombre, texto]) => [nombre, te.encode(CAB + texto)]));
}

// Un .xlsx es un ZIP; aquí va sin comprimir.
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n; });
function crc32(b) { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function campos(...pares) { const v = new DataView(new ArrayBuffer(pares.reduce((a, [n]) => a + n, 0))); let i = 0; for (const [n, x] of pares) { if (n === 2) v.setUint16(i, x, true); else v.setUint32(i, x, true); i += n; } return new Uint8Array(v.buffer); }
function zip(archivos) {
  const cuerpo = [], indice = []; let pos = 0;
  for (const [nombre, datos] of archivos) {
    const n = te.encode(nombre);
    const comun = [[2, 20], [2, 0x0800], [2, 0], [2, 0], [2, 0x21], [4, crc32(datos)], [4, datos.length], [4, datos.length], [2, n.length], [2, 0]];
    const local = campos([4, 0x04034b50], ...comun);
    indice.push(campos([4, 0x02014b50], [2, 20], ...comun, [2, 0], [2, 0], [2, 0], [4, 0], [4, pos]), n);
    cuerpo.push(local, n, datos); pos += local.length + n.length + datos.length;
  }
  const largo = indice.reduce((a, b) => a + b.length, 0);
  return new Blob([...cuerpo, ...indice, campos([4, 0x06054b50], [2, 0], [2, 0], [2, archivos.length], [2, archivos.length], [4, largo], [4, pos], [2, 0])]);
}
