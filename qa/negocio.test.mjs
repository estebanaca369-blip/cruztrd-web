// Pruebas de la Línea IA (números alquilados a negocios), sin red: node --test qa/
// La base es SQLite de Node envuelta para parecerse a D1; Meta y la IA son simuladas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { leerCatalogo, leerCampos, calcularPedido, nuevaEtapaNeg, mezclarDatos, sistemaNegocio, decidirNegocio, asegurarEsquema, procesarNegocio } from '../functions/api/whatsapp-negocio.js';
import { procesar } from '../functions/api/whatsapp.js';

function d1() {
  const s = new DatabaseSync(':memory:');
  const prep = (sql) => {
    let args = [];
    const o = {
      bind: (...a) => { args = a.map((x) => (x === undefined ? null : x)); return o; },
      run: async () => { const r = s.prepare(sql).run(...args); return { meta: { changes: r.changes } }; },
      first: async () => { const r = s.prepare(sql).get(...args); return r ? { ...r } : null; },
      all: async () => ({ results: s.prepare(sql).all(...args).map((r) => ({ ...r })) }),
    };
    return o;
  };
  return { prepare: prep, batch: async (ps) => { s.exec('BEGIN'); try { for (const p of ps) await p.run(); s.exec('COMMIT'); } catch (e) { s.exec('ROLLBACK'); throw e; } }, crudo: s };
}

const CAT = JSON.stringify([
  { codigo: 'TORTA', nombre: 'Torta de chocolate', precio: 18.5, detalle: '8 porciones' },
  { codigo: 'CUP', nombre: 'Cupcake', precio: 2 },
  { codigo: 'MAL', nombre: '', precio: 3 },
  { codigo: 'NEG', nombre: 'Negativo', precio: -1 },
  { codigo: 'CUP', nombre: 'Duplicado', precio: 9 },
]);

test('catálogo: descarta inválidos y duplicados', () => {
  const c = leerCatalogo(CAT);
  assert.deepEqual(c.map((x) => x.codigo), ['TORTA', 'CUP']);
  assert.equal(c[1].precio, 2);
  assert.deepEqual(leerCatalogo('no es json'), []);
});

test('campos: claves limpias, sin duplicados', () => {
  assert.deepEqual(leerCampos('[{"clave":"Ciudad!","nombre":"Ciudad"},{"clave":"ciudad","nombre":"otra"},{"clave":"","nombre":"x"}]'), [{ clave: 'ciudad', nombre: 'Ciudad' }]);
});

test('pedido: el total sale del catálogo, no de la IA', () => {
  const c = leerCatalogo(CAT);
  const r = calcularPedido(c, [{ codigo: 'TORTA', cantidad: 2, precio: 1 }, { codigo: 'CUP', cantidad: 3 }, { codigo: 'CUP', cantidad: 1 }, { codigo: 'NADA', cantidad: 1 }, { codigo: 'CUP', cantidad: 0 }]);
  assert.equal(r.total_cent, 3700 + 800);
  assert.equal(r.lineas.find((l) => l.codigo === 'CUP').cantidad, 4);
  assert.deepEqual(r.noEncontrados, ['NADA', 'CUP (cantidad inválida)']);
});

test('etapa: solo avanza; cliente solo lo pone una persona', () => {
  assert.equal(nuevaEtapaNeg('nuevo', 'pedido'), 'pedido');
  assert.equal(nuevaEtapaNeg('pedido', 'interesado'), 'pedido');
  assert.equal(nuevaEtapaNeg('interesado', 'cliente'), 'interesado');
  assert.equal(nuevaEtapaNeg('interesado', 'descartado'), 'interesado');
  assert.equal(nuevaEtapaNeg('nuevo', 'inventada'), 'nuevo');
});

test('datos del CRM: solo campos definidos y sin claves', () => {
  const campos = [{ clave: 'ciudad', nombre: 'Ciudad' }, { clave: 'notas', nombre: 'Notas' }];
  const r = JSON.parse(mezclarDatos('{"ciudad":"Quito"}', { ciudad: 'Cuenca', extra: 'x', notas: 'mi clave es abc123' }, campos));
  assert.deepEqual(Object.keys(r).sort(), ['ciudad', 'notas']);
  assert.equal(r.ciudad, 'Cuenca');
  assert.match(r.notas, /\[clave tapada\]/);
});

