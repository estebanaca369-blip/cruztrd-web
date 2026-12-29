// Numerazo — el chat donde la IA arma el CRM de un negocio (lo usa /api/negocio; no es una ruta).
// La IA no programa nada: elige y configura piezas ya hechas (campos, catálogo, información, forma de pago y el módulo
// Pedidos). Lo que propone queda en un borrador (neg_armado) y nada cambia en el negocio hasta que el dueño toca «Activar».
//
// La IA no puede meter números que nadie escribió: todo número en cifras, y todo monto o porcentaje en letras,
// tiene que estar en los mensajes del dueño o en su ficha. Eso no asegura que lo haya puesto donde va (un «20» de «20 años»
// podría terminar de precio): por eso el dueño revisa la vista previa antes de activar.
import { taparClaves } from './whatsapp.js';
import { AV, MODELO, asegurarEsquema, json, leerCampos, leerCatalogo, leerModulos, PROMO, nxm, inicioDeMes } from './whatsapp-negocio.js';

export const TOPE_ARMADO_MES = 60;       // mensajes al mes por negocio en este chat (aparte del tope de respuestas a clientes)
const TEXTO_MAX = 6000;
const CHAT_MAX = 20;                     // mensajes que se conservan
const CATALOGO_MAX = 200, CAMPOS_MAX = 20, INFO_MAX = 12000, PAGO_MAX = 1500;
const COLUMNAS = ['campos', 'catalogo', 'conocimiento', 'pago', 'modulos'];   // lo que este chat puede cambiar
const PROHIBIDO = /contrase|\bclaves?\b|\bcvv\b|\bpin\b|tarjetas? de (?:cr[eé]dito|d[eé]bito)|n[uú]mero de (?:la |su )?tarjeta/i;   // datos que el negocio no debe pedir por WhatsApp

const sinTildes = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const igual = (a, b) => sinTildes(a).toLowerCase().replace(/\s+/g, ' ').trim() === sinTildes(b).toLowerCase().replace(/\s+/g, ' ').trim();
const mismo = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── La ficha y el borrador (puro) ───────────────────────────────────────────────────────────────
export function configDe(n) {
  return { campos: leerCampos(n.campos), catalogo: leerCatalogo(n.catalogo), conocimiento: String(n.conocimiento || n.brief || ''), pago: String(n.pago || ''), pedidos: leerModulos(n.modulos).pedidos };
}
const baseDe = (n) => JSON.stringify(COLUMNAS.map((c) => n[c] ?? null));

// Solo quedan en el borrador las partes que de verdad cambian algo.
export function soloCambios(actual, propuesta) {
  const out = {};
  for (const k of Object.keys(actual)) if (propuesta && k in propuesta && !mismo(propuesta[k], actual[k])) out[k] = propuesta[k];
  return Object.keys(out).length ? out : null;
}

// ── Números: qué escribió el dueño y qué puso la IA ─────────────────────────────────────────────
const CENTAVOS = /(?<![\d.,])(\d{1,2})\s*(?:centavos?|ctvs?|cts)\b/gi;
const PALABRAS = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90, cien: 100, doscientos: 200, trescientos: 300, cuatrocientos: 400, quinientos: 500, seiscientos: 600, setecientos: 700, ochocientos: 800, novecientos: 900, mil: 1000 };
const ALGUNA = Object.keys(PALABRAS).join('|');
const DECENAS = Object.keys(PALABRAS).filter((k) => PALABRAS[k] >= 30 && PALABRAS[k] < 100).join('|'), UNIDADES = Object.keys(PALABRAS).filter((k) => PALABRAS[k] < 10).join('|');
const EN_LETRAS = new RegExp(`\\b(?:(${DECENAS})\\s+y\\s+(${UNIDADES})|(${ALGUNA}))\\b`, 'gi');   // «treinta y cinco» es uno; «cinco y diez» son dos
// Sin tildes, los números en letras pasan a cifras y «50 centavos» a 0.5.
const enCifras = (t) => sinTildes(t).replace(EN_LETRAS, (_, d, u, x) => String(x ? PALABRAS[x.toLowerCase()] : PALABRAS[d.toLowerCase()] + PALABRAS[u.toLowerCase()])).replace(CENTAVOS, (_, n) => String(n / 100));
const LETRAS_DINERO = new RegExp(`\\b(?:${ALGUNA})(?:\\s+y\\s+(?:${ALGUNA}))?\\s+(?:dolares|centavos|por\\s*ciento)`, 'gi');
const HORA = /\b([01]?\d|2[0-4])[:h]([0-5]\d)\b(?!\s*(?:dolar|usd|\$)|[.,]\d)/gi;
const NUMERO = /\d+(?:[.,]\d+)*/g;
const GRUPO = /\d(?:[ \u00a0.\-–—/]{0,3}\d)*/g;          // cuentas y teléfonos escritos por partes

