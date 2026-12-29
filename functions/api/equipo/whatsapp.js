// Cloudflare Pages Function — /api/equipo/whatsapp
// API del panel del equipo para el WhatsApp de CruzTRD: bandeja, conversación, responder, embudo e indicadores.
// Protegida dos veces: Cloudflare Access delante (solo correos del equipo) y, además, aquí se verifica la firma
// del token de Access (RS256, audiencia y vencimiento) y que el correo esté en EQUIPO_CORREOS.
import { enviarTexto, taparClaves } from '../whatsapp.js';
import { guardarNegocio, listaNegocios, cancelarNegocio, numerosEnReposo, nombreLimpio } from '../whatsapp-negocio.js';

const VENTANA_MS = 24 * 3600 * 1000;
const ETAPAS = ['nuevo', 'calificado', 'cotizado', 'reunion', 'cliente', 'descartado'];
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

// ── Cloudflare Access: verificación del token ───────────────────────────────────────────────────
let CERTS = null, CERTS_AT = 0;
function b64urlBytes(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
function b64urlJSON(s) { return JSON.parse(new TextDecoder().decode(b64urlBytes(s))); }

export async function usuarioAccess(request, env, ahora = Date.now(), traerCerts = null) {
  const tok = request.headers.get('cf-access-jwt-assertion');
  if (!tok || !env.ACCESS_AUD) return null;
  const partes = tok.split('.'); if (partes.length !== 3) return null;
  let cab, cuerpo; try { cab = b64urlJSON(partes[0]); cuerpo = b64urlJSON(partes[1]); } catch (e) { return null; }
  if (cab.alg !== 'RS256') return null;
  // El equipo de Access: fijo si está ACCESS_TEAM; si no, el emisor del token, siempre un dominio *.cloudflareaccess.com
  // (las llaves las publica Cloudflare; un tercero no puede emitir un token con nuestra audiencia).
  const emisor = env.ACCESS_TEAM ? 'https://' + env.ACCESS_TEAM + '.cloudflareaccess.com' : String(cuerpo.iss || '');
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(emisor) || cuerpo.iss !== emisor) return null;
  if (!CERTS || ahora - CERTS_AT > 3600 * 1000) {
    const r = traerCerts ? await traerCerts() : await fetch(emisor + '/cdn-cgi/access/certs').then((x) => x.json());
    CERTS = r.keys || []; CERTS_AT = ahora;
  }
  const jwk = CERTS.find((k) => k.kid === cab.kid); if (!jwk) return null;
  const clave = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', clave, b64urlBytes(partes[2]), new TextEncoder().encode(partes[0] + '.' + partes[1]));
  if (!ok) return null;
  const aud = Array.isArray(cuerpo.aud) ? cuerpo.aud : [cuerpo.aud];
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (!cuerpo.exp || cuerpo.exp * 1000 < ahora) return null;
  const correo = String(cuerpo.email || '').toLowerCase();
  const permitidos = String(env.EQUIPO_CORREOS || 'esteban@cruztrd.com').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  return permitidos.includes(correo) ? correo : null;
}

// ── Indicadores (puros: se prueban con filas inventadas) ────────────────────────────────────────
function cuantil(v, q) { if (!v.length) return null; const s = v.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))]; }
export function indicadores(convs) {
  const total = convs.length;
  const derivadas = convs.filter((c) => c.derivada_at);
  const respIA = convs.filter((c) => c.primera_resp_ia_at && c.creada_at).map((c) => (c.primera_resp_ia_at - c.creada_at) / 1000);
  const toma = derivadas.filter((c) => c.primera_resp_humana_at).map((c) => (c.primera_resp_humana_at - c.derivada_at) / 60000);
  const pendientes = derivadas.filter((c) => c.estado === 'humano' && !c.primera_resp_humana_at).length;
  const embudo = Object.fromEntries(ETAPAS.map((e) => [e, convs.filter((c) => c.etapa === e).length]));
  const alcanzo = (lista) => convs.filter((c) => lista.includes(c.etapa)).length;
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  return {
    contactos: total,
    resueltas_por_ia_pct: pct(total - derivadas.length, total),
    derivadas: derivadas.length,
    esperando_persona: pendientes,
    primera_respuesta_ia_seg: { mediana: cuantil(respIA, 0.5), p90: cuantil(respIA, 0.9) },
    respuesta_persona_min: { mediana: cuantil(toma, 0.5), p90: cuantil(toma, 0.9), dentro_15_min_pct: pct(toma.filter((m) => m <= 15).length, toma.length) },
    embudo,
    conversion: {
      a_cotizado_pct: pct(alcanzo(['cotizado', 'reunion', 'cliente']), total - embudo.descartado),
      cotizado_a_reunion_pct: pct(alcanzo(['reunion', 'cliente']), alcanzo(['cotizado', 'reunion', 'cliente'])),
      reunion_a_cliente_pct: pct(embudo.cliente, alcanzo(['reunion', 'cliente'])),
    },
  };
}

