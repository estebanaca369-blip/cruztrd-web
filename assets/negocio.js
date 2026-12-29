// Panel de cada negocio de la Línea IA de CruzTRD (/negocio/). Sin dependencias; todo el texto entra con textContent.
(() => {
  const $ = (id) => document.getElementById(id);
  const API = '/api/negocio';
  const dinero = (c) => '$' + (Number(c || 0) / 100).toFixed(2);
  const hora = (t) => t ? new Date(t).toLocaleString('es-EC', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const ETQ = { nuevo: 'Nuevo', interesado: 'Interesado', pedido: 'Hizo pedido', cliente: 'Cliente', descartado: 'Descartado' };
  const EP = { nuevo: 'Nuevo', confirmado: 'Confirmado', pagado: 'Pagado', entregado: 'Entregado', cancelado: 'Cancelado' };
  let datos = null, actual = null, armado = null, ocupado = false;

  function el(tag, props, ...hijos) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) { if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v != null) e.setAttribute(k, v); }
    for (const h of hijos) if (h != null) e.append(h);
    return e;
  }
  async function api(metodo, cuerpo, q = '') {
    const r = await fetch(API + q, { method: metodo, credentials: 'same-origin', headers: cuerpo ? { 'content-type': 'application/json' } : {}, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { mostrarEntrar(); throw new Error('entrar'); }
    if (!r.ok) throw new Error(j.error || 'No se pudo completar.');
    return j;
  }

  function mostrarEntrar() {
    $('app').hidden = true; $('entrar').hidden = false;
    const p = new URLSearchParams(location.search);
    if (p.get('n')) $('slug').value = p.get('n');
    if (p.get('error') === 'enlace') { const a = $('avisoEntrar'); a.hidden = false; a.className = 'aviso error'; a.textContent = 'Ese enlace ya se usó o venció. Pide uno nuevo.'; }
  }
  $('formEntrar').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const a = $('avisoEntrar'); a.hidden = false; a.className = 'aviso';
    try { const j = await api('POST', { accion: 'enlace', n: $('slug').value.trim().toLowerCase() }); a.textContent = j.mensaje; }
    catch (e) { a.className = 'aviso error'; a.textContent = e.message; }
  });
  $('salir').addEventListener('click', async () => { try { await api('POST', { accion: 'salir' }); } catch (e) {} location.href = '/negocio/'; });

  let pestana = 'contactos';
  function verTab(tab) {
    pestana = tab;
    document.querySelectorAll('nav button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.tab === tab)));
    $('tabContactos').hidden = tab !== 'contactos'; $('tabPedidos').hidden = tab !== 'pedidos'; $('tabArmar').hidden = tab !== 'armar';
    if (tab === 'armar' && !armado) cargarArmado().catch((e) => { if (e.message !== 'entrar') avisoArmar(e.message); });
  }
  document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => verTab(b.dataset.tab)));

  async function cargar(reabrir = true) {
    const primera = !datos;
    datos = await api('GET');
    const n = datos.negocio;
    if (n.color) document.documentElement.style.setProperty('--acento', n.color);
    $('nombre').textContent = n.nombre; $('tel').textContent = n.telefono || '';
    if (n.logo_url) { $('logo').src = n.logo_url; $('logo').alt = 'Logo de ' + n.nombre; $('logo').hidden = false; }
    document.title = 'WhatsApp de ' + n.nombre;
    $('kEsperan').textContent = datos.resumen.esperando; $('kPedidos').textContent = datos.resumen.pedidos_mes;
    $('kVentas').textContent = dinero(datos.resumen.ventas_mes_cent); $('kContactos').textContent = datos.resumen.contactos;
    $('entrar').hidden = true; $('app').hidden = false;
    document.querySelectorAll('[data-modulo]').forEach((x) => { x.hidden = !n.modulos[x.dataset.modulo]; });
    if (primera && !n.campos.length && !n.catalogo.length && !datos.contactos.length) verTab('armar');   // panel recién estrenado
    else if (pestana === 'pedidos' && !n.modulos.pedidos) verTab('contactos');
    pintarLista(); pintarPedidos();
    if (actual && reabrir) abrir(actual);
  }

  function pintarLista() {
    const l = $('lista'); l.replaceChildren();
    if (!datos.contactos.length) { l.append(el('div', { class: 'vacio', text: 'Todavía no te escribe nadie. Comparte tu número de WhatsApp en tus redes.' })); return; }
    for (const c of datos.contactos) {
      const n = el('div', { class: 'n' }, el('span', { text: c.nombre || c.nombre_perfil || ('+' + c.wa_id) }));
      if (c.estado === 'humano') n.append(el('span', { class: 'tag humano', text: 'Te espera' }));
      if (c.sin_leer) n.append(el('span', { class: 'tag nuevo', text: String(c.sin_leer) }));
      n.append(el('span', { class: 'tag', text: ETQ[c.etapa] || c.etapa }));
      l.append(el('button', { class: 'item', type: 'button', 'aria-current': String(actual === c.id), onclick: () => abrir(c.id) }, n, el('div', { class: 'r', text: (c.resumen || '') + ' · ' + hora(c.ultimo_mensaje_at) })));
    }
  }

  async function abrir(id) {
    actual = id;
    document.querySelectorAll('.item').forEach((x, i) => x.setAttribute('aria-current', String(datos.contactos[i] && datos.contactos[i].id === id)));
    const d = $('detalle'); d.replaceChildren(el('div', { class: 'vacio', text: 'Cargando…' }));
    let j; try { j = await api('GET', null, '?vista=conv&id=' + id); } catch (e) { d.replaceChildren(el('div', { class: 'aviso error', text: e.message })); return; }
    const c = j.conv;
    d.replaceChildren();
    d.append(el('h2', { style: 'font-size:17px;margin:0', text: c.nombre || c.nombre_perfil || 'Cliente' }), el('div', { class: 'r', style: 'color:var(--mut)', text: '+' + c.wa_id + (c.motivo && c.estado === 'humano' ? ' · La IA te la pasó: ' + c.motivo : '') }));

    const acc = el('div', { class: 'acciones' });
    if (c.estado === 'humano') acc.append(el('button', { class: 'boton sec', type: 'button', text: 'Devolver a la IA', onclick: () => accion({ accion: 'devolver_ia', id }) }));
    else acc.append(el('button', { class: 'boton sec', type: 'button', text: 'Atender yo', onclick: () => accion({ accion: 'tomar', id }) }));
    d.append(acc);

    const ficha = el('form', { class: 'ficha' });
    ficha.append(el('label', {}, 'Nombre', el('input', { name: 'nombre', value: c.nombre || '' })));
    const sel = el('select', { name: 'etapa' }); for (const e of datos.etapas) { const o = el('option', { value: e, text: ETQ[e] || e }); if (e === c.etapa) o.selected = true; sel.append(o); }
    ficha.append(el('label', {}, 'Etapa', sel));
    for (const f of datos.negocio.campos) ficha.append(el('label', {}, f.nombre, el('input', { name: 'd_' + f.clave, value: (c.datos && c.datos[f.clave]) || '' })));
    ficha.append(el('div', {}, el('button', { class: 'boton sec', type: 'submit', text: 'Guardar ficha' })));
    ficha.addEventListener('submit', (ev) => {
      ev.preventDefault(); const fd = new FormData(ficha); const dd = {};
      for (const f of datos.negocio.campos) dd[f.clave] = fd.get('d_' + f.clave);
      accion({ accion: 'ficha', id, nombre: fd.get('nombre'), etapa: fd.get('etapa'), datos: dd });
    });
    d.append(ficha);

    if (j.pedidos.length) d.append(el('div', { class: 'r', text: 'Pedidos: ' + j.pedidos.map((p) => '#' + p.id + ' ' + dinero(p.total_cent) + ' (' + (EP[p.estado] || p.estado) + ')').join(' · ') }));

    const bur = el('div', { class: 'burbujas' });
    for (const m of j.msgs) bur.append(el('div', { class: 'b ' + m.dir + (m.autor === 'humano' ? ' humano' : '') }, m.texto || ('[' + m.tipo + ']'), el('small', { text: (m.autor === 'ia' ? 'IA · ' : m.autor === 'humano' ? 'Tú · ' : '') + hora(m.creado_at) })));
    d.append(bur);

    if (c.ventana_restante_ms > 0) {
      const f = el('form', { class: 'responder' });
      const ta = el('textarea', { name: 'texto', placeholder: 'Escribe tu respuesta…', 'aria-label': 'Tu respuesta', maxlength: '3900' });
      f.append(ta, el('button', { class: 'boton', type: 'submit', text: 'Enviar' }));
      f.addEventListener('submit', (ev) => { ev.preventDefault(); if (ta.value.trim()) accion({ accion: 'responder', id, texto: ta.value }); });
      d.append(f, el('div', { class: 'r', style: 'color:var(--mut);font-size:12.5px', text: 'Puedes responderle hasta el ' + hora(Date.now() + c.ventana_restante_ms) + '; después, WhatsApp solo deja escribirle cuando el cliente vuelva a escribir.' }));
    } else d.append(el('div', { class: 'aviso', text: 'Pasaron más de 24 horas desde su último mensaje: WhatsApp no deja escribirle hasta que vuelva a escribir.' }));
    d.scrollTop = d.scrollHeight;
    if (matchMedia('(max-width:760px)').matches) d.scrollIntoView({ block: 'start' });
  }

  async function accion(cuerpo) {
    try { await api('POST', cuerpo); await cargar(); }
    catch (e) { if (e.message !== 'entrar') alert(e.message); }
  }

  function pintarPedidos() {
    const t = $('tablaPedidos'); t.replaceChildren();
    if (!datos.pedidos.length) { t.append(el('tr', {}, el('td', { colspan: '6', class: 'vacio', text: 'Aún no hay pedidos.' }))); return; }
    for (const p of datos.pedidos) {
      const sel = el('select', { 'aria-label': 'Estado del pedido ' + p.id });
      for (const e of datos.estados_pedido) { const o = el('option', { value: e, text: EP[e] || e }); if (e === p.estado) o.selected = true; sel.append(o); }
      sel.addEventListener('change', () => accion({ accion: 'pedido', id: p.id, estado: sel.value }));
      t.append(el('tr', {}, el('td', { text: '#' + p.id }), el('td', { text: (p.nombre || p.nombre_perfil || '') + '\n' + hora(p.creado_at) }),
        el('td', { text: p.items.map((i) => i.cantidad + ' × ' + i.nombre).join('\n') }), el('td', { text: dinero(p.total_cent) }), el('td', { text: p.nota || '' }), el('td', {}, sel)));
    }
  }

  // ── Arma tu panel: la conversación con la IA y cómo quedaría ──────────────────────────────────
  function avisoArmar(t) { const a = $('avisoArmar'); a.hidden = !t; a.textContent = t || ''; }
  async function cargarArmado() { armado = await api('GET', null, '?vista=armar'); pintarArmado(); }

  function burbujaArmar(de, texto) { return el('div', { class: 'b ' + (de === 'yo' ? 'out' : 'in'), text: texto }); }
  function pintarArmado() {
    const c = $('charla'); c.replaceChildren();
    for (const m of armado.chat) c.append(burbujaArmar(m.de, m.texto));
    c.scrollTop = c.scrollHeight;
    $('quedanArmar').textContent = armado.quedan <= 15 ? 'Te quedan ' + armado.quedan + ' mensajes en este chat este mes.' : '';
    $('irVista').hidden = !armado.propuesta;   // en el celular la propuesta queda más abajo
    pintarVista();
  }
  $('irVista').addEventListener('click', () => $('vistaArmar').scrollIntoView({ block: 'start' }));

  function parte(titulo, contenido) { return el('div', {}, el('h3', { text: titulo }), contenido); }
  const nada = (t) => el('p', { class: 'nada', text: t });
  const marca = (t) => (t ? el('span', { class: 'marca', text: t }) : null);
  function pintarVista() {
    const v = $('vistaArmar'), a = armado.actual, p = armado.propuesta, n = { ...a, ...(p || {}) };
    v.replaceChildren(el('h2', { text: p ? 'Así quedaría' : 'Así está ahora' }));
    if (p) {
      const si = el('button', { class: 'boton', type: 'button', text: 'Activar', onclick: () => cambiarArmado({ accion: 'activar', ver: armado.ver }) });
      const no = el('button', { class: 'boton sec', type: 'button', text: 'Descartar', onclick: () => cambiarArmado({ accion: 'descartar', ver: armado.ver }) });
      si.disabled = no.disabled = ocupado;
      v.append(el('div', { class: 'activar' }, el('p', { text: 'Revisa los precios y los datos antes de activar: es lo que la IA les dirá a tus clientes.' }), si, no));
    }
    const campos = el('ul', { class: 'fichas' });
    for (const c of n.campos) { const x = a.campos.find((y) => y.clave === c.clave); campos.append(el('li', {}, el('span', { text: c.nombre }), marca(!x ? 'Nuevo' : x.nombre !== c.nombre ? 'Cambia' : ''))); }
    const fuera = a.campos.filter((x) => !n.campos.some((c) => c.clave === x.clave));
    for (const x of fuera) campos.append(el('li', { class: 'quita' }, el('span', { text: x.nombre }), marca('Se quita')));
    v.append(parte('Lo que guardas de cada cliente, además del nombre y el teléfono', campos.children.length ? campos : nada('Todavía nada.')));

    const quitados = a.catalogo.filter((x) => !n.catalogo.some((c) => c.codigo === x.codigo));
    if (n.catalogo.length || quitados.length) {
      const cuerpo = el('tbody');
      for (const c of n.catalogo) {
        const x = a.catalogo.find((y) => y.codigo === c.codigo);
        const cambia = x && (x.nombre !== c.nombre || x.precio !== c.precio || x.detalle !== c.detalle);
        cuerpo.append(el('tr', {}, el('td', {}, el('span', { text: c.nombre }), marca(!x ? 'Nuevo' : cambia ? 'Cambia' : ''), c.detalle ? el('div', { class: 'sub', text: c.detalle }) : null),
          el('td', { text: (x && x.precio !== c.precio ? dinero(x.precio * 100) + ' → ' : '') + dinero(c.precio * 100) })));
      }
      for (const x of quitados) cuerpo.append(el('tr', { class: 'quita' }, el('td', {}, el('span', { text: x.nombre }), marca('Se quita')), el('td', { text: dinero(x.precio * 100) })));
      v.append(parte('Catálogo', el('table', {}, el('thead', {}, el('tr', {}, el('th', { text: 'Producto o servicio' }), el('th', { text: 'Precio' }))), cuerpo)));
    } else v.append(parte('Catálogo', nada('Sin productos: la IA no dará precios.')));

    const texto = (k, vacio) => el('div', {}, n[k] ? el('p', { class: 'texto', text: n[k] }) : nada(vacio), p && k in p ? marca(a[k] ? 'Cambia' : 'Nuevo') : null,
      p && k in p && a[k] ? el('details', {}, el('summary', { text: 'Ver cómo está ahora' }), el('p', { class: 'texto', text: a[k] })) : null);
    v.append(parte('Lo que la IA sabe de tu negocio', texto('conocimiento', 'Todavía nada: cuéntale horarios, dirección y envíos.')));
    v.append(parte('Cómo te pagan', texto('pago', 'Sin definir: la IA dirá que una persona lo confirma.')));
    v.append(parte('Pedidos', el('div', {}, el('span', { text: n.pedidos ? 'Encendido: la IA toma pedidos y tú los sigues por estado.' : 'Apagado: la IA atiende y te pasa a quien quiera comprar.' }), p && 'pedidos' in p ? marca('Cambia') : null)));
    if (fuera.length) v.append(el('p', { class: 'sub', text: 'Lo que ya guardaste en los datos que quitas no se borra, pero deja de verse aquí y en el Excel.' }));
    if (p && p.pedidos === false) v.append(el('p', { class: 'sub', text: 'Los pedidos que ya tienes no se borran: siguen en el Excel.' }));
  }

  function trabajando(si) { ocupado = si; $('enviarArmar').disabled = si; $('vistaArmar').querySelectorAll('button').forEach((b) => { b.disabled = si; }); }
  async function cambiarArmado(cuerpo) {
    if (ocupado) return;
    trabajando(true); avisoArmar('');
    let fallo = '';
    try { await api('POST', cuerpo); } catch (e) { fallo = e.message; }
    trabajando(false);
    if (fallo === 'entrar') return;
    try { await cargarArmado(); if (cuerpo.accion === 'activar' && !fallo) { const r = document.querySelector('#detalle textarea'); await cargar(!(r && r.value.trim())); } } catch (e) { fallo = fallo || e.message; }
    if (fallo !== 'entrar') avisoArmar(fallo);
    return !fallo;
  }
  $('formArmar').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const t = $('textoArmar'), texto = t.value.trim(); if (!texto || ocupado) return;
    const c = $('charla'); c.append(burbujaArmar('yo', texto), burbujaArmar('ia', 'Armando tu propuesta…')); c.scrollTop = c.scrollHeight;
    t.value = '';
    if (!(await cambiarArmado({ accion: 'armar', texto })) && !t.value) t.value = texto;   // si falló, no se pierde lo escrito
    t.focus();
  });
  $('textoArmar').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && matchMedia('(pointer:fine)').matches) { ev.preventDefault(); $('formArmar').requestSubmit(); } });

  async function inicio() {
    const p = new URLSearchParams(location.search);
    if (p.get('entrar') === '1') {
      $('app').hidden = true; $('entrar').hidden = false; $('formEntrar').hidden = true; $('introEntrar').hidden = true;
      const a = $('avisoEntrar'); a.hidden = false; a.className = 'aviso'; a.textContent = 'Toca el botón para entrar a tu panel.';
      const b = el('button', { class: 'boton', type: 'button', text: 'Entrar', style: 'margin-top:12px' });
      b.addEventListener('click', async () => {
        try { await api('POST', { accion: 'entrar', n: p.get('n'), v: p.get('v'), t: p.get('t') }); history.replaceState(null, '', '/negocio/'); $('formEntrar').hidden = false; $('introEntrar').hidden = false; $('avisoEntrar').hidden = true; b.remove(); await cargar(); }
        catch (e) { a.className = 'aviso error'; a.textContent = e.message; $('formEntrar').hidden = false; $('introEntrar').hidden = false; b.remove(); }
      });
      a.after(b); b.focus(); return;
    }
    await cargar();
  }
  inicio().catch((e) => { if (e.message !== 'entrar') mostrarEntrar(); });
  setInterval(() => { if (!$('app').hidden && document.visibilityState === 'visible') cargar(false).catch(() => {}); }, 30000); // sin rehacer la conversación abierta: no borra lo que estás escribiendo
})();
