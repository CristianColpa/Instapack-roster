/**
 * Anota en el cuadrante de VAD7, al lado de cada conductor, DÓNDE ha quedado rosterizado en Amazon
 * (p. ej. "Multi-Use 60%") o una X en negrita si NO ha quedado rosterizado. No pinta nada de color.
 * Lo llama el script de Tampermonkey tras comprobar lo guardado. Cada vez deja la pestaña al día:
 * borra lo que escribió la vez anterior y escribe lo actual (no toca nada que no haya escrito él).
 *
 * INSTALAR (una vez, con tu cuenta de Google que tenga permiso de edición en los cuadrantes):
 *  1. script.google.com -> Nuevo proyecto -> pega este código -> cambia TOKEN por una clave tuya.
 *  2. Implementar -> Nueva implementación -> Tipo: Aplicación web
 *       Ejecutar como: Yo   ·   Quién tiene acceso: Cualquier usuario
 *     Autoriza los permisos y copia la URL (acaba en /exec).
 *  3. En la hoja de ENLACES añade dos filas (columna A texto sin formato):   MARCAR_URL | la URL /exec     MARCAR_TOKEN | tu clave
 *  Si cambias el código: Implementar -> Gestionar implementaciones -> editar -> Versión: nueva (la URL no cambia).
 *
 * Columnas del cuadrante: nombre mañana = E, tarde = K, noche = N.  Anotación en: mañana = F, tarde = H, noche = O.
 *
 * VAD4 (modo "abajo"): en el cuadrante no hay hueco al lado de los nombres, así que escribe una lista DEBAJO de todo
 * empezando 5 filas por debajo de la fila de los jefes de tráfico (JJTT); si ahí hay datos, debajo de todo.
 * Título "ANOTACIONES ROSTERIZADO dd/mm", una fila por conductor,
 * y en E/H/K/N lo que tiene en Ciclo 1/2/3/4 (sección o X). Cada vez la reescribe en el mismo sitio; vacía, la borra.
 */
var TOKEN = 'CAMBIA-ESTA-CLAVE';
var COL_NOMBRE = { M: 5, T: 11, N: 14 };   // E, K, N (empieza en 1)
var COL_X      = { M: 6, T: 8,  N: 15 };   // F, H, O
// Anotaciones del script: "X" o "<sección> NN%" (p. ej. "Multi-Use 60%", "Sameday Parcel 32%")
var ETIQUETA = /^(x|[^=\d][^=]{1,40}\s\d{1,3}\s?%)$/i;
var ROJO = '#f4cccc', NOTA = 'NO ROSTERIZADO en Amazon';   // restos de versiones antiguas: se limpian

