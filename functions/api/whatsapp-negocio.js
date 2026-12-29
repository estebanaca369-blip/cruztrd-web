// Línea IA de CruzTRD (28/12/2026) — el motor de los números de WhatsApp que CruzTRD alquila a negocios.
// No es una ruta: lo usa /api/whatsapp cuando el mensaje llega a un número que no es el de CruzTRD.
//
// Reglas que no se negocian (además de las de whatsapp.js):
//   · Cada número es de UN negocio. Sus clientes, mensajes y pedidos se guardan con su negocio_id y nunca se mezclan.
//   · Los precios y totales salen SOLO del catálogo del negocio (calcularPedido). La IA no inventa precios.
//   · La IA solo habla del negocio con lo que está en su ficha; si no lo sabe, lo pasa a una persona del negocio.
//   · Tope de respuestas de la IA por mes y por negocio (tope_ia_mes): el servicio cuesta $19,99 y la IA no puede
//     costar más que eso.
import { enviarTexto, marcarLeido, bajarMedia, transcribir, vozActiva, sintetizarVoz, enviarNotaDeVoz, anotarFallo, b64, taparClaves, botonesValidos, historialParaIA, hex } from './whatsapp.js';

export const AV = '2023-06-01';
export const MODELO = (env) => (env && env.NEG_MODELO) || 'claude-haiku-5-5';
const AUDIO_MAX = 16 * 1024 * 1024;
const IMG_MAX = 5 * 1024 * 1024;
const MAX_IA_POR_HORA = 30;      // por cliente del negocio
export const ETAPAS_NEG = ['nuevo', 'interesado', 'pedido', 'cliente', 'descartado'];
const RANGO = { nuevo: 0, interesado: 1, pedido: 2, cliente: 3, descartado: -1 };

// ── Esquema: se crea solo si falta (db/negocios.sql es la referencia) ───────────────────────────
const ESQUEMA_OK = new WeakSet(); // una vez por base y por instancia del worker
export async function asegurarEsquema(db) {
  if (ESQUEMA_OK.has(db)) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS negocio (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, phone_number_id TEXT UNIQUE, telefono TEXT, nombre TEXT NOT NULL, logo_url TEXT, color TEXT, correo TEXT NOT NULL, brief TEXT, conocimiento TEXT, campos TEXT NOT NULL DEFAULT '[]', catalogo TEXT NOT NULL DEFAULT '[]', pago TEXT, estado TEXT NOT NULL DEFAULT 'piloto', tope_ia_mes INTEGER NOT NULL DEFAULT 1500, sesion_ver INTEGER NOT NULL DEFAULT 1, creado_at INTEGER NOT NULL, cancelado_at INTEGER, modulos TEXT NOT NULL DEFAULT '{}')`),
    db.prepare(`CREATE TABLE IF NOT EXISTS neg_conv (id INTEGER PRIMARY KEY AUTOINCREMENT, negocio_id INTEGER NOT NULL REFERENCES negocio(id), wa_id TEXT NOT NULL, nombre_perfil TEXT, nombre TEXT, datos TEXT NOT NULL DEFAULT '{}', etapa TEXT NOT NULL DEFAULT 'nuevo', estado TEXT NOT NULL DEFAULT 'ia', resumen TEXT, motivo TEXT, sin_leer INTEGER NOT NULL DEFAULT 0, creada_at INTEGER NOT NULL, ultimo_entrante_at INTEGER, ultimo_mensaje_at INTEGER, derivada_at INTEGER, UNIQUE (negocio_id, wa_id))`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_neg_conv_ult ON neg_conv (negocio_id, ultimo_mensaje_at DESC)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS neg_msg (id INTEGER PRIMARY KEY AUTOINCREMENT, negocio_id INTEGER NOT NULL, conv_id INTEGER NOT NULL REFERENCES neg_conv(id), wa_msg_id TEXT UNIQUE, dir TEXT NOT NULL, autor TEXT NOT NULL, tipo TEXT NOT NULL, texto TEXT, creado_at INTEGER NOT NULL, estado TEXT, error TEXT)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_neg_msg_conv ON neg_msg (conv_id, creado_at)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_neg_msg_mes ON neg_msg (negocio_id, autor, creado_at)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS neg_pedido (id INTEGER PRIMARY KEY AUTOINCREMENT, negocio_id INTEGER NOT NULL, conv_id INTEGER NOT NULL, items TEXT NOT NULL, total_cent INTEGER NOT NULL, nota TEXT, estado TEXT NOT NULL DEFAULT 'nuevo', creado_at INTEGER NOT NULL, cambiado_at INTEGER)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_neg_pedido ON neg_pedido (negocio_id, creado_at DESC)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS neg_acceso (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL, pedido_at INTEGER NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS neg_enlace (firma TEXT PRIMARY KEY, usado_at INTEGER NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS neg_reposo (phone_number_id TEXT PRIMARY KEY, telefono TEXT, nombre TEXT NOT NULL, cancelado_at INTEGER NOT NULL, libre_at INTEGER NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS neg_reposo_aviso (phone_number_id TEXT NOT NULL, quien TEXT NOT NULL, avisado_at INTEGER NOT NULL, PRIMARY KEY (phone_number_id, quien))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS neg_armado (negocio_id INTEGER PRIMARY KEY, chat TEXT NOT NULL DEFAULT '[]', propuesta TEXT, base TEXT, ver INTEGER NOT NULL DEFAULT 1, mes INTEGER NOT NULL DEFAULT 0, usos INTEGER NOT NULL DEFAULT 0)`),
  ]);
  // Bases creadas antes de los módulos (29/12/2026): falta la columna. Si dos instancias la agregan a la vez, gana una.
  const tiene = async () => (await db.prepare('PRAGMA table_info(negocio)').all()).results.some((c) => c.name === 'modulos');
  if (!(await tiene())) {
    try { await db.prepare("ALTER TABLE negocio ADD COLUMN modulos TEXT NOT NULL DEFAULT '{}'").run(); }
    catch (e) { if (!(await tiene())) throw e; }
  }
  ESQUEMA_OK.add(db);
}

// ── Ficha del negocio (puro) ────────────────────────────────────────────────────────────────────
export function json(t, porDefecto) { try { const v = JSON.parse(t || ''); return v == null ? porDefecto : v; } catch (e) { return porDefecto; } }

