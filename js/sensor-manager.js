/**
 * @file sensor-manager.js
 * Gestor de sensores inerciales del navegador (DeviceOrientationEvent & DeviceMotionEvent)
 * para la Práctica 5.2 — Electrónica Sensorial para IoT.
 *
 * RESPONSABILIDADES (SRP):
 * - Verificar contexto seguro (HTTPS o localhost).
 * - Solicitar permisos explícitos desde gesto de usuario mediante `requestPermission()` (iOS 13+).
 * - Gestionar ausencia de sensores, lecturas `null`, denegación de permisos y datos atrasados (stale).
 * - Normalizar la orientación de pantalla (portrait/landscape).
 * - Leer `acceleration` sin gravedad o estimar gravedad con filtro pasa-bajas validado (LPF α=0.85).
 * - Transformar la aceleración lineal al eje vertical del mundo (+Z arriba) usando los ángulos Euler W3C.
 * - Retirar todos los listeners y temporizadores limpiamente al desactivar.
 * - NUNCA transmitir lecturas crudas por red.
 */

import { SAFETY_DEFAULTS, SENSOR_DEFAULTS } from "./config.js";
import { normalizeScreenTilt, projectLinearAccelToWorldZ } from "./orientation-engine.js";

function getScreenOrientationAngle() {
  if (typeof window === "undefined") return 0;
  const apiAngle = window.screen?.orientation?.angle;
  if (Number.isFinite(apiAngle)) return ((apiAngle % 360) + 360) % 360;
  if (Number.isFinite(window.orientation)) return ((window.orientation % 360) + 360) % 360;
  return 0;
}

export class SensorManager {
  /**
   * @param {object} opts
   * @param {function(object): void} [opts.onOrientation] Callback con lectura normalizada de orientación
   * @param {function(object): void} [opts.onMotion] Callback con aceleración lineal y vertical mundo
   * @param {function(object): void} [opts.onStatusChange] Callback de estado/permisos/errores
   * @param {function(string): void} [opts.onStale] Callback cuando los datos se atrasan o se pierden
   * @param {function(): number} [opts.now] Reloj monotónico inyectable
   */
  constructor(opts = {}) {
    this.onOrientation = opts.onOrientation || (() => {});
    this.onMotion = opts.onMotion || (() => {});
    this.onStatusChange = opts.onStatusChange || (() => {});
    this.onStale = opts.onStale || (() => {});
    this.now = opts.now || (() => performance.now());

    this.staleMs = opts.staleMs ?? SAFETY_DEFAULTS.SENSOR_STALE_MS;
    this.gravityAlpha = opts.gravityAlpha ?? SENSOR_DEFAULTS.GRAVITY_LPF_ALPHA;

    this.active = false;
    this.permissionState = "idle"; // "idle" | "granted" | "denied" | "unsupported"
    this.lastOrientationTs = null;
    this.lastMotionTs = null;
    this.staleNotified = false;
    this.watchdogTimer = null;

    // Última orientación válida cruda (sin normalizar pantalla) para proyección al eje vertical del mundo
    this.latestRawAngles = { alpha: 0, beta: 0, gamma: 0, valid: false };

    // Estado del filtro pasa-bajas (LPF) para estimar gravedad cuando falta event.acceleration lineal
    this.gravityEstimate = { x: 0, y: 0, z: 9.81, initialized: false };
    this.accelerationSource = "none"; // "linear" | "lpf-gravity-removed" | "none"
    this.hasNonZeroLinear = false;
    this.accelSign = 1; // +1 estándar W3C/Android; -1 si iOS reporta gravedad invertida (-9.81)

    this._boundOrientation = (e) => this.handleDeviceOrientation(e);
    this._boundMotion = (e) => this.handleDeviceMotion(e);
  }

  static checkSupport() {
    const secure = typeof window !== "undefined" ? Boolean(window.isSecureContext) : false;
    const hasOrientation = typeof window !== "undefined" && "DeviceOrientationEvent" in window;
    const hasMotion = typeof window !== "undefined" && "DeviceMotionEvent" in window;
    const needsIosPermission =
      (hasOrientation && typeof window.DeviceOrientationEvent.requestPermission === "function") ||
      (hasMotion && typeof window.DeviceMotionEvent.requestPermission === "function");
    return { secure, hasOrientation, hasMotion, needsIosPermission };
  }

