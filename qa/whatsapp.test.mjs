// Pruebas del WhatsApp de CruzTRD (sin red): node --test qa/
import test from 'node:test';
import assert from 'node:assert/strict';
import { firmaValida, leerAviso, taparClaves, cotizar, nuevaEtapa, botonesValidos, partirTexto, historialParaIA, decidirRespuesta, hex } from '../functions/api/whatsapp.js';
import { indicadores, usuarioAccess } from '../functions/api/equipo/whatsapp.js';

test('firma: válida, alterada y sin secreto', async () => {
  const cuerpo = '{"a":1}', sec = 'secreto-de-prueba';
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(sec), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const f = 'sha256=' + hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(cuerpo)));
  assert.equal(await firmaValida(cuerpo, f, sec), true);
  assert.equal(await firmaValida(cuerpo + ' ', f, sec), false);
  assert.equal(await firmaValida(cuerpo, f, ''), false);
  assert.equal(await firmaValida(cuerpo, 'sha256=zz', sec), false);
});

test('aviso de Meta: texto, botón, audio y estado', () => {
  const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ value: {
    metadata: { phone_number_id: '111' }, contacts: [{ wa_id: '593900000000', profile: { name: 'Ana' } }],
    messages: [
      { from: '593900000000', id: 'm1', timestamp: '1700000000', type: 'text', text: { body: 'Hola' } },
      { from: '593900000000', id: 'm2', timestamp: '1700000001', type: 'interactive', interactive: { button_reply: { title: 'Cotizar' } } },
      { from: '593900000000', id: 'm3', timestamp: '1700000002', type: 'audio', audio: { id: 'a1', mime_type: 'audio/ogg' } },
    ],
    statuses: [{ id: 'o1', status: 'read' }],
  } }] }] };
  const { entrantes, estados } = leerAviso(body);
  assert.equal(entrantes.length, 3);
  assert.deepEqual([entrantes[0].tipo, entrantes[0].texto, entrantes[0].nombre, entrantes[0].phoneNumberId], ['texto', 'Hola', 'Ana', '111']);
  assert.equal(entrantes[1].texto, 'Cotizar');
  assert.equal(entrantes[2].mediaId, 'a1');
  assert.deepEqual(estados, [{ waMessageId: 'o1', estado: 'leido', error: null }]);
  assert.deepEqual(leerAviso({ object: 'otro' }), { entrantes: [], estados: [] });
});

test('se tapan claves y tarjetas, no el texto normal', () => {
  assert.equal(taparClaves('mi clave es Perro2026!'), 'mi clave es [clave tapada]');
  assert.match(taparClaves('tarjeta 4111 1111 1111 1111 gracias'), /\[número tapado\] gracias/);
  assert.equal(taparClaves('quiero una app para 500 usuarios'), 'quiero una app para 500 usuarios');
});

test('cotizar usa la fórmula de la web', () => {
  // infra+seg+susc+pagos, s2: base 500/1200 + 400/900 + 300/700 + 400/850 + 350/750 = 1950 / 4400
  const c = cotizar({ capas: ['susc', 'pagos', 'seg'], escala: 's2' });
  assert.deepEqual(c.inversion_usd, [1950, 4400]);
  assert.deepEqual(c.capas, ['Infraestructura', 'Seguridad', 'Pagos', 'Suscripciones']);
  assert.deepEqual(c.semanas, [5, 7]);           // max(3, round(2+4*0.7)=5); +max(2, round(2.4)=2)
  assert.equal(c.operacion_usd_mes, 44);
  const s3 = cotizar({ capas: ['infra'], escala: 's3' });
  assert.equal(s3.inversion_usd[0], Math.round((900 * 1.15) / 50) * 50);
  const sinBase = cotizar({ capas: ['dash'], escala: 's1', tiene_base: true });
  assert.deepEqual(sinBase.capas, ['Dashboards y KPIs']);
  const wa = cotizar({ capas: [], escala: 'zz', integraciones: ['whatsapp_ia', 'inventada'] });
  assert.equal(wa.escala, '1.000 a 10.000 usuarios');
  assert.equal(wa.integraciones.length, 1);
});

test('la etapa solo avanza y «cliente» lo pone una persona', () => {
  assert.equal(nuevaEtapa('nuevo', 'cotizado'), 'cotizado');
  assert.equal(nuevaEtapa('reunion', 'nuevo'), 'reunion');
  assert.equal(nuevaEtapa('cotizado', 'cliente'), 'cotizado');
  assert.equal(nuevaEtapa('nuevo', 'descartado'), 'descartado');
  assert.equal(nuevaEtapa('calificado', 'descartado'), 'calificado');
  assert.equal(nuevaEtapa('cliente', 'reunion'), 'cliente');
});

test('botones y textos largos', () => {
  assert.deepEqual(botonesValidos(['Ver precios y planes completos', 'Ver precios y planes completos', ' ', 'Hablar', 'Otro', 'Cuarto']), ['Ver precios y planes', 'Hablar', 'Otro']);
  const p = partirTexto('a '.repeat(3000), 1000);
  assert.ok(p.length >= 6 && p.every((x) => x.length <= 1000));
});

