// Cloudflare Pages Function — /api/whatsapp
// WhatsApp de CruzTRD (Cloud API de Meta, directo). Plataforma de mensajería con IA de CRUZTRD CT S.A.S.
// Totalmente separada de Declárame: otra app de Meta, otra cuenta de WhatsApp Business, otra base (D1 WA_DB).
//
// Reglas que no se negocian:
//   · Cada aviso de Meta se verifica con su firma (X-Hub-Signature-256, HMAC-SHA256 con el App Secret).
//   · Nada que parezca una clave o una tarjeta se guarda ni se le pasa a la IA: se tapa antes.
//   · Las cifras de una cotización salen SOLO de la fórmula de la web (cotizar), nunca las inventa la IA.
//   · Fuera de la ventana de 24 h de Meta no se escribe (solo plantillas aprobadas, fase 2).
//   · Llaves y tokens viven solo como secretos cifrados de Cloudflare (env.*), nunca en el código.

import { procesarNegocio } from './whatsapp-negocio.js';

const AV = '2023-06-01';
const GRAPH = (env) => 'https://graph.facebook.com/' + ((env && env.WA_GRAPH_VERSION) || 'v23.0');
const MODELO = (env) => (env && env.WA_MODELO) || 'claude-sonnet-5-5';
const VENTANA_MS = 24 * 3600 * 1000;
const MAX_IA_POR_HORA = 30;      // por cliente: tope de respuestas de la IA (evita abusos de costo)
const AUDIO_MAX = 16 * 1024 * 1024;
const IMG_MAX = 5 * 1024 * 1024;
const VOZ_HASTA_MS = 15000;      // después de este tiempo ya no se empieza una respuesta con voz

// ── Utilidades puras (se prueban sin red) ────────────────────────────────────────────────────────
export function hex(buf) { return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''); }

export async function firmaValida(crudo, cabecera, secreto) {
  if (!secreto || typeof cabecera !== 'string' || !cabecera.startsWith('sha256=')) return false;
  const recibida = cabecera.slice(7).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(recibida)) return false;
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const esperada = hex(await crypto.subtle.sign('HMAC', k, typeof crudo === 'string' ? new TextEncoder().encode(crudo) : crudo));
  let d = 0; for (let i = 0; i < 64; i++) d |= esperada.charCodeAt(i) ^ recibida.charCodeAt(i);
  return d === 0;
}

