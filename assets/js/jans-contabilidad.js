/*
 * jans-contabilidad.js — Datos de ventas y pagos del Panel, tabla de ingresos y su Excel.
 *
 *   JansContabilidad.init({ sb, contenedor, aviso, alCambiar })  // alCambiar({ ventas, pagos, error })
 *   JansContabilidad.cargar()          // vuelve a leer Supabase
 *   JansContabilidad.ver(2026, 12)     // periodo de la tabla (mes 0 = todo el año)
 *
 * Los pagos los anota Supabase cada vez que cambia un abono o una cancelación
 * (supabase/10-contabilidad-pagos.sql). Aquí se clasifican, se corrige su fecha o método y se exportan.
 *   Pago total: el que termina de pagar la venta. Abono: cualquier pago anterior a ese.
 */
(function () {
  "use strict";

  var MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
  var METODOS = ["Yappy", "Efectivo", "Otro"];
  var ESTADOS = { pending: "Pendiente", confirmed: "Confirmada", approved: "Confirmada", booked: "Confirmada", completed: "Completada", postponed: "Aplazada", cancelled: "Cancelada", declined: "Declinada", rejected: "Cancelada" };
  var EXCELJS = "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js";
  var NO_VENTA = ["cancelled", "declined", "rejected"];
  var sb, box, aviso, alCambiar, ventas = [], pagos = [], movs = [], fallo = "", listo = false, filtro = "", per, pedido = 0;

  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (m) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]; }); }
  function num(v) { return parseFloat(v) || 0; }
  function cent(v) { return Math.round(v * 100) / 100; }
  function money(v) { return (v < 0 ? "-$" : "$") + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function z(n) { return String(n).padStart(2, "0"); }
  function diaPanama(d) { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Panama", year: "numeric", month: "2-digit", day: "2-digit" }).format(d); }
  function hoy() { return diaPanama(new Date()); }
  function porFecha(a, b) { return a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.id - b.id; }
  function suma(l) { return cent(l.reduce(function (s, m) { return s + m.monto; }, 0)); }
  function periodo(anio, mes) {
    if (!mes) return { desde: anio + "-01-01", hasta: anio + "-12-31", titulo: "Año " + anio, archivo: "Ingresos " + anio, anual: true, anio: anio };
    return { desde: anio + "-" + z(mes) + "-01", hasta: anio + "-" + z(mes) + "-" + z(new Date(anio, mes, 0).getDate()), titulo: MESES[mes - 1] + " " + anio, archivo: "Ingresos " + anio + "-" + z(mes), anio: anio };
  }

  /** Lee todas las filas, de 1000 en 1000 (el máximo por consulta de Supabase). */
  async function todas(consulta) {
    var out = [];
    for (var i = 0; ; i += 1000) {
      var r = await consulta().range(i, i + 999);
      if (r.error) throw r.error;
      out = out.concat(r.data || []);
      if (!r.data || r.data.length < 1000) return out;
    }
  }

  /** Precio del plan al hacer la reserva: el guardado, el escrito en el plan o, si no hay, el del catálogo. */
  function precioPlan(x, planes) {
    var t = String(x.plan || "").trim(), d = x.plan_datos;
    if (!t) return 0;
    if (d && d.precio != null) return num(d.precio);
    var m = /\(\$([\d.,]+)\)\s*$/.exec(t);
    if (m) return num(m[1].replace(/,/g, ""));
    var p = planes.find(function (y) { return y.nombre === t; });
    return p ? num(p.precio) : 0;
  }

  /** Día en que se creó, AAAA-MM-DD. Acepta ISO, el identificador (r_<ms>) y fechas antiguas tipo 16/7/2026. */
  function creada(x) {
    var t = String(x.created_at || ""), m;
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
    if (/^\d{4}-/.test(t) && !isNaN(Date.parse(t))) return diaPanama(new Date(t));
    if ((m = /^[a-z]+_(\d{13})(?:_|$)/i.exec(String(x.id || "")))) return diaPanama(new Date(+m[1]));
    return fechaCorta(t);
  }
  /** "16/7/2026" o "2026-07-16" → "2026-07-16"; si no es una fecha, "". */
  function fechaCorta(t) {
    t = String(t || "");
    if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
    var m = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/.exec(t);
    if (!m) return "";
    var d = +m[1], mes = +m[2];
    if (mes > 12) { d = +m[2]; mes = +m[1]; }
    return mes >= 1 && mes <= 12 && d >= 1 && d <= 31 ? m[3] + "-" + z(mes) + "-" + z(d) : "";
  }
  function dma(f) { return f ? f.split("-").reverse().join("/") : ""; }
  function lista(v) { if (typeof v === "string") { try { v = JSON.parse(v); } catch (e) { v = []; } } return Array.isArray(v) ? v : []; }

  function venta(x, esRes, planes) {
    var extras = esRes ? lista(x.extras).map(function (e) { return { nombre: e.nombre, precio: num(e.precio), cargo: !!e.cargo }; })
      : lista(x.addons).map(function (e) { return { nombre: e.name, precio: num(e.price) }; }).filter(function (e) { return e.precio > 0; });
    var manual = x.totalManual;
    var total = x.gratis ? 0 : cent(esRes
      ? (manual != null && manual !== "" ? num(manual) : precioPlan(x, planes)) + extras.reduce(function (s, e) { return s + e.precio; }, 0) + num(x.costo_personas) + num(x.costo_exterior) + num(x.costo_transporte)
      : num(x.total));
    var pagado = cent(num(x.abono) + num(esRes ? x.cancelado : x.pagado)), st = x.status || "pending", fuera = NO_VENTA.indexOf(st) >= 0;
    var v = {
      id: String(x.id), origen: esRes ? "Reserva" : "Cotización", numero: x.numero || "", factura: String((esRes ? x.facturaNumero : x.factura_numero) || "").replace(/^#/, ""),
      cliente: (esRes ? x.nombre : x.client_name) || "", cedula: (esRes ? x.clientId : x.client_id) || "", tel: (esRes ? x.tel : x.phone) || "",
      plan: x.plan || "", planCorto: String(x.plan || "").replace(/\s*\(\$[\d.,]+\)\s*$/, "").trim(), extras: extras.filter(function (e) { return e.nombre; }),
      sesion: fechaCorta(esRes ? x.fecha : x.session_date), status: st, estado: ESTADOS[st] || st,
      plazos: lista(x.plan_pagos), total: total, pagado: pagado, saldo: cent(Math.max(0, total - pagado)),
      // Cuenta como venta si no se canceló y está confirmada o ya tiene algún pago
      vendida: !fuera && (st !== "pending" || pagado > 0)
    };
    v.creada = creada(x) || v.sesion;
    v.completa = !fuera && total > 0 && v.saldo === 0;
    v.gratis = !!x.gratis;
    v.pago = fuera ? "Venta cancelada" : v.gratis ? "Gratis" : v.completa ? "Completado" : total > 0 ? "Falta " + money(v.saldo) : "Sin total registrado";
    return v;
  }

  /** Marca cada pago: el que completa la venta es "Pago total"; los demás, "Abono". */
  function clasificar() {
    var acum = {};
    pagos.slice().sort(function (a, b) { return a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.base === b.base ? a.id - b.id : a.base === "abono" ? -1 : 1; }).forEach(function (m) {
      var k = m.origen + m.venta.id, g = acum[k] = acum[k] || { suma: 0, cierre: null }, antes = g.suma;
      g.suma = cent(g.suma + m.monto);
      m.concepto = m.monto < 0 ? "Devolución / ajuste" : "Abono";
      if (m.monto > 0 && m.venta.completa && antes < m.venta.total && g.suma >= m.venta.total) {
        if (g.cierre) g.cierre.concepto = "Abono";
        m.concepto = "Pago total"; g.cierre = m;
      }
    });
  }

  async function leer() {
    var error = null;
    var r = await Promise.all([
      todas(function () { return sb.from("contabilidad_pagos").select("*").order("fecha", { ascending: true }).order("id", { ascending: true }); }).catch(function (e) { error = e; return []; }),
      todas(function () { return sb.from("reservas").select("*").order("id", { ascending: true }); }),
      todas(function () { return sb.from("cotizaciones").select("*").order("id", { ascending: true }); }),
      sb.from("planes_publicos").select("nombre,precio")
    ]);
    var planes = r[3].data || [], indice = {}, numCot = {}, idCot = {}, vs = [];
    r[2].forEach(function (x) { idCot[x.id] = 1; if (x.numero) numCot[x.numero] = 1; });
    // Fuera: eliminadas, y copias de una cotización guardadas como reserva (se contarían dos veces)
    function agregar(x, esRes) {
      if (x.status === "deleted" || (esRes && (idCot[x.id] || (/^COT-/i.test(x.numero || "") && numCot[x.numero])))) return;
      var v = venta(x, esRes, planes);
      vs.push(v); indice[(esRes ? "reserva" : "cotizacion") + x.id] = v;
    }
    r[1].forEach(function (x) { agregar(x, true); });
    r[2].forEach(function (x) { agregar(x, false); });
    vs.sort(function (a, b) { return a.creada < b.creada ? -1 : a.creada > b.creada ? 1 : 0; });
    return {
      ventas: vs, error: error ? motivo(error) : "",
      pagos: r[0].map(function (p) {
        var v = indice[p.origen + p.origen_id];
        return v && { id: p.id, fecha: String(p.fecha).slice(0, 10), monto: num(p.monto), metodo: p.metodo || "", estimada: !!p.estimada, base: p.concepto, plazo: p.plazo || 0, origen: v.origen, venta: v };
      }).filter(Boolean)
    };
  }

  function motivo(e) {
    var m = (e && e.message) || "";
    if (/contabilidad_pagos/.test(m)) return "Falta ejecutar 10-contabilidad-pagos.sql en Supabase.";
    return "No se pudieron cargar los pagos" + (m ? ": " + m : ". Revisa tu conexión.");
  }

  // ───────────── Pantalla ─────────────
  function delPeriodo() {
    movs = pagos.filter(function (m) { return m.fecha >= per.desde && m.fecha <= per.hasta; }).sort(porFecha);
    var btn = box.querySelector("#contExcel");
    btn.textContent = per.anual ? "⬇ Excel del año" : "⬇ Excel del mes";
    btn.disabled = !movs.length;
  }
  function avisarCambio() { alCambiar({ ventas: ventas, pagos: pagos, error: fallo }); }

  async function cargar() {
    var turno = ++pedido;
    if (!listo) box.querySelector("#contCuerpo").innerHTML = '<p class="cont-nota">Cargando pagos…</p>';
    try {
      var d = await leer();
      if (turno !== pedido) return false;
      ventas = d.ventas; pagos = d.pagos; fallo = d.error; listo = true;
    } catch (e) {
      if (turno !== pedido) return false;
      console.error("contabilidad:", e);
      fallo = motivo(e);
    }
    clasificar(); delPeriodo(); pintar(); avisarCambio();
    return !fallo;
  }

  /** Redibuja sin mover al usuario: conserva el desplazamiento de la tabla, el de la página y el foco. */
  function pintar() {
    var tabla = box.querySelector(".table-wrap"), act = document.activeElement, fila = tabla && tabla.contains(act) && act.closest("tr");
    var antes = tabla && { y: tabla.scrollTop, x: tabla.scrollLeft, borde: tabla.getBoundingClientRect().top };
    var campo = act && (act.hasAttribute("data-ok") ? "[data-ok]" : act.tagName === "SELECT" ? "select" : "input");
    // Tras pulsar ✓ el foco pasa al ✓ siguiente, para seguir con el teclado
    var ids = fila ? Array.from(tabla.querySelectorAll("tr[data-id]")).map(function (t) { return t.dataset.id; }) : [];
    if (fila) ids = campo === "[data-ok]" ? ids.slice(ids.indexOf(fila.dataset.id)) : [fila.dataset.id];
    dibujar();
    tabla = box.querySelector(".table-wrap");
    if (!antes || !tabla) return;
    tabla.scrollTop = antes.y; tabla.scrollLeft = antes.x;
    ids.some(function (id) {
      var el = tabla.querySelector('tr[data-id="' + id + '"] ' + campo);
      if (el) el.focus({ preventScroll: true });
      return el;
    });
    var dif = tabla.getBoundingClientRect().top - antes.borde;
    if (dif) window.scrollBy({ top: dif, behavior: "instant" });
  }

  function dibujar() {
    var cuerpo = box.querySelector("#contCuerpo");
    if (fallo) { cuerpo.innerHTML = '<p class="cont-nota" style="color:#fca5a5">' + esc(fallo) + "</p>"; return; }
    if (!movs.length) { cuerpo.innerHTML = '<p class="cont-nota">No hay pagos registrados en ' + esc(per.titulo) + ".</p>"; return; }
    var de = function (t) { return movs.filter(function (m) { return m.concepto === t; }); }, ab = de("Abono"), tot = de("Pago total");
    var ajustes = movs.filter(function (m) { return m.monto < 0; });
    var ver = filtro ? de(filtro) : movs;
    var porMetodo = METODOS.concat([""]).map(function (m) {
      var l = ver.filter(function (x) { return m ? x.metodo === m : METODOS.indexOf(x.metodo) < 0; });
      return { nombre: m || "Sin especificar", n: l.length, total: suma(l) };
    }).filter(function (x) { return x.n; });
    var est = movs.filter(function (m) { return m.estimada; }).length;
    var dato = function (t, v, s) { return '<div class="cont-dato"><span>' + esc(t) + "</span><strong>" + v + "</strong><small>" + esc(s) + "</small></div>"; };
    var cuantos = function (n) { return n + (n === 1 ? " movimiento" : " movimientos"); };
    var boton = function (v, t, n) { return '<button type="button" data-filtro="' + v + '" aria-pressed="' + (filtro === v) + '">' + t + " <span>" + n + "</span></button>"; };
    cuerpo.innerHTML = '<div class="cont-datos">' + dato("Total recibido", money(suma(movs)), cuantos(movs.length)) + dato("Abonos", money(suma(ab)), cuantos(ab.length)) + dato("Pagos totales", money(suma(tot)), cuantos(tot.length)) + (ajustes.length ? dato("Devoluciones / ajustes", money(suma(ajustes)), cuantos(ajustes.length)) : "") + "</div>" +
      (est ? '<p class="cont-aviso">⚠ ' + est + (est === 1 ? " pago tiene" : " pagos tienen") + " fecha estimada, porque " + (est === 1 ? "se anotó" : "se anotaron") + " antes de activar este registro. Corrige la fecha o pulsa ✓ si es correcta.</p>" : "") +
      '<div class="cont-tipos" role="group" aria-label="Tipo de pago">' + boton("", "Todos", movs.length) + boton("Abono", "Abonos", ab.length) + boton("Pago total", "Pagos totales", tot.length) + "</div>" +
      (!ver.length ? '<p class="cont-nota">No hay ' + (filtro === "Abono" ? "abonos" : "pagos totales") + " en " + esc(per.titulo) + ".</p>" :
      '<p class="cont-nota" style="margin-bottom:10px">' + porMetodo.map(function (x) { return esc(x.nombre) + ": <strong>" + money(x.total) + "</strong>"; }).join(" · ") + "</p>" +
      '<div class="table-wrap" style="max-height:480px;overflow:auto"><table><thead><tr><th>Fecha de pago</th><th>Tipo</th><th>Recibo / Factura</th><th>Cliente y plan</th><th>Sesión</th><th>Estado de la venta</th><th>Método</th><th style="text-align:right">Monto</th></tr></thead><tbody>' +
      ver.map(function (m) {
        var v = m.venta, ops = [""].concat(METODOS); if (ops.indexOf(m.metodo) < 0) ops.push(m.metodo);
        return '<tr data-id="' + m.id + '"' + (m.estimada ? ' class="cont-est"' : "") + '><td style="white-space:nowrap"><input type="date" aria-label="Fecha de pago" max="' + hoy() + '" value="' + m.fecha + '" />' + (m.estimada ? ' <button type="button" class="btn btn-sm btn-outline" data-ok title="La fecha es correcta" aria-label="Confirmar fecha">✓</button>' : "") +
          '</td><td style="white-space:nowrap"><span class="cont-tipo ' + (m.monto < 0 ? "aj" : m.concepto === "Abono" ? "ab" : "to") + '">' + esc(m.concepto) + '</span>' + (m.plazo ? '<div class="cont-sub" style="margin-top:4px">Pago ' + m.plazo + " de " + Math.max(m.plazo, v.plazos.length) + "</div>" : "") + '</td><td style="white-space:nowrap">' + (v.factura ? (v.completa ? "Factura" : "Recibo") + " #" + esc(v.factura) : "—") + '<div class="cont-sub">' + esc(v.numero) + "</div></td><td><strong>" + esc(v.cliente || "—") + '</strong><div class="cont-sub">' + esc(v.plan) + '</div></td><td style="white-space:nowrap">' + (dma(v.sesion) || "—") +
          '</td><td style="white-space:nowrap;color:' + (v.completa ? "#86efac" : v.pago === "Venta cancelada" ? "#fca5a5" : "#fcd34d") + '">' + (v.completa ? "✓ " : "") + esc(v.pago) + (v.completa ? '<div class="cont-sub">' + (v.factura ? "Factura #" + esc(v.factura) : "Sin factura emitida") + "</div>" : "") +
          '</td><td><select aria-label="Método de pago">' + ops.map(function (o) { return '<option value="' + esc(o) + '"' + (o === m.metodo ? " selected" : "") + ">" + (esc(o) || "Sin especificar") + "</option>"; }).join("") +
          '</select></td><td style="text-align:right;font-weight:700;color:' + (m.monto < 0 ? "#fca5a5" : "#86efac") + '">' + money(m.monto) + "</td></tr>";
      }).join("") + "</tbody></table></div>");
  }

  async function corregir(id, cambio) {
    var r;
    try { r = await sb.from("contabilidad_pagos").update(cambio).eq("id", id).select("id"); } catch (e) { r = { error: e }; }
    if (r.error || (r.data && !r.data.length)) {
      aviso("No se guardó el cambio" + (r.error && r.error.message ? ": " + r.error.message : ""), "error");
      pintar();
      return;
    }
    var m = pagos.find(function (x) { return x.id === id; });
    Object.assign(m, cambio);
    if (m.plazo && m.venta.plazos[m.plazo - 1]) {
      // La reserva o cotización guarda la misma fecha y método: salen en su recibo
      var p = m.venta.plazos[m.plazo - 1]; p.fecha = m.fecha; p.metodo = m.metodo;
      try { await sb.from(m.origen === "Reserva" ? "reservas" : "cotizaciones").update({ plan_pagos: m.venta.plazos }).eq("id", m.venta.id); } catch (e) { console.warn("plazos:", e); }
    }
    var fuera = m.fecha < per.desde || m.fecha > per.hasta;
    clasificar(); delPeriodo(); pintar(); avisarCambio();
    aviso(fuera ? "Pago movido a " + MESES[+m.fecha.slice(5, 7) - 1] + " " + m.fecha.slice(0, 4) + " ✓" : "Pago actualizado ✓", "success");
  }

  // ───────────── Excel ─────────────
  var cargando;
  function libreria() {
    if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
    if (!cargando) cargando = new Promise(function (ok, mal) {
      var s = document.createElement("script");
      s.src = EXCELJS;
      s.onload = function () { ok(window.ExcelJS); };
      s.onerror = function () { cargando = null; s.remove(); mal(new Error("no se pudo cargar el generador de Excel. Revisa tu conexión")); };
      document.head.appendChild(s);
    });
    return cargando;
  }

  var DINERO = '"$"#,##0.00;[Red]-"$"#,##0.00', ROSA = "FFC71E5F";
  function fechaXls(f) { var p = f.split("-").map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])); }
  function cabecera(fila) {
    fila.eachCell(function (c) {
      c.font = { name: "Calibri", bold: true, color: { argb: "FFFFFFFF" } };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: ROSA } };
      c.alignment = { vertical: "middle", wrapText: true };
    });
    fila.height = 22;
  }
  function titulo(ws, texto, sub) {
    ws.getCell("A1").value = texto; ws.getCell("A1").font = { name: "Calibri", bold: true, size: 16 };
    ws.getCell("A2").value = sub; ws.getCell("A2").font = { name: "Calibri", color: { argb: "FF666666" } };
  }

  function libro(XL, lista, per) {
    var wb = new XL.Workbook();
    wb.creator = "Jans Photograph"; wb.created = new Date();
    wb.calcProperties.fullCalcOnLoad = true;
    var rs = wb.addWorksheet("Resumen"), ws = wb.addWorksheet("Ingresos", { views: [{ state: "frozen", ySplit: 4 }] });
    var h = hoy().split("-").reverse().join("/");

    // Hoja de detalle
    titulo(ws, "Ingresos — " + per.titulo, "Jans Photograph · un renglón por pago recibido · generado el " + h);
    var cols = [["Fecha de pago", 13], ["Tipo de pago", 18], ["Origen", 12], ["N.º", 12], ["Recibo / Factura", 13], ["Cliente", 26], ["Cédula / RUC", 16], ["Plan", 34], ["Método", 15], ["Monto", 13], ["Total de la venta", 14], ["Saldo a la fecha del reporte", 16], ["Estado", 13], ["Fecha por confirmar", 13], ["Fecha de sesión", 13], ["Estado de la venta", 30]];
    cols.forEach(function (c, i) { ws.getColumn(i + 1).width = c[1]; });
    ws.getColumn(13).alignment = { indent: 1 };
    ws.getRow(4).values = cols.map(function (c) { return c[0]; });
    cabecera(ws.getRow(4)); ws.getRow(4).height = 32;
    ["J", "K", "L"].forEach(function (c) { ws.getCell(c + 4).alignment = { horizontal: "right", vertical: "middle", wrapText: true }; });
    lista.forEach(function (m, i) {
      ws.getRow(5 + i).values = [fechaXls(m.fecha), m.concepto, m.origen, m.venta.numero, m.venta.factura, m.venta.cliente, String(m.venta.cedula), m.venta.plan, m.metodo || "Sin especificar", m.monto, m.venta.total, m.venta.saldo, m.venta.estado, m.estimada ? "Sí" : "", m.venta.sesion ? fechaXls(m.venta.sesion) : "", m.venta.pago + (m.venta.completa && m.venta.factura ? " · Factura #" + m.venta.factura : "")];
    });
    var fin = 4 + lista.length;
    for (var f = 5; f <= fin; f++) {
      ws.getCell("A" + f).numFmt = "dd/mm/yyyy"; ws.getCell("A" + f).alignment = { horizontal: "left" };
      ws.getCell("O" + f).numFmt = "dd/mm/yyyy"; ws.getCell("O" + f).alignment = { horizontal: "left" };
      ["J", "K", "L"].forEach(function (c) { ws.getCell(c + f).numFmt = DINERO; });
    }
    ws.autoFilter = "A4:P" + fin;
    // Fuera de la tabla, para que filtrar no la oculte; suma solo lo visible
    ws.getCell("I2").value = "Total"; ws.getCell("I2").font = { name: "Calibri", bold: true }; ws.getCell("I2").alignment = { horizontal: "right" };
    ws.getCell("J2").value = { formula: "SUBTOTAL(109,J5:J" + fin + ")", result: suma(lista) };
    ws.getCell("J2").numFmt = DINERO; ws.getCell("J2").font = { name: "Calibri", bold: true };
    ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "4:4" };

    // Hoja de resumen: todo con fórmulas sobre el detalle
    titulo(rs, "Resumen de ingresos — " + per.titulo, "Jans Photograph · según la fecha en que se recibió cada pago · generado el " + h);
    [30, 14, 16].forEach(function (w, i) { rs.getColumn(i + 1).width = w; });
    var R = function (c) { return "Ingresos!$" + c + "$5:$" + c + "$" + fin; }, y = 4;
    function seccion(nombre, filas, conTotal) {
      rs.getRow(y).values = [nombre, "Movimientos", "Total"]; cabecera(rs.getRow(y));
      ["B", "C"].forEach(function (c) { rs.getCell(c + y).alignment = { horizontal: "right", vertical: "middle" }; }); y++;
      var ini = y;
      filas.forEach(function (x) {
        rs.getCell("A" + y).value = x.nombre;
        rs.getCell("B" + y).value = { formula: "COUNTIFS(" + x.crit(y) + ")", result: x.lista.length };
        rs.getCell("C" + y).value = { formula: "SUMIFS(" + R("J") + "," + x.crit(y) + ")", result: suma(x.lista) };
        rs.getCell("C" + y).numFmt = DINERO; y++;
      });
      if (conTotal) {
        var todos = [].concat.apply([], filas.map(function (x) { return x.lista; }));
        rs.getCell("A" + y).value = "Total";
        rs.getCell("B" + y).value = { formula: "SUM(B" + ini + ":B" + (y - 1) + ")", result: todos.length };
        rs.getCell("C" + y).value = { formula: "SUM(C" + ini + ":C" + (y - 1) + ")", result: suma(todos) };
        rs.getCell("C" + y).numFmt = DINERO;
        ["A", "B", "C"].forEach(function (c) { rs.getCell(c + y).font = { name: "Calibri", bold: true }; rs.getCell(c + y).border = { top: { style: "thin" } }; });
        y++;
      }
      y++;
    }
    function grupos(campo, col) {
      var vals = Array.from(new Set(lista.map(function (m) { return m[campo] || "Sin especificar"; })));
      return vals.map(function (v) {
        return { nombre: v, lista: lista.filter(function (m) { return (m[campo] || "Sin especificar") === v; }), crit: function (fila) { return R(col) + ",$A" + fila; } };
      }).sort(function (a, b) { return suma(b.lista) - suma(a.lista); });
    }
    if (per.anual) seccion("Por mes", MESES.map(function (n, i) {
      return { nombre: n, lista: lista.filter(function (m) { return +m.fecha.slice(5, 7) === i + 1; }), crit: function () { return R("A") + ',">="&DATE(' + per.anio + "," + (i + 1) + ",1)," + R("A") + ',"<"&DATE(' + per.anio + "," + (i + 2) + ",1)"; } };
    }), true);
    seccion("Por método de pago", grupos("metodo", "I"), true);
    seccion("Por tipo de pago", grupos("concepto", "B"), true);
    seccion("Por origen", grupos("origen", "C"), true);
    var est = lista.filter(function (m) { return m.estimada; }).length;
    if (est) { rs.getCell("A" + y).value = est + (est === 1 ? " pago tiene" : " pagos tienen") + " fecha estimada: revísala en la columna «Fecha por confirmar»."; rs.getCell("A" + y).font = { name: "Calibri", italic: true, color: { argb: "FFB45309" } }; }
    rs.pageSetup = { fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    return wb;
  }

  async function descargar() {
    var btn = box.querySelector("#contExcel"), p = per, lista = movs.slice(), texto = btn.textContent;
    btn.disabled = true; btn.textContent = "Creando Excel…";
    try {
      var datos = await libro(await libreria(), lista, p).xlsx.writeBuffer();
      var a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([datos], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      a.download = p.archivo + ".xlsx";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 10000);
      aviso("Excel descargado ✓", "success");
    } catch (e) {
      console.error("contabilidad excel:", e);
      aviso("No se pudo crear el Excel: " + (e.message || "error desconocido"), "error");
    }
    btn.disabled = false; btn.textContent = texto;
  }

  window.JansContabilidad = {
    init: function (op) {
      sb = op.sb; box = op.contenedor; aviso = op.aviso || function () {}; alCambiar = op.alCambiar || function () {};
      var h = hoy().split("-").map(Number);
      per = periodo(h[0], h[1]);
      box.innerHTML = '<style>#contabilidad .cont-filtros{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px}#contabilidad select,#contabilidad input[type=date]{background:var(--dark);border:1px solid var(--border);border-radius:8px;color:var(--white);font-family:var(--font);font-size:.82rem;padding:7px 10px;color-scheme:dark}' +
        "#contabilidad .cont-datos{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:14px}#contabilidad .cont-dato{background:var(--dark);border-radius:10px;padding:14px 16px;display:flex;flex-direction:column;gap:3px}#contabilidad .cont-dato span,#contabilidad .cont-dato small,#contabilidad .cont-nota,#contabilidad .cont-sub{color:var(--gray-l);font-size:.76rem}#contabilidad .cont-dato strong{font-size:1.25rem}" +
        "#contabilidad .cont-aviso{background:rgba(245,158,11,.1);border:1px solid rgba(245,158,11,.35);border-radius:10px;padding:10px 14px;font-size:.82rem;margin-bottom:14px;line-height:1.5}#contabilidad .cont-est input[type=date]{border-color:#f59e0b}" +
        "#contabilidad .cont-tipos{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}#contabilidad .cont-tipos button{background:var(--dark);border:1px solid var(--border);border-radius:50px;color:var(--gray-l);font:600 .82rem var(--font);padding:9px 16px;cursor:pointer}#contabilidad .cont-tipos button[aria-pressed=true]{background:var(--pink);border-color:var(--pink);color:#fff}#contabilidad .cont-tipos button:focus-visible{outline:2px solid var(--pink-l);outline-offset:2px}#contabilidad .cont-tipos span{opacity:.75;font-weight:400}" +
        "#contabilidad .cont-tipo{border-radius:50px;padding:3px 10px;font-size:.74rem;font-weight:700}#contabilidad .cont-tipo.ab{background:rgba(245,158,11,.15);color:#fcd34d}#contabilidad .cont-tipo.to{background:rgba(34,197,94,.15);color:#86efac}#contabilidad .cont-tipo.aj{background:rgba(239,68,68,.15);color:#fca5a5}</style>" +
        '<div class="cont-filtros"><button type="button" class="btn btn-sm btn-pink" id="contExcel" disabled>⬇ Excel del mes</button></div><div id="contCuerpo"></div>';
      box.querySelector("#contExcel").addEventListener("click", descargar);
      var cuerpo = box.querySelector("#contCuerpo");
      cuerpo.addEventListener("change", function (e) {
        var tr = e.target.closest("tr[data-id]"); if (!tr) return;
        var id = +tr.dataset.id;
        if (e.target.type === "date") {
          // Mientras se escribe el año, el campo pasa por valores a medias
          if (!/^20\d{2}-/.test(e.target.value)) return;
          if (e.target.value > hoy()) { aviso("La fecha de pago no puede ser futura", "error"); pintar(); return; }
          corregir(id, { fecha: e.target.value, estimada: false });
        } else corregir(id, { metodo: e.target.value });
      });
      cuerpo.addEventListener("click", function (e) {
        var f = e.target.closest("[data-filtro]");
        if (f) { filtro = f.dataset.filtro; dibujar(); cuerpo.querySelector('[data-filtro="' + filtro + '"]').focus({ preventScroll: true }); return; }
        var b = e.target.closest("[data-ok]"); if (b) corregir(+b.closest("tr").dataset.id, { estimada: false });
      });
    },
    cargar: cargar,
    ver: function (anio, mes) { per = periodo(anio, mes); if (listo || fallo) { delPeriodo(); dibujar(); } },
    hoy: hoy, money: money, dma: dma, suma: suma, MESES: MESES
  };
})();
