/**
 * @file app.js
 * Orquestador principal de la Práctica 5.2 — Electrónica Sensorial para IoT (SOLID — DIP).
 *
 * Flujo unidireccional sin acoplar los motores puros al DOM ni a la red:
 * sensor-manager.js -> orientation-engine.js + shake-engine.js ->
 * command-controller.js -> api-client.js + ws-client.js -> ui.js.
 */

import {
  SAFETY_DEFAULTS,
  loadRuntimeConfig,
  saveRuntimeConfig,
  deriveWsBaseFromHttp,
} from "./config.js";
import { SensorManager } from "./sensor-manager.js";
import { OrientationEngine, SENSOR_MOVEMENT_CARDS } from "./orientation-engine.js";
import { ShakeEngine } from "./shake-engine.js";
import { CommandController } from "./command-controller.js";
import { ApiClient } from "./api-client.js";
import { WsClient } from "./ws-client.js";
import { UiController } from "./ui.js";

class SensorIoTApp {
  constructor() {
    this.runtimeConfig = loadRuntimeConfig();
    this.ui = new UiController();
    this.orientationEngine = new OrientationEngine();
    this.shakeEngine = new ShakeEngine();
    this.apiClient = new ApiClient(this.runtimeConfig);

    this.controller = new CommandController({
      sendRemoteCommand: (cmd) => this.apiClient.sendMovement(cmd),
      onStateChange: (snap) => this.ui.renderControllerSnapshot(snap),
      onLog: (lvl, msg) => this.ui.log(lvl, msg),
    });

    this.sensorManager = new SensorManager({
      onOrientation: (sample) => this.handleOrientationSample(sample),
      onMotion: (motion) => this.handleMotionSample(motion),
      onStatusChange: ({ active, detail }) => {
        this.ui.setSensorUiState(active, detail);
        if (!active && !this.desktopSimActive) {
          this.controller.setSensorHealth(false, detail);
        }
      },
      onStale: (reason) => {
        if (this.desktopSimActive) return;
        this.ui.log("error", `[SENSORES] ${reason}`);
        this.controller.setSensorHealth(false, reason);
      },
    });

    this.wsClient = new WsClient({
      runtimeConfig: this.runtimeConfig,
      getAuthToken: () => this.apiClient.getAuthToken(),
      onStatusChange: ({ status, detail }) => {
        this.ui.updateWsIndicator(status, detail);
        this.controller.setChannelHealth({ wsAvailable: status === "online" });
      },
      onEvent: (payload) => this.handleWsEvent(payload),
      onError: (reason) => {
        this.controller.setChannelHealth({ wsAvailable: false });
        if (this.controller.mode === "REMOTE" && this.controller.armed) {
          this.controller.failSafeDisarm(reason, {
            tryRemoteStop: this.controller.apiAvailable,
            markError: true,
          });
        }
      },
      onLog: (lvl, msg) => this.ui.log(lvl, msg),
    });

    this.latestOrientationRaw = null;
    this.autoCalibratedHardware = false;
    this.hardwareStartTs = 0;
    this.desktopSimActive = false;
    this.desktopSimTimer = null;
    this.simState = { alpha: 0, beta: 0, gamma: 0 };
    this.healthTimer = null;
  }

  async init() {
    this.ui.setRuntimeFields(this.runtimeConfig);
    this.ui.initMovementGrid(SENSOR_MOVEMENT_CARDS);
    this.ui.updateAuthUser(this.apiClient.getAuthUser());
    this.ui.updateCalibrationStatus(this.orientationEngine.getCalibration());
    this.ui.renderControllerSnapshot(this.controller.getSnapshot());
    this.ui.setSensorUiState(false, "Sensores inactivos");

    this.bindEvents();
    this.bindLifecycleHooks();

    this.ui.log(
      "info",
      "Laboratorio Sensorial 5.2 iniciado en MODO SIMULACIÓN LOCAL y DESARMADO. Sin transmisión de lecturas crudas."
    );

    await this.checkHealthAndCatalog();
    this.wsClient.connect();

    this.healthTimer = window.setInterval(
      () => this.checkHealthAndCatalog({ silent: true }),
      SAFETY_DEFAULTS.HEALTH_POLL_INTERVAL_MS
    );
  }

