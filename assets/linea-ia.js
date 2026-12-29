// Formulario de cruztrd.com/whatsapp (Línea IA): valida y envía el brief a /api/linea-ia.
(function () {
  var form = document.getElementById('lineaForm'); if (!form) return;
  var estado = document.getElementById('lineaEstado'), btn = form.querySelector('button[type="submit"]');
  function err(n, m) { var e = form.querySelector('[data-err="' + n + '"]'); if (e) e.textContent = m || ''; var f = form[n]; if (f) { if (m) f.setAttribute('aria-invalid', 'true'); else f.removeAttribute('aria-invalid'); } }
  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var d = {}; ['negocio', 'nombre', 'correo', 'celular', 'instagram', 'vendes', 'pago', 'datos', 'website'].forEach(function (k) { d[k] = (form[k].value || '').trim(); });
    var ok = true; ['negocio', 'nombre', 'correo', 'celular', 'vendes'].forEach(function (k) { err(k, ''); });
    if (d.negocio.length < 2) { err('negocio', 'Escribe el nombre de tu negocio.'); ok = false; }
    if (d.nombre.length < 2) { err('nombre', 'Escribe tu nombre.'); ok = false; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.correo)) { err('correo', 'Escribe un correo válido.'); ok = false; }
    if (d.celular.replace(/\D/g, '').length < 9) { err('celular', 'Escribe tu celular.'); ok = false; }
    if (d.vendes.length < 15) { err('vendes', 'Cuéntanos un poco más de lo que vendes.'); ok = false; }
    if (!ok) { var p = form.querySelector('[aria-invalid="true"]'); if (p) p.focus(); return; }
    btn.disabled = true; estado.className = 'form-status'; estado.textContent = 'Enviando…';
    fetch('/api/linea-ia', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d) })
      .then(function (r) { return r.json().then(function (j) { return { r: r, j: j }; }); })
      .then(function (x) {
        if (!x.r.ok) throw new Error(x.j.error || 'No se pudo enviar.');
        estado.className = 'form-status ok'; estado.textContent = 'Listo. Te escribimos a ' + d.correo + ' en uno o dos días hábiles.'; form.reset();
      })
      .catch(function (e) { estado.className = 'form-status bad'; estado.textContent = e.message + ' También puedes escribir a esteban@cruztrd.com.'; })
      .then(function () { btn.disabled = false; });
  });
})();
