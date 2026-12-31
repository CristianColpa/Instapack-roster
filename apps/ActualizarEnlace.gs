/**
 * Actualiza la línea de un centro en la hoja ENLACES ROSTER SSD - NDM.
 * Lo llama el script de Tampermonkey cuando alguien pega el cuadrante de una semana nueva (VES3) o el Check Diario de un mes nuevo (DMZ4).
 * Columna A: centro · B: enlace actual · C: enlace anterior (para poder abrir días de la semana o el mes pasado).
 */
var HOJA_ENLACES = '1-TEZz1wbG_-RPIWgIxYVzuDEkoO4LXmXTzBxIETVM8M';
var CENTROS = ['VES3', 'VAD4', 'DMZ4'];   // centros que se pueden actualizar así

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    return responder(actualizar(JSON.parse(e.postData.contents)));
  } catch (err) {
    return responder({ ok: false, error: String(err.message || err) });
  } finally { lock.releaseLock(); }
}

function actualizar(d) {
  var hoja = SpreadsheetApp.openById(HOJA_ENLACES).getSheets()[0];
  var filas = hoja.getRange(1, 1, hoja.getLastRow(), 3).getValues();
  var clave = function (f) { return String(f[0]).trim().toUpperCase(); };
  var token = filas.filter(function (f) { return clave(f) === 'MARCAR_TOKEN'; }).map(function (f) { return String(f[1]).trim(); })[0];
  if (!token || d.token !== token) return { ok: false, error: 'Token incorrecto' };
  if (CENTROS.indexOf(d.centro) < 0) return { ok: false, error: 'Centro no permitido' };
  if (!/^[a-zA-Z0-9_-]{30,}$/.test(String(d.libro))) return { ok: false, error: 'Enlace no válido' };

  var suyas = [];
  filas.forEach(function (f, i) { if (clave(f) === d.centro) suyas.push(i + 1); });
  if (!suyas.length) return { ok: false, error: 'No hay línea ' + d.centro };
  if (suyas.some(function (n) { return (filas[n - 1][1] + ' ' + filas[n - 1][2]).indexOf(d.libro) >= 0; })) return { ok: true, cambiado: false };

  var anterior = filas[suyas[suyas.length - 1] - 1][1];
  hoja.getRange(suyas[0], 2, 1, 2).setValues([['https://docs.google.com/spreadsheets/d/' + d.libro + '/edit', anterior]]);
  for (var k = suyas.length - 1; k > 0; k--) hoja.deleteRow(suyas[k]);   // deja una sola línea por centro
  return { ok: true, cambiado: true };
}

function responder(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
