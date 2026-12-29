// Notas de voz de los números alquilados: transcripción, respuesta con voz, control de cifras y topes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHmac } from 'node:crypto';
import { onRequestPost } from '../functions/api/whatsapp.js';
import { asegurarEsquema, procesarNegocio, cancelarNegocio, terminosAudio, guionVoz, montosHablados, textoSeguro, nxm } from '../functions/api/whatsapp-negocio.js';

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

const CAT = JSON.stringify([{ codigo: 'TORTA', nombre: 'Torta de chocolate', precio: 18.5 }, { codigo: 'CUP', nombre: 'Cupcake', precio: 2 }]);
const NEG = { nombre: 'Dulce Hogar', catalogo: CAT, conocimiento: '', pago: '' };

async function preparar() {
  const db = d1();
  await asegurarEsquema(db);
  db.crudo.exec('CREATE TABLE wa_evento (id INTEGER PRIMARY KEY, conv_id INTEGER, tipo TEXT, detalle TEXT, creado_at INTEGER)');
  await db.prepare("INSERT INTO negocio (slug, phone_number_id, nombre, correo, catalogo, creado_at) VALUES ('dulce', '222', 'Dulce Hogar', 'd@e.com', ?1, 1)").bind(CAT).run();
  return { WA_DB: db, WA_TOKEN: 't', WA_PHONE_NUMBER_ID: '111', ANTHROPIC_API_KEY: 'k', ELEVENLABS_API_KEY: 'e' };
}
const audio = (o) => ({ phoneNumberId: '222', waId: '593911111111', nombre: 'Luis', waMessageId: 'in' + Math.random(), tipo: 'audio', texto: null, mediaId: 'm1', cuando: Date.now(), ...o });

// Simula Meta, ElevenLabs y la IA. stt: respuestas por modelo; tts: estado HTTP de la voz.
async function correr(env, mensajes, { ia = {}, stt = {}, tts = 200, alHablar, tambien } = {}) {
  const pasos = [], transcripciones = [], guiones = [], aIA = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, op = {}) => {
    const u = String(url), R = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
    if (u.includes('/speech-to-text')) {
      const modelo = op.body.get('model_id'); transcripciones.push({ modelo, terminos: op.body.getAll('keyterms'), cifras: op.body.get('numbers_format') });
      const e = stt[modelo] || 200; return e === 200 ? R({ text: 'quiero seis cupcakes' }) : R({}, e);
    }
    if (u.includes('/text-to-speech/')) { guiones.push(JSON.parse(op.body).text); if (alHablar) await alHablar(); return new Response(new Uint8Array(tts === 200 ? 2000 : 0), { status: tts }); }
    if (u.startsWith('https://api.anthropic.com')) { aIA.push(JSON.parse(op.body)); return R({ content: [{ type: 'tool_use', id: 'b', name: 'responder', input: { texto: 'El cupcake cuesta $2.00. ¿Te anoto 6?', etapa: 'interesado', ...ia } }] }); }
    if (u.endsWith('/media')) { pasos.push('subir ' + u.split('/').at(-2)); return R({ id: 'media9' }); }
    if (u.endsWith('/messages')) { const b = JSON.parse(op.body); if (b.type) pasos.push(b.type === 'audio' ? b : b.type); return R({ messages: [{ id: 'out' + Math.random() }] }); }
    if (u.endsWith('/m1')) return R({ url: 'https://archivo.meta/x', mime_type: 'audio/ogg' });
    if (u === 'https://archivo.meta/x') return new Response(new Uint8Array(50));
    throw new Error('red no simulada: ' + u);
  };
  try { for (const m of mensajes) { const voz = await procesarNegocio(env, m); if (voz) await voz(); } if (tambien) await tambien(); } finally { globalThis.fetch = original; }
  return { pasos, transcripciones, guiones, aIA, eventos: env.WA_DB.crudo.prepare('SELECT tipo, detalle FROM wa_evento').all() };
}
const salientes = (env) => env.WA_DB.crudo.prepare("SELECT tipo, texto FROM neg_msg WHERE dir = 'out' ORDER BY id").all();

