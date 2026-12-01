/**
 * @file orientation-engine.js
 * Motor 100 % PURO de interpretación de orientación inercial (alpha, beta, gamma)
 * para la Práctica 5.2 — Electrónica Sensorial para IoT.
 *
 * PRINCIPIOS SOLID (SRP / OCP):
 * - Cero dependencias de DOM, Canvas, Fetch o WebSocket; totalmente reutilizable en CONTROL.
 * - Normalización de orientación de pantalla (0°, 90°, 180°, 270°).
 * - Diferencia circular de `alpha` con manejo exacto del cruce 359° <-> 0°.
 * - Filtro exponencial (EMA) circular para amortiguar ruido de giroscopio.
 * - Calibración neutral, zonas muertas separadas (10° orugas, 15° cabina) e histéresis.
 * - Resolución determinista de conflictos multi-eje => DETENER prioritario.
 * - Signos verificables e invertibles por eje para adaptarse a distintos teléfonos reales.
 */

import { SENSOR_DEFAULTS } from "./config.js";

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Diferencia angular circular más corta en grados dentro de [-180, 180].
 * Maneja sin saltos el cruce 359° <-> 0° (ej. 5° respecto a 355° = +10°; 355° respecto a 5° = -10°).
 */
export function circularAngleDeltaDeg(currentDeg, refDeg) {
  let diff = ((currentDeg - refDeg + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

/**
 * Normaliza beta y gamma al marco de referencia visual de la pantalla (portrait / landscape).
 */
export function normalizeScreenTilt(beta, gamma, screenAngleDeg = 0) {
  const angle = ((Math.round(screenAngleDeg / 90) * 90) % 360 + 360) % 360;
  if (angle === 90) {
    return { beta: -gamma, gamma: beta };
  }
  if (angle === 270) {
    return { beta: gamma, gamma: -beta };
  }
  if (angle === 180) {
    return { beta: -beta, gamma: -gamma };
  }
  return { beta, gamma };
}

/**
 * Proyecta la aceleración lineal del dispositivo (ax, ay, az sin gravedad)
 * sobre el eje vertical del mundo (+Z hacia arriba) usando los ángulos Euler W3C (beta, gamma).
 * Vector vertical del mundo en marco dispositivo: (-cos(β)sin(γ), sin(β), cos(β)cos(γ)).
 */
export function projectLinearAccelToWorldZ(accel, angles) {
  const ax = Number(accel?.x ?? 0);
  const ay = Number(accel?.y ?? 0);
  const az = Number(accel?.z ?? 0);
  const b = ((Number(angles?.beta ?? 0)) * Math.PI) / 180;
  const g = ((Number(angles?.gamma ?? 0)) * Math.PI) / 180;

  const r31 = -Math.cos(b) * Math.sin(g);
  const r32 = Math.sin(b);
  const r33 = Math.cos(b) * Math.cos(g);

  return r31 * ax + r32 * ay + r33 * az;
}

export class OrientationEngine {
  constructor(overrides = {}) {
    this.config = {
      trackDeadzoneDeg: SENSOR_DEFAULTS.TRACK_DEADZONE_DEG,
      trackExitDeg: SENSOR_DEFAULTS.TRACK_EXIT_DEG,
      cabinDeadzoneDeg: SENSOR_DEFAULTS.CABIN_DEADZONE_DEG,
      cabinExitDeg: SENSOR_DEFAULTS.CABIN_EXIT_DEG,
      emaAlpha: SENSOR_DEFAULTS.ORIENTATION_EMA_ALPHA,
      invertBeta: SENSOR_DEFAULTS.INVERT_BETA,
      invertGamma: SENSOR_DEFAULTS.INVERT_GAMMA,
      invertAlpha: SENSOR_DEFAULTS.INVERT_ALPHA,
      ...overrides,
    };

    this.resetCalibration();
    this.resetFilter();
  }

  updateConfig(partial = {}) {
    if (Number.isFinite(partial.trackDeadzoneDeg)) {
      this.config.trackDeadzoneDeg = clamp(partial.trackDeadzoneDeg, 4, 35);
      this.config.trackExitDeg = Math.max(2, Number((this.config.trackDeadzoneDeg * 0.7).toFixed(1)));
    }
    if (Number.isFinite(partial.trackExitDeg)) {
      this.config.trackExitDeg = clamp(partial.trackExitDeg, 2, this.config.trackDeadzoneDeg);
    }
    if (Number.isFinite(partial.cabinDeadzoneDeg)) {
      this.config.cabinDeadzoneDeg = clamp(partial.cabinDeadzoneDeg, 6, 45);
      this.config.cabinExitDeg = Math.max(4, Number((this.config.cabinDeadzoneDeg * 0.72).toFixed(1)));
    }
    if (Number.isFinite(partial.cabinExitDeg)) {
      this.config.cabinExitDeg = clamp(partial.cabinExitDeg, 4, this.config.cabinDeadzoneDeg);
    }
    if (Number.isFinite(partial.emaAlpha)) {
      this.config.emaAlpha = clamp(partial.emaAlpha, 0.1, 1.0);
    }
    if (typeof partial.invertBeta === "boolean") this.config.invertBeta = partial.invertBeta;
    if (typeof partial.invertGamma === "boolean") this.config.invertGamma = partial.invertGamma;
    if (typeof partial.invertAlpha === "boolean") this.config.invertAlpha = partial.invertAlpha;
    return { ...this.config };
  }

  getConfig() {
    return { ...this.config };
  }

  resetFilter() {
    this.filtered = null;
    this.prevCommand = null;
  }

  resetCalibration() {
    this.calibration = {
      calibrated: false,
      alpha0: 0,
      beta0: 0,
      gamma0: 0,
    };
    this.prevCommand = null;
    return this.getCalibration();
  }

  getCalibration() {
    return { ...this.calibration };
  }

  /**
   * Captura la postura neutral actual del teléfono como referencia (0°, 0°, 0° relativo).
   */
  calibrate(sample) {
    if (
      !sample ||
      !Number.isFinite(sample.alpha) ||
      !Number.isFinite(sample.beta) ||
      !Number.isFinite(sample.gamma)
    ) {
      return { ok: false, reason: "Lectura de orientación inválida o ausente para calibrar." };
    }

    const base = this.filtered || sample;
    this.calibration = {
      calibrated: true,
      alpha0: ((base.alpha % 360) + 360) % 360,
      beta0: base.beta,
      gamma0: base.gamma,
    };
    this.prevCommand = null;

    return { ok: true, calibration: this.getCalibration() };
  }

  /**
   * Evalúa una muestra `{ alpha, beta, gamma }` aplicando filtro EMA circular, deltas relativos,
   * zonas muertas (10° orugas / 15° cabina), histéresis y detección de conflictos.
   */
  evaluate(sample) {
    if (
      !sample ||
      !Number.isFinite(sample.alpha) ||
      !Number.isFinite(sample.beta) ||
      !Number.isFinite(sample.gamma)
    ) {
      this.prevCommand = null;
      return {
        command: null,
        status: "NO_DATA",
        priorityImmediate: false,
        isNeutral: false,
        gestureLabel: "Sin lecturas de orientación",
        reason: "Valores alpha/beta/gamma nulos o inválidos",
        raw: null,
        relative: { alpha: 0, beta: 0, gamma: 0 },
      };
    }

    // 1. Filtro EMA contra ruido (diferencia circular para alpha en el cruce 359°/0°)
    const k = this.config.emaAlpha;
    if (!this.filtered) {
      this.filtered = {
        alpha: ((sample.alpha % 360) + 360) % 360,
        beta: sample.beta,
        gamma: sample.gamma,
      };
    } else {
      const dAlpha = circularAngleDeltaDeg(sample.alpha, this.filtered.alpha);
      this.filtered.alpha = (((this.filtered.alpha + k * dAlpha) % 360) + 360) % 360;
      this.filtered.beta = this.filtered.beta + k * (sample.beta - this.filtered.beta);
      this.filtered.gamma = this.filtered.gamma + k * (sample.gamma - this.filtered.gamma);
    }

    // 2. Deltas relativos respecto a la postura neutral calibrada (con verificación de signo)
    const signBeta = this.config.invertBeta ? -1 : 1;
    const signGamma = this.config.invertGamma ? -1 : 1;
    const signAlpha = this.config.invertAlpha ? -1 : 1;

    const relAlpha = circularAngleDeltaDeg(this.filtered.alpha, this.calibration.alpha0) * signAlpha;
    const relBeta = (this.filtered.beta - this.calibration.beta0) * signBeta;
    const relGamma = (this.filtered.gamma - this.calibration.gamma0) * signGamma;

    const relative = {
      alpha: Number(relAlpha.toFixed(1)),
      beta: Number(relBeta.toFixed(1)),
      gamma: Number(relGamma.toFixed(1)),
    };

    const raw = {
      alpha: Number(this.filtered.alpha.toFixed(1)),
      beta: Number(this.filtered.beta.toFixed(1)),
      gamma: Number(this.filtered.gamma.toFixed(1)),
    };

    // 3. Evaluación con zona muerta e histéresis por eje
    const cfg = this.config;
    const betaFwdThresh = this.prevCommand === "ADELANTE" ? cfg.trackExitDeg : cfg.trackDeadzoneDeg;
    const betaBwdThresh = this.prevCommand === "ATRAS" ? cfg.trackExitDeg : cfg.trackDeadzoneDeg;
    const gammaLeftThresh = this.prevCommand === "GIRAR_IZQUIERDA" ? cfg.trackExitDeg : cfg.trackDeadzoneDeg;
    const gammaRightThresh = this.prevCommand === "GIRAR_DERECHA" ? cfg.trackExitDeg : cfg.trackDeadzoneDeg;
    const alphaLeftThresh = this.prevCommand === "MOVER_IZQUIERDA" ? cfg.cabinExitDeg : cfg.cabinDeadzoneDeg;
    const alphaRightThresh = this.prevCommand === "MOVER_DERECHA" ? cfg.cabinExitDeg : cfg.cabinDeadzoneDeg;

    const activeAxes = [];

    // Beta relativo: inclinar la parte superior del teléfono hacia adelante reduce beta (Δβ <= -10°) => ADELANTE
    if (relBeta <= -betaFwdThresh) {
      activeAxes.push({
        axis: "BETA",
        command: "ADELANTE",
        label: `Inclinación adelante (Δβ ${relative.beta}°)`,
      });
    } else if (relBeta >= betaBwdThresh) {
      activeAxes.push({
        axis: "BETA",
        command: "ATRAS",
        label: `Inclinación atrás (Δβ +${relative.beta}°)`,
      });
    }

    // Gamma relativo: inclinar a izquierda (Δγ <= -10°) / derecha (Δγ >= +10°) => giro de orugas
    if (relGamma <= -gammaLeftThresh) {
      activeAxes.push({
        axis: "GAMMA",
        command: "GIRAR_IZQUIERDA",
        label: `Orugas izquierda (Δγ ${relative.gamma}°)`,
      });
    } else if (relGamma >= gammaRightThresh) {
      activeAxes.push({
        axis: "GAMMA",
        command: "GIRAR_DERECHA",
        label: `Orugas derecha (Δγ +${relative.gamma}°)`,
      });
    }

    // Alpha relativo circular (359°/0°): rotación direccional de cabina (sin prometer ángulo físico exacto)
    if (relAlpha >= alphaLeftThresh) {
      activeAxes.push({
        axis: "ALPHA",
        command: "MOVER_IZQUIERDA",
        label: `Cabina izquierda (Δα +${relative.alpha}° · giro direccional)`,
      });
    } else if (relAlpha <= -alphaRightThresh) {
      activeAxes.push({
        axis: "ALPHA",
        command: "MOVER_DERECHA",
        label: `Cabina derecha (Δα ${relative.alpha}° · giro direccional)`,
      });
    }

    // 4. Conflicto multi-eje simultáneo => DETENER prioritario (un solo movimiento activo)
    if (activeAxes.length > 1) {
      const names = activeAxes.map((a) => a.command).join(" + ");
      this.prevCommand = "DETENER";
      return {
        command: "DETENER",
        status: "CONFLICT",
        priorityImmediate: true,
        isNeutral: false,
        gestureLabel: `Conflicto multi-eje (${names}) → DETENER`,
        reason: `Conflicto simultáneo en ${activeAxes.length} ejes (${names}) resuelto con STOP`,
        raw,
        relative,
      };
    }

    // 5. Un único eje activo limpio
    if (activeAxes.length === 1) {
      const chosen = activeAxes[0];
      this.prevCommand = chosen.command;
      return {
        command: chosen.command,
        status: "ACTIVE",
        priorityImmediate: false,
        isNeutral: false,
        gestureLabel: chosen.label,
        reason: chosen.label,
        raw,
        relative,
      };
    }

    // 6. Postura neutral dentro de zona muerta (10° orugas / 15° cabina)
    this.prevCommand = null;
    return {
      command: null,
      status: "NEUTRAL",
      priorityImmediate: false,
      isNeutral: true,
      gestureLabel: "Neutral (zona muerta segura)",
      reason: "Teléfono en zona muerta neutral",
      raw,
      relative,
    };
  }
}

/**
 * Función pura sin efectos secundarios para pruebas o integración externa.
 */
export function evaluateOrientationPure(sample, options = {}) {
  const engine = new OrientationEngine({ emaAlpha: 1.0, ...(options.config || {}) });
  if (options.calibration) {
    engine.calibration = {
      calibrated: Boolean(options.calibration.calibrated),
      alpha0: Number(options.calibration.alpha0 ?? 0),
      beta0: Number(options.calibration.beta0 ?? 0),
      gamma0: Number(options.calibration.gamma0 ?? 0),
    };
  }
  engine.prevCommand = options.prevCommand ?? null;
  const result = engine.evaluate(sample);
  return { ...result, nextPrevCommand: engine.prevCommand };
}