  /**
   * Debe llamarse DIRECTAMENTE dentro del handler de un gesto de usuario (clic/toque)
   * para cumplir con la política de Safari iOS (`requestPermission`).
   */
  async start() {
    if (this.active) {
      return { ok: true, state: "already_active" };
    }

    const support = SensorManager.checkSupport();
    if (!support.secure) {
      this.permissionState = "unsupported";
      const msg = "Los sensores inerciales requieren HTTPS (o localhost). Abre el sitio por HTTPS.";
      this.onStatusChange({ active: false, permissionState: this.permissionState, detail: msg });
      return { ok: false, reason: msg };
    }

    if (!support.hasOrientation && !support.hasMotion) {
      this.permissionState = "unsupported";
      const msg = "Este navegador o equipo no expone DeviceOrientationEvent / DeviceMotionEvent (usa el simulador local en escritorio).";
      this.onStatusChange({ active: false, permissionState: this.permissionState, detail: msg });
      return { ok: false, reason: msg };
    }

    try {
      if (support.hasOrientation && typeof window.DeviceOrientationEvent.requestPermission === "function") {
        const resOri = await window.DeviceOrientationEvent.requestPermission();
        if (resOri !== "granted") {
          this.permissionState = "denied";
          const msg = "Permiso de orientación (giroscopio) denegado por el usuario en iOS.";
          this.onStatusChange({ active: false, permissionState: "denied", detail: msg });
          return { ok: false, reason: msg };
        }
      }

      if (support.hasMotion && typeof window.DeviceMotionEvent.requestPermission === "function") {
        const resMot = await window.DeviceMotionEvent.requestPermission();
        if (resMot !== "granted") {
          this.permissionState = "denied";
          const msg = "Permiso de movimiento (acelerómetro) denegado por el usuario en iOS.";
          this.onStatusChange({ active: false, permissionState: "denied", detail: msg });
          return { ok: false, reason: msg };
        }
      }
    } catch (err) {
      this.permissionState = "denied";
      const msg = `No se obtuvo permiso de sensores: ${err?.message || "solicitud rechazada"}`;
      this.onStatusChange({ active: false, permissionState: "denied", detail: msg });
      return { ok: false, reason: msg };
    }

    this.permissionState = "granted";
    this.active = true;
    const startTs = this.now();
    this.lastOrientationTs = startTs;
    this.lastMotionTs = startTs;
    this.staleNotified = false;
    this.gravityEstimate = { x: 0, y: 0, z: 9.81, initialized: false };
    this.latestRawAngles = { alpha: 0, beta: 0, gamma: 0, valid: false };
    this.hasNonZeroLinear = false;
    this.accelSign = 1;

    window.addEventListener("deviceorientation", this._boundOrientation, true);
    window.addEventListener("devicemotion", this._boundMotion, true);

    this.startWatchdog();
    this.onStatusChange({
      active: true,
      permissionState: "granted",
      detail: "Sensores activos (esperando lecturas válidas de orientación y aceleración)",
    });

    return { ok: true, state: "active" };
  }

  stop(reason = "Sensores desactivados") {
    this.stopWatchdog();
    if (typeof window !== "undefined") {
      window.removeEventListener("deviceorientation", this._boundOrientation, true);
      window.removeEventListener("devicemotion", this._boundMotion, true);
    }
    this.active = false;
    this.staleNotified = false;
    this.latestRawAngles = { alpha: 0, beta: 0, gamma: 0, valid: false };
    this.gravityEstimate = { x: 0, y: 0, z: 9.81, initialized: false };
    this.accelerationSource = "none";

    this.onStatusChange({
      active: false,
      permissionState: this.permissionState,
      detail: reason,
    });
  }

  startWatchdog() {
    this.stopWatchdog();
    this.watchdogTimer = window.setInterval(() => {
      if (!this.active) return;
      const nowMs = this.now();
      const oriAge = this.lastOrientationTs !== null ? nowMs - this.lastOrientationTs : Infinity;
      const motAge = this.lastMotionTs !== null ? nowMs - this.lastMotionTs : Infinity;
      const bothStale = oriAge > this.staleMs && motAge > this.staleMs;
      const oriStale = oriAge > this.staleMs * 1.5;

      if ((bothStale || oriStale) && !this.staleNotified) {
        this.staleNotified = true;
        const msg =
          !this.latestRawAngles.valid
            ? "Sin lecturas válidas de sensores (valores null o equipo sin giroscopio/acelerómetro)"
            : `Datos de sensores atrasados (${Math.round(Math.min(oriAge, motAge))} ms sin muestras)`;
        this.onStale(msg);
      }
    }, 220);
  }

