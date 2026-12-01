/**
 * @file config.js
 * Configuración centralizada y contratos REALES verificados del backend AWS FastAPI / RDS / WSS
 * para la Práctica 5.2 — Electrónica Sensorial para IoT.
 *
 * PRINCIPIOS SOLID & SEGURIDAD:
 * - SRP: concentración única de constantes, contratos reales y validación de endpoints.
 * - CERO secretos, contraseñas, tokens privilegiados ni claves AWS/RDS.
 * - Solo HTTPS y WSS en producción (HTTP/WS únicamente en localhost/127.0.0.1).
 * - No modifica aplicaciones previas (4.1 CONTROL, 5.1 CV), backend ni Amazon RDS.
 */

const RUNTIME_STORAGE_KEY = "sensor_lab_5_2_runtime_v1";

/**
 * Contratos reales auditados en vehiculo_iot_api (app/main.py, app/models/schemas.py, app/routers/auth.py).
 */
export const DEFAULT_RUNTIME = Object.freeze({
  API_BASE_URL: "https://52.4.170.82:8000",
  WS_BASE_URL: "wss://52.4.170.82:8000",
  VEHICLE_ID: 1,
});

export const ENDPOINTS = Object.freeze({
  ROOT_HEALTH: "/",
  RDS_HEALTH: "/api/health/db",
  SWAGGER_DOCS: "/docs",
  OPENAPI_JSON: "/openapi.json",
  VEHICULOS: "/api/vehiculos",
  COMANDOS_VEHICULO: (id) => `/api/vehiculos/${encodeURIComponent(id)}/comandos`,
  COMANDOS_QUERY: (id) => `/api/comandos?id_vehiculo=${encodeURIComponent(id)}`,
  ESTADO_VEHICULO: (id) => `/api/vehiculos/${encodeURIComponent(id)}/estado`,
  CONTROL_MOVIMIENTO: "/api/control/movimiento",
  MOVIMIENTOS_ALIAS: "/api/movimientos",
  AUTH_LOGIN: "/api/auth/login",
  AUTH_LOGOUT: "/api/auth/logout",
  INVITADO_PRUEBA: "/api/invitado/solicitar-prueba",
  WS_VEHICULO: (id) => `/ws/${encodeURIComponent(id)}`,
  WS_FALLBACK: "/ws",
});

/**
 * Catálogo oficial real de los 13 comandos de la excavadora IoT en Amazon RDS.
 * Se sincroniza y valida contra GET /api/vehiculos/{id}/comandos cuando la API está en línea.
 */