test('instrucciones: llevan el catálogo y avisan si no hay', () => {
  assert.match(sistemaNegocio({ nombre: 'Dulce', catalogo: CAT, campos: '[]' }), /\[TORTA\] Torta de chocolate: \$18\.50/);
  assert.match(sistemaNegocio({ nombre: 'Dulce', catalogo: '[]', campos: '[]' }), /no des precios/);
});

test('decidir: registra pedido, devuelve el total calculado y luego responde', async () => {
  const llamadas = [];
  const ia = async (env, sistema, msgs) => {
    llamadas.push(msgs);
    if (llamadas.length === 1) return { content: [{ type: 'tool_use', id: 't1', name: 'registrar_pedido', input: { items: [{ codigo: 'TORTA', cantidad: 1 }], nota: 'entrega sábado' } }] };
    return { content: [{ type: 'tool_use', id: 't2', name: 'responder', input: { texto: 'Listo', etapa: 'pedido' } }] };
  };
  const guardados = [];
  const r = await decidirNegocio({}, { nombre: 'Dulce', catalogo: CAT, campos: '[]' }, [{ role: 'user', content: [{ type: 'text', text: 'una torta' }] }], async (calc, nota) => { guardados.push({ calc, nota }); return 7; }, ia);
  assert.equal(r.texto, 'Listo'); assert.equal(r.pedidos, 1);
  assert.equal(guardados[0].calc.total_cent, 1850);
  const resultado = JSON.parse(llamadas[1].at(-1).content[0].content);
  assert.equal(resultado.total, '$18.50'); assert.equal(resultado.pedido, 7);
});

test('decidir: pedido sin códigos válidos no se guarda', async () => {
  let n = 0;
  const ia = async (env, s, msgs) => (++n === 1
    ? { content: [{ type: 'tool_use', id: 't1', name: 'registrar_pedido', input: { items: [{ codigo: 'X', cantidad: 1 }] } }] }
    : { content: [{ type: 'tool_use', id: 't2', name: 'responder', input: { texto: 'ok', etapa: 'interesado' } }] });
  let guardo = false;
  const r = await decidirNegocio({}, { nombre: 'D', catalogo: CAT, campos: '[]' }, [{ role: 'user', content: [{ type: 'text', text: 'x' }] }], async () => { guardo = true; return 1; }, ia);
  assert.equal(guardo, false); assert.equal(r.pedidos, 0);
});

// ── Flujo completo con base, Meta e IA simuladas ────────────────────────────────────────────────
function simularRed(respuestasIA) {
  const enviados = [], correos = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, op = {}) => {
    const u = String(url);
    if (u.startsWith('https://graph.facebook.com')) {
      const b = JSON.parse(op.body || '{}');
      if (b.type) enviados.push({ url: u, b });
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.out' + Math.random() }] }), { status: 200 });
    }
    if (u.startsWith('https://api.anthropic.com')) {
      const sig = respuestasIA.shift();
      return new Response(JSON.stringify(sig), { status: 200 });
    }
    if (u.startsWith('https://api.resend.com')) { correos.push(JSON.parse(op.body)); return new Response('{}', { status: 200 }); }
    throw new Error('red no simulada: ' + u);
  };
  return { enviados, correos, restaurar: () => { globalThis.fetch = original; } };
}

async function preparar() {
  const db = d1();
  await asegurarEsquema(db);
  await db.prepare("INSERT INTO negocio (slug, phone_number_id, nombre, correo, catalogo, campos, pago, creado_at) VALUES ('dulce', '222', 'Dulce Hogar', 'duena@ejemplo.com', ?1, '[{\"clave\":\"ciudad\",\"nombre\":\"Ciudad\"}]', 'Transferencia al Banco X', 1)").bind(CAT).run();
  return { WA_DB: db, WA_TOKEN: 't', WA_PHONE_NUMBER_ID: '111', ANTHROPIC_API_KEY: 'k', RESEND_API_KEY: 'r', WA_APP_SECRET: 's' };
}
const msg = (o) => ({ phoneNumberId: '222', waId: '593911111111', nombre: 'Luis', waMessageId: 'wamid.in' + Math.random(), tipo: 'texto', texto: 'hola', cuando: Date.now(), ...o });

