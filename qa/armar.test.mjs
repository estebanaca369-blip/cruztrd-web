// El chat que arma el panel de un negocio, sin red: node --test qa/
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { asegurarEsquema, sistemaNegocio, decidirNegocio, cancelarNegocio, guardarNegocio } from '../functions/api/whatsapp-negocio.js';
import { armar, activar, descartar, verArmado, aplicar, inventados, numeros, TOPE_ARMADO_MES } from '../functions/api/armar-crm.js';
import * as panel from '../functions/api/negocio.js';

function d1(s = new DatabaseSync(':memory:')) {
  const prepare = (sql) => { let a = []; const o = { bind: (...x) => { a = x.map((v) => (v === undefined ? null : v)); return o; }, run: async () => ({ meta: { changes: s.prepare(sql).run(...a).changes } }), first: async () => s.prepare(sql).get(...a) || null, all: async () => ({ results: s.prepare(sql).all(...a) }) }; return o; };
  return { prepare, batch: async (ps) => { for (const p of ps) await p.run(); }, crudo: s };
}
async function preparar(extra = {}) {
  const env = { WA_APP_SECRET: 's', WA_DB: d1() };
  const r = await guardarNegocio(env, { slug: 'dulce', nombre: 'Dulce Hogar', correo: 'd@e.com', phone_number_id: '222', ...extra }, '111');
  assert.equal(r.ok, true);
  return env;
}
const negocio = (env) => env.WA_DB.crudo.prepare("SELECT * FROM negocio WHERE slug = 'dulce'").get();
const ia = (input, ver) => async (env, sistema, msgs) => { if (ver) ver(sistema, msgs); return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'a', name: 'proponer', input }] }; };
const TORTAS = { mensaje: 'Mira.', campos: [{ nombre: 'Fecha de entrega' }, { nombre: 'Sabor' }], catalogo_poner: [{ nombre: 'Torta de chocolate', precio: 18.5 }], conocimiento: 'Envío en Quito: $3.' };
const PIDE = 'Vendo tortas de chocolate a 18,50. Envío en Quito 3 dólares. Quiero saber fecha y sabor';

test('proponer no cambia nada; al activar queda en la ficha y la IA de WhatsApp lo usa', async () => {
  const env = await preparar(), antes = negocio(env);
  assert.equal((await armar(env, antes, PIDE, ia(TORTAS))).ok, true);
  assert.deepEqual(negocio(env), antes, 'la ficha sigue igual');
  const v = await verArmado(env, negocio(env));
  assert.deepEqual(v.propuesta.campos, [{ clave: 'fecha_de_entrega', nombre: 'Fecha de entrega' }, { clave: 'sabor', nombre: 'Sabor' }]);
  assert.deepEqual(v.propuesta.catalogo, [{ codigo: 'TORTA-DE-CHOCOLATE', nombre: 'Torta de chocolate', precio: 18.5, detalle: '' }]);
  assert.deepEqual([v.chat.map((m) => m.de), v.quedan], [['yo', 'ia'], TOPE_ARMADO_MES - 1]);
  assert.equal((await activar(env, negocio(env), v.ver)).ok, true);
  assert.match(sistemaNegocio(negocio(env)), /\[TORTA-DE-CHOCOLATE\] Torta de chocolate: \$18\.50[^]*fecha_de_entrega: Fecha de entrega/);
  const d = await verArmado(env, negocio(env));
  assert.equal(d.propuesta, null);
  assert.equal((await activar(env, negocio(env), d.ver)).estado, 409, 'no hay nada más por activar');
});

test('la IA no inventa: precios, montos, porcentajes y cuentas salen del dueño o de su ficha', async () => {
  const env = await preparar();
  await armar(env, negocio(env), 'vendo tortas y cupcakes a 2', ia({ mensaje: 'Va.', catalogo_poner: [{ nombre: 'Torta', precio: 20 }, { nombre: 'Cupcake', precio: 2 }, { nombre: 'Vela' }], conocimiento: 'Envío $5', pago: 'Banco X, cuenta 2201234567' }));
  const v = await verArmado(env, negocio(env));
  assert.deepEqual(v.propuesta.catalogo.map((p) => p.nombre), ['Cupcake']);
  assert.ok(!('conocimiento' in v.propuesta) && !('pago' in v.propuesta));
  assert.match(v.chat[1].texto, /falta el precio de: Torta, Vela[^]*\$5\.00[^]*2201234567/);
  assert.deepEqual(inventados('10% y cuenta 22 0123-4567, envío $1.200', 'el 10 por ciento, 2201234567, 1.200'), []);
  assert.ok(numeros('1.200').has(120000) && numeros('18,50').has(1850));
  // Lo que ya estaba en la ficha se conserva aunque el dueño no lo repita.
  const env2 = await preparar({ conocimiento: 'Envío $3', catalogo: [{ codigo: 'T', nombre: 'Torta', precio: 20 }] });
  await armar(env2, negocio(env2), 'abro a las 9', ia({ mensaje: 'Va.', conocimiento: 'Envío $3. Abre a las 9.', catalogo_poner: [{ codigo: 'T', nombre: 'Torta', precio: 25 }] }));
  const v2 = await verArmado(env2, negocio(env2));
  assert.deepEqual(v2.propuesta, { conocimiento: 'Envío $3. Abre a las 9.' });
});