test('nota de voz: se transcribe con scribe_v3 y contesta primero por escrito y después con voz', async () => {
  const env = await preparar();
  const r = await correr(env, [audio()], { ia: { voz: 'Los cupcakes te salen en 6.' } });
  assert.deepEqual(r.transcripciones, [{ modelo: 'scribe_v3', terminos: ['Dulce Hogar', 'Torta de chocolate', 'Cupcake'], cifras: 'digits' }]);
  assert.deepEqual(r.pasos.slice(0, 2), ['text', 'subir 222']);
  assert.deepEqual(r.pasos[2].audio, { id: 'media9', voice: true });
  assert.deepEqual(r.guiones, ['El cupcake cuesta 2 dólares. ¿Te anoto 6?']);
  assert.deepEqual(salientes(env).map((m) => m.tipo), ['texto', 'audio']);
  assert.equal(r.eventos.length, 0);
});

test('mensaje escrito: no hay respuesta con voz aunque la IA mande un guion', async () => {
  const r = await correr(await preparar(), [audio({ tipo: 'texto', texto: 'hola', mediaId: null })], { ia: { voz: 'Hola, ¿qué te anoto?' } });
  assert.deepEqual(r.pasos, ['text']); assert.equal(r.guiones.length, 0);
});

test('si scribe_v3 rechaza el pedido, prueba scribe_v2 sin términos y lo deja anotado', async () => {
  const env = await preparar(); const r = await correr(env, [audio()], { stt: { scribe_v3: 400 } });
  assert.deepEqual(r.transcripciones.map((t) => [t.modelo, t.terminos.length]), [['scribe_v3', 3], ['scribe_v2', 0]]);
  assert.equal(env.WA_DB.crudo.prepare("SELECT texto FROM neg_msg WHERE dir = 'in'").get().texto, 'quiero seis cupcakes');
  assert.equal(r.eventos[0].tipo, 'audio_modelo');
});

test('si no se puede transcribir, pide escribir y queda anotado', async () => {
  const env = await preparar(); const r = await correr(env, [audio()], { stt: { scribe_v3: 500 } });
  assert.match(salientes(env)[0].texto, /No pude escuchar bien/); assert.equal(r.aIA.length, 0);
  assert.equal(r.eventos[0].tipo, 'audio_sin_transcribir');
});

test('si la voz falla, el cliente igual tiene el texto', async () => {
  const env = await preparar(); const r = await correr(env, [audio()], { tts: 500 });
  assert.deepEqual(r.pasos, ['text']); assert.match(salientes(env)[1].texto, /no se pudo enviar/); assert.equal(r.eventos[0].tipo, 'voz_fallida');
});

test('la voz no gasta el tope de respuestas ni el de audios, no vuelve a la IA y tiene su propio tope', async () => {
  const env = await preparar(); env.NEG_VOCES_MES = '1'; env.NEG_AUDIOS_MES = '2';
  await env.WA_DB.prepare('UPDATE negocio SET tope_ia_mes = 2').run();
  const r = await correr(env, [audio(), audio()]);
  assert.equal(r.transcripciones.length, 2, 'la voz enviada no cuenta como audio recibido');
  assert.equal(r.guiones.length, 1, 'tope de voz'); assert.deepEqual(salientes(env).map((m) => m.tipo), ['texto', 'audio', 'texto']);
  assert.ok(!JSON.stringify(r.aIA[1].messages).includes('respuesta con voz'));
});

test('si la IA inventa un precio, la voz tampoco lo dice', async () => {
  const r = await correr(await preparar(), [audio()], { ia: { texto: 'Te la dejo en $5', voz: 'Te la dejo en $5' } }).catch((e) => e);
  assert.equal(r.guiones.length, 1); assert.match(r.guiones[0], /una persona de Dulce Hogar/);
});

test('si el negocio se cancela mientras se genera la voz, no se manda', async () => {
  const env = await preparar(); const r = await correr(env, [audio()], { alHablar: () => cancelarNegocio(env, 'dulce') });
  assert.deepEqual(r.pasos, ['text']); assert.equal(salientes(env).length, 0);
});

test('una voz que falla también gasta el tope: ElevenLabs ya la cobró', async () => {
  const env = await preparar(); env.NEG_VOCES_MES = '1';
  assert.equal((await correr(env, [audio(), audio()], { tts: 500 })).guiones.length, 1);
});

