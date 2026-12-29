// Cloudflare Pages Function — /api/negocio
// Panel de cada negocio de la Línea IA: sus contactos, sus campos del CRM, sus pedidos y la conversación para
// responder cuando la IA se la pasa. Cada negocio ve SOLO lo suyo (todo se filtra por su negocio_id).
//
// Entrada sin contraseña: el dueño pide un enlace, le llega a su correo (el de la ficha), vale 15 minutos y una sola
// vez; al abrirlo queda una cookie firmada por 30 días. Las firmas usan NEG_SECRETO (o, si falta, una llave
// derivada del App Secret de Meta con una etiqueta propia; nunca la misma llave para dos cosas).
import { enviarTexto, taparClaves } from './whatsapp.js';
import { asegurarEsquema, leerCampos, leerCatalogo, mezclarDatos, ETAPAS_NEG } from './whatsapp-negocio.js';

const VENTANA_MS = 24 * 3600 * 1000;
const ENLACE_MS = 15 * 60 * 1000;
const SESION_MS = 30 * 24 * 3600 * 1000;
const ESTADOS_PEDIDO = ['nuevo', 'confirmado', 'pagado', 'entregado', 'cancelado'];
const J = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...h } });

// ── Firmas ──────────────────────────────────────────────────────────────────────────────────────
const te = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function hmac(clave, texto) { const k = await crypto.subtle.importKey('raw', typeof clave === 'string' ? te.encode(clave) : clave, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return hex(await crypto.subtle.sign('HMAC', k, te.encode(texto))); }
export async function llave(env) {
  if (env.NEG_SECRETO) return env.NEG_SECRETO;
  if (!env.WA_APP_SECRET) return null;
  return hmac(env.WA_APP_SECRET, 'cruztrd-linea-ia-panel-v1');
}
function iguales(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

export async function firmar(env, tipo, slug, vence, extra = '') { const k = await llave(env); return k ? hmac(k, [tipo, slug, vence, extra].join('|')) : null; }
export async function sesionValida(env, cookie, ahora = Date.now()) {
  const m = /(?:^|;\s*)neg=([a-z0-9-]{3,40})\.(\d{10,14})\.([0-9a-f]{64})/.exec(cookie || '');
  if (!m) return null;
  const [, slug, vence, firma] = m;
  if (Number(vence) < ahora) return null;
  const esperada = await firmar(env, 'sesion', slug, vence);
  return esperada && iguales(esperada, firma) ? slug : null;
}

// ── Rutas ───────────────────────────────────────────────────────────────────────────────────────
async function negocioDe(env, slug) { return env.WA_DB.prepare("SELECT * FROM negocio WHERE slug = ?1 AND estado <> 'cancelado'").bind(slug).first(); }

async function entrar(env, u) {
  const slug = String(u.searchParams.get('n') || ''), vence = String(u.searchParams.get('v') || ''), t = String(u.searchParams.get('t') || '');
  const malo = () => Response.redirect(new URL('/negocio/?error=enlace', u).toString(), 302);
  if (!/^[a-z0-9-]{3,40}$/.test(slug) || !/^\d{10,14}$/.test(vence) || !/^[0-9a-f]{64}$/.test(t) || Number(vence) < Date.now()) return malo();
  const esperada = await firmar(env, 'enlace', slug, vence);
  if (!esperada || !iguales(esperada, t)) return malo();
  // Una sola vez: se anota el enlace usado.
  const usado = await env.WA_DB.prepare('INSERT OR IGNORE INTO neg_enlace (firma, usado_at) VALUES (?1, ?2)').bind(t, Date.now()).run();
  if (!(usado.meta && usado.meta.changes)) return malo();
  if (!(await negocioDe(env, slug))) return malo();
  const sv = String(Date.now() + SESION_MS);
  const cookie = `neg=${slug}.${sv}.${await firmar(env, 'sesion', slug, sv)}; Path=/; Max-Age=${SESION_MS / 1000}; HttpOnly; Secure; SameSite=Lax`;
  return new Response(null, { status: 302, headers: { location: '/negocio/', 'set-cookie': cookie, 'cache-control': 'no-store' } });
}

async function pedirEnlace(env, request, b) {
  const slug = String(b.n || '').trim().toLowerCase();
  const respuesta = J({ ok: true, mensaje: 'Si el negocio está registrado, te llegó un enlace al correo del negocio. Vale 15 minutos.' });
  if (!/^[a-z0-9-]{3,40}$/.test(slug)) return respuesta;
  const n = await negocioDe(env, slug); if (!n) return respuesta;
  const ultimo = await env.WA_DB.prepare('SELECT max(pedido_at) AS t FROM neg_acceso WHERE slug = ?1').bind(slug).first();
  if (ultimo && ultimo.t && Date.now() - ultimo.t < 60 * 1000) return respuesta;      // uno por minuto
  await env.WA_DB.prepare('INSERT INTO neg_acceso (slug, pedido_at) VALUES (?1, ?2)').bind(slug, Date.now()).run();
  const vence = String(Date.now() + ENLACE_MS);
  const url = new URL('/api/negocio', request.url);
  url.searchParams.set('vista', 'entrar'); url.searchParams.set('n', slug); url.searchParams.set('v', vence); url.searchParams.set('t', await firmar(env, 'enlace', slug, vence));
  if (env.RESEND_API_KEY) {
    try {
      await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ from: 'Línea IA de CruzTRD <' + (env.CONTACT_FROM || 'no-reply@contacto.cruztrd.com') + '>', to: [n.correo], subject: 'Tu enlace para entrar al panel de ' + n.nombre,
          text: `Para entrar al panel de WhatsApp de ${n.nombre}, abre este enlace (vale 15 minutos y una sola vez):\n\n${url.toString()}\n\nSi no lo pediste, ignora este correo.` }) });
    } catch (e) {}
  }
  return respuesta;
}

