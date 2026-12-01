# Práctica 5.2 · Electrónica Sensorial para IoT

Aplicación web móvil independiente, modular, responsiva y segura construida con **HTML5, CSS3, Bootstrap 5 y JavaScript ES6+** (sin frameworks adicionales) que utiliza los sensores inerciales del teléfono (**`deviceorientation`** y **`devicemotion`** en HTTPS) para controlar de forma segura el vehículo IoT a través de las **21 APIs FastAPI en AWS EC2, Amazon RDS y WebSockets Seguros (WSS)**.

> **Límite de alcance (Práctica 5.2):** Esta aplicación es un laboratorio sensorial completamente independiente. **No** modifica la aplicación `CONTROL` (4.1), la aplicación de Visión por Computadora (5.1), el backend FastAPI ni Amazon RDS, y **no** conecta hardware físico (ESP8266/motores). La validación concluye en la aceptación HTTP REST y la recepción correlacionada del evento en un cliente WSS externo independiente (Postman o extensión). El futuro watchdog y la temporización definitiva de motores corresponden al microcontrolador en hardware.

---

## 1. Arquitectura Modular y Principios SOLID (SRP, OCP, DIP)

```mermaid
flowchart LR
  S["sensor-manager.js\nPermisos iOS · deviceorientation/devicemotion\nNormalización pantalla · LPF gravedad · Mundo +Z"] --> O["orientation-engine.js (PURO)\nDiferencia circular α (359°/0°)\nFiltro EMA · Zona muerta 10°/15°"]
  S --> K["shake-engine.js (PURO)\nSacudida vertical 2 fases\n5 m/s² · 100–300 ms · Bloqueo 800 ms"]
  O --> C["command-controller.js (PURO)\nInicio DESARMADO/LOCAL · Habilitación mantenida\nNeutral obligatorio · 250 ms · STOP prioritario"]
  K --> C
  C --> A["api-client.js\nFetch HTTPS · Timeout · Bearer\nPOST /api/control/movimiento"]
  A --> AWS["AWS EC2 FastAPI + RDS + WSS\nhttps://52.4.170.82:8000\nwss://52.4.170.82:8000/ws/1"]
  AWS --> W["ws-client.js\nWSS real · Backoff acotado\nFiltro vehículo/evento · 0 replay"]
  W --> U["ui.js\nTeléfono 3D + Ejes X/Y/Z\n4 etapas separadas · textContent"]
  C --> U
```

- **SRP (Responsabilidad Única):** cada archivo tiene una única responsabilidad (captura de sensores, orientación pura, sacudida pura, control seguro, REST, WSS, DOM y orquestación).
- **OCP (Abierto/Cerrado):** nuevos gestos o umbrales pueden añadirse mediante configuración en `config.js` o estrategias en los motores puros sin alterar `command-controller.js` ni la capa de red.
- **DIP (Inversión de Dependencias):** `CommandController` recibe por inyección `sendRemoteCommand`, `onStateChange`, `onLog` y `now`, permitiendo pruebas unitarias 100 % deterministas y reutilización directa en `CONTROL` con un adaptador hacia `api.enviarMovimiento()`.

---

## 2. Árbol de Archivos

```text
practica-5-2-sensores-iot/
├── .gitignore
├── favicon.svg
├── index.html
├── README.md
├── css/
│   └── styles.css
├── js/
│   ├── config.js               # Contratos HTTPS/WSS reales, catálogo 01–13 y umbrales iniciales
│   ├── sensor-manager.js       # Permisos iOS requestPermission, listeners, LPF gravedad, proyección mundo +Z y stale watchdog
│   ├── orientation-engine.js   # Motor puro: diferencia circular α (359°/0°), EMA, zona muerta 10°/15°, histéresis y conflictos
│   ├── shake-engine.js         # Motor puro: sacudida vertical 2 fases (impulso + frenado 100–300 ms), bloqueo 800 ms, pulso 500 ms
│   ├── command-controller.js   # Motor puro: inicio DESARMADO/LOCAL, habilitación mantenida, neutral obligatorio, fail-safe y STOP
│   ├── api-client.js           # Adaptador REST Fetch async/await, timeout, validación catálogo/JSON y Bearer sessionStorage
│   ├── ws-client.js            # Cliente WSS real con reconexión exponencial acotada y cero reproducción al reconectar
│   ├── ui.js                   # Teléfono 3D con ejes X/Y/Z, lecturas, 4 etapas, simulador solo local y consola con textContent
│   └── app.js                  # Orquestador principal y hooks visibilitychange/pagehide/beforeunload
└── tests/
    ├── test-runner.html        # Ejecutor visual en navegador de la suite completa
    ├── orientation-engine.test.js
    ├── shake-engine.test.js
    └── command-controller.test.js
```

---