// «1.200» puede ser mil doscientos o 1,2: valen las dos lecturas. En centésimos.
function valores(t) {
  const out = [Math.round(Number(t.replace(/[.,](?=.*[.,])/g, '').replace(',', '.')) * 100)];
  if (/^\d{1,3}(?:[.,]\d{3})+$/.test(t)) out.push(Number(t.replace(/[.,]/g, '')) * 100);
  return out;
}
const numerosDe = (t) => new Set([...t.matchAll(NUMERO)].flatMap(([x]) => valores(x)));
const soloDigitos = (t) => t.replace(/\D/g, '');
const nacional = (d) => d.replace(/^593(?=\d{8,9}$)/, '0');        // +593 98… es el mismo teléfono que 098…

// Los números con los que se puede poner un precio: sin horas ni porcentajes.
export function precios(fuente) { return numerosDe(enCifras(fuente).replace(HORA, ' ').replace(/\d+(?:[.,]\d+)?\s*(?:%|por\s*ciento)/gi, ' ')); }

// Se analiza una sola vez por mensaje: la misma fuente se compara con cada producto, campo y texto.
let analizada = { fuente: null };
function analizar(fuente) {
  if (analizada.fuente === fuente) return analizada;
  const f = enCifras(fuente), ok = numerosDe(f), largos = new Set();
  for (const [g] of f.matchAll(GRUPO)) for (const d of [g, ...g.split(/\D+/)]) if (soloDigitos(d).length >= 5) largos.add(nacional(soloDigitos(d)));
  if (/\bmedia\b/i.test(f)) ok.add(3000);
  analizada = { fuente, ok, largos, horas: new Set([...ok].map((v) => (v / 100) % 12)), promo: PROMO.map((re) => re.test(fuente)), nxms: new Set(nxm(fuente)) };
  return analizada;
}

// Lo que hay en el texto de la IA y no salió del dueño ni de su ficha: números de cualquier tipo y promociones.
export function inventados(texto, fuente) {
  const { ok, largos, horas, promo, nxms } = analizar(String(fuente)), raros = [];
  let t = sinTildes(texto).replace(LETRAS_DINERO, enCifras).replace(CENTAVOS, (_, n) => String(n / 100));
  t = t.replace(GRUPO, (g) => (soloDigitos(g).length >= 5 && largos.has(nacional(soloDigitos(g))) ? ' ' : g));
  t = t.replace(HORA, (h, hora, min) => { if (!horas.has(Number(hora) % 12) || (Number(min) && !ok.has(Number(min) * 100))) raros.push(h); return ' '; });
  for (const [x] of t.matchAll(NUMERO)) if (/^\d{5,}$/.test(x) ? !largos.has(nacional(x)) : !valores(x).some((v) => ok.has(v))) raros.push(x);
  for (const v of nxm(texto)) if (!nxms.has(v)) raros.push(v);
  PROMO.forEach((re, i) => { const m = re.exec(String(texto || '')); if (m && !promo[i]) raros.push('«' + m[0] + '»'); });
  return [...new Set(raros)];
}

