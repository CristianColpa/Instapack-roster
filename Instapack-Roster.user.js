// ==UserScript==
// @name         Instapack · Rosterizar
// @namespace    instapack
// @version      4.6
// @updateURL    https://raw.githubusercontent.com/CristianColpa/Instapack-roster/main/Instapack-Roster.user.js
// @downloadURL  https://raw.githubusercontent.com/CristianColpa/Instapack-roster/main/Instapack-Roster.user.js
// @description  Añade un botón en Amazon Logistics (Programación de horarios) que rellena el roster del día: DMZ4 desde el Check Diario y VAD7 (VES3) y VAD4 desde el cuadrante semanal.
// @match        https://logistics.amazon.es/scheduling*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      docs.google.com
// @connect      *.googleusercontent.com
// @connect      script.google.com
// ==/UserScript==

/* =====================================================================
 *  Qué hace (botón naranja abajo a la izquierda en Programación de horarios)
 *  DMZ4: lee la pestaña del día del Check Diario mensual y rellena por servicio.
 *  VAD7 (VES3 en Amazon): lee la pestaña del día (DD/MM) del cuadrante semanal y reparte
 *    por horas de entrada (mañana / tarde / noche). Si a una hora le falta gente se sigue
 *    con los siguientes del cuadrante.
 *  VAD4: igual que VES3 pero con 4 ciclos (C1 mañana, C2 segunda vuelta, C3 tarde, C4 noche).
 *  Siempre enseña una vista previa. "Rellenar" solo rellena; "Rellenar y guardar" además
 *  pulsa GUARDAR en cada sección, previa confirmación.
 *  Enlaces: hoja central ENLACES, una sola fila por centro: "DMZ4 | enlace actual | enlace anterior" (Check Diario del mes)
 *    "VES3" y "VAD4 | enlace actual | enlace anterior" (cuadrante de la semana). Se actualizan solas cuando alguien pega el enlace
 *    del mes o la semana nuevos; necesita la fila ENLACE_URL.
 * ===================================================================== */

/* ---------------------------- LÓGICA PURA ---------------------------- */

function parseCSV(t) {
  var r = [], row = [], c = '', q = false;
  for (var i = 0; i < t.length; i++) {
    var ch = t[i];
    if (q) {
      if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; }
      else c += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(c); c = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(c); r.push(row); row = []; c = '';
    } else c += ch;
  }
  if (c !== '' || row.length) { row.push(c); r.push(row); }
  return r;
}