## 3. Contratos Reales del Backend Verificados (AWS EC2 + RDS + WSS)

| Recurso | Método y Ruta Real | Contrato Verificado |
|---|---|---|
| API Base HTTPS | `https://52.4.170.82:8000` | FastAPI v4.4.0 con CORS autorizado para `https://brendah18.github.io` |
| Swagger / OpenAPI | `GET /docs` · `GET /openapi.json` | Documentación interactiva de las 21 APIs |
| Salud API | `GET /` | `200 OK` · `{"status":"online","total_sp_soportados":21}` |
| Diagnóstico RDS | `GET /api/health/db` | `200 OK` · `rds_status:"online"` (si falta o falla → UI muestra `Sin verificar`) |
| Catálogo oficial | `GET /api/vehiculos/1/comandos` | `200 OK` · 13 comandos oficiales (`01`–`12` + `13 DETENER`) |
| Autenticación | `POST /api/auth/login` | Devuelve Bearer token guardado solo en `sessionStorage` |
| Sesión Invitado | `POST /api/invitado/solicitar-prueba` | Token temporal 5 min (solo `01 ADELANTE`, `02 ATRAS`, `13 DETENER`) |
| Envío de comando | `POST /api/control/movimiento` | JSON: `{"id_vehiculo":1,"id_comando":1..13,"origen":"SENSORES-5.2"}` (`origen <= 30`) |
| Canal WSS | `wss://52.4.170.82:8000/ws/1` | Eventos: `CONEXION_ESTABLECIDA`, `MOVIMIENTO_INDIVIDUAL`, `ESTADO_ACTUALIZADO`, `ERROR_RBAC` |

---

## 4. Tabla de Gestos Sensoriales, Códigos RDS y Umbrales Ajustables

| ID | Comando RDS | Sensor / Fuente | Criterio Geométrico / Físico | Valores Iniciales Ajustables |
|---|---|---|---|---|
| `01` | `ADELANTE` | Orientación (`β`) | Inclinación relativa hacia adelante (`Δβ ≤ -10°`) | Zona muerta `10°` (salida `7°`), estabilidad `250 ms` |
| `02` | `ATRAS` | Orientación (`β`) | Inclinación relativa hacia atrás (`Δβ ≥ +10°`) | Zona muerta `10°` (salida `7°`), estabilidad `250 ms` |
| `03` | `GIRAR_IZQUIERDA` | Orientación (`γ`) | Inclinación lateral izquierda de orugas (`Δγ ≤ -10°`) | Zona muerta `10°` (salida `7°`), estabilidad `250 ms` |
| `04` | `GIRAR_DERECHA` | Orientación (`γ`) | Inclinación lateral derecha de orugas (`Δγ ≥ +10°`) | Zona muerta `10°` (salida `7°`), estabilidad `250 ms` |
| `05` | `MOVER_IZQUIERDA` | Orientación (`α`) | Giro direccional de cabina izquierda (diferencia circular `Δα ≥ +15°`, cruce `359°/0°`) | Zona muerta `15°` (salida `11°`), sin prometer ángulo físico exacto |
| `06` | `MOVER_DERECHA` | Orientación (`α`) | Giro direccional de cabina derecha (diferencia circular `Δα ≤ -15°`, cruce `359°/0°`) | Zona muerta `15°` (salida `11°`), sin prometer ángulo físico exacto |
| `07` | `SUBIR_BRAZO` | Aceleración mundo `+Z` | Sacudida vertical **ARRIBA**: impulso `≥ +5.0 m/s²` + frenado opuesto en `100–300 ms` | Umbral `5.0 m/s²`, ventana `100–300 ms`, bloqueo `800 ms`, pulso `500 ms` |
| `08` | `BAJAR_BRAZO` | Aceleración mundo `-Z` | Sacudida vertical **ABAJO**: impulso `≤ -5.0 m/s²` + frenado opuesto en `100–300 ms` | Umbral `5.0 m/s²`, ventana `100–300 ms`, bloqueo `800 ms`, pulso `500 ms` |
| `09` | `LUZ_LED` | Botón UI | Botón dedicado para mecanismo auxiliar | Validado contra catálogo |
| `10` | `ACTIVAR_SONIDO` | Botón UI | Botón dedicado para mecanismo auxiliar | Validado contra catálogo |
| `11` | `DESACTIVAR_SONIDO` | Botón UI | Botón dedicado para mecanismo auxiliar | Validado contra catálogo |
| `12` | `CONTROL_REMOTO` | Botón UI | Botón dedicado de velocidad | Validado contra catálogo |
| `13` | `DETENER` | Seguridad prioritaria | Neutral, soltar habilitación mantenida, conflicto multi-eje, pérdida de sensores, pantalla oculta, fallo HTTP/WSS o botón STOP | Prioridad inmediata (`0 ms`) |