function nuevoCodigo(nombre, usados) {
  const base = sinTildes(nombre).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'PRODUCTO';
  let c = base; for (let i = 2; usados.has(c); i++) c = base + '-' + i;
  return c;
}

// Junta lo que pidió la IA con el borrador anterior. Devuelve la configuración completa y las notas para el dueño.
export function aplicar(vigente, p, fuente) {
  const c = structuredClone(vigente), notas = [], raros = [];   // raros: lo que la IA puso y nadie escribió
  const ok = precios(fuente);
  const limpio = (t) => { const r = inventados(t, fuente); raros.push(...r); return !r.length; };
  if (Array.isArray(p.campos)) {
    const deseados = [], lista = [];
    for (const x of p.campos) {
      const nombre = String((x && x.nombre) || '').trim().slice(0, 60); if (!nombre) continue;
      if (PROHIBIDO.test(nombre)) { notas.push(`No agregué «${nombre}»: por WhatsApp no se piden claves ni datos de tarjetas.`); continue; }
      if (!limpio(nombre)) {
        notas.push(`No agregué «${nombre}»: tiene un número o una promoción que no me escribiste.`);
        const previo = vigente.campos.find((v) => v.clave === x.clave);     // si era un cambio de nombre, el campo se queda como estaba
        if (previo && !deseados.some((v) => igual(v.nombre, previo.nombre))) deseados.push({ ...previo });
        continue;
      }
      if (!deseados.some((v) => igual(v.nombre, nombre))) deseados.push({ clave: x.clave, nombre });
    }
    // Un campo que ya existe conserva su clave (así no se pierden los datos guardados) y uno nuevo nunca toma una ajena.
    const usadas = new Set(), tomar = (k) => { usadas.add(k); return k; };
    const previos = deseados.map((x) => { const v = vigente.campos.find((y) => igual(y.nombre, x.nombre)) || vigente.campos.find((y) => y.clave === x.clave && !deseados.some((z) => igual(z.nombre, y.nombre))); return v && !usadas.has(v.clave) ? tomar(v.clave) : null; });
    deseados.forEach((x, i) => {
      let clave = previos[i];
      if (!clave) {
        let base = sinTildes(x.nombre).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 26) || 'dato';
        if (base in {}) base += '_dato';        // «constructor» existe en todo objeto de JavaScript
        clave = base; for (let n = 2; usadas.has(clave) || vigente.campos.some((v) => v.clave === clave); n++) clave = base + '_' + n;
        tomar(clave);
      }
      lista.push({ clave, nombre: x.nombre });
    });
    if (lista.length > CAMPOS_MAX) notas.push(`Caben hasta ${CAMPOS_MAX} campos: dejé los primeros.`);
    c.campos = leerCampos(JSON.stringify(lista));
  }
  for (const cod of (Array.isArray(p.catalogo_quitar) ? p.catalogo_quitar : [])) c.catalogo = c.catalogo.filter((x) => x.codigo !== String(cod));
  const sinPrecio = [];
  let lleno = false;
  for (const x of (Array.isArray(p.catalogo_poner) ? p.catalogo_poner : [])) {
    const nombre = String((x && x.nombre) || '').trim().slice(0, 120);
    const i = c.catalogo.findIndex((v) => (x && x.codigo && v.codigo === String(x.codigo)) || (nombre && igual(v.nombre, nombre)));
    const previo = i >= 0 ? c.catalogo[i] : null;
    if (!previo && !nombre) continue;
    if (nombre && !(previo && igual(previo.nombre, nombre)) && !limpio(nombre)) { notas.push(`No puse «${nombre}»: tiene un número o una promoción que no me escribiste.`); continue; }
    const dado = x.precio == null ? null : Math.round(Number(x.precio) * 100);
    const valido = dado != null && Number.isFinite(dado) && dado > 0 && dado <= 10000000 && (ok.has(dado) || (previo && Math.round(previo.precio * 100) === dado));
    if (!valido && (dado != null || !previo)) { sinPrecio.push(nombre || previo.nombre); if (!previo) continue; }
    let detalle = x.detalle == null ? (previo ? previo.detalle : '') : String(x.detalle).trim().slice(0, 300);
    if (!limpio(detalle)) detalle = previo ? previo.detalle : '';
    const item = { codigo: previo ? previo.codigo : nuevoCodigo(nombre, new Set(c.catalogo.map((v) => v.codigo))), nombre: nombre || previo.nombre, precio: valido ? dado / 100 : previo.precio, detalle };
    if (previo) c.catalogo[i] = item;
    else if (c.catalogo.length < CATALOGO_MAX) c.catalogo.push(item);
    else lleno = true;
  }
  if (sinPrecio.length) notas.push(`Me falta el precio de: ${sinPrecio.slice(0, 10).join(', ')}${sinPrecio.length > 10 ? '…' : ''}. Escríbelo en números, por ejemplo $5.`);
  if (lleno) notas.push(`El catálogo llega hasta ${CATALOGO_MAX} productos.`);
  for (const [k, max, que] of [['conocimiento', INFO_MAX, 'la información del negocio'], ['pago', PAGO_MAX, 'la forma de pago']]) {
    if (typeof p[k] !== 'string') continue;
    const t = p[k].trim(); if (k === 'conocimiento' && !t) continue;
    const r = inventados(t, fuente); raros.push(...r);
    if (r.length) notas.push(`No cambié ${que}: aparecía ${r.slice(0, 3).join(', ')} y no lo vi en tus mensajes. ¿Me lo confirmas?`);
    else if (t.length > max) notas.push(`No cambié ${que}: el texto es demasiado largo. Pídeme que lo resuma.`);
    else c[k] = t;
  }
  if (typeof p.pedidos === 'boolean') c.pedidos = p.pedidos;
  return { config: c, notas, raros: [...new Set(raros)] };
}

