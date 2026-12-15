# Instapack · Rosterizar en Amazon Logistics

Script de Tampermonkey que añade botones en **Programación de horarios** (logistics.amazon.es/scheduling):

- **🧭 ROSTERIZAR**: vista previa y, si se confirma, rellena y guarda el roster del día.
  - **DMZ4**: por servicio (Standard, SWA, Low Emission) desde el Check Diario del mes.
  - **VAD7 (VES3 en Amazon)**: por hora de entrada (mañana, tarde, noche) desde el cuadrante semanal.
    Si a una hora le falta gente, se sigue con los siguientes del cuadrante.
- **🗑 Vaciar roster del día**: quita a todos los conductores del día (pide escribir VACIAR).
- Al terminar de guardar, enseña un **resumen** (rosterizado / pendiente) que se puede descargar en CSV.

## Instalación (una sola vez)

1. Instala la extensión **Tampermonkey** desde la Chrome Web Store.
2. En `chrome://extensions` > Tampermonkey > Detalles, activa **Permitir secuencias de comandos del usuario**.
3. Abre este enlace y pulsa **Instalar**:
   https://raw.githubusercontent.com/CristianColpa/Instapack-roster/main/Instapack-Roster.user.js

Se actualiza solo cuando se publica una versión nueva.

## Hoja de enlaces

El script lee los enlaces de la hoja **ENLACES Check Diario DMZ4 (roster)** (tienes que tener acceso con tu cuenta de Google):

| A | B |
|---|---|
| DMZ4 | enlace del Check Diario del mes (se cambia cada mes) |
| VES3 | enlace del cuadrante semanal de VAD7 (se cambia cada semana) |

Pon la columna A como **texto sin formato**.

## Notas

- Los jefes de tráfico necesitan acceso a la hoja de enlaces y a los Check Diario / cuadrantes.
- Para cambiar de centro basta con abrir la página de Amazon de ese centro. Centros configurados: DMZ4 y VES3.
- El guardado va sección por sección y espera a que Amazon confirme; tarda alrededor de un minuto.
