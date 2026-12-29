// El chat que arma el panel de un negocio, sin red: node --test qa/
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { asegurarEsquema, sistemaNegocio, decidirNegocio, cancelarNegocio, guardarNegocio, textoSeguro } from '../functions/api/whatsapp-negocio.js';
import { taparClaves } from '../functions/api/whatsapp.js';
import { armar, activar, descartar, verArmado, aplicar, inventados, precios, TOPE_ARMADO_MES } from '../functions/api/armar-crm.js';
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
  assert.match(v.chat[1].texto, /falta el precio de: Torta, Vela[^]*aparecía 5 [^]*2201234567/);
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
  await descartar(env, n, (await verArmado(env, n)).ver); const v = await verArmado(env, n);
  assert.deepEqual([v.chat.length, v.propuesta, v.quedan], [3, null, TOPE_ARMADO_MES - 1], 'descartar conserva la conversación y no devuelve cupo');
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

test('números: se reconoce lo que el dueño escribió de otra forma y se detecta lo inventado', () => {
  const pasa = [['Envío $1.200, 10%, cuenta 22 0123-4567', '1.200, el 10 por ciento, 2201234567'], ['Abre de 9:00 a 18:30', 'de 9 a 6 y media'], ['Tel. +593 98 765 4321', '0987654321'],
    ['2 sabores', 'tengo dos sabores'], ['Cuesta $35', 'treinta y cinco dólares'], ['cuenta 2201234567 cédula 0102030405', 'cuenta 2201234567 0102030405'], ['8-12 y 14-18', '8-12 14-18'], ['envío gratis', 'el envío es gratis'], ['$18.50', '18,5']];
  for (const [t, f] of pasa) assert.deepEqual(inventados(t, f), [], t);
  const nada = 'vendo tortas a 18 y abro a las 9';
  for (const t of ['cuesta 25', '15$', '€15', 'quince dólares', 'diez por ciento', '50 centavos', '2201.234.567', '2201/2345/67', '2201–2345–67', 'cuenta 4321', '2x1', 'envío gratis', 'abre 10:00', '$18.90']) assert.notDeepEqual(inventados(t, nada), [], t);
  assert.ok(inventados('$50', 'a 18,50').length, 'los centavos no son otro número');
  assert.deepEqual([...precios('abro de 9:00 a 18:00, 10% en efectivo, torta 20')], [2000]);
});

test('sin precio no entra en $0; los nombres tampoco traen números inventados', () => {
  const vig = { campos: [], catalogo: [], conocimiento: '', pago: '', pedidos: true };
  const r = aplicar(vig, { campos: [{ nombre: 'Abono de $50' }], catalogo_poner: [{ nombre: 'Torta', precio: 0 }, { nombre: 'Pan (antes $40)', precio: 18 }] }, 'tortas, pan a 18. Abro de 9:00 a 18:00');
  assert.deepEqual([r.config.catalogo, r.config.campos], [[], []]); assert.match(r.notas.join(), /precio de: Torta/); assert.deepEqual(r.raros, ['50', '40']);
});

test('si la IA pone un número de más, se le devuelve una vez y se guarda la corrección', async () => {
  const env = await preparar(), n = negocio(env), pasos = [{ mensaje: 'a', conocimiento: 'Abre de 9 a 18.' }, { mensaje: 'b', conocimiento: 'Abre de 9 a 6.' }]; let msgs;
  await armar(env, n, 'abro de 9 a 6', async (e, s, m) => { msgs = m; return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'a', name: 'proponer', input: pasos.shift() }] }; });
  assert.match(msgs[2].content[0].content, /18/);
  const v = await verArmado(env, n); assert.equal(v.propuesta.conocimiento, 'Abre de 9 a 6.'); assert.deepEqual(v.chat.map((m) => m.texto), ['abro de 9 a 6', 'b']);
});

test('campos con nombres parecidos no se pisan', () => {
  const vig = { campos: [{ clave: 'talla', nombre: 'Talla de camisa' }], catalogo: [], conocimiento: '', pago: '', pedidos: true };
  const r = aplicar(vig, { campos: [{ nombre: 'Talla' }, { clave: 'talla', nombre: 'Talla de camisa' }, { nombre: 'Mensaje para la tarjeta' }, { nombre: 'Dirección de entrega del pedido en Quito' }, { nombre: 'Dirección de entrega del pedido en Cuenca' }] }, '');
  assert.deepEqual(r.config.campos.map((c) => c.clave), ['talla_2', 'talla', 'mensaje_para_la_tarjeta', 'direccion_de_entrega_del_p', 'direccion_de_entrega_del_p_2']);
});

