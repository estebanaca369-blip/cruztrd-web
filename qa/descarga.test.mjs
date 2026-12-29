// Descarga de contactos y pedidos desde el panel del negocio: node --test qa/
import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { asegurarEsquema } from '../functions/api/whatsapp-negocio.js';
import * as panel from '../functions/api/negocio.js';

async function preparar() {
  const s = new DatabaseSync(':memory:');
  const prepare = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; }, run: async () => ({ meta: s.prepare(sql).run(...a) }), first: async () => s.prepare(sql).get(...a) || null, all: async () => ({ results: s.prepare(sql).all(...a) }) }; return o; };
  const env = { WA_APP_SECRET: 's', WA_DB: { prepare, batch: async (ps) => { for (const p of ps) await p.run(); } } };
  await asegurarEsquema(env.WA_DB);
  const t = Date.UTC(2027, 0, 6, 2, 30); // 5 de enero, 21:30 en Ecuador
  s.exec(`INSERT INTO negocio (id, slug, nombre, correo, campos, creado_at) VALUES (1, 'dulce', 'Dulce', 'd@e.com', '[{"clave":"cedula","nombre":"Cédula"}]', 1), (2, 'otro', 'Otro', 'o@e.com', '[]', 1);
    INSERT INTO neg_conv (id, negocio_id, wa_id, nombre_perfil, nombre, datos, resumen, creada_at, ultimo_mensaje_at) VALUES
      (1, 1, '593991234567', '=HYPERLINK("http://malo")', NULL, '{"cedula":"0912345678"}', 'Quiere "torta" & café', ${t}, ${t}), (2, 2, '593990000000', 'Ajena', NULL, '{}', NULL, ${t}, ${t});
    INSERT INTO neg_pedido (id, negocio_id, conv_id, items, total_cent, nota, creado_at) VALUES
      (1, 1, 1, '[{"cantidad":2,"nombre":"Torta"},{"cantidad":1,"nombre":"Cupcake"}]', 3900, '-1+1', ${t}), (2, 2, 2, '[]', 100, 'ajeno', ${t});`);
  return env;
}
async function bajar(env, slug = 'dulce') {
  const h = slug ? { cookie: (await panel.cookieSesion(env, slug, 1)).split(';')[0] } : {};
  const r = await panel.onRequestGet({ request: new Request('https://cruztrd.com/api/negocio?vista=descargar', { headers: h }), env });
  if (r.status !== 200) return { r };
  const b = Buffer.from(await r.arrayBuffer()), hojas = [];   // lee el ZIP por su índice y revisa cada CRC
  const fin = b.length - 22; assert.equal(b.readUInt32LE(fin), 0x06054b50);
  for (let i = b.readUInt32LE(fin + 16), k = 0; k < b.readUInt16LE(fin + 10); k++) {
    const largo = b.readUInt32LE(i + 20), nom = b.readUInt16LE(i + 28), pos = b.readUInt32LE(i + 42), nombre = b.toString('utf8', i + 46, i + 46 + nom);
    const datos = b.subarray(pos + 30 + nom, pos + 30 + nom + largo); assert.equal(crc32(datos), b.readUInt32LE(i + 16), nombre);
    if (nombre.includes('worksheets/')) hojas.push(datos.toString().split('<row>').slice(1).map((f) => [...f.matchAll(/<c\/>|<c s="1"><v>(.*?)<\/v><\/c>|<c t="inlineStr"><is><t xml:space="preserve">([^]*?)<\/t><\/is><\/c>/g)].map((m) => (m[1] != null ? Number(m[1]) : m[2] || ''))));
    i += 46 + nom;
  }
  return { r, contactos: hojas[0], pedidos: hojas[1] };
}

test('descarga: contactos y pedidos propios; cédula con su cero, teléfono entero y nada es fórmula', async () => {
  const env = await preparar();
  const d = await bajar(env);
  assert.match(d.r.headers.get('content-disposition'), /attachment; filename="dulce-contactos-y-pedidos\.xlsx"/);
  assert.deepEqual(d.contactos, [['Nombre', 'Teléfono', 'Etapa', 'Cédula', 'Resumen', 'Primer mensaje', 'Último mensaje'],
    ['=HYPERLINK(&quot;http://malo&quot;)', '+593991234567', 'nuevo', '0912345678', 'Quiere &quot;torta&quot; &amp; café', '2027-01-05 21:30', '2027-01-05 21:30']]);
  assert.deepEqual(d.pedidos[1], ['#1', '2027-01-05 21:30', '=HYPERLINK(&quot;http://malo&quot;)', '+593991234567', '2 × Torta, 1 × Cupcake', 39, 'nuevo', '-1+1']);
  assert.equal(d.pedidos.length, 2);
  assert.ok(!JSON.stringify(d).includes('jen'), 'nada del otro negocio');
});

test('descarga: sin sesión lleva a entrar; una ficha dañada no la tumba; incluye todo aunque pase de 300', async () => {
  const env = await preparar();
  const s = (await bajar(env, null)).r; assert.equal(s.status, 302); assert.equal(s.headers.get('location'), 'https://cruztrd.com/negocio/');
  await env.WA_DB.prepare("UPDATE neg_conv SET datos = '{mal' WHERE id = 1").run();
  for (let i = 0; i < 350; i++) await env.WA_DB.prepare('INSERT INTO neg_conv (negocio_id, wa_id, creada_at) VALUES (1, ?1, 1)').bind('5939' + (10000000 + i)).run();
  assert.equal((await bajar(env)).contactos.length, 1 + 351);
});

test('excel: un texto larguísimo se corta sin partir un carácter especial', async () => {
  const { xlsx } = await import('../functions/api/xlsx.js');
  const t = await xlsx([{ nombre: 'A', filas: [['a'.repeat(31998) + '&fin']] }]).text();
  assert.ok(t.includes('a&amp;f</t>'));
});