// Lee el aviso de Meta: mensajes entrantes y estados de los que enviamos.
export function leerAviso(body) {
  const entrantes = [], estados = [];
  if (!body || body.object !== 'whatsapp_business_account' || !Array.isArray(body.entry)) return { entrantes, estados };
  for (const e of body.entry) for (const c of (e && e.changes) || []) {
    const v = c && c.value; if (!v) continue;
    const pnid = String((v.metadata && v.metadata.phone_number_id) || '');
    const nombres = new Map(((v.contacts) || []).map((k) => [String(k.wa_id), (k.profile && k.profile.name) || null]));
    for (const m of v.messages || []) {
      const t = m.type;
      let tipo = 'otro', texto = null, mediaId = null, mime = null;
      if (t === 'text') { tipo = 'texto'; texto = (m.text && m.text.body) || ''; }
      else if (t === 'interactive') { tipo = 'boton'; const i = m.interactive || {}; texto = (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || ''; }
      else if (t === 'button') { tipo = 'boton'; texto = (m.button && m.button.text) || ''; }
      else if (t === 'audio') { tipo = 'audio'; mediaId = m.audio && m.audio.id; mime = m.audio && m.audio.mime_type; }
      else if (t === 'image') { tipo = 'imagen'; mediaId = m.image && m.image.id; mime = m.image && m.image.mime_type; texto = (m.image && m.image.caption) || null; }
      else if (t === 'document') { tipo = 'documento'; texto = (m.document && m.document.caption) || null; }
      else if (t === 'video') { tipo = 'video'; texto = (m.video && m.video.caption) || null; }
      else if (t === 'location') { tipo = 'ubicacion'; }
      entrantes.push({ phoneNumberId: pnid, waId: String(m.from), nombre: nombres.get(String(m.from)) || null, waMessageId: String(m.id), tipo, texto, mediaId, mime, cuando: Number(m.timestamp) * 1000 || Date.now() });
    }
    for (const s of v.statuses || []) {
      const e2 = { sent: 'enviado', delivered: 'entregado', read: 'leido', failed: 'fallido' }[s.status];
      if (e2) estados.push({ waMessageId: String(s.id), estado: e2, error: s.errors && s.errors[0] ? String((s.errors[0].code || '') + ' ' + (s.errors[0].title || '')).trim().slice(0, 200) : null });
    }
  }
  return { entrantes, estados };
}

// Tapa lo que parece una clave, una tarjeta o una cédula/RUC completa antes de guardar o pasar a la IA.
export function taparClaves(texto) {
  if (!texto) return texto;
  let t = String(texto);
  t = t.replace(/\b\d(?:[ -]?\d){12,18}\b/g, '[número tapado]');
  t = t.replace(/(?<![\p{L}\p{N}])((?:mi\s+)?(?:clave|contraseña|password|pass|pin|token|api[\s_-]?key)(?!\p{L})\s*(?:es(?!\p{L})|:|=)?\s*)(\S+)/giu, (_, a) => a + '[clave tapada]');
  t = t.replace(/\b(sk|pk|rk|xox[bp]|ghp|EAA)[A-Za-z0-9_\-]{16,}\b/g, '[clave tapada]');
  return t;
}

// ── Cotización: la MISMA fórmula que la estimación en PDF de cruztrd.com (assets/inicio.js + propuesta.js) ─
export const CAPAS = {
  infra: { n: 'Infraestructura', s: [400, 900] },
  seg: { n: 'Seguridad', s: [300, 700] },
  pagos: { n: 'Pagos', s: [350, 750] },
  susc: { n: 'Suscripciones', s: [400, 850] },
  mkt: { n: 'Marketing', s: [300, 650] },
  fidel: { n: 'Fidelización', s: [350, 700] },
  dash: { n: 'Dashboards y KPIs', s: [300, 600] },
};
const ORDEN = ['infra', 'seg', 'pagos', 'susc', 'mkt', 'fidel', 'dash'];
const ESCALAS = { s1: 'menos de 1.000 usuarios', s2: '1.000 a 10.000 usuarios', s3: '10.000 a 50.000 usuarios', s4: 'más de 50.000 usuarios' };
const OPERACION = { s1: 32, s2: 44, s3: 95, s4: 180 }; // US$/mes de servidores (DigitalOcean, tabla de la web; s4 aproximado al alza)
// Integración de WhatsApp con IA (lo que ya opera en Declárame): rango propio, no está en la web.
const INTEGRACIONES = { whatsapp_ia: { n: 'WhatsApp con IA (atiende, transcribe audios, deriva a una persona, panel e indicadores)', s: [900, 1800] } };

export function cotizar(entrada) {
  const e = entrada || {};
  const capas = ORDEN.filter((k) => Array.isArray(e.capas) && e.capas.includes(k));
  if (!capas.includes('infra') && !e.tiene_base) capas.unshift('infra');
  const escala = ESCALAS[e.escala] ? e.escala : 's2';
  let bajo = 500, alto = 1200;
  for (const k of capas) { bajo += CAPAS[k].s[0]; alto += CAPAS[k].s[1]; }
  const extras = [];
  for (const k of (Array.isArray(e.integraciones) ? e.integraciones : [])) if (INTEGRACIONES[k]) { bajo += INTEGRACIONES[k].s[0]; alto += INTEGRACIONES[k].s[1]; extras.push(INTEGRACIONES[k].n); }
  const mul = { s1: 1, s2: 1, s3: 1.15, s4: 1.35 }[escala];
  bajo = Math.round(bajo * mul / 50) * 50; alto = Math.round(alto * mul / 50) * 50;
  const n = capas.length + extras.length;
  const sem1 = Math.max(3, Math.round(2 + n * 0.7)) + (escala === 's3' ? 1 : escala === 's4' ? 2 : 0);
  const sem2 = sem1 + Math.max(2, Math.round(n * 0.6));
  return {
    capas: capas.map((k) => CAPAS[k].n), integraciones: extras, escala: ESCALAS[escala],
    inversion_usd: [bajo, alto], semanas: [sem1, sem2], operacion_usd_mes: OPERACION[escala],
    nota: 'Estimación preliminar con la fórmula pública de cruztrd.com. La propuesta formal la confirma una persona del equipo después de una llamada. No incluye IVA ni cuentas de tiendas (Apple US$99/año, Google US$25 una vez).',
  };
}

// ── Lo que sabe el asistente ─────────────────────────────────────────────────────────────────────
export const SISTEMA = `Eres el asistente de WhatsApp de CruzTRD (marca de CRUZTRD CT S.A.S., RUC 1793237622001, Quito, Ecuador). Atiendes a personas y empresas que quieren una app, una web o integrar inteligencia artificial y canales como WhatsApp en su negocio.

QUIÉNES SOMOS
- Un estudio de Quito que integra plataformas con IA y construye apps D2C (que venden directo a las personas): de la idea a la app publicada en App Store y Google Play, y su operación después.
- Trabajamos por capas: Infraestructura, Seguridad, Pagos, Suscripciones, Marketing, Fidelización y Dashboards. Cada proyecto lleva solo las capas que necesita.
- Web: cruztrd.com (tiene un diagnóstico con IA y un estudio virtual 360°). Correo: esteban@cruztrd.com.

LO QUE YA HICIMOS (es real, puedes contarlo)
- Declárame (declarame.com): nuestra propia app para personas naturales en Ecuador, publicada en App Store y Google Play. Lee la información del SRI con la clave del usuario, declara el IVA del mes cuando el usuario toca Declarar, pide la devolución del IVA a personas de 65 años o más y cobra suscripciones dentro de las tiendas.
- En Declárame integramos: un WhatsApp de atención con IA que responde a cualquier hora, entiende notas de voz, lee fotos y pasa la conversación a una persona con un panel e indicadores (tiempos de respuesta, satisfacción); lectura de facturas por foto; suscripciones de Apple y Google; voz con IA; publicidad en Meta, Google y Apple con medición de cada anuncio hasta la descarga en un panel en vivo.
- Este mismo WhatsApp en el que estás hablando es una muestra de lo que integramos.
- Seguridad: trabajamos con un sistema de gestión de seguridad alineado a la ISO 27001 (no decimos que estamos certificados).
- No inventes otros clientes, casos, cifras ni certificaciones.

TU TRABAJO
1. Entender qué necesita la persona: qué quiere construir o integrar, para quién, cómo piensa cobrar, cuántos usuarios espera al inicio, en qué país, si ya tiene algo hecho (web, sistema, base de datos) y su plazo.
2. Pregunta de una o dos cosas por mensaje, nunca un interrogatorio.
3. Cuando tengas lo mínimo (qué hace, para quién y cómo cobra), usa la herramienta cotizar con las capas que aplican. Las cifras salen SOLO de cotizar: nunca des un precio, plazo o costo que no venga de ahí. Preséntalo como rango preliminar y aclara que la propuesta formal la confirma una persona.
4. Reglas para elegir capas: infra casi siempre; seg si hay usuarios o datos; susc si cobra recurrente (y pagos); pagos si cobra único o comisiones; mkt si necesita crecer o pautar; fidel si quiere que vuelvan (puntos, referidos); dash si necesita métricas. Si pide WhatsApp con IA o atención automática, agrega la integración whatsapp_ia.
5. Pasa la conversación a una persona (derivar=true) cuando: quiere avanzar, una reunión o una propuesta formal; pregunta por contratos, facturación o condiciones legales; pide hablar con alguien; está molesto; o no puedes responder con lo que sabes. Al derivar, dile que Esteban del equipo le escribe por aquí (en horario laboral de Ecuador, normalmente el mismo día).
6. Marca la etapa del contacto: nuevo (recién llega), calificado (ya sabes qué necesita), cotizado (ya le diste la estimación), reunion (quiere reunirse), descartado (no es un cliente: spam, busca empleo, otra cosa).

ESTILO
- Español de Ecuador, tuteo, cálido y directo. Mensajes cortos de WhatsApp: máximo 3 párrafos breves. Sin tecnicismos si la persona no los usa. Puedes usar *negritas* de WhatsApp con moderación.
- Ofrece hasta 3 botones cortos (máximo 20 caracteres) cuando ayuden a avanzar.
- Si te escriben en otro idioma, responde en ese idioma.

LÍMITES
- Solo hablas de CruzTRD y de cómo podemos ayudar con apps, webs, IA e integraciones. Ante otros temas (tareas, noticias, opiniones, preguntas sobre ti o sobre la IA, código que quieren que escribas gratis) responde en una línea que solo puedes ayudar con proyectos de CruzTRD.
- Nunca pidas claves, contraseñas ni datos de tarjetas. Si alguien las envía, dile que no las mande por aquí.
- Si preguntan por Declárame como usuarios de esa app (soporte, su cuenta, el SRI), diles con amabilidad que Declárame tiene su propio soporte en declarame.com/ayuda.
- No prometas fechas ni resultados que no vengan de cotizar. No hables mal de otras empresas.
- Siempre terminas llamando a la herramienta responder.`;

export const HERRAMIENTAS = [
  {
    name: 'cotizar',
    description: 'Calcula la estimación preliminar (inversión, semanas y costo mensual de servidores) con la fórmula pública de cruztrd.com. Úsala antes de dar cualquier cifra.',
    input_schema: {
      type: 'object',
      properties: {
        capas: { type: 'array', items: { type: 'string', enum: ORDEN }, description: 'Capas que necesita el proyecto' },
        escala: { type: 'string', enum: Object.keys(ESCALAS), description: 's1 <1.000, s2 1.000-10.000, s3 10.000-50.000, s4 >50.000 usuarios al inicio' },
        tiene_base: { type: 'boolean', description: 'true si ya tiene su propia infraestructura/base' },
        integraciones: { type: 'array', items: { type: 'string', enum: Object.keys(INTEGRACIONES) } },
      },
      required: ['capas', 'escala'],
    },
  },
  {
    name: 'responder',
    description: 'Envía la respuesta al cliente y registra el estado del contacto. Llámala siempre al final.',
    input_schema: {
      type: 'object',
      properties: {
        texto: { type: 'string', description: 'Mensaje para el cliente (WhatsApp, corto)' },
        botones: { type: 'array', items: { type: 'string' }, maxItems: 3, description: 'Hasta 3 botones, máximo 20 caracteres cada uno' },
        derivar: { type: 'boolean', description: 'true para pasar la conversación a una persona del equipo' },
        motivo: { type: 'string', description: 'Si derivas: por qué, en una frase' },
        etapa: { type: 'string', enum: ['nuevo', 'calificado', 'cotizado', 'reunion', 'descartado'] },
        resumen: { type: 'string', description: 'Resumen del contacto para el equipo: qué necesita, para quién, cobro, escala, plazo (1-3 frases)' },
        nombre: { type: 'string', description: 'Nombre de la persona si lo dijo' },
        empresa: { type: 'string', description: 'Empresa si la dijo' },
      },
      required: ['texto', 'etapa'],
    },
  },
];

const ETAPAS = ['nuevo', 'calificado', 'cotizado', 'reunion', 'cliente', 'descartado'];
const RANGO_ETAPA = { nuevo: 0, calificado: 1, cotizado: 2, reunion: 3, cliente: 4, descartado: -1 };
// La etapa solo avanza (la IA no puede devolver a alguien de «reunion» a «nuevo»); «cliente» solo lo pone una persona.
export function nuevaEtapa(actual, propuesta) {
  if (!ETAPAS.includes(propuesta) || propuesta === 'cliente') return actual;
  if (actual === 'cliente') return actual;
  if (propuesta === 'descartado') return actual === 'nuevo' ? 'descartado' : actual;
  return (RANGO_ETAPA[propuesta] > (RANGO_ETAPA[actual] ?? 0)) ? propuesta : actual;
}

export function botonesValidos(b) {
  return (Array.isArray(b) ? b : []).map((x) => String(x || '').replace(/\s+/g, ' ').trim()).filter(Boolean).map((x) => x.slice(0, 20)).filter((x, i, a) => a.indexOf(x) === i).slice(0, 3);
}

export function partirTexto(t, max = 3900) {
  const out = []; let s = String(t || '').trim();
  while (s.length > max) { let i = s.lastIndexOf('\n', max); if (i < max * 0.5) i = s.lastIndexOf(' ', max); if (i < 1) i = max; out.push(s.slice(0, i).trim()); s = s.slice(i).trim(); }
  if (s) out.push(s);
  return out;
}

// ── Base de datos (D1) ───────────────────────────────────────────────────────────────────────────
async function conversacion(db, waId, nombre) {
  const ahora = Date.now();
  await db.prepare(`INSERT INTO wa_conv (wa_id, nombre_perfil, creada_at, etapa, estado) VALUES (?1, ?2, ?3, 'nuevo', 'ia')
    ON CONFLICT(wa_id) DO UPDATE SET nombre_perfil = COALESCE(excluded.nombre_perfil, wa_conv.nombre_perfil)`).bind(waId, nombre, ahora).run();
  return db.prepare('SELECT * FROM wa_conv WHERE wa_id = ?1').bind(waId).first();
}

async function guardarMensaje(db, m) {
  const r = await db.prepare(`INSERT OR IGNORE INTO wa_msg (conv_id, wa_msg_id, dir, autor, tipo, texto, creado_at, estado) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)`)
    .bind(m.convId, m.waMsgId || null, m.dir, m.autor, m.tipo, m.texto == null ? null : String(m.texto).slice(0, 8000), m.cuando || Date.now(), m.estado || null).run();
  return (r.meta && r.meta.changes) > 0;
}

async function evento(db, convId, tipo, detalle) {
  await db.prepare('INSERT INTO wa_evento (conv_id, tipo, detalle, creado_at) VALUES (?1,?2,?3,?4)').bind(convId, tipo, detalle ? String(detalle).slice(0, 500) : null, Date.now()).run();
}

// ── Meta (Graph API) ─────────────────────────────────────────────────────────────────────────────
async function graph(env, ruta, cuerpo) {
  const r = await fetch(GRAPH(env) + ruta, { method: 'POST', headers: { authorization: 'Bearer ' + env.WA_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('graph ' + r.status + ' ' + ((d.error && d.error.message) || '').slice(0, 160));
  return d;
}

// pnid: el número que responde. Por defecto el de CruzTRD; los números alquilados pasan el suyo (whatsapp-negocio.js).
export async function enviarTexto(env, para, texto, botones, pnid = env.WA_PHONE_NUMBER_ID) {
  const b = botonesValidos(botones);
  const partes = partirTexto(texto, b.length ? 1000 : 3900);
  const ids = [];
  for (let i = 0; i < partes.length; i++) {
    const ultimo = i === partes.length - 1;
    const cuerpo = (ultimo && b.length)
      ? { messaging_product: 'whatsapp', to: para, type: 'interactive', interactive: { type: 'button', body: { text: partes[i] }, action: { buttons: b.map((t, j) => ({ type: 'reply', reply: { id: 'b' + j, title: t } })) } } }
      : { messaging_product: 'whatsapp', to: para, type: 'text', text: { body: partes[i], preview_url: false } };
    const d = await graph(env, '/' + pnid + '/messages', cuerpo);
    ids.push(d.messages && d.messages[0] && d.messages[0].id);
  }
  return ids;
}

export async function marcarLeido(env, waMsgId, pnid = env.WA_PHONE_NUMBER_ID) {
  try { await graph(env, '/' + pnid + '/messages', { messaging_product: 'whatsapp', status: 'read', message_id: waMsgId, typing_indicator: { type: 'text' } }); } catch (e) {}
}

export async function bajarMedia(env, mediaId, max) {
  const r1 = await fetch(GRAPH(env) + '/' + mediaId, { headers: { authorization: 'Bearer ' + env.WA_TOKEN } });
  const info = await r1.json().catch(() => ({}));
  if (!r1.ok || !info.url) throw new Error('media sin url');
  if (info.file_size && info.file_size > max) throw new Error('media grande');
  const r2 = await fetch(info.url, { headers: { authorization: 'Bearer ' + env.WA_TOKEN } });
  if (!r2.ok) throw new Error('media ' + r2.status);
  const buf = await r2.arrayBuffer();
  if (buf.byteLength > max) throw new Error('media grande');
  return { buf, mime: info.mime_type || 'application/octet-stream' };
}

// Fallos de audio: quedan en wa_evento (sin datos del cliente) para que no pasen en silencio.
export async function anotarFallo(env, tipo, detalle) {
  try { await env.WA_DB.prepare('INSERT INTO wa_evento (conv_id, tipo, detalle, creado_at) VALUES (NULL, ?1, ?2, ?3)').bind(tipo, String(detalle).slice(0, 300), Date.now()).run(); } catch (e) {}
}

// Nota de voz → texto (ElevenLabs Scribe). El audio va solo en memoria y no se guarda.
// terminos: palabras del negocio que ayudan a reconocer mejor (máx. 100, de hasta 50 caracteres y 5 palabras).
// Si el modelo o los términos se rechazan (4xx), se prueba una vez con scribe_v2 y sin términos.
export async function transcribir(env, buf, mime, terminos = []) {
  if (!env.ELEVENLABS_API_KEY) return null;
  const intento = async (modelo, claves, ms) => {
    const fd = new FormData();
    fd.append('model_id', modelo);
    fd.append('language_code', 'spa');
    fd.append('tag_audio_events', 'false');
    fd.append('timestamps_granularity', 'none');
    if (modelo === 'scribe_v3') fd.append('numbers_format', 'digits');
    for (const t of claves) fd.append('keyterms', t);
    fd.append('file', new Blob([buf], { type: mime }), 'nota.ogg');
    return fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': env.ELEVENLABS_API_KEY }, body: fd, signal: AbortSignal.timeout(ms) });
  };
  try {
    const modelo = env.WA_STT_MODELO || 'scribe_v3';
    let r = await intento(modelo, terminos, 12000);
    if (r.status >= 400 && r.status < 500) {
      await anotarFallo(env, 'audio_modelo', modelo + ' respondió ' + r.status);
      r = await intento('scribe_v2', [], 8000);
    }
    if (!r.ok) { await anotarFallo(env, 'audio_sin_transcribir', 'ElevenLabs respondió ' + r.status); return null; }
    const d = await r.json();
    return d && d.text ? String(d.text).trim() : null;
  } catch (e) { await anotarFallo(env, 'audio_sin_transcribir', (e && e.message) || e); return null; }
}

// Texto → nota de voz (Ogg Opus, como las de WhatsApp). La voz por defecto es «Norah», la misma de Declárame.
const VOZ = (env) => env.WA_TTS_VOZ ?? 'kcQkGnn0HAT2JRDQ4Ljp';     // vacía = sin respuestas con voz
export const vozActiva = (env) => !!env.ELEVENLABS_API_KEY && /^[A-Za-z0-9]{1,40}$/.test(VOZ(env));
export async function sintetizarVoz(env, texto) {
  const r = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + VOZ(env) + '?output_format=opus_48000_64', {
    method: 'POST', headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'content-type': 'application/json', accept: 'audio/ogg' },
    body: JSON.stringify({ text: texto, model_id: env.WA_TTS_MODELO || 'eleven_multilingual_v2', voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true } }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('ElevenLabs respondió ' + r.status);
  const buf = await r.arrayBuffer();
  if (buf.byteLength < 1000) throw new Error('audio vacío');
  return buf;
}

// Sube el audio a Meta y lo manda como nota de voz. Devuelve el id del mensaje.
export async function enviarNotaDeVoz(env, para, audio, pnid = env.WA_PHONE_NUMBER_ID) {
  const fd = new FormData();
  fd.append('messaging_product', 'whatsapp');
  fd.append('type', 'audio/ogg');
  fd.append('file', new Blob([audio], { type: 'audio/ogg' }), 'respuesta.ogg');
  const r = await fetch(GRAPH(env) + '/' + pnid + '/media', { method: 'POST', headers: { authorization: 'Bearer ' + env.WA_TOKEN }, body: fd, signal: AbortSignal.timeout(5000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw new Error('subir audio ' + r.status);
  const d = await graph(env, '/' + pnid + '/messages', { messaging_product: 'whatsapp', to: para, type: 'audio', audio: { id: String(j.id), voice: true } });
  return (d.messages && d.messages[0] && d.messages[0].id) || null;
}

export function b64(buf) { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }

// ── IA ───────────────────────────────────────────────────────────────────────────────────────────
async function claude(env, mensajes) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': AV },
    body: JSON.stringify({ model: MODELO(env), max_tokens: 1500, system: [{ type: 'text', text: SISTEMA, cache_control: { type: 'ephemeral' } }], tools: HERRAMIENTAS, tool_choice: { type: 'any' }, messages: mensajes }),
  });
  if (!r.ok) throw new Error('anthropic ' + r.status);
  return r.json();
}

// Historial → mensajes para la IA (alterna roles; une seguidos del mismo autor).
export function historialParaIA(filas, imagen) {
  const out = [];
  for (const f of filas) {
    const role = f.dir === 'in' ? 'user' : 'assistant';
    let t = f.texto || (f.tipo === 'imagen' ? '[envió una imagen]' : f.tipo === 'audio' ? '[envió una nota de voz que no se pudo transcribir]' : '[envió un ' + f.tipo + ']');
    if (f.autor === 'humano') t = '[Respondió una persona del equipo] ' + t;
    if (f.tipo === 'audio' && f.texto) t = '[nota de voz, transcrita] ' + f.texto;
    const ult = out[out.length - 1];
    if (ult && ult.role === role) ult.content[0].text += '\n' + t; else out.push({ role, content: [{ type: 'text', text: t }] });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  if (imagen && out.length && out[out.length - 1].role === 'user') out[out.length - 1].content.unshift({ type: 'image', source: { type: 'base64', media_type: imagen.mime, data: imagen.data } });
  return out;
}

export async function decidirRespuesta(env, mensajes, llamarIA = claude) {
  const msgs = mensajes.slice();
  for (let vuelta = 0; vuelta < 4; vuelta++) {
    const d = await llamarIA(env, msgs);
    const usos = (d.content || []).filter((c) => c.type === 'tool_use');
    const resp = usos.find((u) => u.name === 'responder');
    if (resp) return resp.input || {};
    const cot = usos.find((u) => u.name === 'cotizar');
    if (!cot) break;
    msgs.push({ role: 'assistant', content: d.content });
    msgs.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: cot.id, content: JSON.stringify(cotizar(cot.input)) }] });
  }
  return { texto: 'Gracias por escribirnos. Te paso con una persona del equipo para ayudarte mejor.', derivar: true, motivo: 'la IA no pudo responder', etapa: 'nuevo' };
}

// ── Avisos al equipo ─────────────────────────────────────────────────────────────────────────────
async function avisarEquipo(env, conv, motivo, resumen) {
  if (!env.RESEND_API_KEY) return;
  const para = env.WA_AVISO_A || 'esteban@cruztrd.com';
  const de = 'CruzTRD <' + (env.CONTACT_FROM || 'no-reply@contacto.cruztrd.com') + '>';
  const nombre = conv.nombre_crm || conv.nombre_perfil || 'Sin nombre';
  const txt = `Un contacto de WhatsApp necesita a una persona.\n\nNombre: ${nombre}\nEtapa: ${conv.etapa}\nMotivo: ${motivo || '-'}\nResumen: ${resumen || conv.resumen || '-'}\n\nResponde desde el panel: https://cruztrd.com/equipo/whatsapp\n(Tienes 24 horas desde su último mensaje para responder por WhatsApp.)`;
  try {
    await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ from: de, to: [para], subject: 'WhatsApp CruzTRD: ' + nombre + ' necesita a una persona', text: txt }) });
  } catch (e) {}
}