test('campos: los que ya existen conservan su clave y no se piden claves ni tarjetas', () => {
  const vig = { campos: [{ clave: 'cedula', nombre: 'Cédula' }], catalogo: [], conocimiento: '', pago: '', pedidos: true };
  const r = aplicar(vig, { campos: [{ clave: 'cedula', nombre: 'Cédula o RUC' }, { nombre: 'Dirección' }, { nombre: 'Clave del banco' }, { nombre: 'Número de tarjeta' }] }, '');
  assert.deepEqual(r.config.campos, [{ clave: 'cedula', nombre: 'Cédula o RUC' }, { clave: 'direccion', nombre: 'Dirección' }]);
  assert.equal(r.notas.length, 2); assert.equal(vig.campos[0].nombre, 'Cédula');
});

test('Pedidos apagado: la IA de WhatsApp no puede registrar pedidos; encendido por defecto', async () => {
  const env = await preparar({ catalogo: [{ codigo: 'C', nombre: 'Corte', precio: 8 }] });
  assert.match(sistemaNegocio(negocio(env)), /registrar_pedido/);
  await armar(env, negocio(env), 'soy peluquería, no tomo pedidos', ia({ mensaje: 'Va.', pedidos: false }));
  await activar(env, negocio(env), (await verArmado(env, negocio(env))).ver);
  const n = negocio(env); assert.doesNotMatch(sistemaNegocio(n), /registrar_pedido/);
  let guardo = false, nombres;
  const r = await decidirNegocio({}, n, [], async () => { guardo = true; return 1; }, async (e, s, m, h) => { nombres = h.map((x) => x.name); return { content: [{ type: 'tool_use', id: 'x', name: 'registrar_pedido', input: { items: [{ codigo: 'C', cantidad: 1 }] } }] }; });
  assert.deepEqual([nombres, guardo, r.derivar], [['responder'], false, true]);
  assert.equal((await guardarNegocio(env, { slug: 'dulce', nombre: 'Dulce Hogar', correo: 'd@e.com', phone_number_id: '222' }, '111')).negocio.modulos, n.modulos, 'el equipo no lo enciende sin querer');
});

test('no se activa una propuesta vieja ni encima de una ficha que cambió', async () => {
  const env = await preparar();
  await armar(env, negocio(env), PIDE, ia(TORTAS));
  const v1 = await verArmado(env, negocio(env));
  await armar(env, negocio(env), 'y cupcakes a 2', ia({ mensaje: 'Va.', catalogo_poner: [{ nombre: 'Cupcake', precio: 2 }] }));
  assert.equal((await activar(env, negocio(env), v1.ver)).estado, 409);
  const v2 = await verArmado(env, negocio(env));
  assert.equal(v2.propuesta.catalogo.length, 2, 'el segundo mensaje suma al borrador');
  await guardarNegocio(env, { slug: 'dulce', nombre: 'Dulce Hogar', correo: 'd@e.com', phone_number_id: '222', pago: 'Efectivo' }, '111');
  assert.equal((await activar(env, negocio(env), v2.ver)).estado, 409);
  assert.equal(negocio(env).pago, 'Efectivo'); assert.equal(negocio(env).campos, '[]');
  assert.equal((await verArmado(env, negocio(env))).propuesta, null);
});

test('dos mensajes a la vez: el segundo no pisa al primero', async () => {
  const env = await preparar(), n = negocio(env);
  const lento = async () => { await armar(env, n, PIDE, ia(TORTAS)); return ia({ mensaje: 'Otra.', campos: [] })(); };
  assert.equal((await armar(env, n, 'otra cosa', lento)).estado, 409);
  assert.equal((await verArmado(env, n)).propuesta.campos.length, 2);
});

test('fallas y límites: nada se guarda si la IA falla, se corta o no usa la herramienta; tope mensual', async () => {
  const env = await preparar(), n = negocio(env); let llamadas = 0;
  assert.equal((await armar(env, n, '  ')).estado, 400);
  assert.equal((await armar(env, n, 'x'.repeat(6001))).estado, 400);
  assert.equal((await armar(env, n, 'a', async () => { throw new Error('x'); })).estado, 502);
  assert.equal((await armar(env, n, 'a', async () => ({ stop_reason: 'max_tokens', content: [{ type: 'tool_use', name: 'proponer', input: TORTAS }] }))).estado, 422);
  assert.equal((await armar(env, n, 'a', async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'hola' }] }))).estado, 502);
  assert.deepEqual((await verArmado(env, n)).chat, []);
  env.WA_DB.crudo.exec(`UPDATE neg_armado SET usos = ${TOPE_ARMADO_MES}`);
  assert.equal((await armar(env, n, 'a', async () => { llamadas++; })).estado, 429); assert.equal(llamadas, 0);
  env.WA_DB.crudo.exec('UPDATE neg_armado SET mes = 1');
  assert.equal((await armar(env, n, PIDE, ia(TORTAS))).ok, true, 'el mes siguiente vuelve a empezar');
  await descartar(env, n); const v = await verArmado(env, n);
  assert.deepEqual([v.chat, v.propuesta, v.quedan], [[], null, TOPE_ARMADO_MES - 1], 'descartar no devuelve cupo');
});