export function leerCatalogo(texto) {
  const out = [];
  const lista = json(texto, []);
  for (const it of (Array.isArray(lista) ? lista : [])) {
    const codigo = String((it && it.codigo) || '').trim().slice(0, 40);
    const nombre = String((it && it.nombre) || '').trim().slice(0, 120);
    const precio = Number(it && it.precio);
    if (!codigo || !nombre || !Number.isFinite(precio) || precio < 0 || precio > 100000) continue;
    if (out.some((x) => x.codigo === codigo)) continue;
    out.push({ codigo, nombre, precio: Math.round(precio * 100) / 100, detalle: String((it && it.detalle) || '').slice(0, 300) });
  }
  return out;
}

export function leerCampos(texto) {
  const out = [];
  const lista = json(texto, []);
  for (const c of (Array.isArray(lista) ? lista : [])) {
    const clave = String((c && c.clave) || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30);
    const nombre = String((c && c.nombre) || '').trim().slice(0, 60);
    if (clave && nombre && !out.some((x) => x.clave === clave)) out.push({ clave, nombre });
  }
  return out.slice(0, 20);
}

// Módulos que el negocio enciende o apaga. Pedidos viene encendido.
export function leerModulos(texto) { const m = json(texto, {}); return { pedidos: !(m && m.pedidos === false) }; }

const dinero = (n) => '$' + Number(n).toFixed(2);

// El total lo calcula el código con los precios del catálogo; la IA solo dice qué y cuánto.
export function calcularPedido(catalogo, items) {
  const lineas = [], noEncontrados = [];
  for (const it of (Array.isArray(items) ? items : []).slice(0, 30)) {
    const cod = String((it && it.codigo) || '').trim();
    const p = catalogo.find((x) => x.codigo === cod);
    const cant = Math.floor(Number(it && it.cantidad));
    if (!p) { noEncontrados.push(cod || '(vacío)'); continue; }
    if (!(cant >= 1 && cant <= 999)) { noEncontrados.push(cod + ' (cantidad inválida)'); continue; }
    const previa = lineas.find((l) => l.codigo === cod);
    if (previa) { previa.cantidad += cant; previa.subtotal_cent = Math.round(previa.precio * 100) * previa.cantidad; continue; }
    lineas.push({ codigo: cod, nombre: p.nombre, cantidad: cant, precio: p.precio, subtotal_cent: Math.round(p.precio * 100) * cant });
  }
  const total_cent = lineas.reduce((a, l) => a + l.subtotal_cent, 0);
  return { lineas, total_cent, noEncontrados };
}

export function nuevaEtapaNeg(actual, propuesta) {
  if (!ETAPAS_NEG.includes(propuesta) || propuesta === 'cliente') return actual;
  if (actual === 'cliente') return actual;
  if (propuesta === 'descartado') return actual === 'nuevo' ? 'descartado' : actual;
  return RANGO[propuesta] > (RANGO[actual] ?? 0) ? propuesta : actual;
}

// Solo se guardan los campos que el negocio definió; nada que parezca clave o tarjeta.
export function mezclarDatos(actualTexto, nuevos, campos) {
  const actual = json(actualTexto, {});
  const base = actual && typeof actual === 'object' && !Array.isArray(actual) ? actual : {};
  for (const c of campos) {
    const v = nuevos && nuevos[c.clave];
    if (v == null || v === '') continue;
    base[c.clave] = taparClaves(String(v)).slice(0, 300);
  }
  return JSON.stringify(base);
}

export function sistemaNegocio(n) {
  const catalogo = leerCatalogo(n.catalogo), campos = leerCampos(n.campos), { pedidos } = leerModulos(n.modulos);
  const lista = catalogo.length
    ? catalogo.map((p) => `- [${p.codigo}] ${p.nombre}: ${dinero(p.precio)}${p.detalle ? ' — ' + p.detalle : ''}`).join('\n')
    : '(Este negocio todavía no cargó su catálogo: no des precios; si preguntan, pasa la conversación a una persona.)';
  const datos = campos.length ? campos.map((c) => `- ${c.clave}: ${c.nombre}`).join('\n') : '- (ninguno)';
  return `Eres el asistente de WhatsApp de «${n.nombre}». Atiendes a sus clientes en su nombre: respondes dudas${pedidos ? ', ayudas a elegir y tomas pedidos' : ' y ayudas a elegir'}.

LO QUE SABES DEL NEGOCIO (es lo único que sabes; no inventes nada fuera de esto)
${String(n.conocimiento || n.brief || '').slice(0, 12000) || '(Sin información todavía.)'}

CATÁLOGO Y PRECIOS (los únicos precios que existen)
${lista}

CÓMO SE PAGA
${n.pago ? String(n.pago).slice(0, 1500) : '(No está definido: si preguntan, di que una persona del negocio le confirma cómo pagar.)'}

DATOS DEL CLIENTE QUE EL NEGOCIO QUIERE GUARDAR (pídelos con naturalidad, no todos de golpe)
${datos}

TU TRABAJO
1. Responde corto, cálido y claro, como un buen vendedor del negocio. Máximo 3 párrafos breves.
${pedidos ? '2. Para vender: cuando el cliente ya sabe qué quiere y cuánto, llama a registrar_pedido con los códigos del catálogo y las cantidades. El total te lo devuelve la herramienta: dilo tal cual, nunca lo calcules tú. Después explica cómo pagar con lo de «CÓMO SE PAGA».'
  : '2. Este negocio no toma pedidos por aquí. Cuando el cliente quiera comprar, contratar o reservar, pregunta lo que falte de los datos de arriba y pasa la conversación a una persona (derivar=true). Nunca digas que algo quedó pedido, reservado o confirmado.'}
3. Nunca des un precio, descuento, plazo de entrega o promoción que no esté arriba.
4. Pasa la conversación a una persona del negocio (derivar=true) cuando: pide algo que no está en lo que sabes; quiere un descuento o un cambio especial; hay un reclamo o está molesto; pide hablar con alguien; o confirmó un pedido y falta coordinar algo.
5. Guarda en «datos» lo que el cliente te dio de los campos de arriba (con esas claves).
6. Marca la etapa: nuevo, interesado (pregunta por algo concreto), ${pedidos ? 'pedido (registraste un pedido), ' : ''}descartado (spam o nada que ver).

NOTAS DE VOZ
- Un mensaje que empieza con «[nota de voz, transcrita]» es un audio del cliente pasado a texto. Puede traer palabras mal reconocidas: guíate por el catálogo y el contexto, y si pide algo, repite en tu respuesta lo que entendiste (producto y cantidad).
- Cuando el último mensaje del cliente es una nota de voz, el sistema le manda también tu respuesta en audio, después de la escrita. En «voz» puedes darle una versión más natural para escucharla.

LÍMITES
- Solo hablas de «${n.nombre}» y de lo que vende. Ante otros temas, responde en una línea que solo puedes ayudar con eso.
- Nunca pidas claves, contraseñas ni datos de tarjetas. Si alguien los envía, dile que no los mande por aquí.
- Si te escriben en otro idioma, responde en ese idioma. En español, usa tuteo.
- Siempre terminas llamando a la herramienta responder.`;
}

