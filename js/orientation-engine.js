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
   * Captura la postura neutral actual del teléfono como referencia (0°, 0°, 0° relativo)
   * y sincroniza el filtro EMA al instante para evitar rezago al armar.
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

    let a = sample.alpha;
    let b = sample.beta;
    let g = sample.gamma;
    if (Math.abs(g) > 90) {
      a = (a + 180) % 360;
      b = b >= 0 ? 180 - b : -180 - b;
      g = g > 0 ? g - 180 : g + 180;
    }
    const normAlpha = ((a % 360) + 360) % 360;

    this.filtered = { alpha: normAlpha, beta: b, gamma: g };
    this.calibration = {
      calibrated: true,
      alpha0: normAlpha,
      beta0: b,
      gamma0: g,
    };
    this.prevCommand = null;

    return { ok: true, calibration: this.getCalibration() };
  }

  /**
   * Recentra únicamente el rumbo horizontal (alpha0) tras una sacudida vertical para que
   * un giro leve de muñeca al sacudir no bloquee el regreso a postura neutral.
   */
  recenterAlphaOnly() {
    if (!this.calibration.calibrated || !this.filtered) return;
    this.calibration.alpha0 = ((this.filtered.alpha % 360) + 360) % 360;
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

    // 0. Desenvolver salto de gimbal W3C cuando el celular pasa de vertical (|gamma| > 90°)
    let inAlpha = sample.alpha;
    let inBeta = sample.beta;
    let inGamma = sample.gamma;
    if (Math.abs(inGamma) > 90) {
      inAlpha = (inAlpha + 180) % 360;
      inBeta = inBeta >= 0 ? 180 - inBeta : -180 - inBeta;
      inGamma = inGamma > 0 ? inGamma - 180 : inGamma + 180;
    }

    // 1. Filtro EMA contra ruido (diferencia circular para alpha en el cruce 359°/0°)
    const k = this.config.emaAlpha;
    if (!this.filtered) {
      this.filtered = {
        alpha: ((inAlpha % 360) + 360) % 360,
        beta: inBeta,
        gamma: inGamma,
      };
    } else {
      const dAlpha = circularAngleDeltaDeg(inAlpha, this.filtered.alpha);
      this.filtered.alpha = (((this.filtered.alpha + k * dAlpha) % 360) + 360) % 360;
      this.filtered.beta = this.filtered.beta + k * (inBeta - this.filtered.beta);
      this.filtered.gamma = this.filtered.gamma + k * (inGamma - this.filtered.gamma);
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

    // Beta relativo: inclinar hacia adelante => 01 ADELANTE, hacia atrás => 02 ATRAS
    if (relBeta <= -betaFwdThresh) {
      activeAxes.push({
        axis: "BETA",
        command: "ADELANTE",
        excess: Math.abs(relBeta) - betaFwdThresh,
        magnitude: Math.abs(relBeta),
        label: `Inclinar adelante (Δβ ${relative.beta}°)`,
      });
    } else if (relBeta >= betaBwdThresh) {
      activeAxes.push({
        axis: "BETA",
        command: "ATRAS",
        excess: Math.abs(relBeta) - betaBwdThresh,
        magnitude: Math.abs(relBeta),
        label: `Inclinar atrás (Δβ +${relative.beta}°)`,
      });
    }

    // Gamma relativo: inclinar izquierda / derecha => giro de orugas (03 / 04)
    if (relGamma <= -gammaLeftThresh) {
      activeAxes.push({
        axis: "GAMMA",
        command: "GIRAR_IZQUIERDA",
        excess: Math.abs(relGamma) - gammaLeftThresh,
        magnitude: Math.abs(relGamma),
        label: `Orugas izquierda (Δγ ${relative.gamma}°)`,
      });
    } else if (relGamma >= gammaRightThresh) {
      activeAxes.push({
        axis: "GAMMA",
        command: "GIRAR_DERECHA",
        excess: Math.abs(relGamma) - gammaRightThresh,
        magnitude: Math.abs(relGamma),
        label: `Orugas derecha (Δγ +${relative.gamma}°)`,
      });
    }

    // Alpha relativo circular (359°/0°): rotar eje horizontal => girar cabina izq/der (05 / 06)
    if (relAlpha >= alphaLeftThresh) {
      activeAxes.push({
        axis: "ALPHA",
        command: "MOVER_IZQUIERDA",
        excess: Math.abs(relAlpha) - alphaLeftThresh,
        magnitude: Math.abs(relAlpha),
        label: `Cabina izquierda (Δα +${relative.alpha}° · giro direccional)`,
      });
    } else if (relAlpha <= -alphaRightThresh) {
      activeAxes.push({
        axis: "ALPHA",
        command: "MOVER_DERECHA",
        excess: Math.abs(relAlpha) - alphaRightThresh,
        magnitude: Math.abs(relAlpha),
        label: `Cabina derecha (Δα ${relative.alpha}° · giro direccional)`,
      });
    }

    // 4. Manejo inteligente de 2+ ejes en teléfono real:
    //    - Al sostener el celular inclinado (~35°–65°), inclinar a los lados (GAMMA) o rotar cabina (ALPHA)
    //      acopla ambos ejes físicamente; entre GAMMA y ALPHA se elige siempre el eje dominante (o el ya enclavado)
    //      para no bloquear jamás los movimientos 03/04 ni 05/06.
    //    - Conflicto real => DETENER inmediato cuando BETA compite fuerte contra otro eje con magnitud similar.
    if (activeAxes.length > 1) {
      activeAxes.sort((a, b) => b.excess - a.excess);
      const first = activeAxes[0];
      const second = activeAxes[1];

      const onlyGammaAndAlpha =
        activeAxes.length === 2 &&
        ((first.axis === "GAMMA" && second.axis === "ALPHA") ||
          (first.axis === "ALPHA" && second.axis === "GAMMA"));

      if (onlyGammaAndAlpha) {
        const latched = activeAxes.find((a) => a.command === this.prevCommand);
        const winner = latched && first.excess - latched.excess < 12 ? latched : first;
        this.prevCommand = winner.command;
        return {
          command: winner.command,
          status: "ACTIVE",
          priorityImmediate: false,
          isNeutral: false,
          gestureLabel: winner.label,
          reason: winner.label,
          raw,
          relative,
        };
      }

      const isClearDominant = first.excess >= second.excess * 1.35 + 6;
      if (!isClearDominant) {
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

      this.prevCommand = first.command;
      return {
        command: first.command,
        status: "ACTIVE",
        priorityImmediate: false,
        isNeutral: false,
        gestureLabel: first.label,
        reason: first.label,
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

/**
 * Los 9 movimientos exactos de la guía visual de la Práctica 5.2 (Electrónica Sensorial IoT).
 */
export const SENSOR_MOVEMENT_CARDS = Object.freeze([
  Object.freeze({ id: "01", command: "ADELANTE",        emoji: "⬆️", title: "Avanzar",       move: "Inclinar hacia adelante",   sensor: "Beta (β)" }),
  Object.freeze({ id: "02", command: "ATRAS",           emoji: "⬇️", title: "Retroceder",    move: "Inclinar hacia atrás",      sensor: "Beta (β)" }),
  Object.freeze({ id: "03", command: "GIRAR_IZQUIERDA", emoji: "⬅️", title: "Orugas Izq.",   move: "Inclinar a la izquierda",   sensor: "Gamma (γ)" }),
  Object.freeze({ id: "04", command: "GIRAR_DERECHA",   emoji: "➡️", title: "Orugas Der.",   move: "Inclinar a la derecha",     sensor: "Gamma (γ)" }),
  Object.freeze({ id: "05", command: "MOVER_IZQUIERDA", emoji: "↩️", title: "Cabina Izq.",   move: "Rotar a la izquierda",      sensor: "Alpha (α)" }),
  Object.freeze({ id: "06", command: "MOVER_DERECHA",   emoji: "↪️", title: "Cabina Der.",   move: "Rotar a la derecha",        sensor: "Alpha (α)" }),
  Object.freeze({ id: "07", command: "SUBIR_BRAZO",     emoji: "🔼", title: "Subir la pala", move: "Sacudir hacia arriba",      sensor: "Acel. ↑" }),
  Object.freeze({ id: "08", command: "BAJAR_BRAZO",     emoji: "🔽", title: "Bajar la pala", move: "Sacudir hacia abajo",       sensor: "Acel. ↓" }),
  Object.freeze({ id: "13", command: "DETENER",         emoji: "🛑", title: "Detener",       move: "Regresar a neutral",        sensor: "Neutral / STOP" }),
]);