test('claveles, pinturas y pinchos no son claves; una clave sí se tapa; el RUC se conserva', async () => {
  const t = 'claveles a $2, pinturas a $5, pinceles, spinning, pinchos y pasteles';
  assert.equal(taparClaves(t), t);
  for (const x of ['mi clave es abc123', 'PIN: 4455', 'la contraseña abc', 'token=xyz', 'clave1234']) assert.match(taparClaves(x), /\[clave tapada\]$/, x);
  const env = await preparar(), n = negocio(env);
  await armar(env, n, 'Cuenta 2201234567, RUC 1790012345001. Tarjeta 4111 1111 1111 1111', ia({ mensaje: 'ok', pago: 'Cuenta 2201234567, RUC 1790012345001' }));
  const v = await verArmado(env, n); assert.equal(v.propuesta.pago, 'Cuenta 2201234567, RUC 1790012345001'); assert.ok(!v.chat[0].texto.includes('4111')); assert.match(v.chat[1].texto, /Tapé un número/);
});

test('la IA de WhatsApp puede repetir lo que dicen los nombres y detalles del catálogo; el equipo no borra lo que no manda', async () => {
  const n = { catalogo: JSON.stringify([{ codigo: 'B', nombre: 'Barra 70% cacao', precio: 3, detalle: 'Porción a $2' }]) };
  assert.equal(textoSeguro('La barra 70% cuesta $3 y la porción $2', n, []).ok, true); assert.equal(textoSeguro('A $1', n, []).ok, false);
  const env = await preparar({ catalogo: [{ codigo: 'A', nombre: 'a', precio: 1 }], pago: 'Efectivo' });
  await guardarNegocio(env, { slug: 'dulce', nombre: 'Dulce Hogar', correo: 'd@e.com', phone_number_id: '222', estado: 'activo', pago: null }, '111');
  assert.deepEqual([JSON.parse(negocio(env).catalogo).length, negocio(env).pago, negocio(env).estado], [1, null, 'activo']);
});

test('precios como los escribe la gente: centavos, «Combo 1: 12» y dos precios en letras', () => {
  const p = (t) => [...precios(t)].sort((a, b) => a - b);
  assert.deepEqual(p('pan a 50 centavos y café a 75 ctvs'), [50, 75]);
  assert.ok(precios('Combo 1: 12').has(1200)); assert.ok(precios('Combo 1: 12.50').has(1250)); assert.ok(precios('Masaje 1h 30 dólares').has(3000));
  assert.deepEqual(p('a cinco y diez dólares'), [500, 1000]); assert.deepEqual(p('treinta y cinco'), [3500]);
  assert.deepEqual(inventados('Pan: $0.50, 50 centavos', 'pan a 50 centavos'), []);
  assert.ok(inventados('50 centavos', 'a 50 dólares').length); assert.ok(inventados('cuatrocientos dólares', 'hola').length);
});

test('la corrección se suma a lo que sí valía; un campo «Constructor» no guarda basura', async () => {
  const env = await preparar(), n = negocio(env), pasos = [{ mensaje: 'a', campos: [{ nombre: 'Constructor' }], catalogo_poner: [{ nombre: 'Torta', precio: 18 }], conocimiento: 'Envío $4' }, { mensaje: 'b', conocimiento: 'Hacemos envíos.' }];
  await armar(env, n, 'torta a 18, con envío', async () => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'a', name: 'proponer', input: pasos.shift() }] }));
  const { propuesta: v } = await verArmado(env, n);
  assert.deepEqual([v.catalogo.length, v.campos[0].clave, v.conocimiento], [1, 'constructor_dato', 'Hacemos envíos.']);
});

test('un cambio de nombre rechazado deja el campo como estaba, con su clave', () => {
  const vig = { campos: [{ clave: 'fecha', nombre: 'Fecha de entrega' }], catalogo: [], conocimiento: '', pago: '', pedidos: true };
  const r = aplicar(vig, { campos: [{ clave: 'fecha', nombre: 'Fecha de entrega (24 h antes)' }, { nombre: 'Sabor' }] }, 'agrega sabor');
  assert.deepEqual(r.config.campos, [{ clave: 'fecha', nombre: 'Fecha de entrega' }, { clave: 'sabor', nombre: 'Sabor' }]);
});