  stopWatchdog() {
    if (this.watchdogTimer !== null) {
      window.clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  handleDeviceOrientation(event) {
    if (!this.active) return;
    const rawAlpha = event?.alpha;
    const rawBeta = event?.beta;
    const rawGamma = event?.gamma;

    // Detectar lecturas null o no finitas (frecuente en escritorio sin hardware inercial)
    if (!Number.isFinite(rawAlpha) || !Number.isFinite(rawBeta) || !Number.isFinite(rawGamma)) {
      return;
    }

    const timestampMs = this.now();
    this.lastOrientationTs = timestampMs;
    this.staleNotified = false;

    this.latestRawAngles = {
      alpha: rawAlpha,
      beta: rawBeta,
      gamma: rawGamma,
      valid: true,
    };

    const screenAngle = getScreenOrientationAngle();
    const norm = normalizeScreenTilt(rawBeta, rawGamma, screenAngle);

    this.onOrientation({
      alpha: rawAlpha,
      beta: norm.beta,
      gamma: norm.gamma,
      rawBeta,
      rawGamma,
      screenAngle,
      absolute: Boolean(event.absolute),
      timestampMs,
      source: "hardware",
    });
  }

  handleDeviceMotion(event) {
    if (!this.active) return;

    const lin = event?.acceleration;
    const inc = event?.accelerationIncludingGravity;
    let ax = null;
    let ay = null;
    let az = null;

    const linValid =
      lin &&
      Number.isFinite(lin.x) &&
      Number.isFinite(lin.y) &&
      Number.isFinite(lin.z);
    const incValid =
      inc &&
      Number.isFinite(inc.x) &&
      Number.isFinite(inc.y) &&
      Number.isFinite(inc.z);

    // Detectar signo de plataforma (iOS Safari suele invertir la gravedad a -9.81 m/s²)
    if (incValid && this.latestRawAngles.valid) {
      const gProj = projectLinearAccelToWorldZ(inc, this.latestRawAngles);
      if (gProj < -5.5) this.accelSign = -1;
      else if (gProj > 5.5) this.accelSign = 1;
    }

    // Algunos teléfonos Android devuelven event.acceleration = {0,0,0} siempre;
    // detectar ceros muertos y usar accelerationIncludingGravity con LPF real.
    const linMagnitude = linValid ? Math.abs(lin.x) + Math.abs(lin.y) + Math.abs(lin.z) : 0;
    if (linMagnitude > 0.02) {
      this.hasNonZeroLinear = true;
    }
    const incHasGravity = incValid && Math.hypot(inc.x, inc.y, inc.z) > 3.0;

    if (linValid && (this.hasNonZeroLinear || !incHasGravity)) {
      ax = lin.x * this.accelSign;
      ay = lin.y * this.accelSign;
      az = lin.z * this.accelSign;
      this.accelerationSource = "linear";
    } else if (incValid) {
      // Estimación validada de gravedad mediante filtro pasa-bajas de primer orden (LPF)
      if (!this.gravityEstimate.initialized) {
        this.gravityEstimate = { x: inc.x, y: inc.y, z: inc.z, initialized: true };
      } else {
        const k = this.gravityAlpha;
        this.gravityEstimate.x = k * this.gravityEstimate.x + (1 - k) * inc.x;
        this.gravityEstimate.y = k * this.gravityEstimate.y + (1 - k) * inc.y;
        this.gravityEstimate.z = k * this.gravityEstimate.z + (1 - k) * inc.z;
      }
      ax = (inc.x - this.gravityEstimate.x) * this.accelSign;
      ay = (inc.y - this.gravityEstimate.y) * this.accelSign;
      az = (inc.z - this.gravityEstimate.z) * this.accelSign;
      this.accelerationSource = "lpf-gravity-removed";
    } else {
      return;
    }

    const timestampMs = this.now();
    this.lastMotionTs = timestampMs;
    this.staleNotified = false;

    const worldZ = projectLinearAccelToWorldZ(
      { x: ax, y: ay, z: az },
      this.latestRawAngles.valid ? this.latestRawAngles : { beta: 0, gamma: 0 }
    );

    this.onMotion({
      ax: Number(ax.toFixed(3)),
      ay: Number(ay.toFixed(3)),
      az: Number(az.toFixed(3)),
      worldZ: Number(worldZ.toFixed(3)),
      accelerationSource: this.accelerationSource,
      intervalMs: Number.isFinite(event.interval) ? event.interval : null,
      timestampMs,
      source: "hardware",
    });
  }
}
