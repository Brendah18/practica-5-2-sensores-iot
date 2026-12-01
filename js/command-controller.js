/**
 * @file command-controller.js
 * Máquina de estados determinista y árbitro de seguridad (100 % puro, sin DOM ni red)
 * para la Práctica 5.2 — Electrónica Sensorial para IoT.
 *
 * GARANTÍAS DE CONTROL SEGURO (SOLID — SRP / DIP):
 * - Inicia DESARMADO y en modo SIMULACIÓN LOCAL (`mode = "LOCAL"`).
 * - Exige habilitación mantenida (dead-man switch) + postura NEUTRAL antes de armar.
 * - Al soltar la habilitación, ocultar la pantalla, perder datos de sensores (stale/null)
 *   o perder API/WSS: desarma inmediatamente y solicita DETENER si hay canal disponible.
 * - Un solo movimiento activo a la vez; neutral y conflictos resueltos con DETENER.
 * - Suspende interpretación de orientación durante reconocimiento y pulso de sacudida,
 *   y exige volver a postura NEUTRAL antes de rearmar la orientación tras una sacudida.
 * - Confirma gestos de orientación estables durante 250 ms (ajustable); cero ráfagas por evento.
 * - Descarta respuestas HTTP tardías tras STOP (`stopEpoch`) y prohíbe reproducir comandos al reconectar.
 * - Nunca afirma detención física: el futuro watchdog y temporización de motores van en hardware.
 */

import { OFFICIAL_CATALOG, SAFETY_DEFAULTS } from "./config.js";

export class CommandController {
  /**
   * @param {object} deps
   * @param {function(object): Promise<object>} [deps.sendRemoteCommand] Adaptador REST inyectable (DIP)
   * @param {function(object): void} [deps.onStateChange] Callback de actualización de UI
   * @param {function(string, string): void} [deps.onLog] Callback de bitácora acotada
   * @param {function(): number} [deps.now] Reloj monotónico inyectable para pruebas deterministas
   */
  constructor(deps = {}) {
    this.sendRemoteCommand = deps.sendRemoteCommand || null;
    this.onStateChange = deps.onStateChange || (() => {});
    this.onLog = deps.onLog || (() => {});
    this.now = deps.now || (() => performance.now());

    this.catalogByName = new Map();
    this.setCatalog(OFFICIAL_CATALOG);

    // Estado seguro inicial (5 estados explícitos: DESARMADO | LOCAL | ARMADO | ENVIANDO | ERROR)
    this.mode = "LOCAL"; // "LOCAL" | "REMOTE"
    this.holdActive = false;
    this.continuousArm = false; // Permite armar seguro manos libres (para sacudidas ↑/↓ sin soltar por accidente)
    this.armed = false;
    this.errorFlag = false;
    this.lastErrorReason = null;
    this.apiAvailable = false;
    this.wsAvailable = false;
    this.sensorsHealthy = false;
    this.lastKnownNeutral = false;
    this.requiresNeutralReset = true; // Exige postura neutral antes de armar o tras sacudida
    this.orientationSuspended = false;

    // Temporizadores tranquilos anti-ráfagas (550 ms confirmación, 350 ms neutral, 900 ms pausa WSS)
    this.stableConfirmMs = SAFETY_DEFAULTS.STABLE_CONFIRM_MS;
    this.neutralStopDebounceMs = SAFETY_DEFAULTS.NEUTRAL_STOP_DEBOUNCE_MS;
    this.minDispatchGapMs = SAFETY_DEFAULTS.MIN_DISPATCH_GAP_MS;
    this.candidateCommand = null;
    this.candidateSinceMs = null;
    this.neutralSinceMs = null;
    this.lastDispatchMs = -Infinity;
    this.confirmProgress = { active: false, command: null, elapsedMs: 0, thresholdMs: this.stableConfirmMs, percent: 0 };

    // Estado de despacho y trazabilidad separada en 4 etapas
    this.activeCommand = "DETENER";
    this.requestSequence = 0;
    this.stopEpoch = 0;
    this.inFlight = false;
    this.lastRequested = null;
    this.lastHttpResult = null;
    this.lastWsEvent = null;
    this.armBlockReason = "Mantén presionado el botón de habilitación con el teléfono en postura neutral.";
  }