test('la conversación se recorta y siempre empieza con el dueño; las claves se tapan', async () => {
  const env = await preparar(), n = negocio(env); let ultimos;
  for (let i = 0; i < 14; i++) await armar(env, n, 'mi clave es secreta' + i, ia({ mensaje: 'ok' }, (s, m) => { ultimos = m; }));
  assert.equal(ultimos[0].role, 'user'); assert.equal(ultimos.at(-1).role, 'user');
  const t = env.WA_DB.crudo.prepare('SELECT chat FROM neg_armado').get().chat;
  assert.ok(JSON.parse(t).length <= 20 && !t.includes('secreta'));
});

test('cancelar borra también este chat, aunque la IA esté pensando', async () => {
  const env = await preparar(), n = negocio(env);
  await armar(env, n, PIDE, ia(TORTAS));
  assert.equal((await armar(env, n, 'más', async () => { await cancelarNegocio(env, 'dulce'); return ia(TORTAS)(); })).estado, 409);
  assert.equal(env.WA_DB.crudo.prepare('SELECT count(*) AS n FROM neg_armado').get().n, 0);
  assert.equal((await verArmado(env, n)).estado, 401);
  assert.equal(env.WA_DB.crudo.prepare('SELECT count(*) AS n FROM neg_armado').get().n, 0);
});

test('una base creada antes de los módulos recibe la columna y conserva sus datos', async () => {
  const s = new DatabaseSync(':memory:');
  s.exec("CREATE TABLE negocio (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, phone_number_id TEXT UNIQUE, telefono TEXT, nombre TEXT NOT NULL, logo_url TEXT, color TEXT, correo TEXT NOT NULL, brief TEXT, conocimiento TEXT, campos TEXT NOT NULL DEFAULT '[]', catalogo TEXT NOT NULL DEFAULT '[]', pago TEXT, estado TEXT NOT NULL DEFAULT 'piloto', tope_ia_mes INTEGER NOT NULL DEFAULT 1500, sesion_ver INTEGER NOT NULL DEFAULT 1, creado_at INTEGER NOT NULL, cancelado_at INTEGER); INSERT INTO negocio (slug, nombre, correo, creado_at) VALUES ('viejo', 'Viejo', 'v@e.com', 1)");
  await asegurarEsquema(d1(s)); await asegurarEsquema(d1(s));
  const n = s.prepare('SELECT * FROM negocio').get(); assert.deepEqual([n.nombre, n.modulos], ['Viejo', '{}']);
  assert.match(sistemaNegocio(n), /registrar_pedido/);
});

test('panel: el chat pide sesión, cada negocio ve el suyo y la petición a la IA es válida', async () => {
  const env = { ...(await preparar()), ANTHROPIC_API_KEY: 'k' };
  await guardarNegocio(env, { slug: 'otro', nombre: 'Otro', correo: 'o@e.com' }, '111');
  const pedir = async (slug, cuerpo) => {
    const h = { origin: 'https://cruztrd.com' }; if (slug) h.cookie = (await panel.cookieSesion(env, slug, env.WA_DB.crudo.prepare('SELECT sesion_ver AS v FROM negocio WHERE slug = ?').get(slug).v)).split(';')[0];
    const r = await (cuerpo ? panel.onRequestPost : panel.onRequestGet)({ request: new Request('https://cruztrd.com/api/negocio?vista=armar', { method: cuerpo ? 'POST' : 'GET', headers: h, body: cuerpo && JSON.stringify(cuerpo) }), env });
    return { status: r.status, ...(await r.json()) };
  };
  assert.equal((await pedir(null)).status, 401); assert.equal((await pedir(null, { accion: 'armar', texto: 'x' })).status, 401);
  let cuerpo; const original = globalThis.fetch;
  globalThis.fetch = async (u, op) => { assert.equal(String(u), 'https://api.anthropic.com/v1/messages'); cuerpo = JSON.parse(op.body); return new Response(JSON.stringify({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'a', name: 'proponer', input: TORTAS }] })); };
  try { assert.equal((await pedir('dulce', { accion: 'armar', texto: PIDE })).status, 200); } finally { globalThis.fetch = original; }
  assert.deepEqual([cuerpo.tool_choice.name, cuerpo.tools[0].name, cuerpo.messages.length], ['proponer', 'proponer', 1]);
  assert.deepEqual((await pedir('otro')).chat, []); assert.equal((await pedir('otro')).propuesta, null);
  const v = await pedir('dulce'); assert.equal((await pedir('otro', { accion: 'activar', ver: v.ver })).status, 409);
  assert.equal((await pedir('dulce', { accion: 'activar', ver: v.ver })).status, 200);
  assert.equal(negocio(env).campos.includes('sabor'), true);
});