test('historial: alterna roles, empieza por el cliente, marca a las personas', () => {
  const h = historialParaIA([
    { dir: 'out', autor: 'ia', tipo: 'texto', texto: 'hola' },
    { dir: 'in', autor: 'cliente', tipo: 'texto', texto: 'quiero una app' },
    { dir: 'in', autor: 'cliente', tipo: 'audio', texto: 'para delivery' },
    { dir: 'out', autor: 'humano', tipo: 'texto', texto: 'te llamo' },
    { dir: 'in', autor: 'cliente', tipo: 'imagen', texto: null },
  ], { mime: 'image/png', data: 'AAA' });
  assert.equal(h[0].role, 'user');
  assert.match(h[0].content[0].text, /quiero una app\n\[nota de voz, transcrita\] para delivery/);
  assert.match(h[1].content[0].text, /^\[Respondió una persona del equipo\]/);
  assert.equal(h[2].content[0].type, 'image');
});

test('decidirRespuesta: cotiza con la fórmula y luego responde', async () => {
  let vueltas = 0; let resultado = null;
  const ia = async (env, msgs) => {
    vueltas++;
    if (vueltas === 1) return { content: [{ type: 'tool_use', id: 't1', name: 'cotizar', input: { capas: ['susc'], escala: 's1' } }] };
    resultado = JSON.parse(msgs[msgs.length - 1].content[0].content);
    return { content: [{ type: 'tool_use', id: 't2', name: 'responder', input: { texto: 'Desde US$' + resultado.inversion_usd[0], etapa: 'cotizado' } }] };
  };
  const r = await decidirRespuesta({}, [{ role: 'user', content: [{ type: 'text', text: 'hola' }] }], ia);
  assert.equal(r.etapa, 'cotizado');
  assert.equal(r.texto, 'Desde US$' + resultado.inversion_usd[0]);
  const mal = await decidirRespuesta({}, [], async () => ({ content: [{ type: 'text', text: 'sin herramienta' }] }));
  assert.equal(mal.derivar, true);
});

test('indicadores del panel', () => {
  const t0 = 1_700_000_000_000;
  const convs = [
    { creada_at: t0, primera_resp_ia_at: t0 + 4000, etapa: 'cotizado', estado: 'ia' },
    { creada_at: t0, primera_resp_ia_at: t0 + 6000, etapa: 'reunion', estado: 'humano', derivada_at: t0 + 10000, primera_resp_humana_at: t0 + 10000 + 10 * 60000 },
    { creada_at: t0, primera_resp_ia_at: t0 + 5000, etapa: 'descartado', estado: 'cerrada' },
    { creada_at: t0, etapa: 'nuevo', estado: 'humano', derivada_at: t0 + 1000 },
  ];
  const i = indicadores(convs);
  assert.equal(i.contactos, 4);
  assert.equal(i.derivadas, 2);
  assert.equal(i.esperando_persona, 1);
  assert.equal(i.resueltas_por_ia_pct, 50);
  assert.equal(i.primera_respuesta_ia_seg.mediana, 5);
  assert.equal(i.respuesta_persona_min.mediana, 10);
  assert.equal(i.respuesta_persona_min.dentro_15_min_pct, 100);
  assert.equal(i.conversion.a_cotizado_pct, 66.7);
});

test('Access: firma RS256, audiencia, vencimiento y correo permitido', async () => {
  const par = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', par.publicKey)), kid: 'k1' };
  const b64u = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const firmar = async (cuerpo) => { const d = b64u({ alg: 'RS256', kid: 'k1' }) + '.' + b64u(cuerpo); const s = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', par.privateKey, new TextEncoder().encode(d)); return d + '.' + Buffer.from(s).toString('base64url'); };
  const env = { ACCESS_TEAM: 'cruztrd', ACCESS_AUD: 'aud1', EQUIPO_CORREOS: 'esteban@cruztrd.com' };
  const req = (t) => ({ headers: new Map([['cf-access-jwt-assertion', t]]) });
  const certs = async () => ({ keys: [jwk] });
  const ahora = Date.now(); const exp = Math.floor(ahora / 1000) + 600;
  assert.equal(await usuarioAccess(req(await firmar({ iss: 'https://cruztrd.cloudflareaccess.com', aud: ['aud1'], exp, email: 'Esteban@cruztrd.com' })), env, ahora, certs), 'esteban@cruztrd.com');
  assert.equal(await usuarioAccess(req(await firmar({ iss: 'https://cruztrd.cloudflareaccess.com', aud: ['otra'], exp, email: 'esteban@cruztrd.com' })), env, ahora, certs), null);
  assert.equal(await usuarioAccess(req(await firmar({ iss: 'https://cruztrd.cloudflareaccess.com', aud: ['aud1'], exp: 1, email: 'esteban@cruztrd.com' })), env, ahora, certs), null);
  assert.equal(await usuarioAccess(req(await firmar({ iss: 'https://cruztrd.cloudflareaccess.com', aud: ['aud1'], exp, email: 'intruso@x.com' })), env, ahora, certs), null);
  assert.equal(await usuarioAccess(req(await firmar({ iss: 'https://evil.example.com', aud: ['aud1'], exp, email: 'esteban@cruztrd.com' })), env, ahora, certs), null);
  const sinTeam = { ACCESS_AUD: 'aud1' };
  assert.equal(await usuarioAccess(req(await firmar({ iss: 'https://otro.cloudflareaccess.com', aud: ['aud1'], exp, email: 'esteban@cruztrd.com' })), sinTeam, ahora, certs), 'esteban@cruztrd.com');
  const t = await firmar({ iss: 'https://cruztrd.cloudflareaccess.com', aud: ['aud1'], exp, email: 'esteban@cruztrd.com' });
  assert.equal(await usuarioAccess(req(t.slice(0, -4) + 'AAAA'), env, ahora, certs), null);
  assert.equal(await usuarioAccess({ headers: new Map() }, env, ahora, certs), null);
});