test('flujo: el mensaje al número alquilado lo responde el negocio y queda su pedido', async () => {
  const env = await preparar();
  const red = simularRed([
    { content: [{ type: 'tool_use', id: 'a', name: 'registrar_pedido', input: { items: [{ codigo: 'CUP', cantidad: 6 }], nota: 'Quito norte' } }] },
    { content: [{ type: 'tool_use', id: 'b', name: 'responder', input: { texto: 'Tu pedido quedó en $12.00', etapa: 'pedido', nombre: 'Luis', datos: { ciudad: 'Quito', hack: 'x' } } }] },
  ]);
  try { await procesar(env, msg({ texto: 'quiero 6 cupcakes' })); } finally { red.restaurar(); }
  const p = await env.WA_DB.prepare('SELECT * FROM neg_pedido').first();
  assert.equal(p.total_cent, 1200); assert.equal(p.negocio_id, 1);
  const c = await env.WA_DB.prepare('SELECT * FROM neg_conv').first();
  assert.equal(c.etapa, 'pedido'); assert.deepEqual(JSON.parse(c.datos), { ciudad: 'Quito' });
  assert.ok(red.enviados.some((e) => e.url.includes('/222/messages')), 'responde desde el número del negocio');
  assert.ok(!red.enviados.some((e) => e.url.includes('/111/')), 'nunca desde el número de CruzTRD');
  assert.equal(red.correos.length, 1); assert.deepEqual(red.correos[0].to, ['duena@ejemplo.com']);
  assert.match(red.correos[0].subject, /\$12\.00/);
  const n = await env.WA_DB.prepare("SELECT count(*) AS n FROM wa_msg").first().catch(() => null);
  assert.equal(n, null, 'no toca las tablas de CruzTRD');
});

test('flujo: número sin negocio o cancelado no responde; reintento de Meta no duplica', async () => {
  const env = await preparar();
  const red = simularRed([{ content: [{ type: 'tool_use', id: 'b', name: 'responder', input: { texto: 'hola', etapa: 'nuevo' } }] }]);
  try {
    await procesarNegocio(env, msg({ phoneNumberId: '999' }));
    assert.equal(red.enviados.length, 0);
    const m = msg({ waMessageId: 'wamid.igual' });
    await procesarNegocio(env, m); await procesarNegocio(env, m);
    assert.equal(red.enviados.length, 1);
    await env.WA_DB.prepare("UPDATE negocio SET estado = 'cancelado'").run();
    await procesarNegocio(env, msg());
    assert.equal(red.enviados.length, 1);
  } finally { red.restaurar(); }
});

test('flujo: tope mensual de la IA pasa la conversación a una persona', async () => {
  const env = await preparar();
  await env.WA_DB.prepare('UPDATE negocio SET tope_ia_mes = 0').run();
  const red = simularRed([]);
  try { await procesarNegocio(env, msg()); } finally { red.restaurar(); }
  const c = await env.WA_DB.prepare('SELECT estado, motivo FROM neg_conv').first();
  assert.equal(c.estado, 'humano'); assert.match(c.motivo, /tope/);
  assert.equal(red.enviados.length, 1, 'solo el aviso de que le responde una persona'); assert.match(JSON.stringify(red.enviados[0].b), /una persona de Dulce Hogar/);
  assert.equal(red.correos.length, 1);
});

test('flujo: el mismo cliente en dos negocios son dos fichas separadas', async () => {
  const env = await preparar();
  await env.WA_DB.prepare("INSERT INTO negocio (slug, phone_number_id, nombre, correo, creado_at) VALUES ('otro', '333', 'Otro', 'o@e.com', 1)").run();
  const r = () => ({ content: [{ type: 'tool_use', id: 'b', name: 'responder', input: { texto: 'hola', etapa: 'nuevo' } }] });
  const red = simularRed([r(), r()]);
  try { await procesarNegocio(env, msg()); await procesarNegocio(env, msg({ phoneNumberId: '333' })); } finally { red.restaurar(); }
  const { results } = await env.WA_DB.prepare('SELECT negocio_id FROM neg_conv ORDER BY negocio_id').all();
  assert.deepEqual(results.map((x) => x.negocio_id), [1, 2]);
});

import { validarNegocio, guardarNegocio, listaNegocios } from '../functions/api/whatsapp-negocio.js';
test('alta de negocio: valida, no deja usar el número de CruzTRD ni repetir número', async () => {
  assert.ok(validarNegocio({ slug: 'A B', nombre: '', correo: 'x' }).errores.length >= 3);
  const env = await preparar();
  assert.match((await guardarNegocio(env, { slug: 'nuevo', nombre: 'N', correo: 'n@e.com', phone_number_id: '111' }, '111')).error, /CruzTRD/);
  assert.match((await guardarNegocio(env, { slug: 'nuevo', nombre: 'N', correo: 'n@e.com', phone_number_id: '222' }, '111')).error, /asignado/);
  const ok = await guardarNegocio(env, { slug: 'nuevo', nombre: 'N', correo: 'n@e.com', phone_number_id: '444', catalogo: [{ codigo: 'A', nombre: 'a', precio: 1 }] }, '111');
  assert.equal(ok.ok, true); assert.equal(JSON.parse(ok.negocio.catalogo).length, 1);
  assert.match((await guardarNegocio(env, { slug: 'nuevo', nombre: 'N', correo: 'n@e.com', phone_number_id: '444', estado: 'cancelado' }, '111')).error, /Cancelar/);
  const l = await listaNegocios(env); assert.equal(l.length, 2);
});

