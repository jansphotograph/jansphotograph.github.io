/*
 * jans-cierre.js — PDF "Finalizar Año": resumen, gráficas y lista de ventas de un año.
 *
 *   await JansCierre.descargar({ anio, ventas, pagos, errorPagos })   // datos de JansContabilidad
 *
 * Usa JansPDF (jans-pdf.js). jsPDF se carga solo al pulsar el botón.
 */
(function () {
  "use strict";

  var JSPDF = "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js";
  var C, cargando;

  function libreria() {
    if (window.jspdf) return Promise.resolve();
    if (!cargando) cargando = new Promise(function (ok, mal) {
      var s = document.createElement("script");
      s.src = JSPDF; s.onload = ok;
      s.onerror = function () { cargando = null; s.remove(); mal(new Error("no se pudo cargar el generador de PDF. Revisa tu conexión")); };
      document.head.appendChild(s);
    });
    return cargando;
  }

  function logo() {
    return fetch("../../images/icons/Janssocialmedialogo.png").then(function (r) { return r.ok ? r.blob() : null; }).then(function (b) {
      return b && new Promise(function (ok) { var f = new FileReader(); f.onload = function () { ok(f.result); }; f.onerror = function () { ok(null); }; f.readAsDataURL(b); });
    }).catch(function () { return null; });
  }

  // La fuente del PDF no tiene emojis ni otros símbolos: se quitan para que no salgan como signos raros
  function limpio(t) { return String(t == null ? "" : t).replace(/[^\x20-\x7E\u00A1-\u00FF–—‘’“”•…€]/g, "").replace(/\s+/g, " ").trim(); }

  /** [{ nombre, n }] de mayor a menor. */
  function contar(nombres) {
    var m = {};
    nombres.forEach(function (x) { x = limpio(x); if (x) m[x] = (m[x] || 0) + 1; });
    return Object.keys(m).map(function (k) { return { nombre: k, n: m[k] }; }).sort(function (a, b) { return b.n - a.n || a.nombre.localeCompare(b.nombre); });
  }

  function corta(doc, t, ancho) {
    if (doc.getTextWidth(t) <= ancho) return t;
    while (t && doc.getTextWidth(t + "…") > ancho) t = t.slice(0, -1);
    return t.trim() + "…";
  }

  /** Gráfica de barras horizontales. */
  function barras(P, titulo, datos, color, unidad) {
    var doc = P.doc, total = datos.reduce(function (s, d) { return s + d.n; }, 0), top = datos.slice(0, 10), alto = 6.2;
    if (datos.length > 10) top.push({ nombre: "Otros (" + (datos.length - 10) + ")", n: datos.slice(10).reduce(function (s, d) { return s + d.n; }, 0), otros: true });
    P.ensure(8 + Math.max(1, top.length) * alto + 3);
    P.section(titulo);
    if (!total) { P.paragraph("Sin " + unidad + " en este año."); return; }
    var x = P.M + 62, max = Math.max.apply(null, top.map(function (d) { return d.n; })), ancho = P.W - P.M - 24 - x;
    top.forEach(function (d) {
      doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(40, 40, 40);
      doc.text(corta(doc, d.nombre, 57), x - 3, P.y + 1.2, { align: "right" });
      var c = d.otros ? [170, 170, 170] : color;
      doc.setFillColor(c[0], c[1], c[2]);
      doc.rect(x, P.y - 2, Math.max(0.8, ancho * d.n / max), 4.2, "F");
      doc.setFont("helvetica", "bold");
      doc.text(d.n + "  (" + Math.round(d.n / total * 100) + "%)", x + Math.max(0.8, ancho * d.n / max) + 2, P.y + 1.2);
      P.y += alto;
    });
    P.y += 2;
  }

  /** Tabla con encabezado repetido en cada hoja. cols: [título, ancho, alineación] */
  function tabla(P, cols, filas, pie) {
    var doc = P.doc, lh = 3.1;
    function celdas(vals, y) {
      var x = P.M;
      cols.forEach(function (c, i) {
        var der = c[2] === "right";
        doc.text(vals[i], der ? x + c[1] - 1 : x + 1, y, der ? { align: "right" } : undefined);
        x += c[1];
      });
    }
    function cabeza() {
      doc.setFillColor(199, 30, 95); doc.rect(P.M, P.y - 3.6, P.W - P.M * 2, 5.4, "F");
      doc.setFont("helvetica", "bold"); doc.setFontSize(7); doc.setTextColor(255, 255, 255);
      celdas(cols.map(function (c) { return c[0]; }), P.y);
      P.y += 5.6;
    }
    function fila(vals, fuerte) {
      doc.setFont("helvetica", fuerte ? "bold" : "normal"); doc.setFontSize(7);
      var partes = vals.map(function (v, i) { return doc.splitTextToSize(v === " " ? "" : limpio(v) || "-", cols[i][1] - 2); });
      var h = Math.max.apply(null, partes.map(function (p) { return p.length; })) * lh + 1.5, hojas = doc.getNumberOfPages();
      P.ensure(h);
      if (doc.getNumberOfPages() !== hojas) cabeza();
      doc.setFont("helvetica", fuerte ? "bold" : "normal"); doc.setFontSize(7); doc.setTextColor(40, 40, 40);
      celdas(partes, P.y);
      P.y += h;
      doc.setDrawColor(225, 225, 225); doc.setLineWidth(0.15);
      doc.line(P.M, P.y - 3.1, P.W - P.M, P.y - 3.1);
    }
    P.ensure(16);
    cabeza();
    filas.forEach(function (f) { fila(f); });
    if (pie) fila(pie, true);
    P.y += 4;
  }

  function crear(op) {
    C = window.JansContabilidad;
    var a = String(op.anio), hoy = C.hoy(), enCurso = hoy.slice(0, 4) === a, $ = C.money;
    var vs = op.ventas.filter(function (v) { return v.vendida && v.creada.slice(0, 4) === a; });
    var ps = op.pagos.filter(function (p) { return p.fecha.slice(0, 4) === a; });
    var sum = function (l, k) { return Math.round(l.reduce(function (s, x) { return s + x[k]; }, 0) * 100) / 100; };
    var tipo = function (t) { return ps.filter(function (p) { return p.concepto === t; }); };
    var dinero = function (v) { return op.errorPagos ? "No disponible" : $(v); };
    var empresa = {};
    try { empresa = JSON.parse(localStorage.getItem("jans_company") || "{}"); } catch (e) {}

    var P = window.JansPDF.create({ company: empresa, logo: op.logo, kind: "RESUMEN ANUAL", number: a, meta: ["Generado: " + C.dma(hoy), empresa.ruc ? "RUC: " + empresa.ruc + (empresa.dv ? "  DV: " + empresa.dv : "") : ""] });
    if (enCurso) P.banner("AÑO EN CURSO: DATOS HASTA EL " + C.dma(hoy), [180, 83, 9]);
    else P.banner("CIERRE DEL AÑO " + a, [199, 30, 95]);

    P.section("RESUMEN");
    P.twoCols(
      [["Ventas del año", String(vs.length)], ["Total vendido", $(sum(vs, "total"))], ["Pagado de esas ventas", $(sum(vs, "pagado"))], ["Pendiente por cobrar", $(sum(vs, "saldo"))]],
      [["Dinero recibido en el año", dinero(C.suma(ps))], ["   Abonos", dinero(C.suma(tipo("Abono")))], ["   Pagos totales", dinero(C.suma(tipo("Pago total")))], ["   Devoluciones / ajustes", dinero(C.suma(tipo("Devolución / ajuste")))]],
      { labelW: 42 });
    P.paragraph("Las ventas se cuentan en el año en que se hizo la reserva o cotización. El dinero recibido, en el año en que se pagó; puede incluir pagos de ventas de otros años o de ventas canceladas.", { size: 7 });

    barras(P, "PLANES MÁS VENDIDOS", contar(vs.map(function (v) { return v.planCorto; })), [199, 30, 95], "planes vendidos");
    barras(P, "SERVICIOS ADICIONALES MÁS VENDIDOS", contar([].concat.apply([], vs.map(function (v) { return v.extras.filter(function (e) { return !e.cargo; }).map(function (e) { return e.nombre; }); }))), [59, 130, 246], "servicios adicionales");

    P.ensure(84);
    P.section("POR MES");
    tabla(P, [["Mes", 48], ["Ventas", 30, "right"], ["Total vendido", 55, "right"], ["Dinero recibido", 55, "right"]].map(function (c, i) { return i === 3 ? [c[0], P.W - P.M * 2 - 133, c[2]] : c; }),
      C.MESES.map(function (m, i) {
        var k = a + "-" + String(i + 1).padStart(2, "0"), v = vs.filter(function (x) { return x.creada.slice(0, 7) === k; });
        return [m, String(v.length), $(sum(v, "total")), dinero(C.suma(ps.filter(function (x) { return x.fecha.slice(0, 7) === k; })))];
      }), ["Total", String(vs.length), $(sum(vs, "total")), dinero(C.suma(ps))]);

    P.ensure(24);
    P.section("LISTA DE VENTAS DEL AÑO (" + vs.length + ")");
    if (!vs.length) P.paragraph("No hay ventas registradas en este año.");
    else tabla(P, [["Fecha", 16.5], ["N.º", 15.5], ["Doc.", 13], ["Cliente", 33], ["Plan y adicionales", P.W - P.M * 2 - 146.5], ["Sesión", 16.5], ["Total", 18, "right"], ["Pagado", 18, "right"], ["Saldo", 16, "right"]],
      vs.map(function (v) {
        return [C.dma(v.creada), v.numero, v.factura ? "#" + v.factura : "", v.cliente, v.planCorto + (v.extras.length ? " + " + v.extras.map(function (e) { return e.nombre; }).join(", ") : ""), C.dma(v.sesion), $(v.total), $(v.pagado), v.completa ? "Pagado" : v.gratis ? "Gratis" : $(v.saldo)];
      }), ["Total", "", "", "", "", "", $(sum(vs, "total")), $(sum(vs, "pagado")), $(sum(vs, "saldo"))].map(function (x) { return x || " "; }));
    return P.save("Resumen anual " + a + (enCurso ? " (parcial)" : "") + ".pdf", "Jans Photograph", "Resumen anual " + a + " · documento de control interno");
  }

  window.JansCierre = {
    contar: contar,
    descargar: async function (op) {
      var r = await Promise.all([logo(), libreria()]);
      return crear(Object.assign({ logo: r[0] }, op));
    }
  };
})();