  handleOrientationSample(sample) {
    this.latestOrientationRaw = sample;
    if (!this.controller.sensorsHealthy) {
      this.controller.setSensorHealth(true);
    }

    // Auto-calibración neutral inicial tras 350 ms de estabilización (ignora el toque al activar sensores)
    if (
      sample.source === "hardware" &&
      !this.autoCalibratedHardware &&
      performance.now() - this.hardwareStartTs >= 350 &&
      Number.isFinite(sample.alpha) &&
      Number.isFinite(sample.beta) &&
      Number.isFinite(sample.gamma)
    ) {
      const calRes = this.orientationEngine.calibrate(sample);
      if (calRes.ok) {
        this.autoCalibratedHardware = true;
        this.ui.updateCalibrationStatus(calRes.calibration);
        this.ui.log(
          "success",
          "Postura neutral auto-calibrada (0.0°, 0.0°, 0.0°). Puedes re-centrar en cualquier momento con Calibrar (C)."
        );
      }
    }

    const oriEval = this.orientationEngine.evaluate(sample);
    this.ui.renderOrientation(oriEval);
    this.controller.processOrientation(oriEval, sample.timestampMs);
    this.ui.renderConfirmAndGrid(this.controller.getSnapshot(), oriEval.command);
  }

  handleMotionSample(motion) {
    if (!this.controller.sensorsHealthy) {
      this.controller.setSensorHealth(true);
    }
    const shakeRes = this.shakeEngine.processSample({
      worldZ: motion.worldZ,
      timestampMs: motion.timestampMs,
    });
    // Al finalizar el pulso de sacudida vertical, recentrar solo alpha para que un giro leve de muñeca
    // no bloquee el regreso a neutral ni los siguientes movimientos de inclinación.
    if (shakeRes.pulseJustEnded && motion.source === "hardware") {
      this.orientationEngine.recenterAlphaOnly();
    }
    this.ui.renderMotion(motion, shakeRes);
    this.controller.processShake(shakeRes, motion.timestampMs);
    this.ui.renderConfirmAndGrid(
      this.controller.getSnapshot(),
      shakeRes.triggeredCommand || shakeRes.activeCommand
    );
  }

  handleWsEvent(payload) {
    const evento = String(payload.evento || "").toUpperCase();
    if (evento === "CONEXION_ESTABLECIDA") {
      this.ui.log(
        "info",
        `WSS CONEXION_ESTABLECIDA (estado informativo histórico: ${payload.estado?.comando || "N/D"} — no se reproduce).`
      );
      this.controller.recordWsEvent(payload);
      return;
    }
    if (evento === "ERROR_RBAC") {
      this.ui.log("error", `WSS ERROR_RBAC: ${payload.mensaje || "Sin autorización"}`);
      this.controller.failSafeDisarm("Rechazo RBAC por WSS", { tryRemoteStop: false });
      return;
    }
    this.controller.recordWsEvent(payload);
    const cmd = payload.comando || payload.estado?.comando || evento;
    this.ui.log(
      "info",
      `[WSS RX] ${evento} · comando=${cmd} · id=${payload.id_comando ?? payload.estado?.id_comando ?? "--"} · origen=${payload.origen || "--"} (no confirma ejecución física)`
    );
  }