  computeSystemState() {
    if (this.errorFlag) return "ERROR";
    if (this.inFlight && this.mode === "REMOTE") return "ENVIANDO";
    if (!this.armed) return "DESARMADO";
    return this.mode === "REMOTE" ? "ARMADO" : "LOCAL";
  }

  setCatalog(items) {
    if (!Array.isArray(items) || items.length === 0) return;
    const next = new Map();
    for (const item of items) {
      const key = String(item?.nombre || "").trim().toUpperCase();
      const id = Number(item?.id_comando);
      if (!key || !Number.isInteger(id) || id <= 0) continue;
      const official = OFFICIAL_CATALOG.find((c) => c.nombre === key);
      next.set(key, {
        id_comando: id,
        codigo: Number(item?.codigo ?? id),
        nombre: key,
        etiqueta: item?.etiqueta || official?.etiqueta || `${String(id).padStart(2, "0")} · ${key}`,
        fuente: official?.fuente || "ORIENTACION",
      });
    }
    if (next.size > 0) this.catalogByName = next;
  }

  resolveCommandEntry(name) {
    return this.catalogByName.get(String(name || "").trim().toUpperCase()) || null;
  }

  setStableConfirmMs(ms) {
    if (Number.isFinite(ms) && ms >= 50 && ms <= 1500) {
      this.stableConfirmMs = Math.round(ms);
      this.emitState();
    }
  }

  setSensorHealth(isHealthy, detail = "") {
    const prev = this.sensorsHealthy;
    this.sensorsHealthy = Boolean(isHealthy);
    if (!this.sensorsHealthy && (this.armed || this.activeCommand !== "DETENER")) {
      this.failSafeDisarm(detail || "Pérdida o ausencia de datos de sensores", {
        tryRemoteStop: this.apiAvailable,
        markError: true,
      });
    } else if (prev !== this.sensorsHealthy) {
      this.emitState();
    }
  }

  setChannelHealth({ apiAvailable, wsAvailable }) {
    const prevApi = this.apiAvailable;
    const prevWs = this.wsAvailable;
    if (typeof apiAvailable === "boolean") this.apiAvailable = apiAvailable;
    if (typeof wsAvailable === "boolean") this.wsAvailable = wsAvailable;

    if (this.mode === "REMOTE" && this.armed && (!this.apiAvailable || !this.wsAvailable)) {
      const lost = !this.apiAvailable ? "API REST" : "WSS";
      this.failSafeDisarm(`Pérdida de canal ${lost}`, {
        tryRemoteStop: this.apiAvailable,
        markError: true,
      });
    } else if (prevApi !== this.apiAvailable || prevWs !== this.wsAvailable) {
      this.emitState();
    }
  }

  canArmRemote() {
    return Boolean(this.apiAvailable && this.wsAvailable && typeof this.sendRemoteCommand === "function");
  }

  setMode(nextMode) {
    const target = nextMode === "REMOTE" ? "REMOTE" : "LOCAL";
    if (target === "REMOTE" && !this.canArmRemote()) {
      this.onLog("warn", "Envío real bloqueado: API REST y WSS deben estar en línea.");
      this.emitState();
      return { ok: false, reason: "API y WSS deben estar disponibles antes de habilitar envío real." };
    }

    const hadMovement = this.activeCommand && this.activeCommand !== "DETENER";
    this.mode = target;
    this.armed = false;
    this.holdActive = false;
    this.continuousArm = false;
    this.errorFlag = false;
    this.lastErrorReason = null;
    this.requiresNeutralReset = true;
    this.clearTimers();

    this.onLog(
      "info",
      target === "REMOTE"
        ? "Modo ENVÍO REAL seleccionado (desarmado; exige habilitación mantenida y postura neutral)."
        : "Modo SIMULACIÓN LOCAL seleccionado (ninguna petición sale a la red)."
    );

    if (hadMovement) {
      this.requestPriorityStop("Cambio de modo de operación");
    } else {
      this.emitState();
    }
    return { ok: true, mode: this.mode };
  }