---

## 5. Compatibilidad Android vs iOS

| Aspecto | Android (Chrome / Edge) | iOS (Safari 13+ / Chrome iOS) |
|---|---|---|
| Contexto HTTPS obligatorio | Sí (`https://` o `localhost`) | Sí (estricto; bloquea en HTTP no local) |
| `requestPermission()` | No requerido (eventos disponibles tras activar) | **Obligatorio** desde clic/toque de usuario en `DeviceOrientationEvent` y `DeviceMotionEvent` |
| Aceleración sin gravedad | `event.acceleration` suele entregarse lineal | Algunos dispositivos entregan `null` en `acceleration` → la app activa automáticamente el filtro pasa-bajas LPF (`α = 0.85`) sobre `accelerationIncludingGravity` |
| Signos de ejes `α, β, γ` | Pueden variar según orientación del sensor físico | Pueden invertirse en `β` o `γ`; usar interruptores **Invertir β / γ / α** y verificar signos en teléfono real |
| Orientación de pantalla | Normalizada con `screen.orientation.angle` | Normalizada con fallback `window.orientation` |

---

## 6. Ejecución Local, Pruebas y Publicación en GitHub Pages

### Ejecución local
```powershell
cd practica-5-2-sensores-iot
python -m http.server 8095 --bind 127.0.0.1
```
- Aplicación: `http://127.0.0.1:8095/`
- Pruebas unitarias (13 escenarios deterministas): `http://127.0.0.1:8095/tests/test-runner.html`

### Verificación REST + WSS externo (sin hardware)
1. En Postman: **Settings → General → SSL certificate verification → OFF** (por el certificado autofirmado de EC2).
2. Abrir **New → WebSocket** y conectar a `wss://52.4.170.82:8000/ws/1` (recibirás `CONEXION_ESTABLECIDA`).
3. En el navegador móvil/PC abrir una vez `https://52.4.170.82:8000/docs`, aceptar el certificado autofirmado y recargar la app.
4. Iniciar sesión en **Acceso**, cambiar a **Envío real (REST+WSS)**, calibrar postura neutral, mantener presionado el botón de **Habilitación Mantenida** y probar cada movimiento observando la llegada correlacionada de `MOVIMIENTO_INDIVIDUAL` y `DETENER` en Postman.

### Publicación en GitHub Pages (HTTPS)
```powershell
cd practica-5-2-sensores-iot
git remote add origin https://github.com/Brendah18/practica-5-2-sensores-iot.git
git push -u origin main
```
Luego en GitHub: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `/ (root)`**. Tu sitio quedará publicado en `https://brendah18.github.io/practica-5-2-sensores-iot/` (ya autorizado en el CORS de `app/main.py`).

---

## 7. Checklist de Seguridad
- [x] Comunicación exclusiva por **HTTPS** y **WSS** (HTTP/WS únicamente en `localhost`).
- [x] Cero contraseñas, tokens privilegiados ni claves AWS/RDS en el repositorio; Bearer token solo en `sessionStorage`.
- [x] Cero acceso directo a MySQL desde el navegador; cero transmisión de lecturas crudas de sensores.
- [x] Cero uso de `innerHTML` / `outerHTML` / `insertAdjacentHTML`; toda salida remota usa `textContent`.
- [x] Indicadores honestos de API/WSS/RDS (muestra `RDS: Sin verificar` cuando no hay diagnóstico).
- [x] Inicio desarmado en modo local; habilitación mantenida + neutral obligatorio; desarme + STOP ante pérdida de sensores, pantalla oculta o error HTTP/WSS; cero replay al reconectar.
- [x] Simulador de escritorio estrictamente bloqueado al seleccionar modo **Envío real**.

---

## 8. Guía de Integración Futura en `CONTROL` (Práctica 4.1)
1. Copiar únicamente los módulos puros y de captura (`sensor-manager.js`, `orientation-engine.js`, `shake-engine.js`, `command-controller.js`) dentro de `frontend_control/js/sensores/`.
2. Inyectar `sendRemoteCommand` en `CommandController` apuntando al adaptador existente `api.enviarMovimiento()` de `CONTROL` y enlazar `handleWsMessage()` con `controller.recordWsEvent()`.
3. Mantener un selector exclusivo de fuente de control (`Joystick / Botones` vs `Visión CV` vs `Sensores Inerciales`) que desactive listeners y emita `DETENER` antes de alternar entre fuentes o iniciar una secuencia `DEMO`.
4. En la etapa futura con hardware físico conectado, implementar el **watchdog de desconexión** y la **temporización segura de motores/pala** directamente en el firmware del ESP8266/ESP32.

---

**Créditos:** Desarrollado por Brenda Joselyn Hernandez Perez · 2026.