export const OFFICIAL_CATALOG = Object.freeze([
  Object.freeze({ id_comando: 1,  codigo: 1,  nombre: "ADELANTE",          etiqueta: "01 · ADELANTE",          fuente: "ORIENTACION", eje: "beta-" }),
  Object.freeze({ id_comando: 2,  codigo: 2,  nombre: "ATRAS",             etiqueta: "02 · ATRÁS",             fuente: "ORIENTACION", eje: "beta+" }),
  Object.freeze({ id_comando: 3,  codigo: 3,  nombre: "GIRAR_IZQUIERDA",   etiqueta: "03 · GIRAR IZQUIERDA",   fuente: "ORIENTACION", eje: "gamma-" }),
  Object.freeze({ id_comando: 4,  codigo: 4,  nombre: "GIRAR_DERECHA",     etiqueta: "04 · GIRAR DERECHA",     fuente: "ORIENTACION", eje: "gamma+" }),
  Object.freeze({ id_comando: 5,  codigo: 5,  nombre: "MOVER_IZQUIERDA",   etiqueta: "05 · CABINA IZQUIERDA",  fuente: "ORIENTACION", eje: "alpha+" }),
  Object.freeze({ id_comando: 6,  codigo: 6,  nombre: "MOVER_DERECHA",     etiqueta: "06 · CABINA DERECHA",    fuente: "ORIENTACION", eje: "alpha-" }),
  Object.freeze({ id_comando: 7,  codigo: 7,  nombre: "SUBIR_BRAZO",       etiqueta: "07 · SUBIR PALA/BRAZO",  fuente: "SACUDIDA",    eje: "worldZ+" }),
  Object.freeze({ id_comando: 8,  codigo: 8,  nombre: "BAJAR_BRAZO",       etiqueta: "08 · BAJAR PALA/BRAZO",  fuente: "SACUDIDA",    eje: "worldZ-" }),
  Object.freeze({ id_comando: 9,  codigo: 9,  nombre: "LUZ_LED",           etiqueta: "09 · LUZ / LED",         fuente: "BOTON",       eje: "manual" }),
  Object.freeze({ id_comando: 10, codigo: 10, nombre: "ACTIVAR_SONIDO",    etiqueta: "10 · ACTIVAR SONIDO",    fuente: "BOTON",       eje: "manual" }),
  Object.freeze({ id_comando: 11, codigo: 11, nombre: "DESACTIVAR_SONIDO", etiqueta: "11 · DESACTIVAR SONIDO", fuente: "BOTON",       eje: "manual" }),
  Object.freeze({ id_comando: 12, codigo: 12, nombre: "CONTROL_REMOTO",    etiqueta: "12 · VELOCIDAD",         fuente: "BOTON",       eje: "manual" }),
  Object.freeze({ id_comando: 13, codigo: 13, nombre: "DETENER",           etiqueta: "13 · DETENER (STOP)",    fuente: "SEGURIDAD",   eje: "stop" }),
]);

export const KNOWN_WS_EVENTS = Object.freeze([
  "CONEXION_ESTABLECIDA",
  "MOVIMIENTO_INDIVIDUAL",
  "ESTADO_ACTUALIZADO",
  "DEMO_INICIADA",
  "DEMO_PASO",
  "DEMO_PAUSA",
  "DEMO_FINALIZADA",
  "CLAXON",
  "VOLUMEN_ACTUALIZADO",
  "VELOCIDAD_ACTUALIZADO",
  "VELOCIDAD_ACTUALIZADA",
  "PING",
  "ERROR_RBAC",
]);

/**
 * Parámetros ajustables exigidos por la Práctica 5.2 (Electrónica Sensorial IoT).
 * Nota: `origen` en EjecutarMovimientoRequest tiene max_length = 30 en app/models/schemas.py.
 */
export const SENSOR_DEFAULTS = Object.freeze({
  // Orientación ultra tranquila y poco sensible (evita disparos por temblor o movimientos ajenos)
  TRACK_DEADZONE_DEG: 24,       // Orugas (beta / gamma) zona muerta amplia 24°
  TRACK_EXIT_DEG: 14,           // Histéresis salida orugas (súper estable sin parpadeos)
  CABIN_DEADZONE_DEG: 30,       // Cabina (alpha circular) zona muerta amplia 30°
  CABIN_EXIT_DEG: 18,           // Histéresis salida cabina
  ORIENTATION_EMA_ALPHA: 0.18,  // Filtro EMA suave contra vibraciones de la mano
  CONFLICT_MARGIN_DEG: 10,      // Conflicto solo cuando beta y gamma compiten fuerte a la vez
  INVERT_BETA: false,           // Verificación de signos en teléfono real
  INVERT_GAMMA: false,
  INVERT_ALPHA: false,

  // Sacudida vertical confiable en Android e iOS (sin dobles disparos)
  SHAKE_THRESHOLD_MS2: 4.5,     // Detectable tanto con aceleración lineal como con LPF gravedad
  SHAKE_BRAKE_RATIO: 0.3,       // Frenado opuesto natural (~1.35 m/s²)
  SHAKE_WINDOW_MIN_MS: 60,      // Ventana natural de frenado 60–420 ms
  SHAKE_WINDOW_MAX_MS: 420,
  SHAKE_LOCKOUT_MS: 1400,       // Bloqueo amplio 1400 ms (evita doble conteo sin bloquear inclinaciones)
  SHAKE_PULSE_MS: 700,          // Pulso simulado claro 700 ms antes de DETENER
  GRAVITY_LPF_ALPHA: 0.85,      // Filtro pasa-bajas para estimar gravedad
});