  /**
   * Habilitación mantenida (dead-man switch):
   * - Al presionar: exige sensores activos, postura NEUTRAL y (en remoto) API+WSS en línea.
   * - Al soltar: desarma de inmediato y solicita DETENER si había movimiento activo.
   */
  setHoldActive(isPressed) {
    const want = Boolean(isPressed);
    if (!want) {
      const wasArmed = this.armed;
      const hadActive = this.activeCommand && this.activeCommand !== "DETENER";
      this.holdActive = false;
      this.continuousArm = false;
      this.armed = false;
      this.requiresNeutralReset = true;
      this.clearTimers();
      this.armBlockReason = "Habilitación liberada (estado seguro DESARMADO).";

      if (wasArmed || hadActive) {
        this.onLog("warn", "Habilitación mantenida liberada -> desarme y solicitud de DETENER.");
        this.triggerDispatch("DETENER", {
          isPriorityStop: true,
          reason: "Liberación de habilitación mantenida",
          timestampMs: this.now(),
          forceEvenIfDisarmed: this.mode === "REMOTE" && this.apiAvailable,
        });
      } else {
        this.emitState();
      }
      return { ok: true, armed: false };
    }

    // Validaciones obligatorias antes de armar
    this.holdActive = true;

    if (!this.sensorsHealthy) {
      this.armed = false;
      this.armBlockReason = "Activa los sensores (o simulador local) antes de habilitar.";
      this.onLog("warn", this.armBlockReason);
      this.emitState();
      return { ok: false, reason: this.armBlockReason };
    }

    if (this.mode === "REMOTE" && !this.canArmRemote()) {
      this.armed = false;
      this.armBlockReason = "Bloqueado envío real: API AWS o WSS no disponibles.";
      this.onLog("error", this.armBlockReason);
      this.emitState();
      return { ok: false, reason: this.armBlockReason };
    }

    if (!this.lastKnownNeutral) {
      this.armed = false;
      this.armBlockReason = "Coloca el teléfono en postura NEUTRAL (zona muerta) antes de armar.";
      this.onLog("warn", this.armBlockReason);
      this.emitState();
      return { ok: false, reason: this.armBlockReason };
    }

    this.continuousArm = false;
    this.armed = true;
    this.errorFlag = false;
    this.lastErrorReason = null;
    this.requiresNeutralReset = false;
    this.armBlockReason = "";
    this.clearTimers();
    this.onLog(
      "success",
      `Control ${this.mode === "REMOTE" ? "REAL (REST+WSS)" : "LOCAL"} ARMADO (habilitación mantenida activa).`
    );
    this.emitState();
    return { ok: true, armed: true };
  }