function norm_(s) {
  return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function doPost(e) {
  var out = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  var lock = LockService.getScriptLock();
  try {
    var d = JSON.parse(e.postData.contents);
    if (d.token !== TOKEN) return out({ ok: false, error: 'Clave incorrecta' });
    if (!d.libro || !d.pestana) return out({ ok: false, error: 'Falta libro o pestaña' });
    lock.waitLock(20000);
    var sh = SpreadsheetApp.openById(d.libro).getSheetByName(d.pestana);
    if (!sh) return out({ ok: false, error: 'No existe la pestaña ' + d.pestana });
    if (d.modo === 'abajo') return out(escribirAbajo_(sh, d));
    var ult = sh.getLastRow(), colB = sh.getRange(1, 2, ult, 1).getValues();
    var r0 = -1, r1 = -1;
    for (var r = 0; r < ult; r++) if (/^FU\d+$/i.test(String(colB[r][0]).trim())) { if (r0 < 0) r0 = r; r1 = r; }
    if (r0 < 0) return out({ ok: false, error: 'No hay filas FU en ' + d.pestana });
    var n = r1 - r0 + 1;
    var nombres = sh.getRange(r0 + 1, 1, n, 15).getValues();

    var quiero = {};
    (d.items || []).forEach(function (it) { quiero[it.b + '|' + norm_(it.n)] = it; });

    // Lo que escribimos la vez anterior en esta pestaña (para borrarlo sin tocar nada más)
    var props = PropertiesService.getScriptProperties(), clave = 'w|' + d.libro + '|' + d.pestana;
    var antes = {}; try { antes = JSON.parse(props.getProperty(clave) || '{}'); } catch (x) { antes = {}; }
    var ahora = {}, puestos = {}, marcadas = 0, anotadas = 0;

    ['M', 'T', 'N'].forEach(function (b) {
      var rg = sh.getRange(r0 + 1, COL_X[b], n, 1);
      var vals = rg.getValues(), forms = rg.getFormulas(), pesos = rg.getFontWeights(), cambio = false;
      for (var i = 0; i < n; i++) {
        if (!/^FU\d+$/i.test(String(nombres[i][1]).trim())) continue;
        var a1 = b + (r0 + 1 + i), nom = norm_(nombres[i][COL_NOMBRE[b] - 1]), it = nom && quiero[b + '|' + nom];
        var actual = String(vals[i][0]);
        var ajena = actual.trim() !== '' && !ETIQUETA.test(actual.trim()) && !antes[a1];
        if (it && (ajena || forms[i][0])) { puestos[b + '|' + nom] = 1; continue; }   // celda con datos del cuadrante (hora, nombre…): no se toca nunca
        if (it) {
          puestos[b + '|' + nom] = 1;
          var v = it.v || 'X';
          if (actual !== v || pesos[i][0] !== 'bold') { vals[i][0] = v; pesos[i][0] = 'bold'; forms[i][0] = ''; cambio = true; }
          ahora[a1] = 1; if (v === 'X') marcadas++; else anotadas++;
        } else if ((antes[a1] || ETIQUETA.test(actual.trim())) && !forms[i][0]) {
          if (actual !== '') { vals[i][0] = ''; pesos[i][0] = 'normal'; cambio = true; }
        }
      }
      if (cambio) {
        rg.setValues(vals.map(function (row, i) { return [forms[i][0] || row[0]]; }));
        rg.setFontWeights(pesos);
      }
      // limpiar el rojo / notas de versiones antiguas en la columna de nombres
      var rn = sh.getRange(r0 + 1, COL_NOMBRE[b], n, 1), fon = rn.getBackgrounds(), notas = rn.getNotes();
      if (fon.some(function (f) { return f[0] === ROJO; })) rn.setBackgrounds(fon.map(function (f) { return [f[0] === ROJO ? null : f[0]]; }));
      if (notas.some(function (t) { return t[0] === NOTA; })) rn.setNotes(notas.map(function (t) { return [t[0] === NOTA ? '' : t[0]]; }));
    });
    props.setProperty(clave, JSON.stringify(ahora));
    var noEnc = Object.keys(quiero).filter(function (k) { return !puestos[k]; }).map(function (k) { return quiero[k].n; });
    return out({ ok: true, marcados: marcadas, anotados: anotadas, noEncontrados: noEnc });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (x) { }
  }
}

var MARCA_ABAJO = 'ANOTACIONES ROSTERIZADO';
var COL_CICLO = { C1: 5, C2: 8, C3: 11, C4: 14 };   // E, H, K, N
function escribirAbajo_(sh, d) {
  var props = PropertiesService.getScriptProperties(), clave = 'a|' + d.libro + '|' + d.pestana;
  var prev = null; try { prev = JSON.parse(props.getProperty(clave) || 'null'); } catch (x) { prev = null; }
  // Buscar el bloque anterior por su título (columna B)
  var ult = sh.getLastRow(), fila = -1;
  if (ult > 0) {
    var colB = sh.getRange(1, 2, ult, 1).getValues();
    for (var r = ult - 1; r >= 0; r--) if (String(colB[r][0]).indexOf(MARCA_ABAJO) === 0) { fila = r + 1; break; }
  }
  if (fila > 0) {                                      // borrar solo lo que ocupaba (B..N), sin tocar más filas
    var alto = prev && prev.fila === fila ? prev.filas : 2;
    var rg = sh.getRange(fila, 2, alto, 13);
    rg.clearContent(); rg.setFontWeight('normal');
  }
  var items = (d.items || []).filter(function (it) { return COL_CICLO[it.b]; });
  if (!items.length) { props.deleteProperty(clave); return { ok: true, marcados: 0, anotados: 0, noEncontrados: [] }; }
  // Una fila por conductor, en el orden del cuadrante
  var orden = [], por = {};
  items.forEach(function (it) {
    var k = norm_(it.n);
    if (!por[k]) { por[k] = { n: it.n, c: {} }; orden.push(k); }
    por[k].c[it.b] = it.v || 'X';
  });
  // Sitio: 5 filas por debajo de la fila de los jefes de tráfico (la última con "JJTT").
  var ultT = sh.getLastRow(), anchoT = Math.min(sh.getLastColumn(), 14), jj = -1;
  if (ultT > 0) {
    var todo = sh.getRange(1, 1, ultT, anchoT).getValues();
    for (var q = 0; q < ultT; q++) if (todo[q].some(function (c) { return String(c).trim().toUpperCase() === 'JJTT'; })) jj = q + 1;
  }
  fila = jj > 0 ? jj + 5 : ultT + 3;
  // Si en ese hueco (B..N) hay algo que no es nuestro, no se pisa: se pone debajo de todo.
  var alto2 = (function () { var k = {}; items.forEach(function (it) { k[norm_(it.n)] = 1; }); return Object.keys(k).length + 2; })();
  if (jj > 0 && fila <= ultT) {
    var hueco = sh.getRange(fila, 2, Math.min(alto2, ultT - fila + 1), 13).getValues();
    if (hueco.some(function (r) { return r.some(function (c) { return String(c).trim() !== ''; }); })) fila = ultT + 3;
  }
  var datos = [], pesos = [];
  var vacia = function () { var a = []; for (var j = 0; j < 13; j++) a.push(''); return a; };
  var cab = vacia(); cab[0] = MARCA_ABAJO + ' ' + d.pestana; datos.push(cab); pesos.push(cab.map(function () { return 'bold'; }));
  var tit = vacia(); tit[0] = 'Conductor'; tit[3] = 'Ciclo 1'; tit[6] = 'Ciclo 2'; tit[9] = 'Ciclo 3'; tit[12] = 'Ciclo 4';
  datos.push(tit); pesos.push(tit.map(function () { return 'bold'; }));
  var marcadas = 0, anotadas = 0;
  orden.forEach(function (k) {
    var f = vacia(), w = vacia().map(function () { return 'normal'; });
    f[0] = por[k].n;
    Object.keys(por[k].c).forEach(function (b) {
      var v = por[k].c[b], j = COL_CICLO[b] - 2;
      f[j] = v; if (v === 'X') { w[j] = 'bold'; marcadas++; } else anotadas++;
    });
    datos.push(f); pesos.push(w);
  });
  if (sh.getMaxRows() < fila + datos.length) sh.insertRowsAfter(sh.getMaxRows(), fila + datos.length - sh.getMaxRows());
  var dest = sh.getRange(fila, 2, datos.length, 13);
  dest.setNumberFormat('@'); dest.setValues(datos); dest.setFontWeights(pesos);
  props.setProperty(clave, JSON.stringify({ fila: fila, filas: datos.length }));
  return { ok: true, marcados: marcadas, anotados: anotadas, noEncontrados: [] };
}

function doGet() { return ContentService.createTextOutput('Marcar rosterizados: activo'); }
