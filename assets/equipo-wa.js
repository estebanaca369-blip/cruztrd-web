/* Panel del equipo · WhatsApp de CruzTRD. Sin dependencias; todo el texto se inserta como texto (nunca HTML). */
(function () {
  var API = '/api/equipo/whatsapp';
  var filtro = 'todas', actual = null, datos = null, temporizador = null;
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
  function hora(ms) { if (!ms) return ''; var d = new Date(ms); return d.toLocaleString('es-EC', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function dur(seg) { if (seg == null) return '—'; if (seg < 60) return Math.round(seg) + ' s'; if (seg < 3600) return Math.round(seg / 60) + ' min'; return (seg / 3600).toFixed(1) + ' h'; }
  var ETQ = { nuevo: 'Nuevo', calificado: 'Calificado', cotizado: 'Cotizado', reunion: 'Reunión', cliente: 'Cliente', descartado: 'Descartado' };

  function api(params, cuerpo) {
    var op = cuerpo ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo), credentials: 'same-origin' } : { credentials: 'same-origin' };
    return fetch(API + (params || ''), op).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('Error ' + r.status)); return j; }); });
  }

  function kpi(l, v, s) { var k = el('div', 'kpi'); k.appendChild(el('div', 'l', l)); k.appendChild(el('div', 'v', v)); if (s) k.appendChild(el('div', 's', s)); return k; }
  function pintarIndicadores(ind) {
    var c = $('kpis'); c.textContent = '';
    c.appendChild(kpi('Contactos (30 días)', String(ind.contactos)));
    c.appendChild(kpi('Resueltos por la IA', ind.resueltas_por_ia_pct == null ? '—' : ind.resueltas_por_ia_pct + ' %', ind.derivadas + ' pasaron a una persona'));
    c.appendChild(kpi('Esperan a una persona', String(ind.esperando_persona)));
    c.appendChild(kpi('Primera respuesta IA', dur(ind.primera_respuesta_ia_seg.mediana), 'p90 ' + dur(ind.primera_respuesta_ia_seg.p90)));
    var rp = ind.respuesta_persona_min;
    c.appendChild(kpi('Respuesta de una persona', rp.mediana == null ? '—' : dur(rp.mediana * 60), (rp.dentro_15_min_pct == null ? '' : rp.dentro_15_min_pct + ' % en 15 min · ') + 'p90 ' + (rp.p90 == null ? '—' : dur(rp.p90 * 60))));
    var cv = ind.conversion;
    c.appendChild(kpi('Llegan a cotización', cv.a_cotizado_pct == null ? '—' : cv.a_cotizado_pct + ' %', 'cotización → reunión ' + (cv.cotizado_a_reunion_pct == null ? '—' : cv.cotizado_a_reunion_pct + ' %')));
    var e = $('embudo'); e.textContent = '';
    Object.keys(ETQ).forEach(function (k) { var s = el('span'); s.appendChild(document.createTextNode(ETQ[k] + ' ')); s.appendChild(el('b', null, String(ind.embudo[k] || 0))); e.appendChild(s); });
  }

  function pintarLista() {
    var c = $('lista'); c.textContent = '';
    var items = datos.lista.filter(function (x) { return filtro === 'todas' || x.estado === filtro; });
    if (!items.length) { c.appendChild(el('div', 'vacio', 'Nada por aquí.')); return; }
    items.forEach(function (x) {
      var b = el('button', 'item'); b.type = 'button'; if (actual === x.id) b.setAttribute('aria-current', 'true');
      var n = el('div', 'n'); n.appendChild(el('span', null, x.nombre + (x.empresa ? ' · ' + x.empresa : '')));
      if (x.estado === 'humano') n.appendChild(el('span', 'tag humano', x.atendida ? 'Con una persona' : 'Espera a una persona'));
      n.appendChild(el('span', 'tag', ETQ[x.etapa] || x.etapa));
      if (x.sin_leer) n.appendChild(el('span', 'tag nl', String(x.sin_leer)));
      b.appendChild(n); b.appendChild(el('div', 'r', (x.resumen || '') + (x.ultimo ? ' · ' + hora(x.ultimo) : '')));
      b.addEventListener('click', function () { abrir(x.id); });
      c.appendChild(b);
    });
  }

  function cargar() {
    return api('?vista=lista&dias=30').then(function (j) {
      datos = j; $('yo').textContent = j.yo; pintarIndicadores(j.indicadores); pintarLista();
      var esperan = j.lista.filter(function (x) { return x.estado === 'humano' && !x.atendida; }).length;
      document.title = (esperan ? '(' + esperan + ') ' : '') + 'WhatsApp · Equipo CruzTRD';
    }).catch(function (e) { $('lista').textContent = ''; $('lista').appendChild(el('div', 'vacio', e.message)); });
  }

  function accion(cuerpo) { return api('', cuerpo).then(function () { return Promise.all([cargar(), abrir(actual)]); }).catch(function (e) { alerta(e.message); }); }
  function alerta(t) { var a = $('conv').querySelector('.aviso'); if (!a) { a = el('div', 'aviso'); $('conv').appendChild(a); } a.textContent = t; }

  function abrir(id) {
    actual = id; if (!id) return Promise.resolve();
    return api('?vista=conv&id=' + id).then(function (j) {
      var c = $('conv'); c.textContent = '';
      var cab = el('div', 'cab'); var cv = j.conv;
      cab.appendChild(el('h2', null, (cv.nombre_crm || cv.nombre_perfil || 'Sin nombre') + ' ' + cv.wa_id));
      var sel = el('select'); sel.setAttribute('aria-label', 'Etapa');
      Object.keys(ETQ).forEach(function (k) { var o = el('option', null, ETQ[k]); o.value = k; if (k === cv.etapa) o.selected = true; sel.appendChild(o); });
      sel.addEventListener('change', function () { accion({ accion: 'etapa', id: id, etapa: sel.value }); });
      cab.appendChild(sel);
      if (cv.estado !== 'humano') { var t = el('button', null, 'Tomar conversación'); t.type = 'button'; t.addEventListener('click', function () { accion({ accion: 'tomar', id: id }); }); cab.appendChild(t); }
      else { var d = el('button', null, 'Devolver a la IA'); d.type = 'button'; d.addEventListener('click', function () { accion({ accion: 'devolver_ia', id: id }); }); cab.appendChild(d); }
      var ce = el('button', null, 'Cerrar'); ce.type = 'button'; ce.addEventListener('click', function () { accion({ accion: 'cerrar', id: id }); }); cab.appendChild(ce);
      if (cv.resumen || cv.motivo) cab.appendChild(el('div', 'res', (cv.resumen || '') + (cv.motivo ? ' · Motivo: ' + cv.motivo : '')));
      c.appendChild(cab);
      var ms = el('div', 'msgs');
      j.msgs.forEach(function (m) {
        var b = el('div', 'm ' + m.dir + (m.autor === 'humano' ? ' humano' : ''), m.texto || ('[' + m.tipo + ']'));
        b.appendChild(el('span', 't', (m.autor === 'ia' ? 'IA · ' : m.autor === 'humano' ? (m.por || 'Equipo') + ' · ' : '') + hora(m.creado_at) + (m.estado && m.dir === 'out' ? ' · ' + m.estado : '') + (m.error ? ' · ' + m.error : '')));
        ms.appendChild(b);
      });
      c.appendChild(ms); ms.scrollTop = ms.scrollHeight;
      if (cv.ventana_restante_ms > 0) {
        var f = el('form', 'resp'); var ta = el('textarea'); ta.setAttribute('aria-label', 'Respuesta'); ta.placeholder = 'Escribe tu respuesta (quedan ' + Math.floor(cv.ventana_restante_ms / 3600000) + ' h de la ventana de 24 h)';
        var bt = el('button', null, 'Enviar'); bt.type = 'submit';
        f.appendChild(ta); f.appendChild(bt);
        f.addEventListener('submit', function (ev) { ev.preventDefault(); var t = ta.value.trim(); if (!t) return; bt.disabled = true; accion({ accion: 'responder', id: id, texto: t }).then(function () { bt.disabled = false; }); });
        c.appendChild(f);
      } else c.appendChild(el('div', 'aviso', 'Pasaron más de 24 horas desde su último mensaje: WhatsApp no permite escribirle hasta que vuelva a escribir.'));
      pintarLista();
    }).catch(function (e) { alerta(e.message); });
  }

  document.querySelectorAll('.filtros button').forEach(function (b) {
    b.addEventListener('click', function () { filtro = b.getAttribute('data-f'); document.querySelectorAll('.filtros button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); pintarLista(); });
  });
  // Estado de la línea en Meta y, si aún no está conectada, activación con el PIN de dos pasos (lo escribe la persona; no se guarda).
  function pintarLinea() {
    var c = $('linea'); if (!c) return;
    api('?vista=numero').then(function (n) {
      c.textContent = '';
      var t = el('span', null, 'Línea ' + (n.numero || '') + ' · ' + (n.conectado ? 'Conectada' : 'Sin conectar') + ' · estado ' + (n.estado || '—') + ' · nombre ' + (n.estado_nombre || '—'));
      c.appendChild(t); c.className = 'linea' + (n.conectado ? ' ok' : ' pend');
      if (n.conectado) return;
      var f = el('form'); var i = el('input'); i.type = 'password'; i.inputMode = 'numeric'; i.autocomplete = 'off'; i.maxLength = 6; i.pattern = '[0-9]{6}'; i.required = true;
      i.setAttribute('aria-label', 'PIN de dos pasos de 6 dígitos'); i.placeholder = 'PIN de 6 dígitos';
      var b = el('button', null, 'Activar línea'); b.type = 'submit';
      f.appendChild(i); f.appendChild(b); c.appendChild(f);
      f.addEventListener('submit', function (ev) {
        ev.preventDefault(); b.disabled = true;
        api('', { accion: 'activar_numero', pin: i.value }).then(function (r) { i.value = ''; alerta((r.pasos || []).join(' · ')); pintarLinea(); })
          .catch(function (e) { i.value = ''; b.disabled = false; alerta(e.message); });
      });
    }).catch(function (e) { c.textContent = e.message; c.className = 'linea pend'; });
  }
  // Números alquilados: qué negocio usa cada uno, cancelar un negocio y qué números están en reposo.
  function pintarNegocios(mensaje) {
    var c = $('negociosLista'); if (!c) return;
    api('?vista=negocios').then(function (j) {
      c.textContent = '';
      if (mensaje) c.appendChild(el('div', 'aviso', mensaje));
      if (!j.negocios.length && !j.reposo.length) c.appendChild(el('div', 'vacio', 'Todavía no hay números alquilados.'));
      j.negocios.forEach(function (n) {
        var f = el('div', 'neg'); f.appendChild(el('b', null, n.nombre));
        f.appendChild(el('span', 'd', (n.telefono || n.phone_number_id || 'sin número') + ' · ' + n.estado + ' · ' + n.contactos + ' contactos · ' + n.pedidos_mes + ' pedidos este mes'));
        var b = el('button', null, 'Cancelar negocio'); b.type = 'button'; f.appendChild(b);
        b.addEventListener('click', function () { b.hidden = true; f.appendChild(confirmarCancelacion(n, function () { b.hidden = false; b.focus(); })); f.querySelector('input').focus(); });
        c.appendChild(f);
      });
      j.reposo.forEach(function (r) {
        var f = el('div', 'neg'); f.appendChild(el('b', null, r.telefono || r.phone_number_id)); f.appendChild(el('span', 'tag humano', 'En reposo'));
        f.appendChild(el('span', 'd', 'Atendía a ' + r.nombre + ' · se puede asignar a otro negocio desde el ' + hora(r.libre_at))); c.appendChild(f);
      });
    }).catch(function (e) { c.textContent = e.message; });
  }
  function confirmarCancelacion(n, volver) {
    var f = el('form'); f.appendChild(el('p', null, 'Se borran ahora mismo todos los chats, pedidos y datos de ' + n.nombre + '. No se puede deshacer.' + (n.phone_number_id ? ' El número queda 15 días en reposo.' : '') + ' Si el negocio quiere sus contactos y pedidos, que los descargue antes desde su panel. Para confirmar, escribe el nombre del negocio.'));
    var i = el('input'); i.required = true; i.autocomplete = 'off'; i.placeholder = n.nombre; i.setAttribute('aria-label', 'Nombre del negocio para confirmar');
    var si = el('button', 'borrar', 'Borrar y cancelar'); si.type = 'submit';
    var no = el('button', null, 'Volver'); no.type = 'button'; no.addEventListener('click', function () { f.remove(); volver(); });
    var err = el('p'); f.appendChild(i); f.appendChild(si); f.appendChild(no); f.appendChild(err);
    f.addEventListener('submit', function (ev) {
      ev.preventDefault(); si.disabled = true; err.textContent = '';
      api('', { accion: 'cancelar_negocio', slug: n.slug, confirmar: i.value }).then(function () { pintarNegocios(n.nombre + ' quedó cancelado y sus datos se borraron.'); })
        .catch(function (e) { si.disabled = false; err.textContent = e.message; });
    });
    return f;
  }
  $('negocios').addEventListener('toggle', function () { if ($('negocios').open) pintarNegocios(); });
  pintarLinea();
  cargar(); temporizador = setInterval(function () { cargar(); }, 30000);
})();
