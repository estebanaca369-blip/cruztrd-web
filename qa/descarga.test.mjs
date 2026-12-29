// Descarga de contactos y pedidos desde el panel del negocio: node --test qa/
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { asegurarEsquema } from '../functions/api/whatsapp-negocio.js';
import * as panel from '../functions/api/negocio.js';

async function preparar() {
  const s = new DatabaseSync(':memory:');
  const prepare = (sql) => { let a = []; const o = { bind: (...x) => { a = x; return o; }, run: async () => ({ meta: s.prepare(sql).run(...a) }), first: async () => s.prepare(sql).get(...a) || null, all: async () => ({ results: s.prepare(sql).all(...a) }) }; return o; };
  const env = { WA_APP_SECRET: 's', WA_DB: { prepare, batch: async (ps) => { for (const p of ps) await p.run(); } } };
  await asegurarEsquema(env.WA_DB);
  const t = Date.UTC(2027, 0, 6, 2, 30); // 5 de enero, 21:30 en Ecuador
  s.exec(`INSERT INTO negocio (id, slug, nombre, correo, campos, creado_at) VALUES (1, 'dulce', 'Dulce', 'd@e.com', '[{"clave":"ciudad","nombre":"Ciudad"}]', 1), (2, 'otro', 'Otro', 'o@e.com', '[]', 1);
    INSERT INTO neg_conv (id, negocio_id, wa_id, nombre_perfil, nombre, datos, resumen, creada_at, ultimo_mensaje_at) VALUES
      (1, 1, '593991234567', '=HYPERLINK("http://malo")', NULL, '{"ciudad":"Quito; norte"}', 'Quiere "torta"', ${t}, ${t}), (2, 2, '593990000000', 'Ajena', NULL, '{}', NULL, ${t}, ${t});
    INSERT INTO neg_pedido (id, negocio_id, conv_id, items, total_cent, nota, creado_at) VALUES
      (1, 1, 1, '[{"cantidad":2,"nombre":"Torta"},{"cantidad":1,"nombre":"Cupcake"}]', 3900, '-1+1', ${t}), (2, 2, 2, '[]', 100, 'ajeno', ${t});`);
  return env;
}
async function bajar(env, que, slug = 'dulce') {
  const h = slug ? { cookie: (await panel.cookieSesion(env, slug, 1)).split(';')[0] } : {};
  const r = await panel.onRequestGet({ request: new Request('https://cruztrd.com/api/negocio?vista=descargar&que=' + que, { headers: h }), env });
  return { r, t: new TextDecoder('utf-8', { ignoreBOM: true }).decode(await r.arrayBuffer()) };
}

test('descarga: contactos y pedidos propios, listos para Excel y sin fórmulas', async () => {
  const env = await preparar();
  const c = await bajar(env, 'contactos');
  assert.match(c.r.headers.get('content-disposition'), /attachment; filename="contactos-dulce\.csv"/);
  assert.equal(c.t, '\uFEFF"Nombre";"Teléfono";"Etapa";"Ciudad";"Resumen";"Primer mensaje";"Último mensaje"\r\n"\'=HYPERLINK(""http://malo"")";"+593 991234567";"nuevo";"Quito; norte";"Quiere ""torta""";"2027-01-05 21:30";"2027-01-05 21:30"\r\n');
  const p = await bajar(env, 'pedidos');
  assert.equal(p.t.split('\r\n')[1], '"1";"2027-01-05 21:30";"\'=HYPERLINK(""http://malo"")";"+593 991234567";"2 × Torta, 1 × Cupcake";"39,00";"nuevo";"\'-1+1"');
  assert.ok(!(c.t + p.t).includes('Ajena') && !p.t.includes('ajeno'));
});

test('descarga: pide sesión y no acepta otra cosa; incluye todo aunque pase de los 300 del panel', async () => {
  const env = await preparar();
  assert.equal((await bajar(env, 'contactos', null)).r.status, 401);
  assert.equal((await bajar(env, 'mensajes')).r.status, 400);
  for (let i = 0; i < 350; i++) await env.WA_DB.prepare('INSERT INTO neg_conv (negocio_id, wa_id, creada_at) VALUES (1, ?1, 1)').bind('5939' + (10000000 + i)).run();
  assert.equal((await bajar(env, 'contactos')).t.trim().split('\r\n').length, 1 + 351);
});