  async checkHealthAndCatalog({ silent = false } = {}) {
    if (!silent) this.ui.updateApiIndicator("checking");
    const health = await this.apiClient.checkHealth();
    this.ui.updateApiIndicator(health.apiStatus, health.errorDetail || "");
    this.ui.updateRdsIndicator(health.rdsStatus);
    this.controller.setChannelHealth({ apiAvailable: health.apiStatus === "online" });

    if (health.apiStatus === "online") {
      try {
        const catalog = await this.apiClient.fetchCatalog();
        this.controller.setCatalog(catalog);
        if (!silent) {
          this.ui.log("success", `API en línea y catálogo RDS validado (${catalog.length} comandos). RDS: ${health.rdsStatus}.`);
        }
      } catch (err) {
        if (!silent) this.ui.log("warn", `API en línea pero falló validación de catálogo: ${err.message}`);
      }
    } else if (!silent) {
      this.ui.log("warn", `API no disponible (${health.errorDetail || "sin respuesta"}). Envío real bloqueado.`);
    }
  }

  calibrateCurrent() {
    if (!this.latestOrientationRaw) {
      this.ui.log("warn", "Activa los sensores (o mueve un slider del simulador local) antes de calibrar.");
      return;
    }
    const res = this.orientationEngine.calibrate(this.latestOrientationRaw);
    if (!res.ok) {
      this.ui.log("warn", res.reason);
      return;
    }
    this.ui.updateCalibrationStatus(res.calibration);
    const reEval = this.orientationEngine.evaluate(this.latestOrientationRaw);
    this.ui.renderOrientation(reEval);
    this.controller.processOrientation(reEval, performance.now());
    this.ui.log(
      "success",
      `Postura neutral calibrada (α=${res.calibration.alpha0.toFixed(1)}°, β=${res.calibration.beta0.toFixed(1)}°, γ=${res.calibration.gamma0.toFixed(1)}°).`
    );
  }

  stopDesktopSimulator() {
    this.desktopSimActive = false;
    if (this.desktopSimTimer !== null) {
      window.clearInterval(this.desktopSimTimer);
      this.desktopSimTimer = null;
    }
  }

  ensureDesktopSimulatorLoop() {
    if (this.controller.mode !== "LOCAL") {
      this.ui.log("warn", "Simulador de escritorio bloqueado en modo Envío Real.");
      return false;
    }
    if (!this.desktopSimActive) {
      this.desktopSimActive = true;
      this.controller.setSensorHealth(true);
      this.ui.setSensorUiState(true, "Simulador escritorio (Solo Local)");
      this.desktopSimTimer = window.setInterval(() => {
        if (this.controller.mode !== "LOCAL" || !this.desktopSimActive) {
          this.stopDesktopSimulator();
          return;
        }
        const nowMs = performance.now();
        this.handleOrientationSample({
          alpha: this.simState.alpha,
          beta: this.simState.beta,
          gamma: this.simState.gamma,
          timestampMs: nowMs,
          source: "desktop-sim",
        });
        this.handleMotionSample({
          ax: 0,
          ay: 0,
          az: 0,
          worldZ: 0,
          accelerationSource: "desktop-sim",
          timestampMs: nowMs,
          source: "desktop-sim",
        });
      }, 60);
    }
    return true;
  }

  injectSimulatedShake(direction) {
    if (!this.ensureDesktopSimulatorLoop()) return;
    const sign = direction === "UP" ? 1 : -1;
    const baseTs = performance.now();
    this.ui.log("info", `[SIM LOCAL] Inyectando sacudida vertical ${direction} (impulso + frenado 180 ms)...`);

    // Fase 1: impulso inicial >= 4.8 m/s²
    this.handleMotionSample({
      ax: 0,
      ay: 0,
      az: sign * 6.8,
      worldZ: sign * 6.8,
      accelerationSource: "desktop-sim",
      timestampMs: baseTs,
    });

    // Fase 2: frenado de signo opuesto a los 180 ms (dentro de ventana 70–380 ms)
    window.setTimeout(() => {
      if (this.controller.mode !== "LOCAL") return;
      const tBrake = performance.now();
      this.handleMotionSample({
        ax: 0,
        ay: 0,
        az: -sign * 3.4,
        worldZ: -sign * 3.4,
        accelerationSource: "desktop-sim",
        timestampMs: tBrake,
      });
    }, 180);
  }