// ── La IA ───────────────────────────────────────────────────────────────────────────────────────
export const HERRAMIENTA = {
  name: 'proponer',
  description: 'Le contesta al dueño y guarda en el borrador los cambios que pidió. Omite todo lo que no cambia.',
  input_schema: {
    type: 'object',
    properties: {
      mensaje: { type: 'string', description: 'Lo que lee el dueño: corto, qué propones y, si hace falta, UNA pregunta.' },
      campos: { type: 'array', maxItems: CAMPOS_MAX, description: 'La lista COMPLETA de datos que se guardan de cada cliente, incluidos los que se quedan (con su misma clave).', items: { type: 'object', properties: { clave: { type: 'string', description: 'Solo si el campo ya existe' }, nombre: { type: 'string', description: 'Corto: «Fecha de entrega»' } }, required: ['nombre'] } },
      catalogo_poner: { type: 'array', description: 'Solo productos o servicios nuevos o que cambian', items: { type: 'object', properties: { codigo: { type: 'string', description: 'Solo si ya existe' }, nombre: { type: 'string' }, precio: { type: 'number', description: 'El que escribió el dueño. Si no lo dijo, omítelo.' }, detalle: { type: 'string' } }, required: ['nombre'] } },
      catalogo_quitar: { type: 'array', items: { type: 'string' }, description: 'Códigos que el dueño pidió quitar' },
      conocimiento: { type: 'string', description: 'El texto COMPLETO de la información del negocio, con lo que ya había y lo nuevo' },
      pago: { type: 'string', description: 'El texto COMPLETO de cómo le pagan al negocio' },
      pedidos: { type: 'boolean', description: 'true enciende el módulo Pedidos; false lo apaga' },
    },
    required: ['mensaje'],
  },
};