function norm(s) {
  return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
function tokens(s) {
  var t = norm(s).split(' ').filter(function (x) { return x && ['de', 'del', 'la', 'las', 'los', 'y'].indexOf(x) < 0; });
  // Amazon recorta apellidos largos ("AMELIA ROMERO ROM"): una palabra que es el inicio de otra del mismo nombre sobra
  return t.filter(function (x, i) { return !(x.length >= 3 && t.some(function (y, j) { return j !== i && y.length > x.length && y.indexOf(x) === 0; })); });
}
function lev(a, b) {
  var m = a.length, n = b.length, p = [], i, j;
  for (j = 0; j <= n; j++) p[j] = j;
  for (i = 1; i <= m; i++) {
    var prev = p[0]; p[0] = i;
    for (j = 1; j <= n; j++) {
      var tmp = p[j];
      p[j] = Math.min(p[j] + 1, p[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return p[n];
}
function tokIgual(a, b) {
  if (a === b) return true;
  var la = a.length, lb = b.length;
  // Amazon corta apellidos ("CALL" por "CALLEIRO"): vale si una es el inicio de la otra (mín. 4 letras)
  if (la >= 4 && lb >= 4 && (la < lb ? b.indexOf(a) === 0 : a.indexOf(b) === 0)) return true;
  if (la < 5 || lb < 5) return false;
  var d = la - lb;
  if (d > 1 || d < -1) return false;                     // con distancia <=1 (o 2 con mismas letras) no puede diferir más de 1 de largo
  if (d === 0) {
    var dif = 0;
    for (var i = 0; i < la; i++) if (a.charCodeAt(i) !== b.charCodeAt(i) && ++dif > 1) break;
    if (dif <= 1) return true;                           // una letra distinta
    return a.split('').sort().join('') === b.split('').sort().join('') && lev(a, b) <= 2;   // mismas letras en otro orden (Heidy/Heydi)
  }
  return lev(a, b) <= 1;                                 // una letra de más o de menos
}
// 0 = no coincide. Exige que TODAS las palabras del nombre más corto estén en el más largo.
function score(a, b) {
  if (!a.length || !b.length) return 0;
  var corto = a.length <= b.length ? a : b, largo = a.length <= b.length ? b : a;
  var usados = {}, exactos = 0, fallos = 0;
  for (var i = 0; i < corto.length; i++) {
    var ok = false;
    for (var j = 0; j < largo.length; j++) {
      if (!usados[j] && tokIgual(corto[i], largo[j])) { usados[j] = 1; ok = true; if (corto[i] === largo[j]) exactos++; break; }
    }
    if (!ok) fallos++;
  }
  if (fallos === 0) return corto.length * 10 + exactos + corto.length / largo.length;
  // un nombre de 4+ palabras puede tener una mal escrita (Angie / Angy)
  if (fallos === 1 && corto.length >= 4) return (corto.length - 1) * 10 + exactos / 10;
  return parcial(a, b);
}
// Coincidencia PARCIAL (no se asigna sola; se pide confirmar):  Check "ARNALDO ENRIQUE SOLANO" (nombre + 2º nombre + apellido)
// vs Amazon "Arnaldo Solano Rosero" (nombre + apellido + 2º apellido). Mismo nombre y los apellidos del final del Check
// son los primeros apellidos de Amazon.
var USAR_PARCIAL = false;
function parcial(a, b) {
  if (!USAR_PARCIAL || a.length < 3 || b.length < 3 || a[0] !== b[0]) return 0;
  for (var k = a.length - 2; k >= 1; k--) {
    if (b.length < k + 2) continue;
    var ok = true;
    for (var i = 0; i < k; i++) if (b[1 + i] !== a[a.length - k + i]) { ok = false; break; }
    if (ok) return (k + 1) * 10 - 5;
  }
  return 0;
}

// Secciones del Check Diario -> servicio de Amazon
var SECCIONES = {
  'standard': 'STD', 'nursery l1': 'STD', 'nursery l2': 'STD', 'nursery l3': 'STD',
  'swa commingled': 'SWA', 'low emission': 'LE',
  'ride along': 'ANY', 'ra': 'ANY'            // los formadores hacen ruta; servicio libre
};

// Reconoce el servicio por palabras clave: "STANDARD", "STANDARD PARCEL", "SWA COMMINGLED", "LOW EMISSION"...
function servDeTitulo(tit) {
  if (SECCIONES[tit]) return SECCIONES[tit];
  if (/low emission/.test(tit)) return 'LE';
  if (/swa|commingled/.test(tit)) return 'SWA';
  if (/^(standard|nursery)/.test(tit)) return 'STD';
  if (/^(ride along|ra\b)/.test(tit)) return 'ANY';
  return null;
}

function horaA12(txt) {                       // "11:00" / "11.00" / "11" -> "11:00 am"
  var m = String(txt || '').trim().match(/^(\d{1,2})[:.h](\d{2})$/);
  if (!m) return '';
  var h = +m[1], mm = m[2], suf = h >= 12 ? 'pm' : 'am';
  h = h % 12; if (h === 0) h = 12;
  return h + ':' + mm + ' ' + suf;
}

/** filas = CSV de la pestaña del día. Devuelve [{nombre, serv, hora}] en orden. */
function leerCheckDiario(filas) {
  var out = [], serv = null, colN = 3;
  filas.forEach(function (f) {
    var D = String(f[colN] || '').trim();
    var C = String(f[colN - 1] || '').trim();
    var rest = f.slice(colN + 1, colN + 5).join('').trim();
    var tit = norm(D);
    if (tit === 'nombre') return;                               // cabecera
    if (D && !/^\d+$/.test(C) && !rest) {                       // fila de título de sección
      if (/^control cuadrante/.test(tit)) serv = null;
      else serv = servDeTitulo(tit);
      return;
    }
    if (D && /^\d+$/.test(C) && serv) {                         // persona numerada
      out.push({ nombre: D, serv: serv, hora: horaA12(f[0]) });
    }
  });
  return out;
}

/** opcionesTxt: textos "NOMBRE +34… Centro (DMZ4) - …" */
function parseOpcion(o, prefRe) {
  var t = String(o.text);
  var nombre = /\s\+\d/.test(t) ? t.split(/\s\+\d/)[0].trim()
    : t.replace(/\s+\S+\s*\([^)]*\).*$/, '').trim();       // sin teléfono: "NOMBRE Madrid (VAD7) - Sub Same Day"
  return { value: o.value, nombre: nombre, toks: tokens(nombre), dmz4: (prefRe || /\(DMZ4\)/i).test(t), text: t };
}

var _cacheEmp = { ops: null, m: {} };
var ALIAS = {};   // norm(nombre del Check/cuadrante) -> value de Amazon, confirmado a mano en la vista previa
function emparejar(nombre, opciones) {
  if (_cacheEmp.ops !== opciones) _cacheEmp = { ops: opciones, m: {} };
  var k = norm(nombre);
  if (_cacheEmp.m[k]) return _cacheEmp.m[k];
  var r = null;
  if (ALIAS[k]) { var o = opciones.filter(function (x) { return x.value === ALIAS[k]; })[0]; if (o) r = { tipo: 'ok', o: o }; }
  if (!r) r = emparejar_(nombre, opciones);
  if (r.tipo === 'no') {                                     // ¿parecido con nombres/apellidos cambiados de sitio?
    USAR_PARCIAL = true;
    try { var p = emparejar_(nombre, opciones); if (p.tipo === 'ok') r = { tipo: 'parcial', o: p.o }; } finally { USAR_PARCIAL = false; }
  }
  return (_cacheEmp.m[k] = r);
}
function emparejar_(nombre, opciones) {
  var t = tokens(nombre), cands = [];
  opciones.forEach(function (o) { var s = score(t, o.toks); if (s > 0) cands.push({ o: o, s: s + (o.dmz4 ? 0.5 : 0) }); });
  if (!cands.length) return { tipo: 'no' };
  cands.sort(function (a, b) { return b.s - a.s; });
  if (cands.length > 1 && cands[0].s === cands[1].s) return { tipo: 'amb', posibles: cands.filter(function (c) { return c.s === cands[0].s; }).map(function (c) { return c.o.nombre; }) };
  return { tipo: 'ok', o: cands[0].o };
}

/**
 * personas: [{nombre, serv, hora}]   slots: [{idx, serv, hora, ocupado}]   opciones: parseOpcion[]
 * yaAsignados: {value:1} de gente que ya está puesta en algún desplegable.
 */
function planificar(personas, slots, opciones, yaAsignados) {
  var res = { asig: [], sinMatch: [], ambiguos: [], posibles: [], sinSlot: [], ya: [], resumen: {} };
  var usadoValor = Object.assign({}, yaAsignados || {});
  var libres = slots.filter(function (s) { return !s.ocupado; });
  var cogidos = {};

  function tomar(serv, hora) {
    var l = libres.filter(function (s) { return !cogidos[s.idx] && (serv === 'ANY' || s.serv === serv); });
    var s = hora ? l.filter(function (x) { return x.hora === hora; })[0] : null;
    s = s || l[0];
    if (s) cogidos[s.idx] = 1;
    return s || null;
  }

  var emp = personas.map(function (p) { return { p: p, m: emparejar(p.nombre, opciones) }; });
  // primero los servicios concretos y al final los "ANY" (formadores)
  var orden = emp.filter(function (e) { return e.p.serv !== 'ANY'; }).concat(emp.filter(function (e) { return e.p.serv === 'ANY'; }));
  orden.forEach(function (e) {
    if (e.m.tipo === 'parcial') { res.posibles.push({ nombre: e.p.nombre, o: e.m.o }); res.sinMatch.push(e.p.nombre); return; }
    if (e.m.tipo === 'no') { res.sinMatch.push(e.p.nombre); return; }
    if (e.m.tipo === 'amb') { res.ambiguos.push({ nombre: e.p.nombre, posibles: e.m.posibles }); return; }
    if (usadoValor[e.m.o.value]) { res.ya.push(e.p.nombre); return; }
    var s = tomar(e.p.serv, e.p.hora);
    if (!s) { res.sinSlot.push(e.p.nombre + ' (' + e.p.serv + ')'); return; }
    usadoValor[e.m.o.value] = 1;
    res.asig.push({ idx: s.idx, serv: s.serv, hora: s.hora, nombre: e.p.nombre, value: e.m.o.value, amazon: e.m.o.nombre });
  });
  ['STD', 'SWA', 'LE'].forEach(function (k) {
    var tot = slots.filter(function (s) { return s.serv === k; }).length;
    var oc = slots.filter(function (s) { return s.serv === k && s.ocupado; }).length;
    var nuevas = res.asig.filter(function (a) { return a.serv === k; }).length;
    res.resumen[k] = { rutas: tot, yaPuestas: oc, nuevas: nuevas, faltan: tot - oc - nuevas };
  });
  return res;
}


/* ===== Modo "por horas" (VAD7 / VES3): cuadrante semanal, sin servicios, solo horas de entrada ===== */

function minDe24(txt) {                       // "07:00" / "7:00" -> 420
  var m = String(txt || '').trim().match(/^(\d{1,2})[:.h](\d{2})$/);
  return m ? (+m[1]) * 60 + (+m[2]) : null;
}
function minDe12(txt) {                       // "7:30 pm" -> 1170
  var m = String(txt || '').match(/(\d{1,2}):(\d{2})\s*([ap])m/i);
  if (!m) return null;
  var h = (+m[1]) % 12; if (m[3].toLowerCase() === 'p') h += 12;
  return h * 60 + (+m[2]);
}
function bloqueDeMin(m) { return m < 720 ? 'M' : m < 1080 ? 'T' : 'N'; }   // mañana / tarde / noche
// VAD4: 4 ciclos. C1 hasta 10:29, C2 hasta 13:59, C3 hasta 17:59, C4 el resto.
function cicloDeMin(m) { return m < 630 ? 'C1' : m < 840 ? 'C2' : m < 1080 ? 'C3' : 'C4'; }
var NOMBRES_BLQ = { M: 'Mañana', T: 'Tarde', N: 'Noche', C1: 'Ciclo 1', C2: 'Ciclo 2', C3: 'Ciclo 3', C4: 'Ciclo 4' };
// Columnas del cuadrante (0 = A). VES3: mañana C/E, tarde I/K, noche L/N (F-H es el turno intermedio, no se rosteriza).
var COLS_VES3 = [{ blk: 'M', h: 2, n: 4 }, { blk: 'T', h: 8, n: 10 }, { blk: 'N', h: 11, n: 13 }];
// VAD4: C1 C/E, C2 F/H, C3 I/K, C4 L/N.
var COLS_VAD4 = [{ blk: 'C1', h: 2, n: 4 }, { blk: 'C2', h: 5, n: 7 }, { blk: 'C3', h: 8, n: 10 }, { blk: 'C4', h: 11, n: 13 }];

/** Cuadrante semanal: filas FU1..FUn. Mañana: hora col C, nombre col E. Tarde: hora I, nombre K. Noche: hora L, nombre N. */
function leerCuadrante(filas, cols) {
  var BLQ = cols || COLS_VES3;
  var out = [];
  filas.forEach(function (f) {
    if (!/^FU\s*\d+$/i.test(String(f[1] || '').trim())) return;   // "FU1" o "FU 1"
    BLQ.forEach(function (b) {
      var nombre = String(f[b.n] || '').trim();
      if (!tokens(nombre).length) return;                       // vacía o solo adornos (festivos: "■ ■ ■")
      var h = String(f[b.h] || '').trim();
      out.push({ nombre: nombre, blk: b.blk, hora: horaA12(h), min: minDe24(h) });
    });
  });
  return out;
}

// Para una ruta de la hora "min": primero alguien con esa misma hora de entrada; si no queda,
// el siguiente (el de entrada más cercana DESPUÉS); y si ya no queda nadie después, el sobrante más cercano de antes.
function elegirPersona(pool, min) {
  var exacto = null, despues = null, antes = null;
  pool.forEach(function (c) {
    if (c.usado) return;
    if (c.min === min) { if (!exacto) exacto = c; }
    else if (c.min > min) { if (!despues || c.min < despues.min) despues = c; }
    else { if (!antes || c.min > antes.min) antes = c; }
  });
  return exacto || despues || antes;
}

/**
 * personas: leerCuadrante()   slots: [{idx, hora, min, blk, ocupado, valor}]   opciones: parseOpcion[]
 * Cada bloque (mañana/tarde/noche) se reparte por separado: una misma persona puede estar en tarde y en noche.
 */
function planificarHoras(personas, slots, opciones, excluir, bloques) {
  excluir = excluir || {};
  var res = { asig: [], sinMatch: [], ambiguos: [], posibles: [], sinSlot: [], ya: [], yaV: [], dup: [], rechazados: [] };
  (bloques || ['M', 'T', 'N']).forEach(function (blk) {
    var sl = slots.filter(function (s) { return s.blk === blk; });
    var ocupados = {};
    sl.forEach(function (s) { if (s.ocupado) ocupados[s.valor] = 1; });
    var libres = sl.filter(function (s) { return !s.ocupado; }).sort(function (a, b) { return a.min - b.min || a.idx - b.idx; });
    var pool = [], vistos = {};
    personas.filter(function (p) { return p.blk === blk; }).forEach(function (p) {
      var m = emparejar(p.nombre, opciones);
      if (m.tipo === 'parcial') { if (!res.posibles.some(function (x) { return x.nombre === p.nombre; })) res.posibles.push({ nombre: p.nombre, o: m.o }); res.sinMatch.push(p.nombre + ' (' + NOMBRES_BLQ[blk] + ')'); return; }
      if (m.tipo === 'no') { res.sinMatch.push(p.nombre + ' (' + NOMBRES_BLQ[blk] + ')'); return; }
      if (m.tipo === 'amb') { res.ambiguos.push({ nombre: p.nombre, blk: blk, posibles: m.posibles }); return; }
      var v = m.o.value;
      if (ocupados[v]) { res.ya.push(p.nombre + ' (' + NOMBRES_BLQ[blk] + ')'); res.yaV.push({ nombre: p.nombre, blk: blk, value: v }); return; }
      if (vistos[v]) { res.dup.push(p.nombre + ' (' + NOMBRES_BLQ[blk] + ')'); return; }
      vistos[v] = 1;
      if (excluir[blk + '|' + v]) { res.rechazados.push(p.nombre + ' (' + NOMBRES_BLQ[blk] + ')'); return; }   // Amazon ya lo rechazó en esta franja (horas)
      pool.push({ p: p, o: m.o, orden: pool.length, min: p.min == null ? 99999 : p.min, usado: false });
    });
    // En orden: las rutas de cada hora se llenan con la gente del cuadrante de arriba abajo (por hora de entrada).
    // Si a una hora sobra gente, pasa a la siguiente hora; los que se quedan sin ruta son siempre los últimos.
    var cola = pool.slice().sort(function (x, y) { return x.min - y.min || x.orden - y.orden; });
    libres.forEach(function (s, k) {
      var c = cola[k];
      if (!c) return;
      c.usado = true;
      res.asig.push({ idx: s.idx, blk: blk, hora: s.hora, min: s.min, nombre: c.p.nombre, value: c.o.value, amazon: c.o.nombre,
        desde: c.p.hora, movido: c.min !== s.min });
    });
    pool.forEach(function (c) { if (!c.usado) res.sinSlot.push(c.p.nombre + ' (' + (c.p.hora || 'sin hora') + ', ' + NOMBRES_BLQ[blk] + ')'); });
  });
  return res;
}

if (typeof module !== 'undefined') {
  module.exports = { setAlias: function (a) { ALIAS = a || {}; }, parseCSV: parseCSV, leerCheckDiario: leerCheckDiario, parseOpcion: parseOpcion, planificar: planificar, emparejar: emparejar,
    leerCuadrante: leerCuadrante, planificarHoras: planificarHoras, minDe12: minDe12, minDe24: minDe24, bloqueDeMin: bloqueDeMin, cicloDeMin: cicloDeMin, COLS_VAD4: COLS_VAD4 };
}

/* ------------------------------ INTERFAZ ------------------------------ */

(function () {
  if (typeof window === 'undefined' || typeof GM_xmlhttpRequest === 'undefined') return;

  var NOMBRES_SERV = { STD: 'Standard', SWA: 'SWA Commingled', LE: 'Low Emission' };
  try { ALIAS = JSON.parse(GM_getValue('alias', '') || '{}') || {}; } catch (e) { ALIAS = {}; }

  // Bloque de la vista previa: nombres que se parecen pero no son idénticos -> el jefe de tráfico confirma con una casilla.
  // Lo confirmado se recuerda en este navegador (siguientes días ya sale solo).
  function htmlPosibles(plan) {
    if (!plan.posibles || !plan.posibles.length) return '';
    return '<div style="border:2px solid #b06000;border-radius:6px;padding:6px 10px;margin:6px 0"><b class="ip-aviso">¿Es la misma persona? (' + plan.posibles.length + ')</b> Marca solo los que estés seguro:<br>' +
      plan.posibles.map(function (x, i) { return '<label><input type="checkbox" class="ip-pos" data-i="' + i + '"> ' + esc(x.nombre) + ' &nbsp;→&nbsp; <b>' + esc(x.o.nombre) + '</b></label>'; }).join('<br>') +
      '<br><button class="ip-sec" id="ip-posok" style="margin-top:6px">Confirmar marcados y recalcular</button></div>';
  }
  function activarPosibles(plan) {
    var b = document.getElementById('ip-posok'); if (!b) return;
    b.onclick = function () {
      var n = 0;
      Array.prototype.forEach.call(document.querySelectorAll('.ip-pos'), function (c) {
        if (!c.checked) return; var x = plan.posibles[+c.getAttribute('data-i')]; ALIAS[norm(x.nombre)] = x.o.value; n++;
      });
      if (!n) { alert('No has marcado ninguno.'); return; }
      GM_setValue('alias', JSON.stringify(ALIAS));
      _cacheEmp = { ops: null, m: {} };
      abrir();
    };
  }

  // Estaciones: se reconocen por el serviceAreaId de la URL.
  //  - 'servicios': DMZ4, roster por servicio (Standard / SWA / Low Emission) desde el Check Diario mensual.
  //  - 'horas':     VAD7 (VES3 en Amazon), roster por hora de entrada desde el cuadrante semanal.
  var ESTACIONES = {
    '2215889f-5271-48e8-ab0d-6d56fdb3cb7f': { codigo: 'DMZ4', modo: 'servicios', pref: /\(DMZ4\)/i },
    '2b6b4492-45a9-43f1-89f1-9e41e0562aab': { codigo: 'VES3', nombre: 'VAD7 (VES3 en Amazon)', modo: 'horas', pref: /\((VAD7|VES3)\)/i,
      cols: COLS_VES3, bloques: ['M', 'T', 'N'], blq: bloqueDeMin, marcar: true },
    // VAD4: 4 ciclos; los conductores vienen de VAD4, VAD7, VAD5 (rush) y Amazon Logistics (28823).
    'c6fe4829-db7c-451d-af2d-ab485ac9052f': { codigo: 'VAD4', nombre: 'VAD4', modo: 'horas', pref: /\((VAD4|VAD7|VAD5|VES3|28823)\)/i,
      cols: COLS_VAD4, bloques: ['C1', 'C2', 'C3', 'C4'], blq: cicloDeMin, marcar: true, anotar: 'abajo' }
  };
  function estacion() {
    return ESTACIONES[new URLSearchParams(location.search).get('serviceAreaId')] || null;
  }
  function fechaPagina() {
    var m = (new URLSearchParams(location.search).get('date') || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? { aa: m[1], mm: m[2], dd: m[3] } : null;
  }

  function gmGet(url) {
    return new Promise(function (ok, ko) {
      GM_xmlhttpRequest({
        method: 'GET', url: url, anonymous: false,
        onload: function (r) { r.status >= 200 && r.status < 300 ? ok(r.responseText) : ko(new Error('Google respondió ' + r.status)); },
        onerror: function () { ko(new Error('No se pudo conectar con Google Sheets.')); }
      });
    });
  }

  var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

  // Mes de la fecha de la página (2026-12-16 -> "2026-12"). Cada mes tiene su propio Check Diario.
  function mesDeLaPagina() {
    var d = new URLSearchParams(location.search).get('date');
    var m = d && d.match(/^(\d{4})-(\d{2})-\d{2}$/);
    return m ? { clave: m[1] + '-' + m[2], texto: MESES[+m[2] - 1] + ' ' + m[1] } : null;
  }

  function pedirEnlace(forzar) {
    var mes = mesDeLaPagina();
    if (!mes) return '';
    var guardado = GM_getValue('checkDiario_' + mes.clave, '');
    if (guardado && !forzar) return guardado;
    var txt = prompt('Pega el enlace del Check Diario de ' + mes.texto + ' (Google Sheets).\nSolo te lo pediré una vez al mes:', '');
    if (!txt) return '';
    var m = txt.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (!m) { alert('Ese enlace no parece de Google Sheets.'); return ''; }
    GM_setValue('checkDiario_' + mes.clave, m[1]);
    return m[1];
  }
  // Hoja central con el enlace de cada mes o semana (una fila por centro). Así nadie tiene que pegar nada.
  var HOJA_ENLACES = '1-TEZz1wbG_-RPIWgIxYVzuDEkoO4LXmXTzBxIETVM8M';

  GM_registerMenuCommand('Cambiar enlace del Check Diario (mes de esta página)', function () { pedirEnlace(true); });

  function pestanaDeLaPagina() {
    var d = new URLSearchParams(location.search).get('date');       // 2026-12-16
    var m = d && d.match(/^\d{4}-(\d{2})-(\d{2})$/);
    return m ? m[2] + '.' + m[1] : null;
  }

  // "01/01", "1/1", "1.1" -> "1-1" (día-mes), para que dé igual cómo esté escrita la pestaña.
  function claveDia(t) {
    var m = String(t).trim().match(/^0?(\d{1,2})\s*[.\/-]\s*0?(\d{1,2})$/);
    return m ? m[1] + '-' + m[2] : null;
  }
  // Nombres reales de las pestañas visibles de un libro (null si no se pueden leer).
  async function nombresPestanas(id) {
    try {
      var h = await gmGet('https://docs.google.com/spreadsheets/d/' + id + '/htmlview'), out = [], re = /items\.push\(\{\s*name:\s*"((?:[^"\\]|\\.)*)"/g, m;
      while ((m = re.exec(h))) out.push(m[1].replace(/\\x([0-9a-f]{2})/gi, function (_, x) { return String.fromCharCode(parseInt(x, 16)); }).replace(/\\(.)/g, '$1'));
      return out.length ? out : null;
    } catch (e) { return null; }
  }

  var pestanaReal = '';   // nombre exacto de la última pestaña leída ("1/1" aunque se pidiera "01/01")
  async function bajarPestana(id, pestana) {
    var base = 'https://docs.google.com/spreadsheets/d/' + id + '/gviz/tq?tqx=out:csv&headers=0&sheet=';
    var nombres = await nombresPestanas(id), k = claveDia(pestana);
    var real = (nombres || []).filter(function (n) { return n === pestana; })[0] ||
      (nombres || []).filter(function (n) { return k && claveDia(n) === k; })[0];
    var txt = await gmGet(base + encodeURIComponent(real || pestana));
    if (/<html|<!DOCTYPE/i.test(txt.slice(0, 200))) throw new Error('Google pide iniciar sesión o no tienes acceso a la hoja. Ábrela en otra pestaña con tu cuenta y vuelve a probar.');
    // Si se pide una pestaña que no existe, Google devuelve la PRIMERA del libro sin avisar. Solo hace falta esta
    // comprobación cuando la pestaña no está en la lista (si está y es la primera, saldría igual que la falsa).
    if (!real) {
      var falsa = await gmGet(base + encodeURIComponent('zz_no_existe_' + Date.now()));
      if (falsa === txt) throw new Error('No existe la pestaña ' + pestana + ' en esa hoja. ¿Está creada la plantilla de ese día? ¿Es el enlace correcto?');
    }
    pestanaReal = real || pestana;
    return txt;
  }

  // Texto de una fila sin el contenido del <select> (cada desplegable lleva ~1500 opciones y leerlas con textContent bloquea la página).
  function textoSinSelect(el) {
    var t = '', w = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        if (n.nodeType === 1) return (n.tagName === 'SELECT' || (n.className && /chosen-drop/.test(n.className))) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    while (w.nextNode()) t += w.currentNode.nodeValue + ' ';
    return t;
  }

  function leerPagina(pref, blq) {
    blq = blq || bloqueDeMin;
    var sels = Array.prototype.slice.call(document.querySelectorAll('select.selectAssociate'));
    var slots = [], opciones = null, ya = {};
    sels.forEach(function (s, i) {
      var sec = s.closest('.rosterSection'), titulo = '';
      for (var e = sec, k = 0; e && k < 8; e = e.parentElement, k++) {
        var h = e.previousElementSibling && e.previousElementSibling.querySelector && e.previousElementSibling.querySelector('.rowHeader');
        if (h) { titulo = h.textContent; break; }
      }
      var fila = s.closest('.associate') || s.parentElement.parentElement.parentElement;
      var hora = (textoSinSelect(fila).match(/\d{1,2}:\d{2}\s*[ap]m/i) || [''])[0].toLowerCase().replace(/\s+/, ' ');
      var serv = /low emission/i.test(titulo) ? 'LE' : /swa|commingled/i.test(titulo) ? 'SWA' : 'STD';
      if (s.value) ya[s.value] = 1;
      var mn = minDe12(hora);
      slots.push({ idx: i, serv: serv, hora: hora, ocupado: !!s.value, valor: s.value, min: mn, blk: mn == null ? '?' : blq(mn) });
      if (!opciones) opciones = Array.prototype.slice.call(s.options).filter(function (o) { return o.value; })
        .map(function (o) { return parseOpcion({ value: o.value, text: o.text }, pref); });
    });
    return { sels: sels, slots: slots, opciones: opciones || [], ya: ya };
  }

  /* ---------- panel ---------- */
  var estilo = document.createElement('style');
  estilo.textContent =
    '#ip-btn{position:fixed;left:14px;bottom:14px;z-index:99999;background:#ff9900;color:#111;border:0;border-radius:6px;padding:10px 14px;font:bold 13px Arial;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.3)}' +
    '#ip-fondo{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:100000;display:flex;align-items:center;justify-content:center}' +
    '#ip-caja{background:#fff;color:#222;font:13px Arial;width:680px;max-width:94vw;max-height:88vh;overflow:auto;border-radius:8px;padding:16px 18px}' +
    '#ip-caja h3{margin:0 0 6px} #ip-caja table{border-collapse:collapse;width:100%;margin:4px 0 10px} #ip-caja td,#ip-caja th{border:1px solid #ddd;padding:3px 6px;text-align:left}' +
    '#ip-caja button{font:13px Arial;padding:8px 14px;margin-right:6px;border:0;border-radius:4px;cursor:pointer}' +
    '#ip-btn2{position:fixed;left:14px;bottom:60px;z-index:99999;background:#fff;color:#c5221f;border:2px solid #c5221f;border-radius:6px;padding:8px 12px;font:bold 12px Arial;cursor:pointer}' +
    '.ip-rojo{background:#c5221f;color:#fff}.ip-go{background:#188038;color:#fff}.ip-sec{background:#eee}.ip-mal{color:#c5221f}.ip-aviso{color:#b06000}.ip-ok{color:#188038}';
  document.head.appendChild(estilo);

  var btn = document.createElement('button');
  btn.id = 'ip-btn'; btn.textContent = '🧭 ROSTERIZAR';
  btn.onclick = abrir;
  document.body.appendChild(btn);
  var btn2 = document.createElement('button');
  btn2.id = 'ip-btn2'; btn2.textContent = '🗑 Vaciar roster del día';
  btn2.onclick = vaciar;
  document.body.appendChild(btn2);
  if (estacion() && estacion().modo === 'horas' && estacion().marcar) {
    var btn4 = document.createElement('button');
    btn4.id = 'ip-btn4'; btn4.textContent = '🧹 Limpiar anotaciones del cuadrante';
    btn4.style.cssText = 'position:fixed;left:14px;bottom:100px;z-index:99999;background:#fff;color:#232f3e;border:2px solid #232f3e;border-radius:6px;padding:8px 12px;font:bold 12px Arial;cursor:pointer';
    btn4.onclick = function () { limpiarCuadrante(true); };
    document.body.appendChild(btn4);
  }

  // Chrome frena los temporizadores de las pestañas en segundo plano (hasta 1 vez por minuto): si el jefe de tráfico
  // cambia de pestaña, 14 secciones pueden tardar 20+ minutos. Un Worker no sufre ese freno; si no se puede crear, setTimeout.
  var relojW = null, relojN = 0, relojCb = {};
  try {
    relojW = new Worker(URL.createObjectURL(new Blob(['onmessage=function(e){setTimeout(function(){postMessage(e.data.id)},e.data.ms)}'], { type: 'text/javascript' })));
    relojW.onmessage = function (e) { var f = relojCb[e.data]; delete relojCb[e.data]; if (f) f(); };
  } catch (e) { relojW = null; }
  function esperar(ms) {
    return new Promise(function (ok) {
      if (!relojW) { setTimeout(ok, ms); return; }
      var id = ++relojN; relojCb[id] = ok;
      try { relojW.postMessage({ id: id, ms: ms }); } catch (e) { delete relojCb[id]; setTimeout(ok, ms); }
    });
  }
  // El botón GUARDAR (a.typeFive dentro de .rosterUpdateButtons) del servicio al que pertenece un desplegable.
  function botonGuardar(sel) {
    for (var e = sel, k = 0; e && k < 16; e = e.parentElement, k++) {
      var b = e.querySelector('.rosterUpdateButtons a.typeFive');
      if (b) return b;
    }
    return null;
  }
  function contadores() {
    var lineas = [], inc = [], n = 0, tc = 0, ta = 0;
    Array.prototype.forEach.call(document.querySelectorAll('.rowHeader'), function (h) {
      var t = (h.parentElement.textContent || '').replace(/\s+/g, ' ');
      var m = t.match(/(\d+) Confirmado\s+(\d+) Asignada/), nom = (h.textContent || '').trim().split(' - ')[0].slice(0, 40);
      if (!m || !nom) return;
      n++; tc += +m[1]; ta += +m[2];
      lineas.push(nom + ': ' + m[0]);
      if (+m[2] < +m[1]) inc.push(nom + ' (sección ' + n + '): ' + m[2] + ' de ' + m[1]);
    });
    if (n <= 6) return lineas;
    return ['Total: ' + ta + ' de ' + tc + ' rutas asignadas'].concat(inc.slice(0, 10));
  }
  function cerrar() { var f = document.getElementById('ip-fondo'); if (f) f.remove(); }
  function caja(html) {
    cerrar();
    var f = document.createElement('div'); f.id = 'ip-fondo';
    f.innerHTML = '<div id="ip-caja">' + html + '</div>';
    document.body.appendChild(f);
    return f;
  }
  function esc(s) { return String(s).replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); }

  async function abrir() {
    var est = estacion();
    if (!est) { caja('<h3>Rosterizar</h3><p class="ip-mal">Esta estación todavía no está configurada en el script (serviceAreaId desconocido). Avisa a Cristian.</p><button class="ip-sec" id="ip-c">Cerrar</button>'); document.getElementById('ip-c').onclick = cerrar; return; }
    if (est.modo === 'horas') return abrirHoras(est);
    var pestana = pestanaDeLaPagina();
    if (!pestana) { caja('<h3>Rosterizar</h3><p class="ip-mal">No encuentro la fecha en la página.</p><button class="ip-sec" onclick="document.getElementById(\'ip-fondo\').remove()">Cerrar</button>'); return; }
    caja('<h3>Rosterizar ' + pestana + '</h3><p>Leyendo el Check Diario…</p>');
    try {
      var csv = await bajarCheck(est, pestana);
      var personas = leerCheckDiario(parseCSV(csv));
      var pag = leerPagina(est.pref);
      if (!pag.slots.length) throw new Error('No veo desplegables de asociados. Espera a que cargue la página y pulsa otra vez.');
      var plan = planificar(personas, pag.slots, pag.opciones, pag.ya);
      pintar(est, pestana, personas, pag, plan);
    } catch (e) {
      caja('<h3>Rosterizar ' + pestana + '</h3><p class="ip-mal">' + esc(e.message) + '</p><button class="ip-sec" id="ip-c">Cerrar</button> <button class="ip-sec" id="ip-l">Cambiar enlace del Check Diario</button>');
      document.getElementById('ip-c').onclick = cerrar;
      document.getElementById('ip-l').onclick = function () { if (pedirEnlace(true)) abrir(); };
    }
  }


  /* ---------- modo por horas (VAD7 / VES3) ---------- */

  // Enlaces del centro (cuadrante semanal o Check Diario mensual): en la hoja central, fila "VES3 | enlace actual | enlace anterior".
  var idsCentral = null, cfgEnlace = {}, avisoEnlace = '';   // null = no se ha podido leer la hoja central
  async function candidatosCuadrante(est) {
    var ids = [];
    idsCentral = null; cfgEnlace = {}; avisoEnlace = '';
    var mes = est.modo === 'servicios' ? mesDeLaPagina() : null, delMes = [];
    try {
      var txt = await gmGet('https://docs.google.com/spreadsheets/d/' + HOJA_ENLACES + '/gviz/tq?tqx=out:csv&headers=0');
      if (!/<html|<!DOCTYPE/i.test(txt.slice(0, 200))) {
        parseCSV(txt).forEach(function (f) {
          var k = String(f[0] || '').trim().toUpperCase();
          if (k === 'ENLACE_URL' || k === 'MARCAR_TOKEN') cfgEnlace[k] = String(f[1] || '').trim();
          if (mes && k === mes.clave) {                        // fila propia de un mes ("2026-12 | enlace"): esa manda
            var mm = String(f[1] || '').match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
            if (mm) delMes.push(mm[1]);
          }
          if (k !== est.codigo) return;
          [f[2], f[1]].forEach(function (c) {                  // anterior y actual; luego se invierte: primero el actual
            var m = String(c || '').match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
            if (m) ids.push(m[1]);
          });
        });
        ids = delMes.concat(ids.reverse());
        idsCentral = ids.slice();
      }
    } catch (e) { /* sin hoja central: se usa el enlace guardado o se pide */ }
    var g = GM_getValue(mes ? 'checkDiario_' + mes.clave : 'cuadrante_' + est.codigo, '');
    if (g && ids.indexOf(g) < 0) ids.push(g);
    return ids;
  }

  // Guarda en la línea del centro de la hoja central el cuadrante que acaba de funcionar, para que nadie más tenga que pegarlo.
  // Solo con días de hoy en adelante: consultar una semana pasada no debe cambiar el enlace de todos.
  async function compartirEnlace(est, id) {
    var f = fechaPagina();
    if (!idsCentral || idsCentral.indexOf(id) >= 0 || !f || (f.aa + '-' + f.mm + '-' + f.dd) < hoyISO()) return '';
    if (!cfgEnlace.ENLACE_URL) return 'El enlace se ha guardado solo en este navegador: falta la fila ENLACE_URL en la hoja de enlaces.';
    var r = await new Promise(function (ok) {
      GM_xmlhttpRequest({
        method: 'POST', url: cfgEnlace.ENLACE_URL, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, anonymous: true, timeout: 20000,
        data: JSON.stringify({ token: cfgEnlace.MARCAR_TOKEN || '', centro: est.codigo, libro: id }),
        onload: function (x) { try { ok(JSON.parse(x.responseText)); } catch (e) { ok({ error: 'respuesta no válida del script de Google' }); } },
        onerror: function () { ok({ error: 'sin conexión con el script de Google' }); },
        ontimeout: function () { ok({ error: 'el script de Google no responde' }); }
      });
    });
    return r.ok ? 'Enlace actualizado en la hoja de enlaces para todo el equipo.' : 'El enlace se ha guardado solo en este navegador (' + (r.error || 'error') + ').';
  }

  // DMZ4: baja la pestaña del día del Check Diario. Si ningún libro conocido es el de ese mes, pide el enlace (una vez) y lo comparte.
  async function bajarCheck(est, pestana) {
    var ids = await candidatosCuadrante(est), mesP = claveDia(pestana).split('-')[1], ultimo = null, sinAcceso = null;
    for (var i = 0; i < ids.length; i++) {
      try { var csv = await bajarPestana(ids[i], pestana); avisoEnlace = await compartirEnlace(est, ids[i]); return csv; }
      catch (e) {
        ultimo = e;
        if (/iniciar sesi|respondió 40[13]/.test(e.message)) { sinAcceso = sinAcceso || e; continue; }
        // El libro es el de este mes pero aún no está creado el día: pedir otro enlace no arreglaría nada.
        var nombres = await nombresPestanas(ids[i]) || [];
        if (nombres.some(function (n) { var k = claveDia(n); return k && k.split('-')[1] === mesP; })) throw e;
      }
    }
    if (sinAcceso) throw new Error('Tu cuenta de Google no tiene acceso al Check Diario de la hoja de enlaces. Pide que te lo compartan o, si es de otro mes, pulsa «Cambiar enlace del Check Diario».');
    var nuevo = pedirEnlace(true);
    if (!nuevo) throw ultimo || new Error('No tengo el enlace del Check Diario de este mes.');
    var csvN = await bajarPestana(nuevo, pestana);
    avisoEnlace = await compartirEnlace(est, nuevo);
    return csvN;
  }

  function pedirEnlaceCuadrante(est, dia) {
    var txt = prompt('Pega el enlace del cuadrante semanal de ' + (est.nombre || est.codigo) + ' (Google Sheets, ' + (dia ? 'el de la semana del ' + dia : 'el de esta semana') + '):', '');
    var m = txt && txt.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (txt && !m) alert('Ese enlace no parece de Google Sheets.');
    if (m) GM_setValue('cuadrante_' + est.codigo, m[1]);
    return m ? m[1] : '';
  }
  GM_registerMenuCommand('Cambiar enlace del cuadrante semanal (VAD7)', function () { var e = ESTACIONES['2b6b4492-45a9-43f1-89f1-9e41e0562aab']; pedirEnlaceCuadrante(e); });
  GM_registerMenuCommand('Cambiar enlace del cuadrante semanal (VAD4)', function () { var e = ESTACIONES['c6fe4829-db7c-451d-af2d-ab485ac9052f']; pedirEnlaceCuadrante(e); });

  var libroCuadrante = '', pestanaCuadrante = '';
  async function bajarCuadrante(est, pestana) {
    var ultimo = null, ids = await candidatosCuadrante(est);
    for (var intento = 0; intento < 2; intento++) {
      for (var i = 0; i < ids.length; i++) {
        try { var csvOk = await bajarPestana(ids[i], pestana); libroCuadrante = ids[i]; pestanaCuadrante = pestanaReal; avisoEnlace = await compartirEnlace(est, ids[i]); return csvOk; } catch (e) { ultimo = e; if (/iniciar sesi/.test(e.message)) throw e; }
      }
      if (intento === 0) {                                    // ninguna semana tiene esa pestaña: pedir el enlace
        var nuevo = pedirEnlaceCuadrante(est, pestana);
        if (!nuevo) break;
        ids = [nuevo];
      }
    }
    throw ultimo || new Error('No tengo el enlace del cuadrante de esta semana.');
  }

  // Personas que Amazon rechazó al guardar (p. ej. por superar las horas del día): no se vuelven a intentar en esa franja.
  function leerRechazados() {
    try { var r = JSON.parse(GM_getValue('rechazados', '') || 'null'); return r && r.url === location.search ? r.m : {}; } catch (e) { return {}; }
  }

  async function abrirHoras(est) {
    var f = fechaPagina();
    if (!f) { caja('<h3>Rosterizar</h3><p class="ip-mal">No encuentro la fecha en la página.</p><button class="ip-sec" id="ip-c">Cerrar</button>'); document.getElementById('ip-c').onclick = cerrar; return; }
    var pestana = f.dd + '/' + f.mm;
    caja('<h3>Rosterizar ' + est.codigo + ' ' + pestana + '</h3><p>Leyendo el cuadrante…</p>');
    try {
      var csv = await bajarCuadrante(est, pestana);
      caja('<h3>Rosterizar ' + est.codigo + ' ' + pestana + '</h3><p>Leyendo la página de Amazon…</p>');
      await esperar(50);
      var personas = leerCuadrante(parseCSV(csv), est.cols);
      var pag = leerPagina(est.pref, est.blq);
      if (!pag.slots.length) throw new Error('No veo desplegables de asociados. Espera a que cargue la página y pulsa otra vez.');
      if (pag.slots.some(function (s) { return s.blk === '?'; })) throw new Error('Hay rutas sin hora de inicio legible. Avisa a Cristian.');
      if (!personas.length) throw new Error('No he encontrado conductores (filas FU1, FU2…) en la pestaña ' + pestana + ' del cuadrante.');
      caja('<h3>Rosterizar ' + est.codigo + ' ' + pestana + '</h3><p>Cruzando nombres con Amazon… (unos segundos)</p>');
      await esperar(50);
      var plan = planificarHoras(personas, pag.slots, pag.opciones, leerRechazados(), est.bloques);
      pintarHoras(est, pestana, personas, pag, plan);
    } catch (e) {
      caja('<h3>Rosterizar ' + est.codigo + ' ' + pestana + '</h3><p class="ip-mal">' + esc(e.message) + '</p><button class="ip-sec" id="ip-c">Cerrar</button> <button class="ip-sec" id="ip-l">Cambiar enlace del cuadrante</button>');
      document.getElementById('ip-c').onclick = cerrar;
      document.getElementById('ip-l').onclick = function () { pedirEnlaceCuadrante(est); cerrar(); };
    }
  }

  function pintarHoras(est, pestana, personas, pag, plan) {
    var h = '<h3>Rosterizar ' + pestana + ' · ' + esc(est.nombre || est.codigo) + ' · vista previa</h3>';
    h += '<p>' + personas.length + ' turnos en el cuadrante · ' + pag.slots.length + ' rutas en Amazon.</p>';
    if (avisoEnlace) h += '<p class="ip-aviso">' + esc(avisoEnlace) + '</p>';
    var grupos = {}, orden = [];
    pag.slots.forEach(function (s) {
      var k = s.blk + s.min;
      if (!grupos[k]) { grupos[k] = { blk: s.blk, min: s.min, hora: s.hora, rutas: 0, ya: 0, cuad: 0, nuevas: 0 }; orden.push(k); }
      grupos[k].rutas++; if (s.ocupado) grupos[k].ya++;
    });
    personas.forEach(function (p) { var g = grupos[p.blk + p.min]; if (g) g.cuad++; });
    plan.asig.forEach(function (a) { grupos[a.blk + a.min].nuevas++; });
    orden.sort(function (a, b) { return grupos[a].min - grupos[b].min; });
    var filas = orden.map(function (k) {
      var g = grupos[k];
      return [NOMBRES_BLQ[g.blk] + ' ' + g.hora, g.rutas, g.cuad, g.ya, g.nuevas, g.rutas - g.ya - g.nuevas];
    });
    h += tabla(['Hora', 'Rutas Amazon', 'En cuadrante', 'Ya puestas', 'Se rellenan', 'Faltan'], filas);
    var movidos = plan.asig.filter(function (a) { return a.movido; });
    if (plan.sinMatch.length) h += '<p class="ip-mal"><b>No encuentro en Amazon (' + plan.sinMatch.length + '):</b> ' + esc(plan.sinMatch.join(', ')) + '</p>';
    if (plan.ambiguos.length) h += '<p class="ip-mal"><b>Nombre ambiguo (' + plan.ambiguos.length + '):</b> ' + esc(plan.ambiguos.map(function (a) { return a.nombre + ' → ' + a.posibles.join(' / '); }).join('; ')) + '</p>';
    h += htmlPosibles(plan);
    if (plan.rechazados && plan.rechazados.length) h += '<p class="ip-aviso"><b>Excluidos porque Amazon los rechazó (horas) (' + plan.rechazados.length + '):</b> ' + esc(plan.rechazados.join(', ')) + '</p>';
    if (plan.dup.length) h += '<p class="ip-aviso"><b>Repetidos en el cuadrante (' + plan.dup.length + '):</b> ' + esc(plan.dup.join(', ')) + '</p>';
    if (plan.sinSlot.length) h += '<p class="ip-aviso"><b>Sobran, sin ruta (' + plan.sinSlot.length + '):</b> ' + esc(plan.sinSlot.join(', ')) + '</p>';
    if (movidos.length) {
      h += '<p class="ip-aviso"><b>Cambian de hora (' + movidos.length + '):</b> faltaba gente a su hora y se completa con el siguiente del cuadrante.</p>';
      h += tabla(['Conductor', 'Entrada en cuadrante', 'Ruta en Amazon'], movidos.map(function (a) { return [a.nombre, a.desde || '—', NOMBRES_BLQ[a.blk] + ' ' + a.hora]; }));
    }
    if (plan.ya.length) h += '<p class="ip-ok">Ya estaban asignados (' + plan.ya.length + '): ' + esc(plan.ya.join(', ')) + '</p>';
    h += '<details><summary>Ver todas las asignaciones (' + plan.asig.length + ')</summary>' +
      tabla(['Ruta Amazon', 'Cuadrante', 'Asociado en Amazon'], plan.asig.slice().sort(function (a, b) { return a.min - b.min; }).map(function (a) { return [NOMBRES_BLQ[a.blk] + ' ' + a.hora, a.nombre, a.amazon]; })) + '</details>';
    h += '<p><b>Rellenar</b> solo rellena los desplegables: luego tendrás que pulsar GUARDAR en cada sección. <b>Rellenar y guardar</b> además pulsa GUARDAR por ti en cada sección.</p>';
    var dis = plan.asig.length ? '' : ' disabled';
    h += '<button class="ip-sec" id="ip-go"' + dis + '>Rellenar (' + plan.asig.length + ')</button><button class="ip-go" id="ip-gs"' + dis + '>Rellenar y guardar (' + plan.asig.length + ')</button><button class="ip-sec" id="ip-c">Cerrar</button>';
    caja(h);
    document.getElementById('ip-c').onclick = cerrar;
    activar(plan, pag, pestana, est, personas);
    activarPosibles(plan);
  }


  /* ---------- vaciar el roster del día (cualquier centro) ---------- */

  function hoyISO() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }

  function vaciar() {
    GM_setValue('rechazados', '');
    var f = fechaPagina(), est = estacion();
    var sels = Array.prototype.slice.call(document.querySelectorAll('select.selectAssociate')).filter(function (x) { return x.value; });
    var fechaTxt = f ? f.dd + '/' + f.mm : '?';
    var centro = est ? (est.nombre || est.codigo) : 'este centro';
    if (f && (f.aa + '-' + f.mm + '-' + f.dd) < hoyISO()) { caja('<h3>Vaciar roster</h3><p class="ip-mal">El ' + fechaTxt + ' ya pasó. No vacío días anteriores.</p><button class="ip-sec" id="ip-c">Cerrar</button>'); document.getElementById('ip-c').onclick = cerrar; return; }
    if (!sels.length) { caja('<h3>Vaciar roster ' + fechaTxt + '</h3><p>No hay nadie asignado en el roster de ' + esc(centro) + ' para este día.</p><button class="ip-sec" id="ip-c">Cerrar</button>'); document.getElementById('ip-c').onclick = cerrar; return; }
    caja('<h3>Vaciar roster ' + fechaTxt + ' · ' + esc(centro) + '</h3>' +
      '<p class="ip-mal"><b>Vas a quitar a ' + sels.length + ' conductores del roster del ' + fechaTxt + '.</b> Con "Vaciar y guardar" se pulsa GUARDAR en cada sección y Amazon se queda sin roster ese día. No se puede deshacer.</p>' +
      '<p>Para confirmar escribe <b>VACIAR</b>: <input id="ip-conf" style="font:13px Arial;padding:4px;width:90px"></p>' +
      '<button class="ip-rojo" id="ip-vg">Vaciar y guardar</button><button class="ip-sec" id="ip-vs">Solo vaciar (sin guardar)</button><button class="ip-sec" id="ip-c">Cancelar</button>');
    document.getElementById('ip-c').onclick = cerrar;
    function quitar() {
      var n = 0, botones = [];
      sels.forEach(function (sel) {
        sel.value = '';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        n++;
        var g = botonGuardar(sel);
        if (g && botones.indexOf(g) < 0) botones.push(g);
      });
      return { n: n, botones: botones };
    }
    function confirmado() {
      if ((document.getElementById('ip-conf').value || '').trim().toUpperCase() !== 'VACIAR') { alert('Escribe VACIAR para confirmar.'); return false; }
      return true;
    }
    document.getElementById('ip-vs').onclick = function () {
      if (!confirmado()) return;
      var r = quitar();
      caja('<h3>Hecho</h3><p>He quitado a ' + r.n + ' conductores del roster, <b>sin guardar</b>. Si pulsas GUARDAR en cada sección quedará vacío; si recargas la página no cambia nada.</p><button class="ip-sec" id="ip-c">Cerrar</button>');
      document.getElementById('ip-c').onclick = cerrar;
    };
    document.getElementById('ip-vg').onclick = async function () {
      if (!confirmado()) return;
      var items = sels.map(function (x) { return { sel: x, value: '' }; });
      var todos = Array.prototype.slice.call(document.querySelectorAll('select.selectAssociate'));
      await guardarPorSecciones(items, todos, function (i, n) {
        caja('<h3>Vaciando…</h3><p>Sección ' + i + ' de ' + n + '. No cierres ni recargues la página.</p>');
      });
      if (est && est.modo === 'horas' && est.marcar) { try { var fv = fechaPagina(); await bajarCuadrante(est, fv.dd + '/' + fv.mm); await enviarMarcas(libroCuadrante, pestanaCuadrante, [], 0, 0); } catch (e) { } }
      var cont = contadores();
      caja('<h3>Hecho</h3><p>Quitados ' + sels.length + ' conductores y guardado en cada sección.</p>' +
        '<p><b>Comprueba que quedó vacío:</b> los contadores deben mostrar 0 Asignada.</p>' +
        (cont.length ? '<ul><li>' + cont.map(esc).join('</li><li>') + '</li></ul>' : '') +
        '<p class="ip-aviso">Si alguna sección sigue con asignados, recarga la página y vuelve a vaciar.</p>' +
        '<button class="ip-sec" id="ip-c">Cerrar</button>');
      document.getElementById('ip-c').onclick = cerrar;
    };
  }

  function tabla(cab, filas) {
    if (!filas.length) return '';
    return '<table><tr>' + cab.map(function (c) { return '<th>' + c + '</th>'; }).join('') + '</tr>' +
      filas.map(function (f) { return '<tr>' + f.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</table>';
  }

  function pintar(est, pestana, personas, pag, plan) {
    var h = '<h3>Rosterizar ' + pestana + ' · vista previa</h3>';
    h += '<p>' + personas.length + ' personas en el Check Diario · ' + pag.slots.length + ' rutas en Amazon.</p>';
    if (avisoEnlace) h += '<p class="ip-aviso">' + esc(avisoEnlace) + '</p>';
    h += tabla(['Servicio', 'Rutas', 'Ya puestas', 'Se rellenan', 'Faltan'], ['STD', 'SWA', 'LE'].map(function (k) {
      var r = plan.resumen[k]; return [NOMBRES_SERV[k], r.rutas, r.yaPuestas, r.nuevas, r.faltan];
    }));
    if (plan.sinMatch.length) h += '<p class="ip-mal"><b>No encuentro en Amazon (' + plan.sinMatch.length + '):</b> ' + esc(plan.sinMatch.join(', ')) + '</p>';
    if (plan.ambiguos.length) h += '<p class="ip-mal"><b>Nombre ambiguo (' + plan.ambiguos.length + '):</b> ' + esc(plan.ambiguos.map(function (a) { return a.nombre + ' → ' + a.posibles.join(' / '); }).join('; ')) + '</p>';
    h += htmlPosibles(plan);
    if (plan.sinSlot.length) h += '<p class="ip-aviso"><b>Sin ruta libre (' + plan.sinSlot.length + '):</b> ' + esc(plan.sinSlot.join(', ')) + '</p>';
    if (plan.ya.length) h += '<p class="ip-ok">Ya estaban asignados: ' + esc(plan.ya.join(', ')) + '</p>';
    h += tabla(['Servicio', 'Hora', 'Check Diario', 'Asociado en Amazon'], plan.asig.map(function (a) { return [NOMBRES_SERV[a.serv], a.hora, a.nombre, a.amazon]; }));
    h += '<p><b>Rellenar</b> solo rellena los desplegables: luego tendrás que pulsar GUARDAR en cada servicio. <b>Rellenar y guardar</b> además pulsa GUARDAR por ti en cada servicio.</p>';
    var dis = plan.asig.length ? '' : ' disabled';
    h += '<button class="ip-sec" id="ip-go"' + dis + '>Rellenar (' + plan.asig.length + ')</button><button class="ip-go" id="ip-gs"' + dis + '>Rellenar y guardar (' + plan.asig.length + ')</button><button class="ip-sec" id="ip-c">Cerrar</button>';
    caja(h);
    document.getElementById('ip-c').onclick = cerrar;
    activar(plan, pag, pestana.replace('.', '/'), est, personas);
    activarPosibles(plan);
  }

  // Conecta los botones "Rellenar" y "Rellenar y guardar" de la vista previa.
  function activar(plan, pag, fechaTxt, est, personas) {
    document.getElementById('ip-go').onclick = function () {
      var n = 0;
      plan.asig.forEach(function (a) {
        var sel = pag.sels[a.idx];
        if (!sel || sel.value) return;
        sel.value = a.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        n++;
      });
      caja('<h3>Hecho</h3><p>He rellenado ' + n + ' rutas. Revisa el roster y pulsa <b>GUARDAR</b> en cada servicio o sección para que quede guardado.</p><button class="ip-sec" id="ip-c">Cerrar</button>');
      document.getElementById('ip-c').onclick = cerrar;
    };
    document.getElementById('ip-gs').onclick = async function () {
      if (!confirm('¿Rellenar y GUARDAR en Amazon el roster del ' + fechaTxt + ' (' + plan.asig.length + ' rutas)?')) return;
      var items = plan.asig.map(function (a) { return { sel: pag.sels[a.idx], value: a.value }; }).filter(function (x) { return x.sel && !x.sel.value; });
      var grupos = await guardarPorSecciones(items, pag.sels, function (i, n) {
        caja('<h3>Guardando…</h3><p>Sección ' + i + ' de ' + n + '. No cierres ni recargues la página.</p><p class="ip-aviso">Deja esta pestaña <b>a la vista</b> hasta que termine: si cambias de pestaña o minimizas Chrome, va mucho más lento.</p>'); document.title = '(' + i + '/' + n + ') Rosterizando…';
      });
      var errores = []; grupos.forEach(function (g) { if (g.error && errores.indexOf(g.error) < 0) errores.push(g.error); });
      try {
        GM_setValue('pendiente', JSON.stringify({
          t: Date.now(), url: location.search, est: est.codigo, fecha: fechaTxt, errores: errores, libro: libroCuadrante,
          pestana: pestanaCuadrante,
          yaV: plan.yaV || [],
          todos: (est.modo === 'horas' ? personas : []).map(function (p) { var m = emparejar(p.nombre, pag.opciones); return { nombre: p.nombre, blk: p.blk, value: m.tipo === 'ok' ? m.o.value : '' }; }),
          amb: (plan.ambiguos || []).map(function (x) { return { nombre: x.nombre, blk: x.blk }; }),
          plan: plan.asig.map(function (a) { return { idx: a.idx, value: a.value, nombre: a.nombre, hora: pag.slots[a.idx].hora, blk: pag.slots[a.idx].blk, serv: pag.slots[a.idx].serv }; }),
          sinMatch: plan.sinMatch, sinSlot: plan.sinSlot, dup: plan.dup || []
        }));
        caja('<h3>Comprobando lo guardado…</h3><p>Recargo la página para leer lo que Amazon ha guardado de verdad.</p>');
        await esperar(300);
        location.reload();
      } catch (e) { mostrarInforme(construirInforme(est, fechaTxt, plan, personas, pag, grupos)); }
    };
  }

  /* ---------- guardar sección por sección, esperando a que Amazon confirme ---------- */

  function cabeceraDe(sel) {
    var sec = sel.closest('.rosterSection');
    for (var e = sec, k = 0; e && k < 8; e = e.parentElement, k++) {
      var h = e.previousElementSibling && e.previousElementSibling.querySelector && e.previousElementSibling.querySelector('.rowHeader');
      if (h) return h;
    }
    return null;
  }
  function contadorSeccion(sel) {
    var h = cabeceraDe(sel);
    var m = h && (h.parentElement.textContent || '').replace(/\s+/g, ' ').match(/(\d+) Confirmado\s+(\d+) Asignada/);
    return m ? { conf: +m[1], asig: +m[2] } : null;
  }
  // Espera a que Amazon termine de guardar: vale cuando el contador llega al objetivo, o cuando cambia y se queda quieto 2,5 s
  // (si Amazon rechaza a alguien, el contador nunca llega al objetivo y no hay que esperar 25 s por cada intento).
  function mensajeErrorAmazon() {
    var t = '';
    Array.prototype.forEach.call(document.querySelectorAll('.rosterErrorContainer'), function (e) {
      if (e.offsetParent === null) return;
      var x = (e.textContent || '').replace(/\s+/g, ' ').replace(/Mensaje de error:?/i, '').trim();
      if (x) t += (t ? ' | ' : '') + x;
    });
    return t.slice(0, 400);
  }
  async function esperarContador(sel, ok, ms) {
    var t0 = Date.now(), c0 = contadorSeccion(sel), ult = c0 ? c0.asig : -1, tCambio = Date.now(), cambio = false;
    while (Date.now() - t0 < ms) {
      var c = contadorSeccion(sel);
      if (c && ok(c.asig)) return true;
      if (c && c.asig !== ult) { ult = c.asig; tCambio = Date.now(); cambio = true; }
      if (cambio && Date.now() - tCambio > 1200) return true;
      await esperar(250);
    }
    return false;
  }

  /**
   * items: [{sel, value}]  (value '' = quitar).  Por cada sección (botón GUARDAR): aplica los cambios, pulsa GUARDAR,
   * espera a que el contador "Asignada" de esa sección refleje lo guardado y, si no, reintenta hasta 3 veces.
   */
  async function guardarPorSecciones(items, todosSels, progreso) {
    var grupos = [];
    items.forEach(function (it) {
      var b = botonGuardar(it.sel);
      var g = grupos.filter(function (x) { return x.b === b; })[0];
      if (!g) { g = { b: b, items: [], ok: false, verificado: true, intentos: 0 }; grupos.push(g); }
      g.items.push(it);
    });
    for (var i = 0; i < grupos.length; i++) {
      var g = grupos[i];
      progreso(i + 1, grupos.length);
      var vaciando = g.items.every(function (it) { return !it.value; });
      var delSeccion = todosSels.filter(function (x) { return botonGuardar(x) === g.b; });
      for (var intento = 1; intento <= 2 && !g.ok; intento++) {
        g.intentos = intento;
        g.items.forEach(function (it) {                       // (re)aplica por si Amazon borró algo entre medias
          if ((it.sel.value || '') !== it.value) { it.sel.value = it.value; it.sel.dispatchEvent(new Event('change', { bubbles: true })); }
        });
        await esperar(250);
        var objetivo = delSeccion.filter(function (x) { return x.value; }).length;
        g.b.click();
        if (!contadorSeccion(g.items[0].sel)) { await esperar(4000); g.verificado = false; g.ok = true; break; }
        g.ok = await esperarContador(g.items[0].sel, function (a) { return vaciando ? a <= objetivo : a >= objetivo; }, 8000);
        g.error = mensajeErrorAmazon() || g.error || '';
      }
      await esperar(150);
    }
    return grupos;
  }

  /* ---------- resumen de lo rosterizado y lo que no ---------- */

  function nombreAmazon(t) {
    t = String(t || '').trim();
    return /\s\+\d/.test(t) ? t.split(/\s\+\d/)[0].trim() : t.replace(/\s+\S+\s*\([^)]*\).*$/, '').trim();
  }
  function nombreFinal(sel) {                                  // lo que Amazon muestra ahora en ese desplegable
    var r = sel.closest('.associate'), c = r && r.querySelector('.chosen-single'), t = c ? c.textContent.trim() : '';
    if (t && !/^select/i.test(t)) return nombreAmazon(t);
    var o = sel.value ? sel.options[sel.selectedIndex] : null;
    return o ? nombreAmazon(o.text) : '';
  }
  function csvCelda(v) { v = String(v == null ? '' : v); return /[",\n;]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }

  function construirInforme(est, fechaTxt, plan, personas, pag, grupos) {
    var ahora = new Date();
    var porIdx = {}; plan.asig.forEach(function (a) { porIdx[a.idx] = a; });
    var etq = function (sl) { return est.modo === 'horas' ? NOMBRES_BLQ[sl.blk] : NOMBRES_SERV[sl.serv]; };
    var detalle = [], res = {}, orden = [];
    pag.sels.forEach(function (sel, i) {
      var sl = pag.slots[i], nom = nombreFinal(sel), a = porIdx[i];
      var k = etq(sl) + ' ' + sl.hora;
      if (!res[k]) { res[k] = { franja: etq(sl), hora: sl.hora, min: sl.min == null ? 0 : sl.min, rutas: 0, asig: 0 }; orden.push(k); }
      res[k].rutas++; if (nom) res[k].asig++;
      var estado = nom ? 'ASIGNADO' : (a ? 'PREVISTO PERO NO GUARDADO' : 'RUTA SIN ASIGNAR');
      var nota = a && a.movido ? 'Cambia de hora (en el cuadrante entraba a las ' + (a.desde || '?') + ')' : '';
      detalle.push([estado, etq(sl), sl.hora, a ? a.nombre : '', nom, nota]);
    });
    plan.sinMatch.forEach(function (n) { detalle.push(['NO ENCONTRADO EN AMAZON', '', '', n, '', 'Revisar el nombre en el cuadrante o dar de alta en Amazon']); });
    plan.ambiguos.forEach(function (x) { detalle.push(['NOMBRE AMBIGUO', '', '', x.nombre, x.posibles.join(' / '), 'Elegir a mano']); });
    plan.sinSlot.forEach(function (n) { detalle.push(['SOBRA SIN RUTA', '', '', n, '', 'Hay más gente en el cuadrante que rutas en Amazon']); });
    (plan.dup || []).forEach(function (n) { detalle.push(['REPETIDO EN EL CUADRANTE', '', '', n, '', '']); });
    var fallos = grupos.filter(function (g) { return !g.ok; }).length;
    var sinVerificar = grupos.filter(function (g) { return g.ok && !g.verificado; }).length;
    orden.sort(function (a, b) { return res[a].min - res[b].min; });
    var filasRes = orden.map(function (k) { var r = res[k]; return [r.franja + ' ' + r.hora, r.rutas, r.asig, r.rutas - r.asig]; });
    var totRutas = pag.sels.length, totAsig = filasRes.reduce(function (t, f) { return t + f[2]; }, 0);
    var encab = ['Estado', 'Franja', 'Hora', 'Conductor (cuadrante)', 'Asociado en Amazon', 'Nota'];
    var csv = '\ufeff' + [['Fecha del roster', fechaTxt], ['Centro', est.nombre || est.codigo], ['Generado', ahora.toLocaleString('es-ES')],
      ['Rutas asignadas', totAsig + ' de ' + totRutas]].map(function (r) { return r.map(csvCelda).join(';'); }).join('\n') + '\n\n' +
      [encab].concat(detalle).map(function (r) { return r.map(csvCelda).join(';'); }).join('\n');
    var nombreArchivo = 'Roster_' + est.codigo + '_' + fechaTxt.replace('/', '-') + '.csv';
    var texto = 'Roster ' + fechaTxt + ' · ' + (est.nombre || est.codigo) + ' · ' + ahora.toLocaleString('es-ES') + '\n' +
      'Rutas asignadas: ' + totAsig + ' de ' + totRutas + '\n' + filasRes.map(function (f) { return f[0] + ': ' + f[2] + '/' + f[1]; }).join('\n') +
      (plan.sinMatch.length ? '\nNo encontrados en Amazon: ' + plan.sinMatch.join(', ') : '') +
      (plan.sinSlot.length ? '\nSobran sin ruta: ' + plan.sinSlot.join(', ') : '');
    var html = '<h3>Resumen del roster ' + esc(fechaTxt) + ' · ' + esc(est.nombre || est.codigo) + '</h3>' +
      '<p><b>' + totAsig + ' de ' + totRutas + ' rutas asignadas.</b> ' +
      (fallos ? '<span class="ip-mal">En ' + fallos + ' sección(es) Amazon no confirmó el guardado: pulsa GUARDAR a mano o vuelve a pulsar ROSTERIZAR.</span>' :
        sinVerificar ? '<span class="ip-aviso">' + sinVerificar + ' sección(es) sin contador: compruébalas a mano.</span>' : '<span class="ip-ok">Guardado confirmado por Amazon en todas las secciones.</span>') + '</p>' +
      tabla(['Hora', 'Rutas', 'Asignadas', 'Vacías'], filasRes);
    var pend = detalle.filter(function (d) { return d[0] !== 'ASIGNADO'; });
    if (pend.length) html += '<p class="ip-aviso"><b>Pendiente (' + pend.length + ')</b></p>' + tabla(['Estado', 'Franja', 'Hora', 'Conductor', 'Asociado en Amazon'], pend.slice(0, 60).map(function (d) { return d.slice(0, 5); })) +
      (pend.length > 60 ? '<p>… y ' + (pend.length - 60) + ' más en el archivo CSV.</p>' : '');
    var informe = { html: html, csv: csv, texto: texto, archivo: nombreArchivo, fecha: fechaTxt, centro: est.codigo,
      generado: ahora.toISOString(), resumen: filasRes, detalle: detalle, totAsig: totAsig, totRutas: totRutas };
    try { GM_setValue('ultimoResumen', JSON.stringify({ html: html, csv: csv, texto: texto, archivo: nombreArchivo })); } catch (e) { }
    enviarRegistro(informe);
    return informe;
  }

  // Registro compartido (opcional): una hoja de Google que recibe el resumen mediante un Apps Script publicado como aplicación web.
  var REGISTRO_URL = '';   // pega aquí la URL de la aplicación web (acaba en /exec); vacío = no se envía

  function enviarRegistro(inf) {
    if (!REGISTRO_URL) return;
    GM_xmlhttpRequest({
      method: 'POST', url: REGISTRO_URL, headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      data: JSON.stringify({ fecha: inf.fecha, centro: inf.centro, generado: inf.generado, totAsig: inf.totAsig, totRutas: inf.totRutas, resumen: inf.resumen, detalle: inf.detalle }),
      onload: function () { }, onerror: function () { }
    });
  }

  function mostrarInforme(inf) {
    caja(inf.html + '<button class="ip-go" id="ip-dl">Descargar resumen (CSV)</button><button class="ip-sec" id="ip-cp">Copiar</button><button class="ip-sec" id="ip-c">Cerrar</button>' +
      (REGISTRO_URL ? '<p class="ip-ok">Resumen enviado también al registro compartido.</p>' : ''));
    document.getElementById('ip-c').onclick = cerrar;
    document.getElementById('ip-dl').onclick = function () {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([inf.csv], { type: 'text/csv;charset=utf-8' }));
      a.download = inf.archivo; document.body.appendChild(a); a.click(); a.remove();
    };
    document.getElementById('ip-cp').onclick = function () {
      try { navigator.clipboard.writeText(inf.texto); this.textContent = 'Copiado'; } catch (e) { this.textContent = 'No se pudo copiar'; }
    };
  }

  /* ---------- marcar con X en el cuadrante a quien no ha quedado rosterizado ---------- */
  function blkDeTexto(t) { var m = String(t).match(/(Mañana|Tarde|Noche|Ciclo \d)\)\s*$/); return m ? ({ 'Mañana': 'M', 'Tarde': 'T', 'Noche': 'N' }[m[1]] || 'C' + m[1].slice(-1)) : null; }
  function nombreDeTexto(t) { return String(t).replace(/\s*\([^)]*\)\s*$/, '').trim(); }
  async function marcarEnCuadrante(P, falta) {
    var items = [], visto = {};
    function add(n, b, v) { if (!n || !b) return; var k = b + '|' + n; if (visto[k]) return; visto[k] = 1; items.push({ n: n, b: b, v: v || 'X' }); }
    // Sección donde ha quedado cada uno ("Multi-Use 60%"), leída de la página recién cargada
    var dondeEsta = {};
    Array.prototype.forEach.call(document.querySelectorAll('select.selectAssociate'), function (x) {
      if (!x.value) return;
      var hh = (textoSinSelect(x.closest('.associate') || x.parentElement).match(/\d{1,2}:\d{2}\s*[ap]m/i) || [''])[0].toLowerCase().replace(/\s+/, ' ');
      var mn = minDe12(hh), h = cabeceraDe(x), t = h ? h.textContent.replace(/\s+/g, ' ').trim() : '';
      var pct = (t.match(/(\d+)\s*%/) || [])[1], nom = t.split(' - ')[0].trim();
      if (mn != null && nom) dondeEsta[((estacion() && estacion().blq) || bloqueDeMin)(mn) + '|' + x.value] = nom + (pct ? ' ' + pct + '%' : '');
    });
    var bien = 0;
    // Todos los del cuadrante: la sección donde están en Amazon, o X si no están en ninguna ruta de su franja.
    (P.todos && P.todos.length ? P.todos : P.plan.concat(P.yaV || [])).forEach(function (a) {
      var d = a.value && dondeEsta[a.blk + '|' + a.value];
      if (d) { add(a.nombre, a.blk, d); bien++; } else add(a.nombre, a.blk, 'X');
    });
    falta.forEach(function (a) { add(a.nombre, a.blk); });
    (P.sinMatch || []).forEach(function (t) { add(nombreDeTexto(t), blkDeTexto(t)); });
    (P.sinSlot || []).forEach(function (t) { add(nombreDeTexto(t), blkDeTexto(t)); });
    (P.amb || []).forEach(function (x) { add(x.nombre, x.blk); });
    var nX = items.filter(function (i) { return i.v === 'X'; }).length;
    if (!P.libro || !P.pestana) return { estado: 'sin_datos', n: nX };
    return enviarMarcas(P.libro, P.pestana, items, nX, bien);
  }
  async function enviarMarcas(libro, pestana, items, nX, bien) {
    var url = '', token = '';
    try {
      var rows = parseCSV(await gmGet('https://docs.google.com/spreadsheets/d/' + HOJA_ENLACES + '/gviz/tq?tqx=out:csv&headers=0'));
      rows.forEach(function (r) {
        var k = String(r[0] || '').trim().toUpperCase();
        if (k === 'MARCAR_URL') url = String(r[1] || '').trim();
        if (k === 'MARCAR_TOKEN') token = String(r[1] || '').trim();
      });
    } catch (e) { return { estado: 'error', n: items.length, msg: e.message }; }
    if (!url) return { estado: 'sin_configurar', n: items.length };
    var est = estacion(), modo = est && est.anotar === 'abajo' ? 'abajo' : '';
    var cuerpo = JSON.stringify({ token: token, libro: libro, pestana: pestana, items: items, modo: modo });
    var tratar = function (txt) {
      try { var j = JSON.parse(txt); return j.ok ? { estado: 'ok', n: nX, bien: bien, noEnc: j.noEncontrados || [] } : { estado: 'error', n: items.length, msg: j.error }; }
      catch (e) { return { estado: 'error', n: items.length, msg: 'Respuesta no válida del script de Google: ' + String(txt || '').slice(0, 120) }; }
    };
    // Plan B: la propia página, sin sesión de Google.
    var planB = function (detalle) {
      return fetch(url, { method: 'POST', body: cuerpo, credentials: 'omit', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' } })
        .then(function (r) { return r.text(); }).then(tratar)
        .catch(function (e) { return { estado: 'error', n: items.length, msg: 'No se pudo conectar con el script de Google (v' + ((typeof GM_info !== 'undefined' && GM_info.script) ? GM_info.script.version : '?') + '; ' + detalle + '; plan B: ' + e.message + ')' }; });
    };
    return new Promise(function (ok) {
      GM_xmlhttpRequest({
        method: 'POST', url: url, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, anonymous: true, timeout: 40000,
        data: cuerpo,
        onload: function (r) {
          if (r.status >= 200 && r.status < 300 && /^\s*\{/.test(r.responseText || '')) ok(tratar(r.responseText));
          else planB('HTTP ' + r.status + ' ' + String(r.finalUrl || '').slice(0, 60)).then(ok);
        },
        onerror: function (e) { planB('error ' + ((e && (e.error || e.status)) || '?')).then(ok); },
        ontimeout: function () { planB('tiempo agotado').then(ok); }
      });
    });
  }

  // Borra del cuadrante (pestaña del día de la página) las secciones y X que escribió el script.
  async function limpiarCuadrante(confirmar) {
    var est = estacion(), f = fechaPagina();
    if (!est || !est.marcar || !f) { alert('Abre la página de VES3 (VAD7) o VAD4 del día que quieras limpiar.'); return; }
    var pestana = f.dd + '/' + f.mm;
    if (confirmar && !confirm('¿Borrar del cuadrante (pestaña ' + pestana + ') las secciones y X del rosterizado?')) return;
    caja('<h3>Limpiando cuadrante ' + pestana + '…</h3>');
    try { await bajarCuadrante(est, pestana); } catch (e) { caja('<h3>Limpiar cuadrante</h3><p class="ip-mal">' + esc(e.message) + '</p><button class="ip-sec" id="ip-c">Cerrar</button>'); document.getElementById('ip-c').onclick = cerrar; return; }
    var r = await enviarMarcas(libroCuadrante, pestanaCuadrante, [], 0, 0);
    var msg = r.estado === 'ok' ? '<p class="ip-ok">Hecho: el cuadrante ' + pestana + ' ya no tiene anotaciones del rosterizado.</p>'
      : r.estado === 'sin_configurar' ? '<p class="ip-aviso">Falta la fila MARCAR_URL en la hoja de enlaces.</p>'
      : '<p class="ip-mal">No he podido limpiar: ' + esc(r.msg || '') + '</p>';
    caja('<h3>Limpiar cuadrante ' + pestana + '</h3>' + msg + '<button class="ip-sec" id="ip-c">Cerrar</button>');
    document.getElementById('ip-c').onclick = cerrar;
  }
  GM_registerMenuCommand('Borrar anotaciones del cuadrante (día de esta página)', function () { limpiarCuadrante(true); });

  // Tras recargar: informe con lo que Amazon ha guardado de verdad (el contador y los desplegables recién leídos).
  (async function verificarPendiente() {
    var raw = GM_getValue('pendiente', ''); if (!raw) return;
    var P; try { P = JSON.parse(raw); } catch (e) { GM_setValue('pendiente', ''); return; }
    if (Date.now() - P.t > 15 * 60 * 1000) { GM_setValue('pendiente', ''); return; }
    if (P.url !== location.search) return;
    // Amazon tarda en pintar los 335 desplegables (a veces más de 30 s tras recargar): espero hasta 2 minutos
    var t0 = Date.now(), sels = [], filas = 0;
    while (Date.now() - t0 < 120000) {
      sels = document.querySelectorAll('select.selectAssociate'); filas = document.querySelectorAll('.associate').length;
      if (sels.length && sels.length >= filas) break;
      await esperar(1000);
    }
    if (!sels.length) {
      caja('<h3>No he podido leer la página</h3><p>Amazon no ha terminado de cargar. Espera a que se vean los nombres y pulsa «Comprobar lo guardado» (botón de abajo a la izquierda).</p><button class="ip-sec" id="ip-c">Cerrar</button>');
      document.getElementById('ip-c').onclick = cerrar;
      var b3 = document.createElement('button'); b3.id = 'ip-btn3'; b3.textContent = '🔎 Comprobar lo guardado';
      b3.style.cssText = 'position:fixed;left:14px;bottom:146px;z-index:99999;background:#fff;border:2px solid #232f3e;border-radius:6px;padding:8px 12px;font:bold 12px Arial;cursor:pointer';
      b3.onclick = function () { location.reload(); };
      document.body.appendChild(b3);
      return;
    }
    // Los desplegables aparecen antes que sus valores: espero a que el número de rutas con persona deje de cambiar.
    var llenasAntes = -1, quieto = 0;
    while (Date.now() - t0 < 150000) {
      var ll = Array.prototype.filter.call(document.querySelectorAll('select.selectAssociate'), function (x) { return x.value; }).length;
      if (ll > 0 && ll === llenasAntes) { if (++quieto >= 4) break; } else quieto = 0;
      llenasAntes = ll;
      await esperar(1000);
    }
    GM_setValue('pendiente', '');
    sels = Array.prototype.slice.call(document.querySelectorAll('select.selectAssociate'));
    var ok = 0, falta = [];
    // Amazon reordena las filas al recargar: se comprueba por persona y hora, no por posición.
    var hay = {};
    sels.forEach(function (x) {
      if (!x.value) return;
      var f = x.closest('.associate') || x.parentElement;
      var hh = (textoSinSelect(f).match(/\d{1,2}:\d{2}\s*[ap]m/i) || [''])[0].toLowerCase().replace(/\s+/, ' ');
      hay[hh + '|' + x.value] = 1;
    });
    P.plan.forEach(function (a) { if (hay[a.hora + '|' + a.value]) ok++; else falta.push(a); });
    var lecturaMala = P.plan.length > 0 && ok === 0;
    var marca = lecturaMala ? { estado: 'error', n: 0, msg: 'No he podido leer lo guardado en Amazon (la página no terminó de cargar). No he tocado el cuadrante. Recarga y pulsa ROSTERIZAR otra vez.' } : (estacion() && estacion().marcar === false) ? { estado: 'no_aplica', n: 0 } : await marcarEnCuadrante(P, falta);
    var rech = {}; try { var prev = JSON.parse(GM_getValue('rechazados', '') || 'null'); if (prev && prev.url === P.url) rech = prev.m; } catch (e) { }
    falta.forEach(function (a) { if (a.value && a.blk) rech[a.blk + '|' + a.value] = 1; });
    if (falta.length && !lecturaMala) GM_setValue('rechazados', JSON.stringify({ url: P.url, m: rech }));
    var veces = {}; P.plan.forEach(function (a) { veces[a.nombre] = (veces[a.nombre] || 0) + 1; });
    var porHora = {}; falta.forEach(function (a) { var k = a.hora; porHora[k] = (porHora[k] || 0) + 1; });
    var tot = sels.length, llenas = sels.filter(function (x) { return x.value; }).length;
    var h = '<h3>Roster ' + esc(P.fecha) + ' · ' + esc(P.est) + ' · resultado real (leído tras recargar)</h3>';
    h += '<p><b>Rutas con persona guardada: ' + llenas + ' de ' + tot + '</b> · de las ' + P.plan.length + ' que el script intentó, Amazon guardó ' + ok + ' y <span class="ip-mal">NO guardó ' + falta.length + '</span>.</p>';
    h += '<p>' + contadores().map(esc).join('<br>') + '</p>';
    if (P.errores.length) h += '<p class="ip-mal"><b>Mensaje de Amazon:</b> ' + esc(P.errores.join(' || ')) + '</p>';
    if (falta.length) h += '<p class="ip-mal"><b>No guardados (' + falta.length + '):</b> ' + esc(falta.map(function (a) { return a.nombre + ' (' + a.hora + (veces[a.nombre] > 1 ? ', está ' + veces[a.nombre] + ' veces en el plan' : '') + ')'; }).join(', ')) + '</p>';
    if (P.sinMatch.length) h += '<p class="ip-mal"><b>No encontrados en Amazon:</b> ' + esc(P.sinMatch.join(', ')) + '</p>';
    if (P.sinSlot.length) h += '<p class="ip-aviso"><b>Sobran sin ruta:</b> ' + esc(P.sinSlot.join(', ')) + '</p>';
    if (falta.length) h += '<p class="ip-aviso"><b>Siguiente paso:</b> vuelve a pulsar ROSTERIZAR. Rellenará esos huecos con las personas que sobran en cada franja, sin repetir a las rechazadas.</p>';
    if (marca.estado === 'ok') h += '<p class="ip-ok"><b>Cuadrante:</b> anotada la sección de ' + marca.bien + ' conductores y marcados con X ' + marca.n + ' que no han quedado rosterizados.' + (marca.noEnc.length ? ' <span class="ip-aviso">No he encontrado en el cuadrante: ' + esc(marca.noEnc.join(', ')) + '</span>' : '') + '</p>';
    else if (marca.estado === 'sin_configurar') h += '<p class="ip-aviso"><b>Cuadrante:</b> sin marcar. Falta la fila MARCAR_URL en la hoja de enlaces (ver instrucciones del script de Google).</p>';
    else if (marca.estado === 'error') h += '<p class="ip-mal"><b>Cuadrante:</b> no he podido marcar las X: ' + esc(marca.msg || '') + '</p>';
    var csv = '\ufeffEstado;Nombre;Hora;Servicio/bloque\n' + falta.map(function (a) { return ['NO GUARDADO', a.nombre, a.hora, (a.blk || a.serv) + (veces[a.nombre] > 1 ? ' · repetido ' + veces[a.nombre] + 'x en el plan' : '')].map(csvCelda).join(';'); }).concat(
      P.sinMatch.map(function (n) { return ['NO ENCONTRADO', n, '', ''].map(csvCelda).join(';'); }),
      P.sinSlot.map(function (n) { return ['SOBRA SIN RUTA', n, '', ''].map(csvCelda).join(';'); })).join('\n');
    var texto = h.replace(/<br>/g, '\n').replace(/<[^>]+>/g, ' ');
    var inf = { html: h, csv: csv, texto: texto, archivo: 'resumen_real_' + P.est + '_' + P.fecha.replace(/\W+/g, '-') + '.csv' };
    try { GM_setValue('ultimoResumen', JSON.stringify(inf)); } catch (e) { }
    mostrarInforme(inf);
  })();

  GM_registerMenuCommand('Ver el último resumen de rosterizado', function () {
    var g = GM_getValue('ultimoResumen', '');
    if (!g) { alert('Todavía no hay ningún resumen guardado en este navegador.'); return; }
    mostrarInforme(JSON.parse(g));
  });
})();