  bindEvents() {
    // Activar / desactivar sensores (requestPermission directo en clic de usuario)
    this.ui.el.btnStartSensors?.addEventListener("click", async () => {
      this.stopDesktopSimulator();
      this.autoCalibratedHardware = false;
      this.hardwareStartTs = performance.now();
      this.orientationEngine.resetFilter();
      const res = await this.sensorManager.start();
      if (res.ok) {
        this.ui.log("success", "Listeners de orientación y aceleración activados (permiso concedido).");
      } else {
        this.ui.log("warn", res.reason);
      }
    });

    this.ui.el.btnStopSensors?.addEventListener("click", () => {
      this.stopDesktopSimulator();
      this.autoCalibratedHardware = false;
      this.sensorManager.stop("Sensores desactivados manualmente");
      this.orientationEngine.resetFilter();
      this.shakeEngine.reset();
      this.controller.failSafeDisarm("Desactivación manual de sensores", { tryRemoteStop: true });
      this.ui.log("info", "Listeners retirados y sensores desactivados.");
    });

    this.ui.el.btnCalibrate?.addEventListener("click", () => this.calibrateCurrent());
    this.ui.el.btnResetCal?.addEventListener("click", () => {
      const cal = this.orientationEngine.resetCalibration();
      this.ui.updateCalibrationStatus(cal);
      this.ui.log("info", "Calibración restablecida a 0°.");
    });

    // Modo LOCAL / REMOTO
    this.ui.el.btnModeLocal?.addEventListener("click", () => {
      this.controller.setMode("LOCAL");
    });
    this.ui.el.btnModeRemote?.addEventListener("click", () => {
      this.stopDesktopSimulator();
      const res = this.controller.setMode("REMOTE");
      if (res.ok && !this.sensorManager.active) {
        this.controller.setSensorHealth(false);
        this.ui.setSensorUiState(false, "Sensores inactivos (requeridos en modo real)");
      }
    });

    // Botón de HABILITACIÓN MANTENIDA (dead-man switch: táctil, ratón y teclado)
    const holdBtn = this.ui.el.btnHoldEnable;
    if (holdBtn) {
      const pressHold = (e) => {
        if (e.type === "pointerdown" && e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        if (e.pointerId !== undefined) {
          try { holdBtn.setPointerCapture?.(e.pointerId); } catch { /* noop */ }
        }
        this.controller.setHoldActive(true);
      };
      const releaseHold = () => {
        if (this.controller.holdActive || this.controller.armed) {
          this.controller.setHoldActive(false);
        }
      };
      holdBtn.addEventListener("pointerdown", pressHold);
      holdBtn.addEventListener("pointerup", releaseHold);
      holdBtn.addEventListener("pointercancel", releaseHold);
      holdBtn.addEventListener("contextmenu", (e) => e.preventDefault());
      holdBtn.addEventListener("keydown", (e) => {
        if ((e.key === "Enter" || e.key === "Shift") && !e.repeat) {
          e.preventDefault();
          this.controller.setHoldActive(true);
        }
      });
      holdBtn.addEventListener("keyup", (e) => {
        if (e.key === "Enter" || e.key === "Shift") {
          releaseHold();
        }
      });
      window.addEventListener("blur", releaseHold);
    }

    // Armado explícito manos libres: al armar desde teléfono real, centra primero la postura cómoda actual
    // como NEUTRAL (0.0°, 0.0°, 0.0°) para que la deriva de brújula nunca bloquee el armado ni los 9 gestos.
    this.ui.el.btnContinuousArm?.addEventListener("click", () => {
      const nextArm = !(this.controller.armed && this.controller.continuousArm);
      if (nextArm && this.latestOrientationRaw && this.latestOrientationRaw.source === "hardware") {
        const calRes = this.orientationEngine.calibrate(this.latestOrientationRaw);
        if (calRes.ok) {
          this.autoCalibratedHardware = true;
          this.ui.updateCalibrationStatus(calRes.calibration);
          const reEval = this.orientationEngine.evaluate(this.latestOrientationRaw);
          this.ui.renderOrientation(reEval);
          this.controller.processOrientation(reEval, performance.now());
        }
      }
      this.controller.setContinuousArm(nextArm);
    });

    // DETENER prioritario (botón y atajos Espacio / Esc)
    this.ui.el.btnPriorityStop?.addEventListener("click", () => {
      this.shakeEngine.reset();
      this.controller.requestPriorityStop("Botón DETENER prioritario (UI)");
    });

    window.addEventListener("keydown", (e) => {
      const tag = String(e.target?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space" || e.code === "Escape") {
        e.preventDefault();
        this.shakeEngine.reset();
        this.controller.requestPriorityStop(`Atajo de teclado (${e.code})`);
      } else if (e.key === "c" || e.key === "C") {
        this.calibrateCurrent();
      }
    });

    // Mecanismos auxiliares 09..12
    this.ui.el.mechButtons?.forEach((btn) => {
      btn.addEventListener("click", () => {
        const cmd = btn.getAttribute("data-mech-cmd");
        if (cmd) this.controller.triggerManualMechanism(cmd);
      });
    });

    // Parámetros ajustables y signos
    this.ui.el.rangeTrackDz?.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      if (this.ui.el.valTrackDz) this.ui.el.valTrackDz.textContent = `${v}°`;
      this.orientationEngine.updateConfig({ trackDeadzoneDeg: v });
    });
    this.ui.el.rangeCabinDz?.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      if (this.ui.el.valCabinDz) this.ui.el.valCabinDz.textContent = `${v}°`;
      this.orientationEngine.updateConfig({ cabinDeadzoneDeg: v });
    });
    this.ui.el.rangeStableMs?.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      if (this.ui.el.valStableMs) this.ui.el.valStableMs.textContent = `${v} ms`;
      this.controller.setStableConfirmMs(v);
    });
    this.ui.el.rangeShakeMs2?.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      if (this.ui.el.valShakeMs2) this.ui.el.valShakeMs2.textContent = `${v.toFixed(1)} m/s²`;
      this.shakeEngine.updateConfig({ thresholdMs2: v });
    });
    this.ui.el.rangeLockoutMs?.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      if (this.ui.el.valLockoutMs) this.ui.el.valLockoutMs.textContent = `${v} ms`;
      this.shakeEngine.updateConfig({ lockoutMs: v });
    });
    this.ui.el.rangePulseMs?.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      if (this.ui.el.valPulseMs) this.ui.el.valPulseMs.textContent = `${v} ms`;
      this.shakeEngine.updateConfig({ pulseDurationMs: v });
    });

    this.ui.el.chkInvBeta?.addEventListener("change", (e) => this.orientationEngine.updateConfig({ invertBeta: e.target.checked }));
    this.ui.el.chkInvGamma?.addEventListener("change", (e) => this.orientationEngine.updateConfig({ invertGamma: e.target.checked }));
    this.ui.el.chkInvAlpha?.addEventListener("change", (e) => this.orientationEngine.updateConfig({ invertAlpha: e.target.checked }));

    // Simulador de escritorio SOLO LOCAL
    const bindSimSlider = (inputEl, labelEl, axis) => {
      inputEl?.addEventListener("input", (e) => {
        if (!this.ensureDesktopSimulatorLoop()) return;
        const v = Number(e.target.value);
        this.simState[axis] = v;
        if (labelEl) labelEl.textContent = `${v}°`;
      });
    };
    bindSimSlider(this.ui.el.simAlpha, this.ui.el.simAlphaVal, "alpha");
    bindSimSlider(this.ui.el.simBeta, this.ui.el.simBetaVal, "beta");
    bindSimSlider(this.ui.el.simGamma, this.ui.el.simGammaVal, "gamma");

    this.ui.el.simBtnNeutral?.addEventListener("click", () => {
      if (!this.ensureDesktopSimulatorLoop()) return;
      this.simState = { alpha: 0, beta: 0, gamma: 0 };
      if (this.ui.el.simAlpha) this.ui.el.simAlpha.value = "0";
      if (this.ui.el.simBeta) this.ui.el.simBeta.value = "0";
      if (this.ui.el.simGamma) this.ui.el.simGamma.value = "0";
      if (this.ui.el.simAlphaVal) this.ui.el.simAlphaVal.textContent = "0°";
      if (this.ui.el.simBetaVal) this.ui.el.simBetaVal.textContent = "0°";
      if (this.ui.el.simGammaVal) this.ui.el.simGammaVal.textContent = "0°";
      this.orientationEngine.resetCalibration();
      this.orientationEngine.resetFilter();
      this.handleOrientationSample({ ...this.simState, timestampMs: performance.now() });
    });

    this.ui.el.simBtnWrap?.addEventListener("click", () => {
      if (!this.ensureDesktopSimulatorLoop()) return;
      this.orientationEngine.resetFilter();
      this.orientationEngine.calibrate({ alpha: 359, beta: 0, gamma: 0 });
      this.ui.updateCalibrationStatus(this.orientationEngine.getCalibration());
      this.simState = { alpha: 33, beta: 0, gamma: 0 };
      if (this.ui.el.simAlpha) this.ui.el.simAlpha.value = "33";
      if (this.ui.el.simAlphaVal) this.ui.el.simAlphaVal.textContent = "33°";
      this.ui.log("info", "[SIM LOCAL] Prueba circular: calibrado en 359° y girado a 33° (Δα = +34° sin salto de 326°).");
    });

    this.ui.el.simBtnShakeUp?.addEventListener("click", () => this.injectSimulatedShake("UP"));
    this.ui.el.simBtnShakeDown?.addEventListener("click", () => this.injectSimulatedShake("DOWN"));
    this.ui.el.simBtnConflict?.addEventListener("click", () => {
      if (!this.ensureDesktopSimulatorLoop()) return;
      this.simState = { alpha: 0, beta: -38, gamma: 38 };
      if (this.ui.el.simBeta) this.ui.el.simBeta.value = "-38";
      if (this.ui.el.simGamma) this.ui.el.simGamma.value = "38";
      if (this.ui.el.simBetaVal) this.ui.el.simBetaVal.textContent = "-38°";
      if (this.ui.el.simGammaVal) this.ui.el.simGammaVal.textContent = "38°";
      this.ui.log("warn", "[SIM LOCAL] Inyectando conflicto simultáneo β=-38° y γ=+38° -> debe disparar DETENER.");
    });
    this.ui.el.simBtnStale?.addEventListener("click", () => {
      this.stopDesktopSimulator();
      this.controller.setSensorHealth(false, "Simulación local: pérdida de lecturas de sensores (stale > 900 ms)");
    });
    this.ui.el.simBtnWsDrop?.addEventListener("click", () => {
      this.controller.failSafeDisarm("Prueba de caída WSS simulada", { tryRemoteStop: false, markError: true });
    });

    // Salud, WSS, Consola y Endpoints
    this.ui.el.btnRefreshHealth?.addEventListener("click", () => this.checkHealthAndCatalog());
    this.ui.el.btnReconnectWs?.addEventListener("click", () => this.wsClient.resetAndReconnect());
    this.ui.el.btnClearConsole?.addEventListener("click", () => this.ui.clearConsole());

    this.ui.el.formEndpoints?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const apiUrl = this.ui.el.inputApiUrl?.value?.trim();
        const wsUrl = this.ui.el.inputWsUrl?.value?.trim() || deriveWsBaseFromHttp(apiUrl);
        const vehicleId = Number(this.ui.el.inputVehicleId?.value || 1);
        const saved = saveRuntimeConfig({ apiBaseUrl: apiUrl, wsBaseUrl: wsUrl, vehicleId });
        this.runtimeConfig = saved;
        this.apiClient.updateRuntimeConfig(saved);
        this.wsClient.updateRuntimeConfig(saved);
        this.ui.setRuntimeFields(saved);
        this.ui.setEndpointsMessage("Contratos actualizados (HTTPS/WSS válidos). Reconectando...");
        this.controller.failSafeDisarm("Cambio de endpoints", { tryRemoteStop: false });
        await this.checkHealthAndCatalog();
        this.wsClient.resetAndReconnect();
      } catch (err) {
        this.ui.setEndpointsMessage(err.message || "Error al validar URLs.", true);
      }
    });

    // Autenticación real (cero secretos en código)
    this.ui.el.formLogin?.addEventListener("submit", async (e) => {
      e.preventDefault();
      this.ui.showLoginError("");
      const email = this.ui.el.inputLoginEmail?.value?.trim() || "";
      const pwd = this.ui.el.inputLoginPassword?.value || "";
      if (this.ui.el.btnLoginSubmit) this.ui.el.btnLoginSubmit.disabled = true;
      try {
        const data = await this.apiClient.login(email, pwd);
        if (this.ui.el.inputLoginPassword) this.ui.el.inputLoginPassword.value = "";
        this.ui.updateAuthUser(data);
        this.ui.log("success", `Sesión iniciada: ${data.nombre_completo || data.email} (${data.rol}).`);
        this.wsClient.resetAndReconnect();
        const modal = document.getElementById("modal-auth");
        if (modal && window.bootstrap?.Modal) window.bootstrap.Modal.getInstance(modal)?.hide();
      } catch (err) {
        this.ui.showLoginError(err.message || "Error al autenticar.");
        this.ui.log("error", `Fallo login: ${err.message}`);
      } finally {
        if (this.ui.el.btnLoginSubmit) this.ui.el.btnLoginSubmit.disabled = false;
      }
    });

    this.ui.el.btnGuestAccess?.addEventListener("click", async () => {
      this.ui.showLoginError("");
      if (this.ui.el.btnGuestAccess) this.ui.el.btnGuestAccess.disabled = true;
      try {
        const res = await this.apiClient.requestGuestSession();
        this.ui.updateAuthUser(res.user);
        this.ui.log("success", "Sesión temporal de Invitado (5 min) activada.");
        this.wsClient.resetAndReconnect();
        const modal = document.getElementById("modal-auth");
        if (modal && window.bootstrap?.Modal) window.bootstrap.Modal.getInstance(modal)?.hide();
      } catch (err) {
        this.ui.showLoginError(err.message || "Error en sesión de invitado.");
      } finally {
        if (this.ui.el.btnGuestAccess) this.ui.el.btnGuestAccess.disabled = false;
      }
    });

    this.ui.el.btnLogout?.addEventListener("click", async () => {
      this.controller.failSafeDisarm("Cierre de sesión", { tryRemoteStop: true });
      try { await this.apiClient.logout(); } catch { /* noop */ }
      this.ui.updateAuthUser(null);
      this.ui.log("info", "Sesión cerrada y token eliminado de sessionStorage.");
      this.wsClient.resetAndReconnect();
    });
  }

  bindLifecycleHooks() {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.controller.failSafeDisarm("Pantalla oculta (visibilitychange)", { tryRemoteStop: true });
      }
    });
    window.addEventListener("pagehide", () => {
      this.stopDesktopSimulator();
      this.sensorManager.stop("Salida de página");
      this.controller.failSafeDisarm("Salida de página (pagehide)", { tryRemoteStop: true });
      this.wsClient.disconnect();
    });
    window.addEventListener("beforeunload", () => {
      this.stopDesktopSimulator();
      this.sensorManager.stop("Cierre de ventana");
      this.wsClient.disconnect();
    });
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const app = new SensorIoTApp();
  app.init();
});