// ── Revisión: montos, orden del audio y panel del negocio ───────────────────────────────────────
import { montos, textoSeguro } from '../functions/api/whatsapp-negocio.js';
import * as panel from '../functions/api/negocio.js';

test('montos: detecta $, USD y dólares; miles', () => {
  assert.deepEqual(montos('Te lo dejo en $5, o 12,50 dólares, o USD 1.200 y $ 18.50'), [500, 1250, 120000, 1850]);
});
test('texto con un precio inventado no pasa; con precios de la ficha o del cálculo sí', () => {
  const n = { catalogo: CAT, conocimiento: 'Envío a domicilio $3', pago: '' };
  assert.equal(textoSeguro('La torta cuesta $18.50 y el envío $3', n, []).ok, true);
  assert.equal(textoSeguro('Te la dejo en $5', n, []).ok, false);
  assert.equal(textoSeguro('Total $37.00', n, [{ total_cent: 3700, lineas: [] }]).ok, true);
});

test('flujo: si la IA inventa un precio, no se manda y pasa a una persona', async () => {
  const env = await preparar();
  const red = simularRed([{ content: [{ type: 'tool_use', id: 'b', name: 'responder', input: { texto: 'Para ti, $5 la torta', etapa: 'interesado' } }] }]);
  try { await procesarNegocio(env, msg({ texto: 'dame descuento' })); } finally { red.restaurar(); }
  assert.ok(!red.enviados.some((e) => JSON.stringify(e.b).includes('$5')));
  assert.match(JSON.stringify(red.enviados.at(-1).b), /una persona de Dulce Hogar/);
  const c = await env.WA_DB.prepare('SELECT estado, motivo FROM neg_conv').first();
  assert.equal(c.estado, 'humano'); assert.match(c.motivo, /no está en la ficha/);
});

test('flujo: audio de una conversación atendida por una persona no se transcribe', async () => {
  const env = await preparar(); env.ELEVENLABS_API_KEY = 'e';
  await procesarNegocio(env, msg({ texto: null, tipo: 'audio', mediaId: 'm1', waMessageId: 'x1' })).catch(() => {});
  await env.WA_DB.prepare("UPDATE neg_conv SET estado = 'humano'").run();
  const llamadas = [];
  const original = globalThis.fetch; globalThis.fetch = async (u) => { llamadas.push(String(u)); return new Response('{}'); };
  try { await procesarNegocio(env, msg({ texto: null, tipo: 'audio', mediaId: 'm2', waMessageId: 'x2' })); } finally { globalThis.fetch = original; }
  assert.equal(llamadas.length, 0, 'ni Meta ni ElevenLabs');
});