function inicioDeMes(ahora = Date.now()) { const d = new Date(ahora - 5 * 3600 * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) + 5 * 3600 * 1000; }

export async function onRequestGet({ request, env }) {
  const db = env.WA_DB; await asegurarEsquema(db);
  const u = new URL(request.url);
  if (u.searchParams.get('vista') === 'entrar') return entrar(env, u);
  const slug = await sesionValida(env, request.headers.get('cookie')); if (!slug) return J({ error: 'entrar' }, 401);
  const n = await negocioDe(env, slug); if (!n) return J({ error: 'entrar' }, 401);

  if (u.searchParams.get('vista') === 'conv') {
    const conv = await db.prepare('SELECT * FROM neg_conv WHERE id = ?1 AND negocio_id = ?2').bind(Number(u.searchParams.get('id')), n.id).first();
    if (!conv) return J({ error: 'no existe' }, 404);
    const { results: msgs } = await db.prepare('SELECT dir, autor, tipo, texto, creado_at, estado FROM neg_msg WHERE conv_id = ?1 ORDER BY creado_at, id').bind(conv.id).all();
    const { results: pedidos } = await db.prepare('SELECT id, items, total_cent, nota, estado, creado_at FROM neg_pedido WHERE conv_id = ?1 ORDER BY id DESC').bind(conv.id).all();
    await db.prepare('UPDATE neg_conv SET sin_leer = 0 WHERE id = ?1').bind(conv.id).run();
    return J({ conv: { ...conv, datos: JSON.parse(conv.datos || '{}'), ventana_restante_ms: conv.ultimo_entrante_at ? Math.max(0, conv.ultimo_entrante_at + VENTANA_MS - Date.now()) : 0 }, msgs, pedidos: pedidos.map((p) => ({ ...p, items: JSON.parse(p.items) })) });
  }
  const mes = inicioDeMes();
  const { results: convs } = await db.prepare('SELECT id, wa_id, nombre, nombre_perfil, datos, etapa, estado, resumen, motivo, sin_leer, ultimo_mensaje_at, derivada_at FROM neg_conv WHERE negocio_id = ?1 ORDER BY (estado = \'humano\') DESC, ultimo_mensaje_at DESC LIMIT 300').bind(n.id).all();
  const { results: pedidos } = await db.prepare('SELECT p.id, p.conv_id, p.items, p.total_cent, p.nota, p.estado, p.creado_at, c.nombre, c.nombre_perfil FROM neg_pedido p JOIN neg_conv c ON c.id = p.conv_id WHERE p.negocio_id = ?1 ORDER BY p.id DESC LIMIT 200').bind(n.id).all();
  const delMes = pedidos.filter((p) => p.creado_at >= mes && p.estado !== 'cancelado');
  return J({
    negocio: { nombre: n.nombre, logo_url: n.logo_url, color: n.color, telefono: n.telefono, estado: n.estado, campos: leerCampos(n.campos), catalogo: leerCatalogo(n.catalogo) },
    resumen: { contactos: convs.length, esperando: convs.filter((c) => c.estado === 'humano').length, pedidos_mes: delMes.length, ventas_mes_cent: delMes.reduce((a, p) => a + p.total_cent, 0) },
    contactos: convs.map((c) => ({ ...c, datos: JSON.parse(c.datos || '{}') })),
    pedidos: pedidos.map((p) => ({ ...p, items: JSON.parse(p.items) })),
    etapas: ETAPAS_NEG, estados_pedido: ESTADOS_PEDIDO,
  });
}