export const SAFETY_DEFAULTS = Object.freeze({
  ORIGIN_TAG: "SENSORES-5.2",
  ORIGIN_STOP_TAG: "PRIORIDAD-DETENER",
  STABLE_CONFIRM_MS: 600,       // Sostener inclinación 600 ms para confirmar (cero disparos ajenos)
  NEUTRAL_STOP_DEBOUNCE_MS: 400,// Estabilidad en neutral 400 ms antes de enviar DETENER
  MIN_DISPATCH_GAP_MS: 1000,    // Ritmo tranquilo en WSS (máx. ~1 comando/seg; STOP botón = 0 ms)
  SENSOR_STALE_MS: 900,         // Ausencia de lecturas > 900 ms => STOP
  FETCH_TIMEOUT_MS: 8000,
  HEALTH_POLL_INTERVAL_MS: 12000,
  WS_INITIAL_RECONNECT_MS: 1500,
  WS_MAX_RECONNECT_MS: 20000,
  WS_MAX_RECONNECT_ATTEMPTS: 6,
  MAX_CONSOLE_LOGS: 120,
});

export function isValidSecureHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isValidSecureWsUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol === "wss:") return true;
    if (u.protocol === "ws:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function deriveWsBaseFromHttp(apiBaseUrl) {
  const u = new URL(apiBaseUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  return u.origin;
}

export function loadRuntimeConfig() {
  try {
    const raw = window.sessionStorage?.getItem(RUNTIME_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_RUNTIME };
    const parsed = JSON.parse(raw);
    const apiBase = isValidSecureHttpUrl(parsed.API_BASE_URL)
      ? parsed.API_BASE_URL.replace(/\/+$/, "")
      : DEFAULT_RUNTIME.API_BASE_URL;
    const wsBase = isValidSecureWsUrl(parsed.WS_BASE_URL)
      ? new URL(parsed.WS_BASE_URL).origin
      : deriveWsBaseFromHttp(apiBase);
    const vehicleId =
      Number.isInteger(Number(parsed.VEHICLE_ID)) && Number(parsed.VEHICLE_ID) > 0
        ? Number(parsed.VEHICLE_ID)
        : DEFAULT_RUNTIME.VEHICLE_ID;

    return { API_BASE_URL: apiBase, WS_BASE_URL: wsBase, VEHICLE_ID: vehicleId };
  } catch {
    return { ...DEFAULT_RUNTIME };
  }
}

export function saveRuntimeConfig({ apiBaseUrl, wsBaseUrl, vehicleId }) {
  const cleanApi = String(apiBaseUrl || "").trim().replace(/\/+$/, "");
  if (!isValidSecureHttpUrl(cleanApi)) {
    throw new Error("La URL de API debe usar HTTPS (solo HTTP en localhost).");
  }
  const rawWs = String(wsBaseUrl || deriveWsBaseFromHttp(cleanApi)).trim().replace(/\/+$/, "");
  if (!isValidSecureWsUrl(rawWs)) {
    throw new Error("La URL de WebSocket debe usar WSS (solo WS en localhost).");
  }
  const cleanWs = new URL(rawWs).origin;
  const cleanVehicleId = Number(vehicleId);
  if (!Number.isInteger(cleanVehicleId) || cleanVehicleId <= 0) {
    throw new Error("El ID de vehículo debe ser un entero positivo.");
  }
  const next = {
    API_BASE_URL: cleanApi,
    WS_BASE_URL: cleanWs,
    VEHICLE_ID: cleanVehicleId,
  };
  try {
    window.sessionStorage?.setItem(RUNTIME_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // sessionStorage restringido
  }
  return next;
}