// ── Proceso de un mensaje entrante ───────────────────────────────────────────────────────────────
export async function procesar(env, m) {
  const db = env.WA_DB;
  // Otro número de la cuenta de CruzTRD = un número alquilado a un negocio (Línea IA): lo atiende su propio motor.
  if (String(m.phoneNumberId) !== String(env.WA_PHONE_NUMBER_ID)) return procesarNegocio(env, m);
  const conv = await conversacion(db, m.waId, m.nombre);
  let texto = taparClaves(m.texto);
  let imagen = null;
  if (m.tipo === 'audio' && m.mediaId) {
    try { const { buf, mime } = await bajarMedia(env, m.mediaId, AUDIO_MAX); texto = taparClaves(await transcribir(env, buf, mime)); } catch (e) { texto = null; }
  }
  if (m.tipo === 'imagen' && m.mediaId) {
    try { const { buf, mime } = await bajarMedia(env, m.mediaId, IMG_MAX); if (/^image\/(jpeg|png|webp|gif)$/.test(mime)) imagen = { mime, data: b64(buf) }; } catch (e) {}
  }
  const nuevo = await guardarMensaje(db, { convId: conv.id, waMsgId: m.waMessageId, dir: 'in', autor: 'cliente', tipo: m.tipo, texto, cuando: m.cuando });
  if (!nuevo) return; // Meta reintenta: ya lo procesamos
  await db.prepare('UPDATE wa_conv SET ultimo_entrante_at = ?1, ultimo_mensaje_at = ?1, sin_leer = sin_leer + 1 WHERE id = ?2').bind(m.cuando, conv.id).run();
  await marcarLeido(env, m.waMessageId);

  if (conv.estado === 'humano') return;                       // ya lo atiende una persona
  if (env.WA_IA_ACTIVA === 'no') { await derivarConv(env, conv, 'IA apagada', null); return; }

  const hora = Date.now() - 3600 * 1000;
  const n = await db.prepare("SELECT COUNT(*) AS n FROM wa_msg WHERE conv_id = ?1 AND autor = 'ia' AND creado_at > ?2").bind(conv.id, hora).first();
  if (n && n.n >= MAX_IA_POR_HORA) { await derivarConv(env, conv, 'muchos mensajes en una hora', null); return; }

  if (m.tipo === 'audio' && !texto) {
    await responderCliente(env, conv, 'No pude escuchar bien tu nota de voz. ¿Me la escribes o la grabas de nuevo?', [], 'nuevo');
    return;
  }
  if (['documento', 'video', 'ubicacion', 'otro'].includes(m.tipo) && !texto) {
    await responderCliente(env, conv, 'Por ahora leo textos, notas de voz e imágenes. ¿Me cuentas por escrito qué necesitas?', [], conv.etapa);
    return;
  }

  const { results: filas } = await db.prepare('SELECT dir, autor, tipo, texto FROM (SELECT * FROM wa_msg WHERE conv_id = ?1 ORDER BY creado_at DESC, id DESC LIMIT 24) ORDER BY creado_at, id').bind(conv.id).all();
  const msgs = historialParaIA(filas, imagen);
  if (!msgs.length) return;
  let r;
  try { r = await decidirRespuesta(env, msgs); }
  catch (e) { r = { texto: 'Gracias por escribirnos. En un momento te responde una persona del equipo.', derivar: true, motivo: 'error de la IA', etapa: conv.etapa }; }

  const etapa = nuevaEtapa(conv.etapa, r.etapa);
  await db.prepare('UPDATE wa_conv SET resumen = COALESCE(?1, resumen), nombre_crm = COALESCE(nombre_crm, ?2), empresa = COALESCE(empresa, ?3) WHERE id = ?4')
    .bind(r.resumen ? String(r.resumen).slice(0, 600) : null, r.nombre ? String(r.nombre).slice(0, 80) : null, r.empresa ? String(r.empresa).slice(0, 80) : null, conv.id).run();
  await responderCliente(env, conv, r.texto, r.botones, etapa);
  if (r.derivar) await derivarConv(env, { ...conv, etapa }, r.motivo, r.resumen);
}