export function sistemaArmado(nombre, c) {
  return `Ayudas al dueño de «${nombre}», un negocio pequeño, a armar el panel donde maneja a los clientes que le escriben por WhatsApp. Tú no programas: configuras piezas que ya existen. Lo que propones queda en un borrador que él ve al lado y activa con el botón «Activar»; nunca digas que ya quedó activo.

LAS PIEZAS
- Datos del cliente (campos): lo que el asistente de WhatsApp le pregunta a cada cliente y guarda en su ficha. Son de texto. El nombre y el teléfono ya se guardan solos: no los propongas.
- Catálogo: productos o servicios con su precio.
- Información del negocio (conocimiento): horarios, dirección, zonas y costo de envío, políticas y preguntas frecuentes. Es lo único que el asistente sabe para responder.
- Forma de pago (pago): cómo le pagan los clientes; el asistente lo dice tal cual.
- Pedidos: encendido, el asistente toma pedidos del catálogo, calcula el total y el dueño los sigue por estado. Apagado, atiende y pasa a una persona a quien quiera comprar. Sirve a quien vende productos; a quien atiende con cita o cotiza cada trabajo suele convenirle apagado.

CÓMO TRABAJAS
1. Con lo primero que te cuente, propón algo útil de una vez: de 2 a 5 campos que ese tipo de negocio necesita, y lo demás que haya dicho. No hagas un cuestionario: como mucho una pregunta por mensaje, la que más falta haga.
2. Nunca inventes precios, horarios, direcciones, cuentas, promociones ni políticas. Usa solo lo que él escribió. Si falta un precio, pon el producto sin precio y pídeselo.
3. Copia los números, las horas y las promociones tal como los escribió. No conviertas, no calcules y no numeres listas: un número que él no escribió no se guarda.
4. Cambia solo lo que pidió; conserva lo demás. No quites nada que no haya pedido quitar.
5. No propongas campos de claves, contraseñas ni tarjetas.
6. Si pide algo que estas piezas no hacen (citas en calendario, recordatorios, facturas, inventario, pagos en línea, campañas), dile en una frase que todavía no está y ofrece lo más cercano que sí existe. No prometas fechas.
7. Escribe en español de Ecuador, de tú, corto y sin palabras técnicas. Sin Markdown.
8. Contesta siempre con la herramienta proponer.

CÓMO ESTÁ AHORA (con el borrador incluido)
${JSON.stringify(c)}`;
}

async function claudeArmar(env, sistema, mensajes) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', signal: AbortSignal.timeout(90000),
    headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': AV },
    body: JSON.stringify({ model: MODELO(env), max_tokens: 16000, system: sistema, tools: [HERRAMIENTA], tool_choice: { type: 'tool', name: HERRAMIENTA.name }, messages: mensajes }),
  });
  if (!r.ok) throw new Error('anthropic ' + r.status);
  return r.json();
}

// ── Base de datos ───────────────────────────────────────────────────────────────────────────────
const error = (texto, estado) => ({ error: texto, estado });
const CAMBIO = 'Tu ficha cambió mientras la armábamos. Revisa cómo está ahora y pídeme otra vez lo que falte.';

async function fila(db, id) {
  await db.prepare('INSERT OR IGNORE INTO neg_armado (negocio_id) SELECT id FROM negocio WHERE id = ?1').bind(id).run();   // si ya canceló, no deja nada
  return db.prepare('SELECT * FROM neg_armado WHERE negocio_id = ?1').bind(id).first();
}
function borradorDe(n, f) { return f.base === baseDe(n) ? json(f.propuesta, null) : null; }   // si la ficha cambió por otro lado, el borrador ya no vale

export async function verArmado(env, n) {
  await asegurarEsquema(env.WA_DB);
  const f = await fila(env.WA_DB, n.id); if (!f) return error('entrar', 401);
  const actual = configDe(n);
  const usados = f.mes === inicioDeMes() ? f.usos : 0;
  return { chat: json(f.chat, []), actual, propuesta: soloCambios(actual, borradorDe(n, f)), ver: f.ver, quedan: Math.max(0, TOPE_ARMADO_MES - usados) };
}