export const HERRAMIENTAS_NEG = [
  {
    name: 'registrar_pedido',
    description: 'Registra el pedido del cliente con los códigos del catálogo y devuelve el total calculado con los precios del catálogo.',
    input_schema: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'object', properties: { codigo: { type: 'string' }, cantidad: { type: 'integer', minimum: 1 } }, required: ['codigo', 'cantidad'] } },
        nota: { type: 'string', description: 'Detalles para el negocio: dirección, talla, color, horario de entrega, etc.' },
      },
      required: ['items'],
    },
  },
  {
    name: 'responder',
    description: 'Envía la respuesta al cliente y actualiza su ficha. Llámala siempre al final.',
    input_schema: {
      type: 'object',
      properties: {
        texto: { type: 'string' },
        botones: { type: 'array', items: { type: 'string' }, maxItems: 3, description: 'Hasta 3 botones, máximo 20 caracteres' },
        voz: { type: 'string', description: 'Solo si el último mensaje del cliente fue una nota de voz: lo mismo que «texto», dicho como se habla. De 1 a 4 frases, máximo 55 palabras, sin listas, enlaces ni emojis. Sin precios ni cantidades: si «texto» los tiene, deja «voz» vacío y el sistema lee «texto». No agregues nada que no esté en «texto» ni te hagas pasar por una persona.' },
        derivar: { type: 'boolean' },
        motivo: { type: 'string' },
        etapa: { type: 'string', enum: ETAPAS_NEG },
        nombre: { type: 'string' },
        datos: { type: 'object', description: 'Campos del cliente con las claves definidas por el negocio' },
        resumen: { type: 'string', description: 'Qué quiere este cliente, en 1 o 2 frases, para el negocio' },
      },
      required: ['texto', 'etapa'],
    },
  },
];

// Con el módulo Pedidos apagado, la IA no tiene cómo registrar uno.
const herramientasDe = (n) => (leerModulos(n.modulos).pedidos ? HERRAMIENTAS_NEG : HERRAMIENTAS_NEG.filter((h) => h.name !== 'registrar_pedido'));

async function claudeNeg(env, sistema, mensajes, herramientas) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': AV },
    body: JSON.stringify({ model: MODELO(env), max_tokens: 1200, system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }], tools: herramientas, tool_choice: { type: 'any' }, messages: mensajes }),
  });
  if (!r.ok) throw new Error('anthropic ' + r.status);
  return r.json();
}

// La IA puede registrar pedidos (cada uno se guarda con guardarPedido) y termina con responder.
export async function decidirNegocio(env, negocio, mensajes, guardarPedido, llamarIA = claudeNeg) {
  const sistema = sistemaNegocio(negocio), catalogo = leerCatalogo(negocio.catalogo), herramientas = herramientasDe(negocio);
  const msgs = mensajes.slice();
  let pedidos = 0;
  for (let vuelta = 0; vuelta < 4; vuelta++) {
    const d = await llamarIA(env, sistema, msgs, herramientas);
    const usos = (d.content || []).filter((c) => c.type === 'tool_use');
    const resp = usos.find((u) => u.name === 'responder');
    if (resp) return { ...(resp.input || {}), pedidos };
    const ped = usos.find((u) => u.name === 'registrar_pedido' && herramientas.some((h) => h.name === u.name));
    if (!ped) break;
    const calc = calcularPedido(catalogo, ped.input && ped.input.items);
    let resultado;
    if (!calc.lineas.length || pedidos >= 3) resultado = { ok: false, error: pedidos >= 3 ? 'demasiados pedidos en un mensaje' : 'ningún código del pedido está en el catálogo', no_encontrados: calc.noEncontrados };
    else {
      const id = await guardarPedido(calc, ped.input && ped.input.nota);
      pedidos++;
      resultado = { ok: true, pedido: id, lineas: calc.lineas.map((l) => `${l.cantidad} × ${l.nombre} (${dinero(l.precio)})`), total: dinero(calc.total_cent / 100), no_encontrados: calc.noEncontrados };
    }
    msgs.push({ role: 'assistant', content: d.content });
    msgs.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: ped.id, content: JSON.stringify(resultado) }] });
  }
  return { texto: '', derivar: true, motivo: 'la IA no pudo responder', etapa: 'nuevo', pedidos };
}

// ── Base de datos ───────────────────────────────────────────────────────────────────────────────
async function guardarMsg(db, negocioId, m) {
  const r = await db.prepare(`INSERT OR IGNORE INTO neg_msg (negocio_id, conv_id, wa_msg_id, dir, autor, tipo, texto, creado_at, estado) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)`)
    .bind(negocioId, m.convId, m.waMsgId || null, m.dir, m.autor, m.tipo, m.texto == null ? null : String(m.texto).slice(0, 8000), m.cuando || Date.now(), m.estado || null).run();
  return (r.meta && r.meta.changes) > 0;
}

export function inicioDeMes(ahora = Date.now()) { const d = new Date(ahora - 5 * 3600 * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) + 5 * 3600 * 1000; } // mes de Ecuador

async function avisar(env, negocio, asunto, texto) {
  if (!env.RESEND_API_KEY || !negocio.correo) return;
  if (!(await env.WA_DB.prepare('SELECT 1 AS si FROM negocio WHERE id = ?1').bind(negocio.id).first())) return; // ya canceló: no se le mandan datos de clientes
  const de = 'Línea IA de CruzTRD <' + (env.CONTACT_FROM || 'no-reply@contacto.cruztrd.com') + '>';
  try {
    await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ from: de, to: [negocio.correo], subject: asunto, text: texto + `\n\nTu panel: https://cruztrd.com/negocio/?n=${encodeURIComponent(negocio.slug)}\n(Tienes 24 horas desde el último mensaje del cliente para responderle por WhatsApp.)` }) });
  } catch (e) {}
}