// ── Rutas ────────────────────────────────────────────────────────────────────────────────────────
export async function onRequestGet({ request, env }) {
  const yo = await usuarioAccess(request, env); if (!yo) return J({ error: 'no autorizado' }, 403);
  const u = new URL(request.url); const db = env.WA_DB;
  const vista = u.searchParams.get('vista') || 'lista';
  if (vista === 'negocios') return J({ negocios: await listaNegocios(env), reposo: await numerosEnReposo(env) });   // Línea IA: números alquilados
  if (vista === 'numeros') { try { return J({ numeros: ((await graph(env, '/' + (env.WA_WABA_ID || WABA_CRUZTRD) + '/phone_numbers?fields=id,display_phone_number,verified_name,name_status,status')).data || []).map((x) => ({ ...x, es_cruztrd: x.id === String(env.WA_PHONE_NUMBER_ID) })) }); } catch (e) { return J({ error: 'No se pudieron leer los números en Meta: ' + e.message }, 422); } }
  if (vista === 'numero') { try { return J(await estadoNumero(env)); } catch (e) { return J({ error: 'No se pudo leer el número en Meta: ' + e.message }, 422); } }
  if (vista === 'conv') {
    const id = Number(u.searchParams.get('id'));
    const conv = await db.prepare('SELECT * FROM wa_conv WHERE id = ?1').bind(id).first(); if (!conv) return J({ error: 'no existe' }, 404);
    const { results: msgs } = await db.prepare('SELECT id, dir, autor, tipo, texto, creado_at, estado, error, por FROM wa_msg WHERE conv_id = ?1 ORDER BY creado_at, id').bind(id).all();
    const { results: eventos } = await db.prepare('SELECT tipo, detalle, creado_at FROM wa_evento WHERE conv_id = ?1 ORDER BY creado_at').bind(id).all();
    await db.prepare('UPDATE wa_conv SET sin_leer = 0 WHERE id = ?1').bind(id).run();
    const ventana = conv.ultimo_entrante_at ? Math.max(0, conv.ultimo_entrante_at + VENTANA_MS - Date.now()) : 0;
    return J({ conv: { ...conv, wa_id: '…' + String(conv.wa_id).slice(-4), ventana_restante_ms: ventana }, msgs, eventos });
  }
  const dias = Math.min(365, Math.max(1, Number(u.searchParams.get('dias')) || 30));
  const desde = Date.now() - dias * 86400000;
  const { results: convs } = await db.prepare('SELECT * FROM wa_conv WHERE creada_at >= ?1 OR ultimo_mensaje_at >= ?1 ORDER BY ultimo_mensaje_at DESC LIMIT 500').bind(desde).all();
  const lista = convs.map((c) => ({ id: c.id, nombre: c.nombre_crm || c.nombre_perfil || 'Sin nombre', empresa: c.empresa, final: '…' + String(c.wa_id).slice(-4), estado: c.estado, etapa: c.etapa, resumen: c.resumen, sin_leer: c.sin_leer, ultimo: c.ultimo_mensaje_at, derivada_at: c.derivada_at, atendida: !!c.primera_resp_humana_at, tomada_por: c.tomada_por }));
  return J({ yo, dias, lista, indicadores: indicadores(convs.filter((c) => c.creada_at >= desde)) });
}