  /**
   * Habilitación explícita continua (manos libres): exige sensores activos, postura NEUTRAL y API+WSS en remoto.
   * Ideal en teléfono real para rotar cabina (α) y sacudir arriba/abajo (07/08) sin que se suelte el pulgar.
   * Sigue desarmando y enviando DETENER al pulsar Desarmar, DETENER, ocultar pantalla o perder canal.
   */
  setContinuousArm(shouldArm) {
    const want = Boolean(shouldArm);
    if (!want) {
      const wasArmed = this.armed;
      const hadActive = this.activeCommand && this.activeCommand !== "DETENER";
      this.continuousArm = false;
      this.holdActive = false;
      this.armed = false;
      this.requiresNeutralReset = true;
      this.clearTimers();
      this.armBlockReason = "Control desarmado manualmente.";
      if (wasArmed || hadActive) {
        this.triggerDispatch("DETENER", {
          isPriorityStop: true,
          reason: "Desarme manual de control sensorial",
          timestampMs: this.now(),
          forceEvenIfDisarmed: this.mode === "REMOTE" && this.apiAvailable,
        });
      } else {
        this.emitState();
      }
      return { ok: true, armed: false };
    }

    if (!this.sensorsHealthy) {
      this.armBlockReason = "Activa los sensores primero antes de armar.";
      this.onLog("warn", this.armBlockReason);
      this.emitState();
      return { ok: false, reason: this.armBlockReason };
    }
    if (this.mode === "REMOTE" && !this.canArmRemote()) {
      this.armBlockReason = "Bloqueado envío real: API AWS y WSS deben estar en línea.";
      this.onLog("error", this.armBlockReason);
      this.emitState();
      return { ok: false, reason: this.armBlockReason };
    }
    if (!this.lastKnownNeutral) {
      this.armBlockReason = "Pon el teléfono en postura NEUTRAL (o pulsa Calibrar) antes de armar.";
      this.onLog("warn", this.armBlockReason);
      this.emitState();
      return { ok: false, reason: this.armBlockReason };
    }

    this.continuousArm = true;
    this.holdActive = false;
    this.armed = true;
    this.errorFlag = false;
    this.lastErrorReason = null;
    this.requiresNeutralReset = false;
    this.armBlockReason = "";
    this.clearTimers();
    this.onLog(
      "success",
      `Control ${this.mode === "REMOTE" ? "REAL (REST+WSS)" : "LOCAL"} ARMADO (modo manos libres para los 9 movimientos).`
    );
    this.emitState();
    return { ok: true, armed: true };
  }

  clearTimers() {
    this.candidateCommand = null;
    this.candidateSinceMs = null;
    this.neutralSinceMs = null;
    this.confirmProgress = { active: false, command: null, elapsedMs: 0, thresholdMs: this.stableConfirmMs, percent: 0 };
  }

  setConfirmProgress(command, elapsedMs, thresholdMs) {
    const safeThresh = Math.max(1, thresholdMs);
    const clamped = Math.max(0, Math.min(elapsedMs, safeThresh));
    this.confirmProgress = {
      active: true,
      command,
      elapsedMs: Math.round(clamped),
      thresholdMs: Math.round(safeThresh),
      percent: Math.min(100, Math.round((clamped / safeThresh) * 100)),
    };
  }

