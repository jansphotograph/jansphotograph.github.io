/*
 * jans-insumos.js — Descuenta del inventario lo que usa una reserva o cotización al entregarla.
 *
 *  JansInsumos.entregar(sb, { origen, id, detalle, plan, planInsumos, extras, soloSiExiste })
 *      Calcula los insumos del plan y de los extras, y los descuenta en Supabase.
 *  JansInsumos.devolver(sb, { origen, id, detalle })
 *      Devuelve al inventario lo que descontó esa entrega.
 *
 * Ambas devuelven { ok, texto, aviso }. Repetir la llamada no descuenta dos veces
 * (lo garantiza registrar_consumo, en supabase/9-insumos-automaticos.sql).
 * Si la reserva guardó los insumos de su plan (planInsumos), se usan esos aunque el plan se haya editado después.
 * Los insumos de cada plan se configuran en Catálogo → Planes Públicos ("plan_insumos").
 */
(function () {
  "use strict";

  var SUFIJO = /\s*\(\$([\d.,]+)\)\s*$/;

  function lista(r) { if (r.error) throw r.error; return r.data || []; }

  /** Entre varios con el mismo nombre, se queda con los del mismo precio (si hay alguno). */
  function porPrecio(cands, precio) {
    if (cands.length < 2 || !(precio >= 0)) return cands;
    var iguales = cands.filter(function (c) { return Math.abs((parseFloat(c.precio) || 0) - precio) < 0.005; });
    return iguales.length ? iguales : cands;
  }

  async function calcular(sb, op) {
    var r = await Promise.all([
      sb.from("planes_publicos").select("id,nombre,precio,categoria"),
      sb.from("categorias").select("slug,nombre"),
      sb.from("servicios_adicionales").select("nombre,precio,usa_insumo,insumos"),
      sb.from("config_sitio").select("valor").eq("clave", "plan_insumos").maybeSingle()
    ]);
    var planes = lista(r[0]), cats = lista(r[1]), servicios = lista(r[2]);
    if (r[3].error) throw r[3].error;
    var recetas = r[3].data ? JSON.parse(r[3].data.valor) || {} : {};
    var items = [], avisos = [], sinInsumos = [];

    function receta(p) { return (recetas[p.id] || []).filter(function (x) { return x.insumoId && x.unidades > 0; }); }
    function sumarPlan(cands, nombre) {
      var distintas = Array.from(new Set(cands.map(function (p) { return JSON.stringify(receta(p)); })));
      if (distintas.length > 1) {
        avisos.push("Hay varios planes «" + nombre + "» con insumos distintos y no sé cuál es: no se descontó.");
        return;
      }
      var rec = receta(cands[0]);
      if (rec.length) items.push.apply(items, rec); else sinInsumos.push(nombre);
    }

    var plan = String(op.plan || "").trim();
    var propios = (op.planInsumos || []).filter(function (x) { return x.insumoId && x.unidades > 0; });
    if (plan && propios.length) items.push.apply(items, propios);
    else if (plan) {
      var m = SUFIJO.exec(plan), nombre = plan.replace(SUFIJO, "").trim();
      var precio = m ? parseFloat(m[1].replace(",", "")) : parseFloat(op.planPrecio);
      var cands = planes.filter(function (p) { return p.nombre === nombre; });
      var porId = cands.filter(function (p) { return op.planId && p.id === op.planId; });
      cands = porId.length ? porId : porPrecio(cands, precio);
      if (cands.length) sumarPlan(cands, nombre);
      else if (!/^Cobertura de Evento/.test(nombre)) avisos.push("No encontré el plan «" + nombre + "» en el catálogo: no se descontaron sus insumos.");
    }

    (op.extras || []).forEach(function (e) {
      var n = String((e && (e.nombre || e.name)) || "").trim(), pr = parseFloat(e && (e.precio != null ? e.precio : e.price));
      if (!n) return;
      var s = porPrecio(servicios.filter(function (x) { return x.nombre === n; }), pr)[0];
      if (s) {
        if (s.usa_insumo) items.push.apply(items, (s.insumos || []).filter(function (x) { return x.insumoId && x.unidades > 0; }));
        return;
      }
      // Planes añadidos como extra: "Plan Básico (Retratos)"
      var pl = planes.filter(function (p) {
        var c = cats.find(function (x) { return x.slug === p.categoria; });
        return n === p.nombre || n === p.nombre + " (" + (c ? c.nombre : p.categoria) + ")";
      });
      if (pl.length) sumarPlan(porPrecio(pl, pr), n);
    });

    return {
      items: items.map(function (x) { return { insumoId: String(x.insumoId), unidades: Number(x.unidades) }; }),
      avisos: avisos, sinInsumos: sinInsumos
    };
  }

  async function registrar(sb, op, items) {
    var r = await sb.rpc("registrar_consumo", {
      p_origen: op.origen, p_origen_id: String(op.id), p_items: items,
      p_detalle: op.detalle || "", p_solo_si_existe: !!op.soloSiExiste
    });
    if (r.error) throw r.error;
    return Array.isArray(r.data) ? r.data : [];
  }

  function motivo(e) {
    var m = (e && e.message) || "";
    if (/registrar_consumo|function|schema cache/i.test(m)) return "falta ejecutar 9-insumos-automaticos.sql en Supabase";
    return m || "no hay conexión";
  }

  var JansInsumos = {
    entregar: async function (sb, op) {
      try {
        if (!sb) throw new Error("no hay conexión");
        var c = await calcular(sb, op);
        var mov = await registrar(sb, op, c.items);
        var hechos = mov.filter(function (x) { return !x.falta && x.descontado > 0; });
        var vueltos = mov.filter(function (x) { return !x.falta && x.descontado < 0; });
        var avisos = c.avisos.slice();
        if (mov.some(function (x) { return x.falta; })) avisos.push("Un insumo configurado ya no existe en el inventario. Revísalo en el plan o servicio.");
        mov.forEach(function (x) { if (!x.falta && x.quedan < 0) avisos.push("«" + x.nombre + "» quedó en " + x.quedan + ": se usó más de lo que había registrado."); });
        var partes = [];
        if (hechos.length) partes.push("Se descontó: " + hechos.map(function (x) { return x.descontado + " × " + x.nombre + " (quedan " + x.quedan + ")"; }).join(", "));
        if (vueltos.length) partes.push("Se devolvió: " + vueltos.map(function (x) { return -x.descontado + " × " + x.nombre; }).join(", "));
        if (!partes.length && !op.soloSiExiste && !avisos.length) partes.push(c.sinInsumos.length ? "«" + c.sinInsumos[0] + "» no tiene insumos configurados, no se descontó nada" : "No había insumos que descontar");
        return { ok: true, texto: partes.join(". "), aviso: avisos.join("\n") };
      } catch (e) {
        console.error("JansInsumos.entregar:", e);
        return { ok: false, texto: "", aviso: "No se actualizó el inventario: " + motivo(e) + "." };
      }
    },

    devolver: async function (sb, op) {
      try {
        if (!sb) throw new Error("no hay conexión");
        var mov = (await registrar(sb, op, null)).filter(function (x) { return !x.falta && x.descontado < 0; });
        return { ok: true, texto: mov.length ? "Se devolvió al inventario: " + mov.map(function (x) { return -x.descontado + " × " + x.nombre; }).join(", ") : "", aviso: "" };
      } catch (e) {
        console.error("JansInsumos.devolver:", e);
        return { ok: false, texto: "", aviso: "No se devolvieron los insumos al inventario: " + motivo(e) + "." };
      }
    }
  };

  window.JansInsumos = JansInsumos;
})();