export async function armar(env, n, textoCrudo, llamarIA = claudeArmar) {
  const db = env.WA_DB;
  const crudo = String(textoCrudo || '').trim();
  if (!crudo) return error('Escribe qué quieres.', 400);
  if (crudo.length > TEXTO_MAX) return error('Es mucho texto de una vez. Mándamelo en partes más cortas.', 400);
  const texto = crudo.split(/(\b\d{10}001\b)/).map((t, i) => (i % 2 ? t : taparClaves(t))).join('');   // el RUC sí: va en los datos para transferir
  await fila(db, n.id);
  const mes = inicioDeMes();
  // El cupo se reserva antes de llamar a la IA: dos mensajes a la vez no se lo pueden saltar.
  const f = await db.prepare('UPDATE neg_armado SET usos = CASE WHEN mes = ?2 THEN usos + 1 ELSE 1 END, mes = ?2 WHERE negocio_id = ?1 AND (mes <> ?2 OR usos < ?3) RETURNING *').bind(n.id, mes, TOPE_ARMADO_MES).first();
  if (!f) return error(`Llegaste a los ${TOPE_ARMADO_MES} mensajes de este mes en este chat. Si necesitas otro cambio, escríbenos.`, 429);

  const actual = configDe(n), chat = json(f.chat, []);
  const borrador = borradorDe(n, f);
  const vigente = { ...actual, ...(borrador || {}) };
  const turnos = [...chat, { de: 'yo', texto }];
  const fuente = [...turnos.filter((t) => t.de === 'yo').map((t) => t.texto), vigente.conocimiento, vigente.pago, actual.conocimiento, actual.pago,
    ...[...actual.campos, ...vigente.campos].map((c) => c.nombre),
    ...[...actual.catalogo, ...vigente.catalogo].map((p) => p.precio + ' ' + p.nombre + ' ' + p.detalle)].join('\n');
  const sistema = sistemaArmado(n.nombre, vigente), msgs = turnos.map((t) => ({ role: t.de === 'yo' ? 'user' : 'assistant', content: t.texto }));
  let uso, config, notas, raros;
  // Si la IA puso un número que nadie escribió, se le devuelve una vez para que lo corrija; si insiste, esa parte no entra.
  for (let vuelta = 0; vuelta < 2; vuelta++) {
    let d;
    try { d = await llamarIA(env, sistema, msgs); }
    catch (e) { if (uso) break; return error('No pude contestarte ahora. Prueba otra vez en un momento.', 502); }
    const u = d.stop_reason === 'max_tokens' ? null : (d.content || []).find((c) => c.type === 'tool_use' && c.name === HERRAMIENTA.name);
    if (!u || !u.input || typeof u.input !== 'object') {
      if (uso) break;
      return d.stop_reason === 'max_tokens' ? error('Es mucho de una vez. Mándame los productos en partes, de unos 40.', 422) : error('No te entendí bien. ¿Me lo dices de otra forma?', 502);
    }
    uso = u; ({ config, notas, raros } = aplicar(config || vigente, u.input, fuente));   // la corrección se suma a lo que sí valía
    if (!raros.length) break;
    msgs.push({ role: 'assistant', content: d.content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: u.id, is_error: true, content: `No se guardó nada. Esto no lo escribió el dueño: ${raros.slice(0, 10).join(', ')}. Llama otra vez a proponer con todos los cambios, copiando los números como él los escribió y sin agregar otros.` }] });
  }
  if (texto.includes('[número tapado]')) notas.push('Tapé un número muy largo por si era de una tarjeta: aquí no se guardan.');
  if (f.propuesta && !borrador) notas.push('Tu ficha cambió desde la última vez, así que empecé desde cómo está ahora.');
  const propuesta = soloCambios(actual, config);
  const respuesta = [String(uso.input.mensaje || '').trim().slice(0, 2000) || 'Listo, mira la propuesta.', ...notas].join('\n\n');
  let nuevo = [...turnos, { de: 'ia', texto: respuesta }].slice(-CHAT_MAX);
  while (nuevo.length && nuevo[0].de !== 'yo') nuevo = nuevo.slice(1);   // la conversación siempre empieza con el dueño
  const r = await db.prepare('UPDATE neg_armado SET chat = ?1, propuesta = ?2, base = ?3, ver = ver + 1 WHERE negocio_id = ?4 AND ver = ?5')
    .bind(JSON.stringify(nuevo), propuesta ? JSON.stringify(propuesta) : null, baseDe(n), n.id, f.ver).run();
  if (!r.meta.changes) return error('Este chat cambió en otra ventana. Recarga la página.', 409);
  return { ok: true };
}