  /**
   * Procesa una evaluación de orientación (`OrientationEngine.evaluate`).
   */
  processOrientation(oriEval, timestampMs = this.now()) {
    if (!oriEval) return { action: "NONE" };

    this.lastKnownNeutral = Boolean(oriEval.isNeutral);

    if (oriEval.status === "NO_DATA") {
      this.clearTimers();
      if (this.armed || this.activeCommand !== "DETENER") {
        this.failSafeDisarm("Lectura de orientación nula o ausente", {
          tryRemoteStop: this.apiAvailable,
          markError: true,
        });
        return { action: "DISPATCH_FAILSAFE_STOP", command: "DETENER" };
      }
      return { action: "NO_DATA" };
    }

    // Si estaba esperando neutral tras una sacudida o intento de armado inclinado:
    if (this.requiresNeutralReset && oriEval.isNeutral) {
      this.requiresNeutralReset = false;
      if ((this.holdActive || this.continuousArm) && !this.armed && this.sensorsHealthy && (this.mode === "LOCAL" || this.canArmRemote())) {
        this.armed = true;
        this.errorFlag = false;
        this.armBlockReason = "";
        this.onLog("success", "Postura neutral detectada -> control rearmado.");
        this.emitState();
      }
    }

    // Si la orientación está suspendida por sacudida vertical activa, ignorar inclinaciones
    if (this.orientationSuspended) {
      this.clearTimers();
      return { action: "SUSPENDED_BY_SHAKE" };
    }

    if (!this.armed) {
      this.clearTimers();
      return { action: "DISARMED" };
    }

    // Si se requiere neutral antes de volver a comandar orientación (p. ej. tras sacudida)
    if (this.requiresNeutralReset) {
      this.clearTimers();
      return { action: "WAITING_NEUTRAL" };
    }

    // 1. Conflicto multi-eje => DETENER prioritario inmediato (0 ms)
    if (oriEval.priorityImmediate && oriEval.command === "DETENER") {
      this.clearTimers();
      if (this.activeCommand !== "DETENER") {
        this.triggerDispatch("DETENER", {
          isPriorityStop: true,
          reason: oriEval.reason || "Conflicto multi-eje -> DETENER",
          timestampMs,
        });
        return { action: "DISPATCH_CONFLICT_STOP", command: "DETENER" };
      }
      return { action: "HOLD_STOP", command: "DETENER" };
    }

    // 2. Postura neutral => detener movimiento activo tras breve debounce estable (220 ms, sin rebotes)
    if (oriEval.isNeutral || !oriEval.command) {
      this.candidateCommand = null;
      this.candidateSinceMs = null;
      if (this.activeCommand !== "DETENER") {
        if (this.neutralSinceMs === null) {
          this.neutralSinceMs = timestampMs;
        }
        const neutralElapsed = timestampMs - this.neutralSinceMs;
        if (neutralElapsed < this.neutralStopDebounceMs) {
          this.setConfirmProgress("DETENER", neutralElapsed, this.neutralStopDebounceMs);
          return { action: "CONFIRMING_NEUTRAL_STOP", elapsedMs: Math.round(neutralElapsed) };
        }
        this.clearTimers();
        this.triggerDispatch("DETENER", {
          isPriorityStop: true,
          reason: `Retorno estable a posición neutral (${Math.round(neutralElapsed)} ms)`,
          timestampMs,
        });
        return { action: "DISPATCH_NEUTRAL_STOP", command: "DETENER" };
      }
      this.clearTimers();
      return { action: "IDLE_NEUTRAL" };
    }

    // 3. Gesto de orientación activo (01..06): confirmar estabilidad >= 450 ms + pausa WSS tranquila
    this.neutralSinceMs = null;
    const targetCmd = oriEval.command;
    if (this.activeCommand === targetCmd) {
      this.clearTimers();
      return { action: "HOLD_ACTIVE", command: targetCmd };
    }

    if (this.candidateCommand !== targetCmd) {
      this.candidateCommand = targetCmd;
      this.candidateSinceMs = timestampMs;
      this.setConfirmProgress(targetCmd, 0, this.stableConfirmMs);
      return { action: "CONFIRMING", candidate: targetCmd, elapsedMs: 0, thresholdMs: this.stableConfirmMs };
    }

    const elapsed = timestampMs - (this.candidateSinceMs ?? timestampMs);
    if (elapsed < this.stableConfirmMs) {
      this.setConfirmProgress(targetCmd, elapsed, this.stableConfirmMs);
      return {
        action: "CONFIRMING",
        candidate: targetCmd,
        elapsedMs: Math.round(elapsed),
        thresholdMs: this.stableConfirmMs,
      };
    }

    // Pausa tranquila entre cambios en el WebSocket (evita ráfagas al pasar de un gesto a otro)
    const sinceLastDispatch = timestampMs - this.lastDispatchMs;
    if (Number.isFinite(sinceLastDispatch) && sinceLastDispatch < this.minDispatchGapMs) {
      this.setConfirmProgress(targetCmd, this.stableConfirmMs, this.stableConfirmMs);
      return { action: "PACING_COOLDOWN", candidate: targetCmd, remainingMs: Math.round(this.minDispatchGapMs - sinceLastDispatch) };
    }

    this.clearTimers();
    this.lastDispatchMs = timestampMs;
    this.triggerDispatch(targetCmd, {
      isPriorityStop: false,
      reason: `Orientación estable (${Math.round(elapsed)} ms): ${oriEval.gestureLabel}`,
      timestampMs,
    });
    return { action: "DISPATCHED", command: targetCmd };
  }