function req(url, { metodo = 'GET', cuerpo, cookie, origen = 'https://cruztrd.com' } = {}) {
  const h = new Headers(); if (cookie) h.set('cookie', cookie); if (origen) h.set('origin', origen); if (cuerpo) h.set('content-type', 'application/json');
  return new Request('https://cruztrd.com' + url, { method: metodo, headers: h, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
}
async function sesion(env, slug, ver = 1) { return (await panel.cookieSesion(env, slug, ver)).split(';')[0]; }

test('panel: sin sesión no hay datos; sesión falsa o vencida no entra', async () => {
  const env = await preparar(); env.WA_APP_SECRET = 's';
  assert.equal((await panel.onRequestGet({ request: req('/api/negocio'), env })).status, 401);
  assert.equal(await panel.sesionValida(env, 'neg=dulce.9999999999999.1.' + 'a'.repeat(64)), null);
  const v = String(Date.now() - 1000);
  assert.equal(await panel.sesionValida(env, `neg=dulce.${v}.1.${await panel.firmar(env, 'sesion', 'dulce', v, '1')}`), null);
  assert.deepEqual(await panel.sesionValida(env, await sesion(env, 'dulce')), { slug: 'dulce', ver: 1 });
  // Cambiar el correo cierra las sesiones abiertas.
  const ck = await sesion(env, 'dulce');
  assert.equal((await panel.onRequestGet({ request: req('/api/negocio', { cookie: ck }), env })).status, 200);
  await guardarNegocio(env, { slug: 'dulce', nombre: 'Dulce Hogar', correo: 'nueva@ejemplo.com', phone_number_id: '222' }, '111');
  assert.equal((await panel.onRequestGet({ request: req('/api/negocio', { cookie: ck }), env })).status, 401);
});

test('panel: el enlace entra una sola vez y no dice si el negocio existe', async () => {
  const env = await preparar(); env.WA_APP_SECRET = 's'; env.RESEND_API_KEY = 'r';
  const correos = []; const original = globalThis.fetch; globalThis.fetch = async (u, op) => { correos.push(JSON.parse(op.body)); return new Response('{}'); };
  let a, b;
  try {
    a = await (await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cuerpo: { accion: 'enlace', n: 'dulce' } }), env })).json();
    b = await (await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cuerpo: { accion: 'enlace', n: 'no-existe' } }), env })).json();
  } finally { globalThis.fetch = original; }
  assert.equal(a.mensaje, b.mensaje); assert.equal(correos.length, 1); assert.deepEqual(correos[0].to, ['duena@ejemplo.com']);
  const enlace = new URL(/https:\S+/.exec(correos[0].text)[0]);
  // Abrir el enlace (como haría un antivirus) no lo gasta: solo lleva a la página con el botón.
  const g = await panel.onRequestGet({ request: req(enlace.pathname + enlace.search), env });
  assert.equal(g.status, 302); assert.equal(g.headers.get('set-cookie'), null);
  const q = new URL(g.headers.get('location')).searchParams;
  const cuerpo = { accion: 'entrar', n: q.get('n'), v: q.get('v'), t: q.get('t') };
  const r1 = await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cuerpo }), env });
  assert.equal(r1.status, 200); assert.match(r1.headers.get('set-cookie'), /^neg=dulce\./);
  const r2 = await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cuerpo }), env });
  assert.equal(r2.status, 400);
});

test('montos: porcentajes y promociones solo si están en la ficha', () => {
  const n = { catalogo: CAT, conocimiento: 'Los martes 2x1 en cupcakes.', pago: '' };
  assert.equal(textoSeguro('Te doy 30% de descuento', n, []).ok, false);
  assert.equal(textoSeguro('Te lo mando gratis', n, []).ok, false);
  assert.equal(textoSeguro('Los martes hay 2x1', n, []).ok, true);
  assert.equal(textoSeguro('Hoy 30% en tortas', { ...n, conocimiento: 'Diciembre: 30% en tortas' }, []).ok, true);
});

test('panel: cada negocio ve y cambia solo lo suyo; responde desde su número', async () => {
  const env = await preparar(); env.WA_APP_SECRET = 's';
  await env.WA_DB.prepare("INSERT INTO negocio (slug, phone_number_id, nombre, correo, creado_at) VALUES ('otro', '333', 'Otro', 'o@e.com', 1)").run();
  const r = () => ({ content: [{ type: 'tool_use', id: 'b', name: 'responder', input: { texto: 'hola', etapa: 'nuevo' } }] });
  let red = simularRed([r(), r()]);
  try { await procesarNegocio(env, msg()); await procesarNegocio(env, msg({ phoneNumberId: '333', waId: '593922222222' })); } finally { red.restaurar(); }
  const ck = await sesion(env, 'dulce');
  const lista = await (await panel.onRequestGet({ request: req('/api/negocio', { cookie: ck }), env })).json();
  assert.equal(lista.contactos.length, 1); assert.equal(lista.contactos[0].wa_id, '593911111111');
  const ajena = (await env.WA_DB.prepare("SELECT id FROM neg_conv WHERE negocio_id = 2").first()).id;
  assert.equal((await panel.onRequestGet({ request: req('/api/negocio?vista=conv&id=' + ajena, { cookie: ck }), env })).status, 404);
  assert.equal((await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cookie: ck, cuerpo: { accion: 'responder', id: ajena, texto: 'x' } }), env })).status, 404);
  assert.equal((await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cookie: ck, origen: 'https://malo.com', cuerpo: { accion: 'tomar', id: 1 } }), env })).status, 403);
  red = simularRed([]);
  let res; try { res = await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cookie: ck, cuerpo: { accion: 'responder', id: lista.contactos[0].id, texto: 'Hola, soy la dueña' } }), env }); } finally { red.restaurar(); }
  assert.equal(res.status, 200); assert.ok(red.enviados[0].url.includes('/222/messages'));
  assert.equal((await env.WA_DB.prepare('SELECT estado FROM neg_conv WHERE id = ?1').bind(lista.contactos[0].id).first()).estado, 'humano');
  await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cookie: ck, cuerpo: { accion: 'devolver_ia', id: lista.contactos[0].id } }), env });
  assert.equal((await env.WA_DB.prepare('SELECT estado FROM neg_conv WHERE id = ?1').bind(lista.contactos[0].id).first()).estado, 'ia');
});