// Pasa el borrador a la ficha: solo el que el dueño está viendo (ver) y solo si la ficha sigue como cuando se propuso.
export async function activar(env, n, ver) {
  const db = env.WA_DB, f = await fila(db, n.id);
  if (!f || f.ver !== Number(ver)) return error('La propuesta cambió en otra ventana. Recarga la página y revísala.', 409);
  if (!f.propuesta) return error('No hay cambios por activar.', 409);
  const p = borradorDe(n, f); if (!p) return error(CAMBIO, 409);
  const base = json(f.base, []);
  const c = { ...configDe(n), ...p };
  const valor = { campos: JSON.stringify(c.campos), catalogo: JSON.stringify(c.catalogo), conocimiento: c.conocimiento, pago: c.pago || null, modulos: JSON.stringify({ ...json(n.modulos, {}), pedidos: c.pedidos }) };
  const nuevos = COLUMNAS.map((k, i) => ((k === 'modulos' ? 'pedidos' : k) in p ? valor[k] : base[i]));
  const r = await db.prepare(`UPDATE negocio SET campos = ?1, catalogo = ?2, conocimiento = ?3, pago = ?4, modulos = ?5
    WHERE id = ?6 AND campos IS ?7 AND catalogo IS ?8 AND conocimiento IS ?9 AND pago IS ?10 AND modulos IS ?11
      AND EXISTS (SELECT 1 FROM neg_armado WHERE negocio_id = ?6 AND ver = ?12)`).bind(...nuevos, n.id, ...base, f.ver).run();
  if (!r.meta.changes) return error(CAMBIO, 409);
  const chat = [...json(f.chat, []), { de: 'ia', texto: 'Listo, ya está activo. Si quieres cambiar algo más, dímelo por aquí.' }];
  await db.prepare('UPDATE neg_armado SET chat = ?1, propuesta = NULL, base = NULL, ver = ver + 1 WHERE negocio_id = ?2 AND ver = ?3').bind(JSON.stringify(chat), n.id, f.ver).run();
  return { ok: true };
}

// Borra el borrador que el dueño está viendo; la conversación se queda, con los precios que ya escribió.
export async function descartar(env, n, ver) {
  const db = env.WA_DB, f = await fila(db, n.id);
  if (!f || f.ver !== Number(ver)) return error('La propuesta cambió en otra ventana. Recarga la página y revísala.', 409);
  const chat = [...json(f.chat, []), { de: 'ia', texto: 'Descarté esa propuesta; tu panel sigue como estaba. ¿Qué quieres cambiar?' }];
  const r = await db.prepare('UPDATE neg_armado SET chat = ?1, propuesta = NULL, base = NULL, ver = ver + 1 WHERE negocio_id = ?2 AND ver = ?3').bind(JSON.stringify(chat), n.id, f.ver).run();
  return r.meta.changes ? { ok: true } : error('La propuesta cambió en otra ventana. Recarga la página y revísala.', 409);
}