  /**
   * Procesa el resultado de `ShakeEngine.processSample`.
   * Suspende orientación durante reconocimiento/pulso y exige neutral antes de rearmar orientación.
   */
  processShake(shakeRes, timestampMs = this.now()) {
    if (!shakeRes) return { action: "NONE" };

    this.orientationSuspended = Boolean(shakeRes.suspendOrientation);
    if (this.orientationSuspended) {
      this.clearTimers();
    }

    // Fin del pulso simulado -> solicitar DETENER y exigir neutral antes de rearmar orientación
    if (shakeRes.pulseJustEnded) {
      this.requiresNeutralReset = true;
      if (this.activeCommand !== "DETENER") {
        this.triggerDispatch("DETENER", {
          isPriorityStop: true,
          reason: "Fin de pulso simulado de sacudida · exige neutral para rearmar orientación",
          timestampMs,
          forceEvenIfDisarmed: this.mode === "REMOTE" && this.apiAvailable,
        });
        return { action: "SHAKE_PULSE_END_STOP", command: "DETENER" };
      }
      this.emitState();
      return { action: "SHAKE_PULSE_END_IDLE" };
    }

    // Disparo confirmado de sacudida vertical (07 SUBIR_BRAZO / 08 BAJAR_BRAZO)
    if (shakeRes.triggeredCommand) {
      if (!this.armed) {
        this.onLog("info", `[DESARMADO] Sacudida detectada (${shakeRes.triggeredCommand}) ignorada por control desarmado.`);
        return { action: "SHAKE_IGNORED_DISARMED", command: shakeRes.triggeredCommand };
      }

      this.requiresNeutralReset = true;
      this.clearTimers();
      this.lastDispatchMs = timestampMs;
      this.triggerDispatch(shakeRes.triggeredCommand, {
        isPriorityStop: false,
        reason: shakeRes.detail || `Sacudida vertical: ${shakeRes.triggeredCommand}`,
        timestampMs,
      });
      return { action: "SHAKE_DISPATCHED", command: shakeRes.triggeredCommand };
    }

    return { action: this.orientationSuspended ? "SHAKE_SUSPENDING_ORIENTATION" : "SHAKE_IDLE" };
  }

  /**
   * Botones explícitos de mecanismos restantes del catálogo (09 Luz, 10/11 Sonido, 12 Velocidad).
   */
  triggerManualMechanism(commandName) {
    const entry = this.resolveCommandEntry(commandName);
    if (!entry) {
      this.onLog("error", `Mecanismo "${commandName}" inválido fuera de catálogo.`);
      return { ok: false, reason: "Comando fuera de catálogo." };
    }
    if (this.mode === "REMOTE" && !this.canArmRemote()) {
      this.onLog("error", `Bloqueado ${entry.etiqueta}: API o WSS no disponibles.`);
      return { ok: false, reason: "API y WSS deben estar en línea." };
    }
    this.triggerDispatch(entry.nombre, {
      isPriorityStop: false,
      reason: `Botón manual de mecanismo (${entry.etiqueta})`,
      timestampMs: this.now(),
      forceEvenIfDisarmed: true,
    });
    return { ok: true, command: entry.nombre };
  }

  /**
   * Botón DETENER prioritario (o atajo Espacio/Esc) — 0 ms inmediato.
   */
  requestPriorityStop(reason = "Botón DETENER prioritario") {
    this.stopEpoch += 1;
    this.armed = false;
    this.holdActive = false;
    this.continuousArm = false;
    this.requiresNeutralReset = true;
    this.clearTimers();
    this.triggerDispatch("DETENER", {
      isPriorityStop: true,
      reason,
      timestampMs: this.now(),
      forceEvenIfDisarmed: this.mode === "REMOTE" && this.apiAvailable,
    });
    return { action: "DISPATCH_PRIORITY_STOP", command: "DETENER" };
  }