async function responderNeg(env, negocio, conv, texto, botones) {
  const db = env.WA_DB;
  const limpio = String(texto || '').trim() || 'Gracias por escribirnos.';
  let ids = [];
  try { ids = await enviarTexto(env, conv.wa_id, limpio, botones, negocio.phone_number_id); }
  catch (e) { await db.prepare('UPDATE neg_msg SET error = ?1 WHERE id = (SELECT max(id) FROM neg_msg WHERE conv_id = ?2)').bind(String(e.message).slice(0, 200), conv.id).run(); return false; }
  const ahora = Date.now();
  const b = botonesValidos(botones);
  await guardarMsg(db, negocio.id, { convId: conv.id, waMsgId: ids[ids.length - 1] || null, dir: 'out', autor: 'ia', tipo: 'texto', texto: limpio + (b.length ? '\n[botones: ' + b.join(' | ') + ']' : ''), cuando: ahora, estado: 'enviado' });
  await db.prepare('UPDATE neg_conv SET ultimo_mensaje_at = ?1 WHERE id = ?2').bind(ahora, conv.id).run();
  return true;
}

// Respuesta con voz, después de la escrita. Si algo falla, el cliente ya tiene el texto: solo se anota.
async function responderVoz(env, negocio, conv, guion) {
  const db = env.WA_DB;
  if (!guion || !vozActiva(env)) return;
  let fila = null;
  try {
    // Se anota antes de generarla: el tope cuenta cada audio que ElevenLabs cobra, llegue o no al cliente.
    fila = await db.prepare(`INSERT INTO neg_msg (negocio_id, conv_id, dir, autor, tipo, texto, creado_at, estado) SELECT ?1, ?2, 'out', 'ia', 'audio', ?3, ?4, 'generando'
      WHERE EXISTS (SELECT 1 FROM neg_conv WHERE id = ?2) AND (SELECT COUNT(*) FROM neg_msg WHERE negocio_id = ?1 AND dir = 'out' AND tipo = 'audio' AND creado_at >= ?5) < ?6 RETURNING id`)
      .bind(negocio.id, conv.id, '[respuesta con voz] ' + guion, Date.now(), inicioDeMes(), VOCES_MES(env)).first();
    if (!fila) return;                                     // llegó al tope o el negocio se canceló
    const audio = await sintetizarVoz(env, montosHablados(guion));
    if (!(await db.prepare('SELECT 1 AS si FROM neg_msg WHERE id = ?1').bind(fila.id).first())) return; // canceló mientras tanto
    const id = await enviarNotaDeVoz(env, conv.wa_id, audio, negocio.phone_number_id);
    await db.prepare("UPDATE neg_msg SET wa_msg_id = ?1, estado = 'enviado' WHERE id = ?2").bind(id, fila.id).run();
  } catch (e) {
    const error = String((e && e.message) || e).slice(0, 200);
    if (fila) await db.prepare("UPDATE neg_msg SET texto = '[la respuesta con voz no se pudo enviar]', estado = 'fallido', error = ?1 WHERE id = ?2").bind(error, fila.id).run();
    await anotarFallo(env, 'voz_fallida', 'negocio ' + negocio.id + ': ' + error);
  }
}

async function derivar(env, negocio, conv, motivo, resumen, avisarCliente = false) {
  await env.WA_DB.prepare("UPDATE neg_conv SET estado = 'humano', derivada_at = ?1, motivo = ?2 WHERE id = ?3").bind(Date.now(), motivo ? String(motivo).slice(0, 200) : null, conv.id).run();
  if (avisarCliente) await responderNeg(env, negocio, conv, PASAMOS(negocio), []);
  const nombre = conv.nombre || conv.nombre_perfil || 'Un cliente';
  await avisar(env, negocio, `WhatsApp: ${nombre} necesita que le respondas`, `${nombre} (+${conv.wa_id}) necesita a una persona de ${negocio.nombre}.\n\nMotivo: ${motivo || '-'}\nResumen: ${resumen || conv.resumen || '-'}\n\nRespóndele desde tu panel (abajo). Cuando termines, puedes devolver la conversación a la IA.`);
}

// ── Montos en lo que la IA le escribe al cliente ────────────────────────────────────────────────
// La IA no puede comprometer al negocio con un precio inventado: cada monto del texto tiene que existir en la ficha
// (catálogo, conocimiento o forma de pago) o ser un total o subtotal calculado en este turno.
export function montos(texto) {
  const out = [];
  for (const m of String(texto || '').matchAll(/(?:\$|US\$|USD\s?)\s?(\d{1,6}(?:[.,]\d{3})*(?:[.,]\d{1,2})?)|(\d{1,6}(?:[.,]\d{1,2})?)\s?(?:dólares|dolares|usd)\b/gi)) {
    let t = m[1] || m[2];
    if (/[.,]\d{3}(?:[.,]|$)/.test(t)) t = t.replace(/[.,](?=\d{3}(?:[.,]|$))/g, ''); // miles
    out.push(Math.round(Number(t.replace(',', '.')) * 100));
  }
  return out.filter((x) => Number.isFinite(x));
}
// Lo que el negocio escribió en su ficha, también en los nombres y detalles del catálogo («porción a $2», «70% cacao»).
const textosFicha = (n) => [n.conocimiento, n.brief, n.pago, ...leerCatalogo(n.catalogo).map((p) => p.nombre + ' ' + p.detalle)];
export function montosPermitidos(negocio, calculados) {
  const ok = new Set(leerCatalogo(negocio.catalogo).map((p) => Math.round(p.precio * 100)));
  for (const t of textosFicha(negocio)) for (const v of montos(t)) ok.add(v);
  for (const c of calculados) { ok.add(c.total_cent); for (const l of c.lineas) { ok.add(l.subtotal_cent); ok.add(Math.round(l.precio * 100)); } }
  return ok;
}
// Porcentajes y palabras de promoción: solo si la ficha del negocio las tiene («2x1», «envío gratis», «10%»…).
export function porcentajes(texto) { return [...String(texto || '').matchAll(/(\d{1,3}(?:[.,]\d{1,2})?)\s?(?:%|por\s?ciento)/gi)].map((m) => Number(m[1].replace(',', '.'))); }
export const PROMO = [/\bgratis\b/i, /\bsin\s+costo\b/i, /\bdescuentos?\b/i, /\bcosto\s+cero\b/i, /\bsin\s+(?:re)?cargo\b/i, /\bregalo\b/i, /\bcortes[ií]a\b/i];
// «2x1», «dos por uno», «3 por 2»… en la forma «2x1». No confunde «3 por 2.50 dólares», «$3 por 2 unidades» ni medidas.
const NUM = { uno: 1, dos: 2, tres: 3, cuatro: 4 };
export function nxm(texto) {
  return [...String(texto || '').matchAll(/(?<![\d$.,])\b(\d|dos|tres|cuatro)\s*(?:x|por)\s*(\d|uno|dos|tres)\b(?![.,]\d|\s*(?:d[oó]lar|usd|centavo|metro|unidad|m\b|cm\b))/gi)]
    .map((m) => [m[1], m[2]].map((x) => NUM[x.toLowerCase()] || Number(x))).filter(([a, b]) => a > b).map((p) => p.join('x'));
}
export function textoSeguro(texto, negocio, calculados) {
  const ok = montosPermitidos(negocio, calculados);
  const raros = montos(texto).filter((v) => !ok.has(v)).map((v) => '$' + (v / 100).toFixed(2));
  const ficha = textosFicha(negocio).join('\n');
  const pctFicha = new Set(porcentajes(ficha));
  for (const v of porcentajes(texto)) if (!pctFicha.has(v)) raros.push(v + '%');
  const nxmFicha = new Set(nxm(ficha));
  for (const v of nxm(texto)) if (!nxmFicha.has(v)) raros.push(v);
  for (const re of PROMO) { const m = re.exec(String(texto || '')); if (m && !re.test(ficha)) raros.push('«' + m[0] + '»'); }
  return { ok: raros.length === 0, raros };
}

