/*
 * jans-pagos.js — Recibo o Factura, y pago a plazos (Reservas y Cotizaciones del panel).
 *
 *   JansPagos.doc(total, pagado)      → "Factura" si está pagado completo, "Recibo" si hay algún pago, "" si no hay ninguno
 *   JansPagos.sumas(plan)             → { abono, cancelado, metodoAbono, metodoCancelacion, hechos, n }
 *   JansPagos.montar(caja, opciones)  → { leer(), refrescar() }   control para activar y llenar los plazos
 *   JansPagos.tablaPDF(P, plan)       → detalle de los plazos en un PDF de JansPDF
 *
 * plan = [{ monto, fecha: "AAAA-MM-DD", metodo, pagado }] o null. Se guarda en la columna plan_pagos
 * (supabase/13-pago-a-plazos.sql). El primer pago hecho cuenta como abono y los demás como cancelación,
 * así el total pagado y el saldo son los mismos en todas las páginas.
 */
(function () {
  "use strict";

  var METODOS = ["Yappy", "Efectivo", "Otro"], MIN = 2, MAX = 12;

  function num(v) { return parseFloat(v) || 0; }
  function cent(v) { return Math.round(v * 100) / 100; }
  function $(v) { return "$" + num(v).toFixed(2); }
  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (m) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]; }); }
  function hoy() { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Panama", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
  function dma(f) { return /^\d{4}-\d{2}-\d{2}$/.test(f || "") ? f.split("-").reverse().join("/") : ""; }
  function suma(l) { return cent(l.reduce(function (s, p) { return s + num(p.monto); }, 0)); }
  function pagados(plan) { return (plan || []).filter(function (p) { return p.pagado; }); }

  function doc(total, pagado) {
    if (!(num(pagado) > 0)) return "";
    return num(total) > 0 && cent(num(pagado)) >= cent(num(total)) ? "Factura" : "Recibo";
  }

  function sumas(plan) {
    var h = pagados(plan), ult = h[h.length - 1];
    return { abono: h.length ? cent(num(h[0].monto)) : 0, cancelado: suma(h.slice(1)), metodoAbono: h.length ? h[0].metodo || "" : "", metodoCancelacion: h.length > 1 ? ult.metodo || "" : "", hechos: h.length, n: (plan || []).length };
  }

  /** Reparte lo que falta entre los pagos sin hacer; los centavos sobrantes van en el último. */
  function repartir(plan, total) {
    var libres = plan.filter(function (p) { return !p.pagado; }), falta = Math.max(0, Math.round((num(total) - suma(pagados(plan))) * 100));
    var parte = Math.floor(falta / (libres.length || 1));
    libres.forEach(function (p, i) { p.monto = (i === libres.length - 1 ? falta - parte * i : parte) / 100; });
  }

  function montar(caja, op) {
    var plan = Array.isArray(op.plan) && op.plan.length ? op.plan.map(function (p) { return Object.assign({}, p); }) : null;
    var aviso = op.aviso || function () {};

    function avisar() {
      op.normales.forEach(function (x) { x.style.display = plan ? "none" : ""; });
      if (plan) op.alCambiar(sumas(plan));
      resumen();
    }

    function resumen() {
      var r = caja.querySelector("[data-resumen]");
      if (!r || !plan) return;
      var total = cent(num(op.total())), dif = cent(total - suma(plan)), h = pagados(plan), libres = plan.length - h.length;
      r.innerHTML = "<strong>" + h.length + " de " + plan.length + " pagos hechos</strong> · Pagado " + $(suma(h)) + " de " + $(total) +
        (Math.abs(dif) < 0.005 ? "" : '<div style="color:#fcd34d;margin-top:6px">⚠ Los pagos suman ' + $(suma(plan)) + ": " + (dif > 0 ? "faltan " : "sobran ") + $(Math.abs(dif)) + ". " +
          (libres ? '<button type="button" class="btn btn-sm btn-outline" data-repartir style="margin-left:4px">Ajustar los pagos pendientes</button>' : dif > 0 ? "Añade otro pago o corrige los montos." : "Corrige los montos.") + "</div>");
    }

    function dibujar() {
      var est = "padding:8px 10px;background:var(--panel);border:1px solid var(--border);border-radius:8px;color:var(--white);font:.85rem var(--font);min-width:0;color-scheme:dark";
      var min = plan ? Math.max(MIN, pagados(plan).length) : MIN, ops = "";
      for (var i = min; i <= Math.max(MAX, plan ? plan.length : 0); i++) ops += "<option" + (plan && plan.length === i ? " selected" : "") + ">" + i + "</option>";
      caja.innerHTML = '<div style="background:var(--dark);border-radius:10px;padding:12px 14px;margin:14px 0 16px"><div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">' +
        '<label style="display:flex;align-items:center;gap:8px;font-size:.86rem;font-weight:600;cursor:pointer"><input type="checkbox" data-activar' + (plan ? " checked" : "") + " /> Pago a plazos</label>" +
        (plan ? '<label style="display:flex;align-items:center;gap:8px;font-size:.82rem;color:var(--gray-l)">Número de pagos <select data-n style="' + est + '">' + ops + "</select></label>" : '<span style="font-size:.76rem;color:var(--gray-l)">En vez de abono y cancelación</span>') + "</div>" +
        (plan ? plan.map(function (p, i) {
          var m = [""].concat(METODOS); if (m.indexOf(p.metodo || "") < 0) m.push(p.metodo);
          return '<div data-i="' + i + '" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:10px 0;border-bottom:1px solid var(--border)"><strong style="font-size:.84rem;width:54px;color:' + (p.pagado ? "#86efac" : "var(--white)") + '">Pago ' + (i + 1) + "</strong>" +
            '<input type="number" data-k="monto" min="0" step="0.01" value="' + num(p.monto).toFixed(2) + '" aria-label="Monto del pago ' + (i + 1) + '" style="' + est + ';width:92px" />' +
            '<input type="date" data-k="fecha" value="' + esc(p.fecha || "") + '" aria-label="Fecha del pago ' + (i + 1) + '" title="' + (p.pagado ? "Fecha en que pagó" : "Fecha acordada (opcional)") + '" style="' + est + ';width:138px" />' +
            '<select data-k="metodo" aria-label="Método del pago ' + (i + 1) + '" style="' + est + ';flex:1 1 110px">' + m.map(function (o) { return '<option value="' + esc(o) + '"' + (o === (p.metodo || "") ? " selected" : "") + ">" + (esc(o) || "Método") + "</option>"; }).join("") + "</select>" +
            '<label style="display:flex;align-items:center;gap:6px;font-size:.82rem;cursor:pointer;padding:6px 0"><input type="checkbox" data-k="pagado"' + (p.pagado ? " checked" : "") + " /> Pagado</label></div>";
        }).join("") + '<div data-resumen style="font-size:.82rem;color:var(--gray-l);margin-top:10px;line-height:1.5"></div>' : "") + "</div>";
      avisar();
    }

    caja.onchange = function (e) {
      var t = e.target;
      if (t.hasAttribute("data-activar")) {
        if (t.checked) {
          var a = op.actual();
          plan = [];
          if (num(a.abono) > 0) plan.push({ monto: num(a.abono), fecha: "", metodo: a.metodoAbono || "", pagado: true });
          if (num(a.cancelado) > 0) plan.push({ monto: num(a.cancelado), fecha: "", metodo: a.metodoCancelacion || "", pagado: true });
          while (plan.length < 4) plan.push({ monto: 0, fecha: "", metodo: "", pagado: false });
          repartir(plan, op.total());
        } else plan = null;   // lo ya pagado queda como abono y cancelación
        return dibujar();
      }
      if (t.hasAttribute("data-n")) {
        var n = +t.value;
        for (var i = plan.length - 1; i >= 0 && plan.length > n; i--) if (!plan[i].pagado) plan.splice(i, 1);
        while (plan.length < n) plan.push({ monto: 0, fecha: "", metodo: "", pagado: false });
        repartir(plan, op.total());
        return dibujar();
      }
      var fila = t.closest("[data-i]");
      if (!fila) return;
      var p = plan[+fila.dataset.i], k = t.dataset.k;
      if (k === "pagado") {
        if (t.checked && !(num(p.monto) > 0)) { t.checked = false; return aviso("Escribe primero el monto de ese pago"); }
        p.pagado = t.checked;
        if (p.pagado && (!p.fecha || p.fecha > hoy())) p.fecha = hoy();
        return dibujar();
      }
      if (k === "monto") p.monto = Math.max(0, cent(num(t.value)));
      else p[k] = t.value;
      if (p.pagado && p.fecha > hoy()) { p.fecha = hoy(); aviso("La fecha de un pago hecho no puede ser futura"); }
      if (k === "monto") t.value = p.monto.toFixed(2);
      if (k === "fecha") t.value = p.fecha;
      avisar();
    };
    caja.onclick = function (e) {
      if (!e.target.closest("[data-repartir]")) return;
      repartir(plan, op.total());
      dibujar();
    };
    dibujar();
    return { leer: function () { return plan && plan.map(function (p) { return Object.assign({}, p); }); }, refrescar: resumen };
  }

  function tablaPDF(P, plan) {
    if (!plan || !plan.length) return;
    var h = pagados(plan), falta = suma(plan.filter(function (p) { return !p.pagado; }));
    P.table({
      title: "PAGO A PLAZOS (" + h.length + " DE " + plan.length + " PAGOS)", descHeader: "PAGO", priceHeader: "MONTO",
      items: plan.map(function (p, i) {
        var f = dma(p.fecha);
        return ["Pago " + (i + 1) + " de " + plan.length + " — " + (p.pagado ? "Pagado" + (f ? " el " + f : "") + (p.metodo ? " · " + p.metodo : "") : "Pendiente" + (f ? " · fecha acordada " + f : "")), num(p.monto), p.pagado];
      }),
      totals: [{ label: "Pagado:", value: $(suma(h)), color: window.JansPDF.GREEN }].concat(falta > 0 ? [{ label: "Por pagar:", value: $(falta) }] : [])
    });
  }

  window.JansPagos = { doc: doc, sumas: sumas, montar: montar, tablaPDF: tablaPDF };
})();