test('guion: con cualquier cifra o promoción se lee el texto revisado', () => {
  const t = 'La torta cuesta $18.50, ¿te anoto dos?';
  for (const malo of ['Lleva dos por uno hoy', 'La torta cuesta $18.50', 'Te sale en quince', 'Te lo dejo a uno cada uno', 'Te sale a mitad de precio', 'Son veintidós dólares', 'Tienes envío gratis hoy', '', null]) assert.equal(guionVoz(malo, t, NEG, []), t);
  assert.equal(guionVoz('Claro que sí, ¿para cuándo la quieres?', t, NEG, []), 'Claro que sí, ¿para cuándo la quieres?');
  assert.equal(guionVoz(null, 'Paga aquí: https://pay.me/x\nTorta $18.50\nGracias', NEG, []), 'Paga aquí: el enlace que te escribí. Torta $18.50. Gracias');
  assert.equal(guionVoz(null, 'a'.repeat(700), NEG, []), null, 'un texto muy largo no se lee');
});

test('promociones en letras: solo si están en la ficha', () => {
  assert.equal(textoSeguro('Hoy tienes dos por uno', NEG, []).ok, false);
  assert.equal(textoSeguro('Hoy tienes dos por uno', { ...NEG, conocimiento: 'Martes 2x1' }, []).ok, true);
  assert.equal(textoSeguro('Hoy 2x1', { ...NEG, conocimiento: 'Cupcakes 3 por 2.50 dólares. Mesa de 3 por 2 metros. Lunes 3x2' }, []).ok, false, 'otra promoción no la autoriza');
  assert.equal(textoSeguro('El envío te sale a costo cero', NEG, []).ok, false);
  for (const t of ['Son 3 por 2.50 dólares', 'El paquete cuesta $3 por 2 unidades', 'La mesa mide 3 por 2 metros']) assert.deepEqual(nxm(t), []);
  assert.deepEqual(['dos por uno', '2 x 1', 'cuatro por tres'].flatMap(nxm), ['2x1', '2x1', '4x3']);
});

test('un aviso con dos clientes: la voz del primero espera a que el segundo tenga su texto', async () => {
  const env = { ...(await preparar()), WA_APP_SECRET: 's' };
  const valor = (de, o) => ({ metadata: { phone_number_id: '222' }, contacts: [{ wa_id: de, profile: { name: 'X' } }], messages: [{ from: de, id: 'w' + de, timestamp: String(Math.floor(Date.now() / 1000)), ...o }] });
  const cuerpo = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: valor('593911111111', { type: 'audio', audio: { id: 'm1', mime_type: 'audio/ogg' } }) }, { field: 'messages', value: valor('593922222222', { type: 'text', text: { body: 'hola' } }) }] }] });
  const firma = 'sha256=' + createHmac('sha256', 's').update(cuerpo).digest('hex');
  let trabajo;
  const r = await correr(env, [], { tambien: async () => { await onRequestPost({ request: new Request('https://cruztrd.com/api/whatsapp', { method: 'POST', body: cuerpo, headers: { 'x-hub-signature-256': firma } }), env, waitUntil: (p) => { trabajo = p; } }); await trabajo; } });
  assert.deepEqual(r.pasos.map((p) => p.type || p), ['text', 'text', 'subir 222', 'audio']);
});

test('montos dichos como se hablan', () => {
  assert.equal(montosHablados('Son $18.50, o $3, o $1, o $0.50, o $1,200 y USD 12,05 dólares.'), 'Son 18 dólares con 50 centavos, o 3 dólares, o 1 dólar, o 50 centavos, o 1200 dólares y 12 dólares con 5 centavos.');
  assert.equal(montosHablados('Cuesta $12.00.'), 'Cuesta 12 dólares.');
});

test('términos: dentro de los límites de ElevenLabs', () => {
  const cat = JSON.stringify([{ codigo: 'a', nombre: 'Torta <grande> de tres leches con fresa y crema', precio: 1 }, ...Array.from({ length: 150 }, (_, i) => ({ codigo: 'p' + i, nombre: 'Producto ' + i, precio: 1 }))]);
  const l = terminosAudio({ nombre: 'Dulce', catalogo: cat });
  assert.equal(l.length, 100); assert.ok(l.every((t) => t.length <= 50 && t.split(' ').length <= 5 && !/[<>{}[\]\\]/.test(t)));
});