  /**
   * Desarme seguro ante fallos (pantalla oculta, sensores stale, caída API/WSS, error HTTP).
   * Nunca encola comandos para reproducir tras reconectar.
   */
  failSafeDisarm(reason, { tryRemoteStop = true, markError = false } = {}) {
    const wasArmed = this.armed;
    const hadMovement = this.activeCommand && this.activeCommand !== "DETENER";
    this.stopEpoch += 1;
    this.armed = false;
    this.holdActive = false;
    this.continuousArm = false;
    this.requiresNeutralReset = true;
    this.clearTimers();

    if (markError) {
      this.errorFlag = true;
      this.lastErrorReason = reason;
    }

    this.onLog(
      markError ? "error" : "warn",
      `Desarme seguro: ${reason}. Cero reproducción de comandos al reconectar.`
    );

    if ((wasArmed || hadMovement) && tryRemoteStop && this.mode === "REMOTE" && this.apiAvailable) {
      this.triggerDispatch("DETENER", {
        isPriorityStop: true,
        reason: `Fail-safe STOP (${reason})`,
        timestampMs: this.now(),
        forceEvenIfDisarmed: true,
      });
    } else {
      if (this.mode === "REMOTE" && !this.apiAvailable && (wasArmed || hadMovement)) {
        this.onLog("warn", "Sin canal REST disponible: desarmado local (no se afirma detención física sin watchdog hardware).");
      }
      this.activeCommand = "DETENER";
      this.emitState();
    }
  }

  recordWsEvent(wsPayload) {
    if (!wsPayload || typeof wsPayload !== "object") return;
    const cmdNombre =
      wsPayload.comando ||
      wsPayload.estado?.comando ||
      wsPayload.accion ||
      wsPayload.evento ||
      "DESCONOCIDO";
    const idCmd = wsPayload.id_comando ?? wsPayload.estado?.id_comando ?? wsPayload.codigo_num ?? null;
    const origen = wsPayload.origen || null;

    const correlated =
      Boolean(this.lastRequested) &&
      String(cmdNombre).toUpperCase() === String(this.lastRequested.nombre).toUpperCase() &&
      (idCmd === null || Number(idCmd) === Number(this.lastRequested.id_comando));

    this.lastWsEvent = {
      evento: String(wsPayload.evento || "EVENTO_WSS"),
      comando: String(cmdNombre),
      id_comando: idCmd,
      origen,
      fecha: wsPayload.estado?.fecha_actualizacion || new Date().toISOString(),
      receivedAt: new Date().toISOString(),
      correlated,
      physicalDisclaimer: "Evento de red WSS (no confirma ejecución ni detención física sin watchdog hardware)",
    };

    this.emitState();
  }