// ── Cancelación: borrado, reposo de 15 días y reciclaje ─────────────────────────────────────────
import { cancelarNegocio, numerosEnReposo, REPOSO_MS } from '../functions/api/whatsapp-negocio.js';
const DIA = 86400000;
const responde = (texto = 'hola') => ({ content: [{ type: 'tool_use', id: 'b', name: 'responder', input: { texto, etapa: 'nuevo' } }] });
const pide = () => ({ content: [{ type: 'tool_use', id: 'a', name: 'registrar_pedido', input: { items: [{ codigo: 'CUP', cantidad: 6 }], nota: 'Av. Amazonas 123' } }] });
const volcado = (db) => JSON.stringify(db.crudo.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(({ name }) => [name, db.crudo.prepare('SELECT * FROM ' + name).all()]));
const cuantos = (db, tabla) => db.crudo.prepare('SELECT count(*) AS n FROM ' + tabla).get().n;

test('cancelar: ese mismo momento se borra todo lo del negocio y nada de los demás', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 5, 15) });
  const env = await preparar();
  await guardarNegocio(env, { slug: 'otro', nombre: 'Otro', correo: 'o@e.com', phone_number_id: '333', catalogo: CAT }, '111');
  const red = simularRed([pide(), responde(), pide(), responde()]);
  try {
    await procesar(env, msg()); await procesar(env, msg({ phoneNumberId: '333', waId: '593922222222', nombre: 'Ana' }));
    await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cuerpo: { accion: 'enlace', n: 'dulce' } }), env });
  } finally { red.restaurar(); }
  const r = await cancelarNegocio(env, 'dulce');
  assert.equal(r.libre_at, Date.now() + 15 * DIA);
  const queda = volcado(env.WA_DB);
  for (const dato of ['duena@ejemplo.com', '593911111111', 'Luis', 'Banco X', '"dulce"']) assert.ok(!queda.includes(dato), 'quedó ' + dato);
  assert.deepEqual((await numerosEnReposo(env)).map((x) => [x.phone_number_id, x.nombre]), [['222', 'Dulce Hogar']]);
  for (const x of ['negocio', 'neg_conv', 'neg_pedido']) assert.equal(cuantos(env.WA_DB, x), 1, x);
  assert.equal(cuantos(env.WA_DB, 'neg_msg'), 2);
  assert.equal(await cancelarNegocio(env, 'dulce'), null);
});

test('reposo: avisa una vez al día por persona, sin IA y sin guardar quién escribió ni qué', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 5, 15) });
  const env = await preparar(); await cancelarNegocio(env, 'dulce');
  const red = simularRed([]);
  try {
    await procesar(env, msg({ texto: 'mi secreto' })); await procesar(env, msg());
    assert.equal(red.enviados.length, 1);
    assert.equal(red.enviados[0].b.text.body, 'Este número ya no atiende a Dulce Hogar.');
    assert.ok(red.enviados[0].url.includes('/222/messages')); assert.equal(red.enviados[0].b.to, '593911111111');
    await procesar(env, msg({ waId: '593922222222' })); assert.equal(red.enviados.length, 2);
    t.mock.timers.setTime(Date.now() + DIA); await procesar(env, msg()); assert.equal(red.enviados.length, 3);
  } finally { red.restaurar(); }
  const queda = volcado(env.WA_DB);
  for (const dato of ['593911111111', 'mi secreto', 'Luis']) assert.ok(!queda.includes(dato), 'quedó ' + dato);
  assert.equal(red.correos.length, 0);
});

test('reposo: si Meta no acepta el aviso, la persona lo recibe cuando vuelve a escribir', async () => {
  const env = await preparar(); await cancelarNegocio(env, 'dulce');
  const original = globalThis.fetch; globalThis.fetch = async () => new Response('{}', { status: 500 });
  try { await assert.rejects(procesar(env, msg())); } finally { globalThis.fetch = original; }
  const red = simularRed([]); try { await procesar(env, msg()); } finally { red.restaurar(); }
  assert.equal(red.enviados.length, 1);
});

