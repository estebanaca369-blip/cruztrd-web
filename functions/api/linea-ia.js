// Cloudflare Pages Function — POST /api/linea-ia
// Brief de un negocio que pide su número de WhatsApp con IA (cruztrd.com/whatsapp). Se guarda en neg_solicitud y
// le llega a CruzTRD por correo. No crea el negocio: eso lo hace una persona del equipo tras revisar el brief.
import { asegurarEsquema } from './whatsapp-negocio.js';
import { taparClaves } from './whatsapp.js';

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const limpio = (v, max) => taparClaves(String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim()).slice(0, max);

async function limitado(request, perMin, perDia) {
  try {
    const ip = request.headers.get('cf-connecting-ip') || 'x', cache = caches.default, ahora = Date.now();
    for (const [ttl, max, b] of [[60, perMin, Math.floor(ahora / 60000)], [86400, perDia, Math.floor(ahora / 86400000)]]) {
      const k = new Request('https://limite.cruztrd.internal/linea-ia/' + encodeURIComponent(ip) + '/' + ttl + '/' + b);
      const h = await cache.match(k); const n = h ? (parseInt(await h.text(), 10) || 0) : 0;
      if (n >= max) return true;
      await cache.put(k, new Response(String(n + 1), { headers: { 'cache-control': 'max-age=' + ttl } }));
    }
  } catch (e) {}
  return false;
}

export function validarSolicitud(b) {
  const d = {
    negocio: limpio(b.negocio, 80), nombre: limpio(b.nombre, 80), correo: limpio(b.correo, 120).toLowerCase(), celular: limpio(b.celular, 20),
    instagram: limpio(b.instagram, 200), vendes: limpio(b.vendes, 3000), pago: limpio(b.pago, 300), datos: limpio(b.datos, 300),
  };
  const e = {};
  if (d.negocio.length < 2) e.negocio = 'Escribe el nombre de tu negocio.';
  if (d.nombre.length < 2) e.nombre = 'Escribe tu nombre.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.correo)) e.correo = 'Escribe un correo válido.';
  if (d.celular.replace(/\D/g, '').length < 9) e.celular = 'Escribe tu celular.';
  if (d.vendes.length < 15) e.vendes = 'Cuéntanos un poco más de lo que vendes.';
  return { d, e };
}

export async function onRequestPost({ request, env }) {
  const origen = request.headers.get('origin') || '';
  if (!/^https:\/\/([a-z0-9-]+\.)?(cruztrd\.com|cruztrd-web\.pages\.dev)$/i.test(origen)) return J({ error: 'Origen no permitido' }, 403);
  if (await limitado(request, 3, 10)) return J({ error: 'Demasiados envíos. Inténtalo más tarde.' }, 429);
  let b; try { const raw = await request.text(); if (raw.length > 12000) return J({ error: 'Demasiado largo' }, 413); b = JSON.parse(raw); } catch (e) { return J({ error: 'No se pudo leer el formulario.' }, 400); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return J({ error: 'No se pudo leer el formulario.' }, 400);
  if (String(b.website || '').trim()) return J({ ok: true });            // trampa para robots
  const { d, e } = validarSolicitud(b);
  if (Object.keys(e).length) return J({ error: Object.values(e)[0], campos: e }, 400);
  if (env.WA_DB) {
    await asegurarEsquema(env.WA_DB);
    await env.WA_DB.prepare('INSERT INTO neg_solicitud (negocio, nombre, correo, celular, instagram, vendes, pago, datos, creado_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)')
      .bind(d.negocio, d.nombre, d.correo, d.celular, d.instagram || null, d.vendes, d.pago || null, d.datos || null, Date.now()).run();
  }
  if (env.RESEND_API_KEY) {
    const txt = `Un negocio pidió su número de WhatsApp con IA.\n\nNegocio: ${d.negocio}\nNombre: ${d.nombre}\nCorreo: ${d.correo}\nCelular: ${d.celular}\nInstagram o web: ${d.instagram || '-'}\n\nQué vende y precios:\n${d.vendes}\n\nCómo le pagan: ${d.pago || '-'}\nDatos de clientes que quiere: ${d.datos || '-'}`;
    try {
      await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ from: 'CruzTRD <' + (env.CONTACT_FROM || 'no-reply@contacto.cruztrd.com') + '>', to: [env.CONTACT_TO || 'esteban@cruztrd.com'], reply_to: d.correo, subject: 'Línea IA: ' + d.negocio + ' pidió su número', text: txt }) });
    } catch (x) {}
  }
  return J({ ok: true });
}