// ── La línea en Meta: estado y activación (registro en la Cloud API + suscripción de la app a la cuenta de CruzTRD) ──
// El PIN de dos pasos lo escribe una persona del equipo en el panel; no se guarda ni se registra en ningún lado.
const WABA_CRUZTRD = '1828690771738061'; // Nunca la cuenta de Declárame.
const GRAPH = (env) => 'https://graph.facebook.com/' + (env.WA_GRAPH_VERSION || 'v23.0');
async function graph(env, ruta, cuerpo) {
  const op = { headers: { authorization: 'Bearer ' + env.WA_TOKEN } };
  if (cuerpo) { op.method = 'POST'; op.headers['content-type'] = 'application/json'; op.body = JSON.stringify(cuerpo); }
  const r = await fetch(GRAPH(env) + ruta, op); let j = {}; try { j = await r.json(); } catch (e) {}
  if (!r.ok || j.error) throw new Error((j.error && (j.error.error_user_msg || j.error.message)) || ('HTTP ' + r.status));
  return j;
}
async function estadoNumero(env) {
  const waba = env.WA_WABA_ID || WABA_CRUZTRD;
  const n = await graph(env, '/' + env.WA_PHONE_NUMBER_ID + '?fields=display_phone_number,verified_name,name_status,status,code_verification_status,platform_type,quality_rating,webhook_configuration');
  let apps = []; try { apps = ((await graph(env, '/' + waba + '/subscribed_apps')).data || []).map((a) => (a.whatsapp_business_api_data || {}).name || a.id); } catch (e) { apps = ['(no se pudo leer: ' + e.message + ')']; }
  return { numero: n.display_phone_number, nombre: n.verified_name, estado_nombre: n.name_status, estado: n.status, plataforma: n.platform_type, verificacion: n.code_verification_status, calidad: n.quality_rating, apps_suscritas: apps, conectado: n.platform_type === 'CLOUD_API', webhook: n.webhook_configuration || null };
}
async function activarNumero(env, pin, yo) {
  pin = String(pin || '').trim();
  if (!/^\d{6}$/.test(pin)) return J({ error: 'El PIN debe tener 6 dígitos.' }, 400);
  const waba = env.WA_WABA_ID || WABA_CRUZTRD;
  if (waba === '2101243643930002') return J({ error: 'Esa es la cuenta de Declárame: no se toca.' }, 400);
  const pasos = [];
  try { await graph(env, '/' + env.WA_PHONE_NUMBER_ID + '/register', { messaging_product: 'whatsapp', pin }); pasos.push('Número registrado en la Cloud API'); }
  catch (e) { return J({ error: 'Meta no registró el número: ' + e.message, pasos }, 422); }
  try { await graph(env, '/' + waba + '/subscribed_apps', {}); pasos.push('App suscrita a la cuenta de WhatsApp de CruzTRD'); }
  catch (e) { pasos.push('No se pudo suscribir la app: ' + e.message); }
  try { if (env.WA_DB) await env.WA_DB.prepare('INSERT INTO wa_evento (conv_id, tipo, detalle, creado_at) VALUES (NULL, ?1, ?2, ?3)').bind('linea_activada', yo, Date.now()).run(); } catch (e) {}
  let estado = null; try { estado = await estadoNumero(env); } catch (e) {}
  return J({ ok: true, pasos, estado });
}