test('reciclaje: antes de los 15 días no se asigna; después sí, y no queda nada del anterior', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 5, 15) });
  const env = await preparar(); await cancelarNegocio(env, 'dulce');
  const nuevo = { slug: 'dulce', nombre: 'Pizza Sur', correo: 'p@e.com', phone_number_id: '222' };
  let red = simularRed([]); try { await procesar(env, msg()); } finally { red.restaurar(); }
  t.mock.timers.setTime(Date.now() + REPOSO_MS - 1);
  assert.match((await guardarNegocio(env, nuevo, '111')).error, /en reposo.*20 de enero/);
  t.mock.timers.setTime(Date.now() + 1);
  red = simularRed([responde('hola, somos Pizza Sur')]);
  try {
    await procesar(env, msg()); assert.equal(red.enviados.length, 0, 'libre y sin asignar: no contesta');
    assert.ok(!volcado(env.WA_DB).includes('Dulce')); assert.equal(cuantos(env.WA_DB, 'neg_reposo_aviso'), 0);
    // La cookie del dueño anterior no abre el panel de quien reutiliza el identificador.
    const vieja = await sesion(env, 'dulce');
    assert.equal((await guardarNegocio(env, nuevo, '111')).ok, true);
    assert.equal((await panel.onRequestGet({ request: req('/api/negocio', { cookie: vieja }), env })).status, 401);
    await procesar(env, msg()); assert.match(red.enviados[0].b.text.body, /Pizza Sur/);
  } finally { red.restaurar(); }
});

test('cancelar mientras la IA responde: no habla por el negocio ni deja un pedido suelto', async () => {
  for (const pasos of [[responde('soy Dulce Hogar')], [pide(), responde('soy Dulce Hogar')]]) {
    const env = await preparar(); const red = simularRed([...pasos]);
    const simulada = globalThis.fetch; let cancelado = false;
    globalThis.fetch = async (u, op) => { if (String(u).includes('anthropic') && !cancelado) { cancelado = true; await cancelarNegocio(env, 'dulce'); } return simulada(u, op); };
    try { await procesar(env, msg()); } finally { red.restaurar(); }
    assert.deepEqual(red.enviados.map((e) => e.b.text.body), ['Este número ya no atiende a Dulce Hogar.']);
    assert.equal(cuantos(env.WA_DB, 'neg_pedido'), 0); assert.equal(red.correos.length, 0);
  }
});

test('cancelar un negocio sin número: se borra y no hay reposo', async () => {
  const env = await preparar(); await env.WA_DB.prepare('UPDATE negocio SET phone_number_id = NULL').run();
  assert.equal((await cancelarNegocio(env, 'dulce')).libre_at, null);
  assert.equal((await numerosEnReposo(env)).length, 0); assert.equal(cuantos(env.WA_DB, 'negocio'), 0);
});

import * as equipo from '../functions/api/equipo/whatsapp.js';
test('equipo: cancelar pide sesión de Access y el nombre exacto; la lista muestra el reposo', async () => {
  const env = { ...(await preparar()), ACCESS_TEAM: 'cruztrd', ACCESS_AUD: 'aud1', EQUIPO_CORREOS: 'esteban@cruztrd.com' };
  await env.WA_DB.prepare('CREATE TABLE wa_evento (id INTEGER PRIMARY KEY, conv_id INTEGER, tipo TEXT, detalle TEXT, creado_at INTEGER)').run();
  const par = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', par.publicKey)), kid: 'k1' };
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const d = b64u({ alg: 'RS256', kid: 'k1' }) + '.' + b64u({ iss: 'https://cruztrd.cloudflareaccess.com', aud: ['aud1'], exp: Math.floor(Date.now() / 1000) + 600, email: 'esteban@cruztrd.com' });
  const token = d + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', par.privateKey, new TextEncoder().encode(d))).toString('base64url');
  const pedir = async (cuerpo, conToken = true) => {
    const r = req('/api/equipo/whatsapp?vista=negocios', { metodo: cuerpo ? 'POST' : 'GET', cuerpo }); if (conToken) r.headers.set('cf-access-jwt-assertion', token);
    const res = await (cuerpo ? equipo.onRequestPost : equipo.onRequestGet)({ request: r, env }); return { status: res.status, ...(await res.json()) };
  };
  const original = globalThis.fetch; globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }));
  try {
    assert.equal((await pedir({ accion: 'cancelar_negocio', slug: 'dulce', confirmar: 'Dulce Hogar' }, false)).status, 403);
    assert.equal((await pedir({ accion: 'cancelar_negocio', slug: 'dulce', confirmar: 'dulce' })).status, 400);
    assert.equal((await pedir({ accion: 'cancelar_negocio', slug: 'nadie', confirmar: 'x' })).status, 404);
    assert.equal((await pedir()).negocios.length, 1);
    assert.equal((await pedir({ accion: 'cancelar_negocio', slug: 'dulce', confirmar: ' Dulce  Hogar ' })).status, 200);
    const l = await pedir(); assert.equal(l.negocios.length, 0); assert.equal(l.reposo[0].nombre, 'Dulce Hogar');
  } finally { globalThis.fetch = original; }
  const ev = await env.WA_DB.prepare('SELECT tipo, detalle FROM wa_evento').first();
  assert.equal(ev.tipo, 'negocio_cancelado'); assert.ok(!ev.detalle.includes('Dulce'));
});