// ── Voz ─────────────────────────────────────────────────────────────────────────────────────────
// Palabras del negocio para reconocer mejor sus audios (límites de ElevenLabs: 5 palabras y 50 caracteres por término).
export function terminosAudio(negocio) {
  const out = [];
  for (const t of [negocio.nombre, ...leerCatalogo(negocio.catalogo).map((p) => p.nombre)]) {
    const v = String(t || '').replace(/[<>{}[\]\\]/g, ' ').trim().split(/\s+/).slice(0, 5).join(' ').slice(0, 50).trim();
    if (v && !out.includes(v)) out.push(v);
  }
  return out.slice(0, 100);
}

const VOZ_MAX = 600; // caracteres: lo que se oye en menos de un minuto
function limpiarVoz(t) {
  const v = String(t || '').replace(/https?:\/\/\S+/g, 'el enlace que te escribí').replace(/[\p{Extended_Pictographic}\u{FE0F}]/gu, '').replace(/^\s*(?:\d+[.)]|[-•*])\s+/gm, '').replace(/[«»"*_]/g, '')
    .replace(/([.,:;!?])?\s*\n\s*/g, (m, p) => (p || '.') + ' ').replace(/\s+/g, ' ').trim();
  return v.length >= 8 && v.length <= VOZ_MAX ? v : null;
}

const CIFRAS = /\d|%|\b(?:un d[oó]lar|un[oa]|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieci|veint|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|doscient|trescient|cuatrocient|quinient|seiscient|setecient|ochocient|novecient|mil\b|mill[oó]n|medi[oa]\b|mitad|doble)/i;

// Lo que se dice en voz alta. El guion de la IA solo se usa si no trae ninguna cifra, en números o en letras; con precios o
// cantidades se lee el mismo texto que ya pasó la revisión. Un texto muy largo no se lee.
export function guionVoz(voz, texto, negocio, calculados) {
  const v = limpiarVoz(voz);
  return v && !CIFRAS.test(v) && textoSeguro(v, negocio, calculados).ok ? v : limpiarVoz(texto);
}

// «$18.50» → «18 dólares con 50 centavos»: así se oye natural.
export function montosHablados(t) {
  return String(t).replace(/(?:US\$|USD\s?|\$)\s?(\d{1,6}(?:[.,]\d{3})*(?:[.,]\d{1,2})?)(?!\d)(?:\s?(?:dólares|dolares|usd)\b)?/gi, (m, n) => {
    const c = montos('$' + n)[0], d = Math.floor(c / 100), k = c % 100;
    const dol = d + (d === 1 ? ' dólar' : ' dólares'), cen = k + (k === 1 ? ' centavo' : ' centavos');
    return !k ? dol : !d ? cen : dol + ' con ' + cen;
  });
}

// ── Proceso de un mensaje que llegó a un número alquilado ───────────────────────────────────────
const AUDIOS_MES = (env) => Number((env && env.NEG_AUDIOS_MES) || 300);
const VOCES_MES = (env) => Number((env && env.NEG_VOCES_MES) || 100); // respuestas con voz por negocio
const PASAMOS = (n) => `Gracias por escribirnos. Te va a responder una persona de ${n.nombre} por aquí.`;

export async function procesarNegocio(env, m) {
  const db = env.WA_DB;
  await asegurarEsquema(db); await limpiarReposos(db);
  const negocio = await db.prepare('SELECT * FROM negocio WHERE phone_number_id = ?1').bind(String(m.phoneNumberId)).first();
  if (!negocio) return responderReposo(env, m);             // en reposo avisa que ya no atiende; sin asignar, no contesta
  if (negocio.estado === 'cancelado') return;

  const ahora = Date.now();
  await db.prepare(`INSERT INTO neg_conv (negocio_id, wa_id, nombre_perfil, creada_at) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT(negocio_id, wa_id) DO UPDATE SET nombre_perfil = COALESCE(excluded.nombre_perfil, neg_conv.nombre_perfil)`).bind(negocio.id, m.waId, m.nombre, ahora).run();
  const conv = await db.prepare('SELECT * FROM neg_conv WHERE negocio_id = ?1 AND wa_id = ?2').bind(negocio.id, m.waId).first();

  // 1) Primero se guarda (sin bajar nada): así un reintento de Meta no vuelve a gastar en transcribir.
  let texto = taparClaves(m.texto);
  const nuevo = await guardarMsg(db, negocio.id, { convId: conv.id, waMsgId: m.waMessageId, dir: 'in', autor: 'cliente', tipo: m.tipo, texto, cuando: m.cuando });
  if (!nuevo) return;
  await db.prepare('UPDATE neg_conv SET ultimo_entrante_at = ?1, ultimo_mensaje_at = ?1, sin_leer = sin_leer + 1 WHERE id = ?2').bind(m.cuando, conv.id).run();

  // 2) Controles antes de gastar en IA o en transcripción.
  if (conv.estado === 'humano') return;                     // lo atiende una persona del negocio desde su panel
  await marcarLeido(env, m.waMessageId, negocio.phone_number_id);
  if (negocio.estado === 'pausado') { await derivar(env, negocio, conv, 'la IA está pausada', null, true); return; }
  const mes = await db.prepare("SELECT COUNT(*) AS n FROM neg_msg WHERE negocio_id = ?1 AND autor = 'ia' AND tipo <> 'audio' AND creado_at >= ?2").bind(negocio.id, inicioDeMes()).first();
  if (mes && mes.n >= negocio.tope_ia_mes) { await derivar(env, negocio, conv, 'se llegó al tope de respuestas de la IA del mes', null, true); return; }
  const hora = await db.prepare("SELECT COUNT(*) AS n FROM neg_msg WHERE conv_id = ?1 AND autor = 'ia' AND tipo <> 'audio' AND creado_at > ?2").bind(conv.id, ahora - 3600 * 1000).first();
  if (hora && hora.n >= MAX_IA_POR_HORA) { await derivar(env, negocio, conv, 'muchos mensajes en una hora', null, true); return; }

  // 3) Recién aquí se baja el audio o la imagen.
  let imagen = null;
  if (m.tipo === 'audio' && m.mediaId) {
    const au = await db.prepare("SELECT COUNT(*) AS n FROM neg_msg WHERE negocio_id = ?1 AND dir = 'in' AND tipo = 'audio' AND texto IS NOT NULL AND creado_at >= ?2").bind(negocio.id, inicioDeMes()).first();
    if (!au || au.n < AUDIOS_MES(env)) { try { const { buf, mime } = await bajarMedia(env, m.mediaId, AUDIO_MAX); texto = taparClaves(await transcribir(env, buf, mime, terminosAudio(negocio))); } catch (e) { texto = null; } }
    if (texto) await db.prepare('UPDATE neg_msg SET texto = ?1 WHERE wa_msg_id = ?2').bind(String(texto).slice(0, 8000), m.waMessageId).run();
  }
  if (m.tipo === 'imagen' && m.mediaId) { try { const { buf, mime } = await bajarMedia(env, m.mediaId, IMG_MAX); if (/^image\/(jpeg|png|webp|gif)$/.test(mime)) imagen = { mime, data: b64(buf) }; } catch (e) {} }

  // Bajar archivos y pensar la respuesta toma segundos: si en ese rato el negocio se canceló, ya no se habla en su nombre.
  const cancelado = async () => !(await db.prepare('SELECT 1 AS si FROM neg_conv WHERE id = ?1').bind(conv.id).first());
  if (await cancelado()) return responderReposo(env, m);

  if (m.tipo === 'audio' && !texto) { await responderNeg(env, negocio, conv, 'No pude escuchar bien tu nota de voz. ¿Me la escribes, por favor?', []); return; }
  if (['documento', 'video', 'ubicacion', 'otro'].includes(m.tipo) && !texto) { await responderNeg(env, negocio, conv, 'Por ahora leo textos, notas de voz e imágenes. ¿Me cuentas por escrito qué necesitas?', []); return; }

  const { results: filas } = await db.prepare("SELECT dir, autor, tipo, texto FROM (SELECT * FROM neg_msg WHERE conv_id = ?1 AND NOT (dir = 'out' AND tipo = 'audio') ORDER BY creado_at DESC, id DESC LIMIT 24) ORDER BY creado_at, id").bind(conv.id).all();
  const msgs = historialParaIA(filas, imagen);
  if (!msgs.length) return;

  const nuevosPedidos = [];
  const guardarPedido = async (calc, nota) => {
    const r = await db.prepare('INSERT INTO neg_pedido (negocio_id, conv_id, items, total_cent, nota, creado_at) SELECT ?1,?2,?3,?4,?5,?6 WHERE EXISTS (SELECT 1 FROM neg_conv WHERE id = ?2) RETURNING id')
      .bind(negocio.id, conv.id, JSON.stringify(calc.lineas), calc.total_cent, nota ? taparClaves(String(nota)).slice(0, 500) : null, Date.now()).first();
    if (!r) throw new Error('el negocio se canceló');       // no dejar un pedido de un negocio que ya se borró
    nuevosPedidos.push({ id: r.id, calc, nota });
    return r.id;
  };
  let r;
  try { r = await decidirNegocio(env, negocio, msgs, guardarPedido); }
  catch (e) { r = { texto: PASAMOS(negocio), derivar: true, motivo: 'error de la IA', etapa: conv.etapa }; }

  if (await cancelado()) return responderReposo(env, m);

  // 4) Ningún monto que no salga de la ficha o del cálculo de este turno.
  const revision = textoSeguro(r.texto, negocio, nuevosPedidos.map((p) => p.calc));
  if (!revision.ok) r = { ...r, texto: PASAMOS(negocio), voz: null, botones: [], derivar: true, motivo: 'la IA ofreció algo que no está en la ficha (' + revision.raros.join(', ') + ')' };

  const etapa = nuevaEtapaNeg(conv.etapa, nuevosPedidos.length ? 'pedido' : r.etapa);
  const datos = mezclarDatos(conv.datos, r.datos, leerCampos(negocio.campos));
  await db.prepare('UPDATE neg_conv SET etapa = ?1, datos = ?2, resumen = COALESCE(?3, resumen), nombre = COALESCE(nombre, ?4) WHERE id = ?5')
    .bind(etapa, datos, r.resumen ? String(r.resumen).slice(0, 600) : null, r.nombre ? String(r.nombre).slice(0, 80) : null, conv.id).run();
  const escrito = r.derivar && !String(r.texto || '').trim() ? PASAMOS(negocio) : r.texto;
  const enviado = await responderNeg(env, negocio, conv, escrito, r.botones);
  for (const p of nuevosPedidos) {
    const quien = r.nombre || conv.nombre || conv.nombre_perfil || 'Un cliente';
    await avisar(env, negocio, `Nuevo pedido por WhatsApp: ${dinero(p.calc.total_cent / 100)}`,
      `${quien} (+${conv.wa_id}) hizo un pedido (#${p.id}):\n${p.calc.lineas.map((l) => `· ${l.cantidad} × ${l.nombre} = ${dinero(l.subtotal_cent / 100)}`).join('\n')}\nTotal: ${dinero(p.calc.total_cent / 100)}\nNota: ${p.nota || '-'}`);
  }
  if (r.derivar) await derivar(env, negocio, { ...conv, nombre: conv.nombre || r.nombre }, r.motivo, r.resumen);

  // 5) Si habló, también se le contesta con voz. Se devuelve como tarea para que quien llama la corra al final, cuando ya
  //    atendió a todos: Cloudflare corta el proceso a los 30 segundos y la voz es lo único que se puede perder.
  if (m.tipo === 'audio' && enviado) return () => responderVoz(env, negocio, conv, guionVoz(r.voz, escrito, negocio, nuevosPedidos.map((p) => p.calc)));
}

// ── Cancelación, reposo y reciclaje del número ──────────────────────────────────────────────────
// Al cancelar se borra el negocio con todo lo suyo en ese momento. Del negocio solo queda el nombre, en neg_reposo, para
// contestar «Este número ya no atiende a…» durante 15 días. Desde el día 16 esa fila también se borra y el número se
// puede asignar a otro negocio, que empieza sin nada del anterior.
export const REPOSO_MS = 15 * 24 * 3600 * 1000;
const AVISO_REPOSO_MS = 24 * 3600 * 1000;    // a cada persona se le contesta una vez al día (y dos bots no se quedan hablando)

// Pages no tiene tareas programadas: los reposos vencidos se borran en cada mensaje, alta o consulta del equipo.
async function limpiarReposos(db, ahora = Date.now()) {
  await db.batch([
    db.prepare('DELETE FROM neg_reposo_aviso WHERE phone_number_id IN (SELECT phone_number_id FROM neg_reposo WHERE libre_at <= ?1)').bind(ahora),
    db.prepare('DELETE FROM neg_reposo WHERE libre_at <= ?1').bind(ahora),
  ]);
}

// Devuelve null si el negocio no existe. No se puede deshacer.
export async function cancelarNegocio(env, slug) {
  const db = env.WA_DB; await asegurarEsquema(db);
  const n = await db.prepare('SELECT id, slug, phone_number_id FROM negocio WHERE slug = ?1').bind(String(slug || '')).first();
  if (!n) return null;
  const ahora = Date.now();
  await db.batch([   // todo o nada
    db.prepare('INSERT INTO neg_reposo (phone_number_id, telefono, nombre, cancelado_at, libre_at) SELECT phone_number_id, telefono, nombre, ?2, ?3 FROM negocio WHERE id = ?1 AND phone_number_id IS NOT NULL').bind(n.id, ahora, ahora + REPOSO_MS),
    db.prepare('DELETE FROM neg_msg WHERE negocio_id = ?1').bind(n.id),
    db.prepare('DELETE FROM neg_pedido WHERE negocio_id = ?1').bind(n.id),
    db.prepare('DELETE FROM neg_conv WHERE negocio_id = ?1').bind(n.id),
    db.prepare('DELETE FROM neg_acceso WHERE slug = ?1').bind(n.slug),
    db.prepare('DELETE FROM neg_armado WHERE negocio_id = ?1').bind(n.id),
    db.prepare('DELETE FROM negocio WHERE id = ?1').bind(n.id),
  ]);
  return { phone_number_id: n.phone_number_id, libre_at: n.phone_number_id ? ahora + REPOSO_MS : null };
}

export async function numerosEnReposo(env) {
  const db = env.WA_DB; await asegurarEsquema(db); await limpiarReposos(db);
  return (await db.prepare('SELECT * FROM neg_reposo ORDER BY libre_at').all()).results;
}

// Quién escribió se guarda solo como huella (HMAC), para no repetirle el aviso; el mensaje no se guarda.
async function huella(env, m) {
  const te = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', te.encode(env.WA_APP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, te.encode(['numero-en-reposo', m.phoneNumberId, m.waId].join('|'))));
}

async function responderReposo(env, m) {
  const db = env.WA_DB, pnid = String(m.phoneNumberId), ahora = Date.now();
  const rep = await db.prepare('SELECT nombre FROM neg_reposo WHERE phone_number_id = ?1').bind(pnid).first();
  if (!rep) return;
  const quien = await huella(env, m);
  const r = await db.prepare(`INSERT INTO neg_reposo_aviso (phone_number_id, quien, avisado_at) VALUES (?1, ?2, ?3)
    ON CONFLICT(phone_number_id, quien) DO UPDATE SET avisado_at = excluded.avisado_at WHERE neg_reposo_aviso.avisado_at <= ?4`).bind(pnid, quien, ahora, ahora - AVISO_REPOSO_MS).run();
  if (!(r.meta && r.meta.changes)) return;                 // ya se le avisó hoy
  try { await enviarTexto(env, m.waId, `Este número ya no atiende a ${rep.nombre}.`, [], pnid); }
  catch (e) { await db.prepare('DELETE FROM neg_reposo_aviso WHERE phone_number_id = ?1 AND quien = ?2').bind(pnid, quien).run(); throw e; } // no salió: que lo reciba si vuelve a escribir
}

const fechaEC = (t) => new Date(t).toLocaleString('es-EC', { timeZone: 'America/Guayaquil', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

// ── Alta y cambios de un negocio (los usa el panel del equipo de CruzTRD) ───────────────────────
const ESTADOS_NEG = ['piloto', 'activo', 'pausado'];
export const nombreLimpio = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
export function validarNegocio(b) {
  const e = [];
  const slug = String(b.slug || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{3,40}$/.test(slug)) e.push('el identificador va en minúsculas, números o guiones (3 a 40)');
  const nombre = nombreLimpio(b.nombre); if (!nombre) e.push('falta el nombre');
  const correo = String(b.correo || '').trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(correo)) e.push('el correo no es válido');
  const pnid = b.phone_number_id == null || b.phone_number_id === '' ? null : String(b.phone_number_id).trim();
  if (pnid && !/^\d{1,25}$/.test(pnid)) e.push('el número de Meta (phone_number_id) son solo dígitos');
  if (b.estado === 'cancelado') e.push('para cancelar un negocio usa «Cancelar»: borra sus datos y pone el número en reposo');
  const estado = ESTADOS_NEG.includes(b.estado) ? b.estado : 'piloto';
  const logo = b.logo_url ? String(b.logo_url).trim() : null; if (logo && !/^https:\/\/\S{4,400}$/.test(logo)) e.push('el logo debe ser un enlace https');
  const color = b.color ? String(b.color).trim() : null; if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) e.push('el color va como #RRGGBB');
  const tope = b.tope_ia_mes == null || b.tope_ia_mes === '' ? 1500 : Math.floor(Number(b.tope_ia_mes)); if (!(tope >= 0 && tope <= 20000)) e.push('el tope de la IA va de 0 a 20000');
  const catalogo = JSON.stringify(leerCatalogo(typeof b.catalogo === 'string' ? b.catalogo : JSON.stringify(b.catalogo || [])));
  const campos = JSON.stringify(leerCampos(typeof b.campos === 'string' ? b.campos : JSON.stringify(b.campos || [])));
  return { errores: e, n: { slug, nombre, correo, phone_number_id: pnid, telefono: b.telefono ? String(b.telefono).slice(0, 30) : null, logo_url: logo, color, brief: b.brief ? String(b.brief).slice(0, 12000) : null, conocimiento: b.conocimiento ? String(b.conocimiento).slice(0, 12000) : null, campos, catalogo, pago: b.pago ? String(b.pago).slice(0, 1500) : null, estado, tope_ia_mes: tope } };
}

export async function guardarNegocio(env, b, numeroCruztrd) {
  const db = env.WA_DB; await asegurarEsquema(db);
  const { errores, n } = validarNegocio(b || {});
  if (n.phone_number_id && n.phone_number_id === String(numeroCruztrd)) errores.push('ese es el número de CruzTRD: no se alquila');
  if (errores.length) return { error: errores.join('; ') };
  const ahora = Date.now();
  await limpiarReposos(db, ahora);
  const rep = n.phone_number_id && await db.prepare('SELECT libre_at FROM neg_reposo WHERE phone_number_id = ?1').bind(n.phone_number_id).first();
  // Un número que ya usaron clientes solo se suelta cancelando; si no, pasaría a otro negocio sin reposo.
  const previo = await db.prepare('SELECT phone_number_id FROM negocio n WHERE slug = ?1 AND phone_number_id IS NOT NULL AND EXISTS (SELECT 1 FROM neg_conv WHERE negocio_id = n.id)').bind(n.slug).first();
  if (previo && previo.phone_number_id !== n.phone_number_id) return { error: 'este negocio ya atiende clientes con su número: no se le puede quitar ni cambiar sin cancelarlo' };
  if (rep) return { error: 'ese número está en reposo y se puede asignar desde el ' + fechaEC(rep.libre_at) };
  // El dueño también cambia su ficha (armar-crm.js): lo que no viene en la petición se conserva.
  // sesion_ver empieza en el minuto del alta y no en 1: si se reutiliza el identificador de un negocio cancelado, las
  // cookies del anterior (valen 30 días) no abren el panel del nuevo.
  try {
    await db.prepare(`INSERT INTO negocio (slug, phone_number_id, telefono, nombre, logo_url, color, correo, brief, conocimiento, campos, catalogo, pago, estado, tope_ia_mes, creado_at, sesion_ver)
      VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?17)
      ON CONFLICT(slug) DO UPDATE SET phone_number_id = excluded.phone_number_id, telefono = excluded.telefono, nombre = excluded.nombre, logo_url = excluded.logo_url,
        color = excluded.color, correo = excluded.correo, brief = excluded.brief,
        conocimiento = CASE WHEN ?18 = 1 THEN excluded.conocimiento ELSE negocio.conocimiento END, campos = CASE WHEN ?19 = 1 THEN excluded.campos ELSE negocio.campos END,
        catalogo = CASE WHEN ?20 = 1 THEN excluded.catalogo ELSE negocio.catalogo END, pago = CASE WHEN ?21 = 1 THEN excluded.pago ELSE negocio.pago END, estado = excluded.estado, tope_ia_mes = excluded.tope_ia_mes,
        sesion_ver = negocio.sesion_ver + CASE WHEN excluded.correo <> negocio.correo OR ?16 = 1 THEN 1 ELSE 0 END,
        cancelado_at = NULL`)
      .bind(n.slug, n.phone_number_id, n.telefono, n.nombre, n.logo_url, n.color, n.correo, n.brief, n.conocimiento, n.campos, n.catalogo, n.pago, n.estado, n.tope_ia_mes, ahora, b && b.cerrar_sesiones ? 1 : 0, Math.floor(ahora / 60000), ...['conocimiento', 'campos', 'catalogo', 'pago'].map((k) => (b[k] === undefined ? 0 : 1))).run(); // cambiar el correo o pedirlo cierra las sesiones abiertas
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message)) && /phone_number_id/i.test(String(e.message))) return { error: 'ese número ya está asignado a otro negocio' };
    throw e;
  }
  return { ok: true, negocio: await db.prepare('SELECT * FROM negocio WHERE slug = ?1').bind(n.slug).first() };
}

export async function listaNegocios(env) {
  const db = env.WA_DB; await asegurarEsquema(db);
  const mes = inicioDeMes();
  const { results } = await db.prepare(`SELECT n.id, n.slug, n.nombre, n.telefono, n.phone_number_id, n.estado, n.correo, n.tope_ia_mes,
      (SELECT count(*) FROM neg_conv c WHERE c.negocio_id = n.id) AS contactos,
      (SELECT count(*) FROM neg_msg m WHERE m.negocio_id = n.id AND m.autor = 'ia' AND m.tipo <> 'audio' AND m.creado_at >= ?1) AS ia_mes,
      (SELECT count(*) FROM neg_pedido p WHERE p.negocio_id = n.id AND p.creado_at >= ?1) AS pedidos_mes,
      (SELECT coalesce(sum(total_cent), 0) FROM neg_pedido p WHERE p.negocio_id = n.id AND p.creado_at >= ?1 AND p.estado <> 'cancelado') AS ventas_mes_cent
    FROM negocio n ORDER BY n.estado = 'cancelado', n.nombre`).bind(mes).all();
  return results;
}