export async function onRequestPost({ request, env }) {
  const db = env.WA_DB; await asegurarEsquema(db);
  const origen = request.headers.get('origin'); if (!origen || origen !== new URL(request.url).origin) return J({ error: 'origen' }, 403);
  let b = {}; try { b = await request.json(); } catch (e) {}
  if (b.accion === 'enlace') return pedirEnlace(env, request, b);
  const slug = await sesionValida(env, request.headers.get('cookie')); if (!slug) return J({ error: 'entrar' }, 401);
  const n = await negocioDe(env, slug); if (!n) return J({ error: 'entrar' }, 401);
  if (b.accion === 'salir') return J({ ok: true }, 200, { 'set-cookie': 'neg=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' });

  const ahora = Date.now();
  if (b.accion === 'pedido') {
    if (!ESTADOS_PEDIDO.includes(b.estado)) return J({ error: 'estado' }, 400);
    const r = await db.prepare('UPDATE neg_pedido SET estado = ?1, cambiado_at = ?2 WHERE id = ?3 AND negocio_id = ?4').bind(b.estado, ahora, Number(b.id), n.id).run();
    return r.meta.changes ? J({ ok: true }) : J({ error: 'no existe' }, 404);
  }
  const conv = await db.prepare('SELECT * FROM neg_conv WHERE id = ?1 AND negocio_id = ?2').bind(Number(b.id), n.id).first();
  if (!conv) return J({ error: 'no existe' }, 404);
  if (b.accion === 'responder') {
    const texto = taparClaves(String(b.texto || '').trim()).slice(0, 3900);
    if (!texto) return J({ error: 'Escribe un mensaje.' }, 400);
    if (!conv.ultimo_entrante_at || ahora - conv.ultimo_entrante_at > VENTANA_MS) return J({ error: 'Pasaron más de 24 horas desde su último mensaje: WhatsApp no deja escribirle hasta que el cliente vuelva a escribir.' }, 409);
    let ids; try { ids = await enviarTexto(env, conv.wa_id, texto, [], n.phone_number_id); } catch (e) { return J({ error: 'WhatsApp no aceptó el mensaje. Prueba otra vez en un momento.' }, 502); }
    await db.prepare("INSERT INTO neg_msg (negocio_id, conv_id, wa_msg_id, dir, autor, tipo, texto, creado_at, estado) VALUES (?1,?2,?3,'out','humano','texto',?4,?5,'enviado')").bind(n.id, conv.id, ids[ids.length - 1] || null, texto, ahora).run();
    await db.prepare("UPDATE neg_conv SET estado = 'humano', ultimo_mensaje_at = ?1, derivada_at = COALESCE(derivada_at, ?1) WHERE id = ?2").bind(ahora, conv.id).run();
    return J({ ok: true });
  }
  if (b.accion === 'devolver_ia') { await db.prepare("UPDATE neg_conv SET estado = 'ia', motivo = NULL WHERE id = ?1").bind(conv.id).run(); return J({ ok: true }); }
  if (b.accion === 'tomar') { await db.prepare("UPDATE neg_conv SET estado = 'humano', derivada_at = COALESCE(derivada_at, ?1) WHERE id = ?2").bind(ahora, conv.id).run(); return J({ ok: true }); }
  if (b.accion === 'ficha') {
    const etapa = ETAPAS_NEG.includes(b.etapa) ? b.etapa : conv.etapa;
    const datos = mezclarDatos(conv.datos, b.datos || {}, leerCampos(n.campos));
    const nombre = b.nombre == null ? conv.nombre : String(b.nombre).trim().slice(0, 80) || null;
    await db.prepare('UPDATE neg_conv SET etapa = ?1, datos = ?2, nombre = ?3 WHERE id = ?4').bind(etapa, datos, nombre, conv.id).run();
    return J({ ok: true });
  }
  return J({ error: 'acción desconocida' }, 400);
}