export async function onRequestPost({ request, env }) {
  const yo = await usuarioAccess(request, env); if (!yo) return J({ error: 'no autorizado' }, 403);
  const origen = request.headers.get('origin'); if (origen && origen !== new URL(request.url).origin) return J({ error: 'origen' }, 403);
  let b = {}; try { b = await request.json(); } catch (e) {}
  if (b.accion === 'activar_numero') return activarNumero(env, b.pin, yo);
  if (b.accion === 'guardar_negocio') { const r = await guardarNegocio(env, b.negocio, env.WA_PHONE_NUMBER_ID); return J(r, r.error ? 400 : 200); }
  if (b.accion === 'cancelar_negocio') {   // borra los datos del negocio: no se puede deshacer
    const n = await env.WA_DB.prepare('SELECT nombre FROM negocio WHERE slug = ?1').bind(String(b.slug || '')).first();
    if (!n) return J({ error: 'ese negocio no existe' }, 404);
    if (nombreLimpio(b.confirmar) !== nombreLimpio(n.nombre)) return J({ error: 'Escribe el nombre del negocio tal como aparece para confirmar.' }, 400);
    const r = await cancelarNegocio(env, b.slug); if (!r) return J({ error: 'ese negocio no existe' }, 404);
    try { await env.WA_DB.prepare('INSERT INTO wa_evento (conv_id, tipo, detalle, creado_at) VALUES (NULL, ?1, ?2, ?3)').bind('negocio_cancelado', 'número ' + (r.phone_number_id || '(sin asignar)') + ' · ' + yo, Date.now()).run(); } catch (e) {}
    return J({ ok: true, ...r });
  }
  const db = env.WA_DB; const id = Number(b.id); const ahora = Date.now();
  const conv = await db.prepare('SELECT * FROM wa_conv WHERE id = ?1').bind(id).first(); if (!conv) return J({ error: 'no existe' }, 404);
  const ev = (tipo, det) => db.prepare('INSERT INTO wa_evento (conv_id, tipo, detalle, creado_at) VALUES (?1,?2,?3,?4)').bind(id, tipo, det || null, ahora).run();

  if (b.accion === 'responder') {
    const texto = taparClaves(String(b.texto || '').trim()).slice(0, 3900);
    if (!texto) return J({ error: 'vacío' }, 400);
    if (!conv.ultimo_entrante_at || ahora - conv.ultimo_entrante_at > VENTANA_MS) return J({ error: 'Pasaron más de 24 horas desde su último mensaje: WhatsApp no permite escribirle sin una plantilla aprobada.' }, 409);
    let ids; try { ids = await enviarTexto(env, conv.wa_id, texto, []); } catch (e) { return J({ error: 'Meta rechazó el envío: ' + e.message }, 502); }
    await db.prepare("INSERT INTO wa_msg (conv_id, wa_msg_id, dir, autor, tipo, texto, creado_at, estado, por) VALUES (?1,?2,'out','humano','texto',?3,?4,'enviado',?5)").bind(id, ids[ids.length - 1] || null, texto, ahora, yo).run();
    await db.prepare("UPDATE wa_conv SET estado = 'humano', ultimo_mensaje_at = ?1, tomada_por = COALESCE(tomada_por, ?2), tomada_at = COALESCE(tomada_at, ?1), derivada_at = COALESCE(derivada_at, ?1), primera_resp_humana_at = COALESCE(primera_resp_humana_at, ?1) WHERE id = ?3").bind(ahora, yo, id).run();
    await ev('respuesta_humana', yo);
    return J({ ok: true });
  }
  if (b.accion === 'tomar') { await db.prepare("UPDATE wa_conv SET estado = 'humano', tomada_por = ?1, tomada_at = ?2, derivada_at = COALESCE(derivada_at, ?2) WHERE id = ?3").bind(yo, ahora, id).run(); await ev('tomada', yo); return J({ ok: true }); }
  if (b.accion === 'devolver_ia') { await db.prepare("UPDATE wa_conv SET estado = 'ia' WHERE id = ?1").bind(id).run(); await ev('devuelta_ia', yo); return J({ ok: true }); }
  if (b.accion === 'cerrar') { await db.prepare("UPDATE wa_conv SET estado = 'cerrada', cerrada_at = ?1 WHERE id = ?2").bind(ahora, id).run(); await ev('cerrada', yo); return J({ ok: true }); }
  if (b.accion === 'etapa') {
    if (!ETAPAS.includes(b.etapa)) return J({ error: 'etapa' }, 400);
    await db.prepare('UPDATE wa_conv SET etapa = ?1 WHERE id = ?2').bind(b.etapa, id).run(); await ev('etapa', conv.etapa + '→' + b.etapa + ' (' + yo + ')'); return J({ ok: true });
  }
  if (b.accion === 'notas') { await db.prepare('UPDATE wa_conv SET notas = ?1 WHERE id = ?2').bind(String(b.notas || '').slice(0, 4000), id).run(); return J({ ok: true }); }
  return J({ error: 'acción desconocida' }, 400);
}