  async triggerDispatch(commandName, { isPriorityStop, reason, timestampMs, forceEvenIfDisarmed = false }) {
    const entry = this.resolveCommandEntry(commandName);
    if (!entry) {
      this.onLog("error", `Comando "${commandName}" ausente en catálogo; rechazado.`);
      return;
    }

    if (!this.armed && !forceEvenIfDisarmed) {
      this.emitState();
      return;
    }

    this.activeCommand = entry.nombre;
    const seq = ++this.requestSequence;
    const origen = isPriorityStop ? SAFETY_DEFAULTS.ORIGIN_STOP_TAG : SAFETY_DEFAULTS.ORIGIN_TAG;

    this.lastRequested = {
      seq,
      id_comando: entry.id_comando,
      codigo: entry.codigo,
      nombre: entry.nombre,
      origen,
      mode: this.mode,
      reason,
      at: new Date().toISOString(),
    };

    // Simulación local: cero tráfico HTTP/WSS
    if (this.mode === "LOCAL") {
      this.lastHttpResult = {
        status: "Simulado (Local)",
        ok: true,
        detail: `Simulación local #${seq} (POST no emitido a AWS)`,
        at: new Date().toISOString(),
      };
      this.onLog(isPriorityStop ? "warn" : "info", `[LOCAL #${seq}] ${entry.etiqueta} — ${reason}`);
      this.emitState();
      return;
    }

    // Envío real: exigir canal disponible
    if (!this.apiAvailable || (!this.wsAvailable && !isPriorityStop) || !this.sendRemoteCommand) {
      this.lastHttpResult = {
        status: "Bloqueado (Offline)",
        ok: false,
        detail: "Envío bloqueado: API o WSS no disponibles",
        at: new Date().toISOString(),
      };
      this.armed = false;
      this.holdActive = false;
      this.continuousArm = false;
      this.onLog("error", `[BLOQUEADO #${seq}] ${entry.etiqueta}: canal no disponible.`);
      this.emitState();
      return;
    }

    if (isPriorityStop) this.stopEpoch += 1;
    const dispatchEpoch = this.stopEpoch;

    this.inFlight = true;
    this.lastHttpResult = {
      status: "Enviando...",
      ok: null,
      detail: `Enviando POST /api/control/movimiento (#${seq})...`,
      at: new Date().toISOString(),
    };
    this.emitState();

    try {
      const response = await this.sendRemoteCommand({
        id_comando: entry.id_comando,
        codigo: entry.codigo,
        nombre: entry.nombre,
        origen,
      });

      if (!isPriorityStop && dispatchEpoch !== this.stopEpoch) {
        this.onLog("warn", `[RESPUESTA TARDÍA IGNORADA #${seq}] Respuesta de ${entry.etiqueta} descartada tras STOP.`);
        return;
      }

      this.lastHttpResult = {
        status: `HTTP ${response?.status ?? 200} ACEPTADO`,
        ok: true,
        detail: `Aceptado por FastAPI (#${seq}) · esperando eco WSS`,
        at: new Date().toISOString(),
      };
      this.onLog("success", `[HTTP ${response?.status ?? 200} #${seq}] ${entry.etiqueta} aceptado por API.`);
    } catch (err) {
      if (!isPriorityStop && dispatchEpoch !== this.stopEpoch) {
        return;
      }
      const msg = err?.message || "Error de red REST";
      this.errorFlag = true;
      this.lastErrorReason = msg;
      this.lastHttpResult = {
        status: `ERROR HTTP${err?.status ? ` ${err.status}` : ""}`,
        ok: false,
        detail: msg,
        at: new Date().toISOString(),
      };
      this.onLog("error", `[HTTP ERROR #${seq}] ${entry.etiqueta}: ${msg}`);

      if (!isPriorityStop) {
        this.armed = false;
        this.holdActive = false;
        this.continuousArm = false;
        this.requiresNeutralReset = true;
        this.clearTimers();
        if (this.apiAvailable && err?.status !== 403 && err?.status !== 401) {
          this.inFlight = false;
          this.triggerDispatch("DETENER", {
            isPriorityStop: true,
            reason: "Auto-STOP tras error HTTP",
            timestampMs: this.now(),
            forceEvenIfDisarmed: true,
          });
          return;
        }
      }
    } finally {
      this.inFlight = false;
      this.emitState();
    }
  }

  getSnapshot() {
    return {
      systemState: this.computeSystemState(),
      mode: this.mode,
      armed: this.armed,
      holdActive: this.holdActive,
      continuousArm: this.continuousArm,
      errorFlag: this.errorFlag,
      lastErrorReason: this.lastErrorReason,
      canArmRemote: this.canArmRemote(),
      apiAvailable: this.apiAvailable,
      wsAvailable: this.wsAvailable,
      sensorsHealthy: this.sensorsHealthy,
      lastKnownNeutral: this.lastKnownNeutral,
      requiresNeutralReset: this.requiresNeutralReset,
      orientationSuspended: this.orientationSuspended,
      armBlockReason: this.armBlockReason,
      activeCommand: this.activeCommand,
      candidateCommand: this.candidateCommand,
      confirmProgress: { ...this.confirmProgress },
      stableConfirmMs: this.stableConfirmMs,
      lastRequested: this.lastRequested ? { ...this.lastRequested } : null,
      lastHttpResult: this.lastHttpResult ? { ...this.lastHttpResult } : null,
      lastWsEvent: this.lastWsEvent ? { ...this.lastWsEvent } : null,
    };
  }

  emitState() {
    this.onStateChange(this.getSnapshot());
  }
}