test('un número que ya usaron clientes no se quita ni se cambia sin cancelar; uno sin uso sí', async () => {
  const env = await preparar();
  const ficha = (pnid) => ({ slug: 'dulce', nombre: 'Dulce Hogar', correo: 'duena@ejemplo.com', phone_number_id: pnid, catalogo: CAT });
  assert.equal((await guardarNegocio(env, ficha('223'), '111')).ok, true);
  assert.equal((await guardarNegocio(env, ficha('222'), '111')).ok, true);
  const red = simularRed([responde()]); try { await procesar(env, msg()); } finally { red.restaurar(); }
  for (const p of ['333', null]) assert.match((await guardarNegocio(env, ficha(p), '111')).error, /sin cancelarlo/);
  assert.equal((await guardarNegocio(env, ficha('222'), '111')).ok, true);
});

test('cancelar mientras se baja el audio: llega el aviso de reposo, no una respuesta del negocio', async () => {
  const env = await preparar(); const red = simularRed([]); const simulada = globalThis.fetch;
  globalThis.fetch = async (u, op) => { if (String(u).endsWith('/m1')) { await cancelarNegocio(env, 'dulce'); return new Response('{}', { status: 500 }); } return simulada(u, op); };
  try { await procesar(env, msg({ tipo: 'audio', texto: null, mediaId: 'm1' })); } finally { red.restaurar(); }
  assert.deepEqual(red.enviados.map((e) => e.b.text.body), ['Este número ya no atiende a Dulce Hogar.']);
});

test('cancelar mientras falla el envío: el dueño anterior no recibe datos del cliente por correo', async () => {
  const env = await preparar();
  const red = simularRed([{ content: [{ type: 'tool_use', id: 'b', name: 'responder', input: { texto: 'ya te atienden', etapa: 'nuevo', derivar: true } }] }]);
  const simulada = globalThis.fetch;
  globalThis.fetch = async (u, op) => { if (op && op.body && JSON.parse(op.body).type === 'text') { await cancelarNegocio(env, 'dulce'); return new Response('{}', { status: 500 }); } return simulada(u, op); };
  try { await procesar(env, msg()); } finally { red.restaurar(); }
  assert.equal(red.correos.length, 0);
});

test('reposo vencido: el nombre se borra con el tráfico de cualquier número alquilado', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 5, 15) });
  const env = await preparar(); await guardarNegocio(env, { slug: 'otro', nombre: 'Otro', correo: 'o@e.com', phone_number_id: '333' }, '111');
  await cancelarNegocio(env, 'dulce'); t.mock.timers.setTime(Date.now() + REPOSO_MS);
  const red = simularRed([responde()]); try { await procesar(env, msg({ phoneNumberId: '333' })); } finally { red.restaurar(); }
  assert.ok(!volcado(env.WA_DB).includes('Dulce'));
});

test('enlace de entrada del dueño anterior no abre el panel de quien reutiliza el identificador', async () => {
  const env = await preparar(); const red = simularRed([]);
  try { await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cuerpo: { accion: 'enlace', n: 'dulce' } }), env }); } finally { red.restaurar(); }
  const q = new URL(/https:\S+/.exec(red.correos[0].text)[0]).searchParams;
  await cancelarNegocio(env, 'dulce'); await guardarNegocio(env, { slug: 'dulce', nombre: 'Pizza', correo: 'p@e.com' }, '111');
  const r = await panel.onRequestPost({ request: req('/api/negocio', { metodo: 'POST', cuerpo: { accion: 'entrar', n: q.get('n'), v: q.get('v'), t: q.get('t') } }), env });
  assert.equal(r.status, 400);
});
