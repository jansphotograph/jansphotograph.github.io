/*
 * Horas que se bloquean alrededor de cada sesión. Lo usan Reservas, Cotizaciones, Calendario y Configuración.
 *
 *   JansBloqueo.cargar(sbClient)              → lee los valores predeterminados (Configuración → Bloqueo de horas)
 *   JansBloqueo.predeterminado("reservas")    → {antes, despues, unidad}
 *   JansBloqueo.horario(hora, duracion, m)    → {dia} o {ini, fin}: primera y última hora que el cliente no puede elegir
 *   JansBloqueo.montar(caja, {valor, sesion}) → dibuja los campos; devuelve {leer, refrescar}
 *
 * unidad: "horas", "minutos" o "dia" (día completo).
 */
(function () {
  "use strict";
  var CLAVE = "bloqueo_horario", LOCAL = "jans_bloqueo", FABRICA = { antes: 2, despues: 2, unidad: "horas" };
  var valores = {};
  try { valores = JSON.parse(localStorage.getItem(LOCAL) || "{}") || {}; } catch (e) {}

  function entero(v, defecto) { var n = parseInt(v, 10); return isNaN(n) || n < 0 ? defecto : Math.min(n, 1440); }
  function normal(m) {
    m = m || {};
    return { antes: entero(m.antes, 2), despues: entero(m.despues, 2), unidad: ["horas", "minutos", "dia"].indexOf(m.unidad) < 0 ? "horas" : m.unidad };
  }
  function predeterminado(tipo) { return normal(valores[tipo]); }
  function guardarLocal(v) { valores = v || {}; try { localStorage.setItem(LOCAL, JSON.stringify(valores)); } catch (e) {} }

  async function cargar(sb) {
    if (!sb) return false;
    try {
      var r = await sb.from("config_sitio").select("valor").eq("clave", CLAVE).maybeSingle();
      if (r.error) return false;
      var v = r.data && r.data.valor;
      guardarLocal(typeof v === "string" ? JSON.parse(v) : v || {});
      return true;
    } catch (e) { return false; }
  }

  /** "2:30 PM" o "14:30" → 14.5; null si no hay hora. */
  function horaNum(t) {
    var m = /^\s*(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([AP])?/i.exec(t == null ? "" : String(t));
    if (!m) return null;
    var h = +m[1];
    if (m[3]) h = h % 12 + (/p/i.test(m[3]) ? 12 : 0);
    return h > 23 ? null : h + (+m[2] || 0) / 60;
  }
  function texto(h) { h = Math.round(h); return (h % 12 || 12) + ":00 " + (h % 24 < 12 ? "AM" : "PM"); }

  function horario(hora, duracion, m) {
    m = normal(m);
    if (m.unidad === "dia") return { dia: true };
    var h = horaNum(hora), f = m.unidad === "minutos" ? 60 : 1;
    if (h == null) return null;
    return { ini: Math.max(0, Math.floor(h - m.antes / f)), fin: Math.min(23, Math.ceil(h + (duracion || 1) + m.despues / f) - 1) };
  }
  function explicar(x) {
    if (!x) return "Sin hora de sesión no se bloquea nada.";
    if (x.dia) return "Ese día nadie más podrá reservar.";
    return x.ini === x.fin ? "Tus clientes no podrán elegir las " + texto(x.ini) + "." : "Tus clientes no podrán elegir de " + texto(x.ini) + " a " + texto(x.fin) + ".";
  }

  function montar(caja, op) {
    var v = normal(op.valor);
    function opcion(k, t) { return '<option value="' + k + '"' + (v.unidad === k ? " selected" : "") + ">" + t + "</option>"; }
    caja.innerHTML =
      '<div class="field" style="margin-bottom:10px"><label>Cómo se mide</label><select data-b="unidad">' + opcion("horas", "Horas") + opcion("minutos", "Minutos") + opcion("dia", "Día completo") + "</select></div>" +
      '<div class="form-row" data-b="fila">' +
      '<div class="field" style="margin-bottom:0"><label data-b="t1"></label><input type="number" inputmode="numeric" data-b="antes" min="0" max="1440" step="1" value="' + v.antes + '" /></div>' +
      '<div class="field" style="margin-bottom:0"><label data-b="t2"></label><input type="number" inputmode="numeric" data-b="despues" min="0" max="1440" step="1" value="' + v.despues + '" /></div></div>' +
      '<div data-b="aviso" style="font-size:.8rem;color:#86efac;margin-top:10px;line-height:1.5"></div>';
    function q(k) { return caja.querySelector('[data-b="' + k + '"]'); }
    function leer() { return normal({ antes: q("antes").value, despues: q("despues").value, unidad: q("unidad").value }); }
    function refrescar() {
      var u = q("unidad").value, n = u === "minutos" ? "Minutos" : "Horas", s = op.sesion();
      q("fila").style.display = u === "dia" ? "none" : "";
      q("t1").textContent = n + " antes";
      q("t2").textContent = n + " después";
      var t = explicar(horario(s.hora, s.duracion, leer()));
      q("aviso").textContent = (s.prefijo || "") + t;
      if (op.alCambiar) op.alCambiar(t);
    }
    caja.oninput = caja.onchange = refrescar;
    refrescar();
    return { leer: leer, refrescar: refrescar };
  }

  window.JansBloqueo = { CLAVE: CLAVE, FABRICA: FABRICA, cargar: cargar, guardarLocal: guardarLocal, normal: normal, predeterminado: predeterminado, horario: horario, montar: montar };
})();