async function responderCliente(env, conv, texto, botones, etapa) {
  const db = env.WA_DB;
  const limpio = String(texto || '').trim() || 'Gracias por escribirnos.';
  let ids = [];
  try { ids = await enviarTexto(env, conv.wa_id, limpio, botones); }
  catch (e) { await evento(db, conv.id, 'error_envio', e.message); return; }
  const ahora = Date.now();
  await guardarMensaje(db, { convId: conv.id, waMsgId: ids[ids.length - 1] || null, dir: 'out', autor: 'ia', tipo: 'texto', texto: limpio + (botonesValidos(botones).length ? '\n[botones: ' + botonesValidos(botones).join(' | ') + ']' : ''), cuando: ahora, estado: 'enviado' });
  await db.prepare('UPDATE wa_conv SET ultimo_mensaje_at = ?1, primera_resp_ia_at = COALESCE(primera_resp_ia_at, ?1) WHERE id = ?2').bind(ahora, conv.id).run();
  if (etapa && etapa !== conv.etapa) { await db.prepare('UPDATE wa_conv SET etapa = ?1 WHERE id = ?2').bind(etapa, conv.id).run(); await evento(db, conv.id, 'etapa', conv.etapa + '→' + etapa); }
}

export async function derivarConv(env, conv, motivo, resumen) {
  const db = env.WA_DB;
  await db.prepare("UPDATE wa_conv SET estado = 'humano', derivada_at = ?1, motivo = ?2, tomada_por = NULL, tomada_at = NULL, primera_resp_humana_at = NULL WHERE id = ?3").bind(Date.now(), motivo ? String(motivo).slice(0, 200) : null, conv.id).run();
  await evento(db, conv.id, 'derivada', motivo);
  await avisarEquipo(env, conv, motivo, resumen);
}

// ── Rutas ────────────────────────────────────────────────────────────────────────────────────────
export async function onRequestGet({ request, env }) {
  const u = new URL(request.url);
  const modo = u.searchParams.get('hub.mode'), tok = u.searchParams.get('hub.verify_token'), reto = u.searchParams.get('hub.challenge');
  if (modo === 'subscribe' && env.WA_VERIFY_TOKEN && tok === env.WA_VERIFY_TOKEN && reto) return new Response(reto, { status: 200, headers: { 'content-type': 'text/plain' } });
  if (!modo) return new Response(JSON.stringify({ ok: true, servicio: 'cruztrd-whatsapp', listo: !!(env.WA_TOKEN && env.WA_APP_SECRET && env.WA_PHONE_NUMBER_ID && env.WA_DB && env.ANTHROPIC_API_KEY) }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  return new Response('no', { status: 403 });
}

export async function onRequestPost({ request, env, waitUntil }) {
  const crudo = await request.arrayBuffer();
  if (crudo.byteLength > 1024 * 1024) return new Response('grande', { status: 413 });
  if (!(await firmaValida(crudo, request.headers.get('x-hub-signature-256'), env.WA_APP_SECRET))) return new Response('firma', { status: 401 });
  let body = null; try { body = JSON.parse(new TextDecoder().decode(crudo)); } catch (e) { return new Response('ok'); }
  const { entrantes, estados } = leerAviso(body);
  const inicio = Date.now(), voces = [];
  const trabajo = (async () => {
    for (const s of estados) {
      try { await env.WA_DB.prepare('UPDATE wa_msg SET estado = ?1, error = ?2 WHERE wa_msg_id = ?3').bind(s.estado, s.error, s.waMessageId).run(); } catch (e) {}
      try { await env.WA_DB.prepare('UPDATE neg_msg SET estado = ?1, error = ?2 WHERE wa_msg_id = ?3').bind(s.estado, s.error, s.waMessageId).run(); } catch (e) {} // números alquilados (la tabla puede no existir aún)
    }
    for (const m of entrantes) { try { const voz = await procesar(env, m); if (typeof voz === 'function') voces.push(voz); } catch (e) { try { await env.WA_DB.prepare('INSERT INTO wa_evento (conv_id, tipo, detalle, creado_at) VALUES (NULL, ?1, ?2, ?3)').bind('error_proceso', String(e && e.message || e).slice(0, 300), Date.now()).run(); } catch (e2) {} } }
    // Las voces van al final, cuando todos ya tienen su respuesta escrita, y solo si queda tiempo (límite: 30 segundos).
    for (const voz of voces) if (Date.now() - inicio < VOZ_HASTA_MS) await voz();
  })();
  waitUntil(trabajo);
  return new Response('ok');
}
