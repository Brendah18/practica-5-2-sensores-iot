/**
 * @file ui.js
 * Capa de interfaz accesible y segura (DOM puro) para la Práctica 5.2 — Electrónica Sensorial IoT.
 *
 * SEGURIDAD ESTRICTA:
 * - CERO inyección de HTML crudo en el DOM: todo texto usa `textContent`
 *   y creación segura de nodos (`document.createElement`).
 * - Separa explícitamente las 4 etapas: Gesto Inercial -> Solicitud -> HTTP -> Evento WSS.
 * - Actualiza en tiempo real el modelo 3D del teléfono, los ejes X/Y/Z y el medidor vertical Z.
 */

import { SAFETY_DEFAULTS } from "./config.js";

function formatClock(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export class UiController {
  constructor() {
    this.maxLogs = SAFETY_DEFAULTS.MAX_CONSOLE_LOGS;
    this.el = {
      // Header e infraestructura
      badgeApi: document.getElementById("badge-api-status"),
      badgeWs: document.getElementById("badge-ws-status"),
      badgeRds: document.getElementById("badge-rds-status"),
      badgeUser: document.getElementById("badge-auth-user"),
      bannerSsl: document.getElementById("banner-ssl-hint"),
      linkSsl: document.getElementById("link-ssl-authorize"),
      linkSwagger: document.getElementById("link-swagger"),
      btnRefreshHealth: document.getElementById("btn-refresh-health"),
      btnReconnectWs: document.getElementById("btn-reconnect-ws"),
      btnLogout: document.getElementById("btn-logout"),

      // Auth modal
      formLogin: document.getElementById("form-login"),
      inputLoginEmail: document.getElementById("login-email"),
      inputLoginPassword: document.getElementById("login-password"),
      btnLoginSubmit: document.getElementById("btn-login-submit"),
      btnGuestAccess: document.getElementById("btn-guest-access"),
      alertLoginError: document.getElementById("login-error-alert"),

      // Teléfono 3D y lecturas
      lblSensorState: document.getElementById("lbl-sensor-state"),
      lblAccelSource: document.getElementById("lbl-accel-source"),
      phone3d: document.getElementById("phone-3d-body"),
      phoneDot: document.getElementById("phone-center-dot"),
      phoneCmd: document.getElementById("phone-screen-cmd"),
      lblWorldZ: document.getElementById("lbl-world-z"),
      worldZNeedle: document.getElementById("worldz-needle"),
      valAlphaRel: document.getElementById("val-alpha-rel"),
      valAlphaRaw: document.getElementById("val-alpha-raw"),
      valBetaRel: document.getElementById("val-beta-rel"),
      valBetaRaw: document.getElementById("val-beta-raw"),
      valGammaRel: document.getElementById("val-gamma-rel"),
      valGammaRaw: document.getElementById("val-gamma-raw"),
      valAx: document.getElementById("val-ax"),
      valAy: document.getElementById("val-ay"),
      valAz: document.getElementById("val-az"),
      lblConfirmTitle: document.getElementById("lbl-confirm-title"),
      lblConfirmPct: document.getElementById("lbl-confirm-pct"),
      barConfirmFill: document.getElementById("bar-confirm-fill"),
      movementGrid: document.getElementById("movement-visual-grid"),

      // Controles de operación segura
      btnStartSensors: document.getElementById("btn-start-sensors"),
      btnStopSensors: document.getElementById("btn-stop-sensors"),
      btnCalibrate: document.getElementById("btn-calibrate"),
      btnResetCal: document.getElementById("btn-reset-cal"),
      btnModeLocal: document.getElementById("btn-mode-local"),
      btnModeRemote: document.getElementById("btn-mode-remote"),
      lblCalStatus: document.getElementById("lbl-cal-status"),
      btnHoldEnable: document.getElementById("btn-hold-enable"),
      lblHoldBtn: document.getElementById("lbl-hold-btn"),
      btnContinuousArm: document.getElementById("btn-continuous-arm"),
      lblContinuousArm: document.getElementById("lbl-continuous-arm"),
      btnPriorityStop: document.getElementById("btn-priority-stop"),
      badgeSystemState: document.getElementById("badge-system-state"),
      badgeModeState: document.getElementById("badge-mode-state"),
      badgeShakeState: document.getElementById("badge-shake-state"),
      lblArmHint: document.getElementById("lbl-arm-hint"),

      // 4 Etapas
      stageGesture: document.getElementById("stage-gesture"),
      stageGestureDetail: document.getElementById("stage-gesture-detail"),
      stageRequested: document.getElementById("stage-requested"),
      stageRequestedDetail: document.getElementById("stage-requested-detail"),
      stageHttp: document.getElementById("stage-http"),
      stageHttpDetail: document.getElementById("stage-http-detail"),
      stageWs: document.getElementById("stage-ws"),
      stageWsDetail: document.getElementById("stage-ws-detail"),

      // Consola
      consoleList: document.getElementById("sensor-console-list"),
      lblConsoleCount: document.getElementById("lbl-console-count"),
      btnClearConsole: document.getElementById("btn-clear-console"),

      // Mecanismos auxiliares 09..12
      mechButtons: document.querySelectorAll("[data-mech-cmd]"),

      // Parámetros ajustables y signos
      rangeTrackDz: document.getElementById("range-track-dz"),
      valTrackDz: document.getElementById("val-track-dz"),
      rangeCabinDz: document.getElementById("range-cabin-dz"),
      valCabinDz: document.getElementById("val-cabin-dz"),
      rangeStableMs: document.getElementById("range-stable-ms"),
      valStableMs: document.getElementById("val-stable-ms"),
      rangeShakeMs2: document.getElementById("range-shake-ms2"),
      valShakeMs2: document.getElementById("val-shake-ms2"),
      rangeLockoutMs: document.getElementById("range-lockout-ms"),
      valLockoutMs: document.getElementById("val-lockout-ms"),
      rangePulseMs: document.getElementById("range-pulse-ms"),
      valPulseMs: document.getElementById("val-pulse-ms"),
      chkInvBeta: document.getElementById("chk-inv-beta"),
      chkInvGamma: document.getElementById("chk-inv-gamma"),
      chkInvAlpha: document.getElementById("chk-inv-alpha"),

      // Simulador escritorio SOLO LOCAL
      sectionSim: document.getElementById("section-desktop-sim"),
      badgeSimLock: document.getElementById("badge-sim-lock"),
      simAlpha: document.getElementById("sim-alpha"),
      simAlphaVal: document.getElementById("sim-alpha-val"),
      simBeta: document.getElementById("sim-beta"),
      simBetaVal: document.getElementById("sim-beta-val"),
      simGamma: document.getElementById("sim-gamma"),
      simGammaVal: document.getElementById("sim-gamma-val"),
      simBtnNeutral: document.getElementById("sim-btn-neutral"),
      simBtnWrap: document.getElementById("sim-btn-wrap"),
      simBtnShakeUp: document.getElementById("sim-btn-shake-up"),
      simBtnShakeDown: document.getElementById("sim-btn-shake-down"),
      simBtnConflict: document.getElementById("sim-btn-conflict"),
      simBtnStale: document.getElementById("sim-btn-stale"),
      simBtnWsDrop: document.getElementById("sim-btn-ws-drop"),

      // Endpoints runtime
      formEndpoints: document.getElementById("form-endpoints"),
      inputApiUrl: document.getElementById("input-api-url"),
      inputWsUrl: document.getElementById("input-ws-url"),
      inputVehicleId: document.getElementById("input-vehicle-id"),
      lblEndpointsMsg: document.getElementById("lbl-endpoints-msg"),
    };
  }

  log(level, message) {
    if (!this.el.consoleList) return;
    const safeLevel = ["info", "success", "warn", "error"].includes(level) ? level : "info";
    const row = document.createElement("div");
    row.className = `console-line console-${safeLevel}`;

    const ts = document.createElement("span");
    ts.className = "console-time";
    ts.textContent = `[${formatClock()}]`;

    const tag = document.createElement("span");
    tag.className = "console-level";
    tag.textContent = safeLevel.toUpperCase();

    const body = document.createElement("span");
    body.textContent = String(message ?? "");

    row.appendChild(ts);
    row.appendChild(tag);
    row.appendChild(body);
    this.el.consoleList.prepend(row);

    while (this.el.consoleList.children.length > this.maxLogs) {
      this.el.consoleList.removeChild(this.el.consoleList.lastChild);
    }
    if (this.el.lblConsoleCount) {
      this.el.lblConsoleCount.textContent = `${this.el.consoleList.children.length}/${this.maxLogs}`;
    }
  }

  clearConsole() {
    if (!this.el.consoleList) return;
    while (this.el.consoleList.firstChild) {
      this.el.consoleList.removeChild(this.el.consoleList.lastChild);
    }
    if (this.el.lblConsoleCount) this.el.lblConsoleCount.textContent = `0/${this.maxLogs}`;
  }

  setRuntimeFields(cfg) {
    if (this.el.inputApiUrl) this.el.inputApiUrl.value = cfg.API_BASE_URL;
    if (this.el.inputWsUrl) this.el.inputWsUrl.value = cfg.WS_BASE_URL;
    if (this.el.inputVehicleId) this.el.inputVehicleId.value = String(cfg.VEHICLE_ID);
    const docsUrl = `${cfg.API_BASE_URL}/docs`;
    if (this.el.linkSsl) this.el.linkSsl.href = docsUrl;
    if (this.el.linkSwagger) this.el.linkSwagger.href = docsUrl;
  }

  setEndpointsMessage(text, isError = false) {
    if (!this.el.lblEndpointsMsg) return;
    this.el.lblEndpointsMsg.textContent = String(text);
    this.el.lblEndpointsMsg.className = isError ? "small text-danger fw-bold mt-1" : "small text-success fw-bold mt-1";
  }

  updateApiIndicator(status, detail = "") {
    if (!this.el.badgeApi) return;
    if (status === "online") {
      this.el.badgeApi.className = "status-pill pill-online";
      this.el.badgeApi.textContent = "API: En línea";
      this.el.bannerSsl?.classList.add("d-none");
    } else if (status === "checking") {
      this.el.badgeApi.className = "status-pill pill-warn";
      this.el.badgeApi.textContent = "API: Comprobando...";
    } else {
      this.el.badgeApi.className = "status-pill pill-offline";
      this.el.badgeApi.textContent = "API: No disponible";
      this.el.bannerSsl?.classList.remove("d-none");
    }
    this.el.badgeApi.title = detail || "";
  }

  updateWsIndicator(status, detail = "") {
    if (!this.el.badgeWs) return;
    if (status === "online") {
      this.el.badgeWs.className = "status-pill pill-online";
      this.el.badgeWs.textContent = "WSS: En línea";
    } else if (status === "connecting" || status === "reconnecting") {
      this.el.badgeWs.className = "status-pill pill-warn";
      this.el.badgeWs.textContent = status === "connecting" ? "WSS: Conectando..." : "WSS: Reconectando...";
    } else {
      this.el.badgeWs.className = "status-pill pill-offline";
      this.el.badgeWs.textContent = "WSS: Desconectado";
    }
    this.el.badgeWs.title = detail || "";
  }

  updateRdsIndicator(status) {
    if (!this.el.badgeRds) return;
    if (status === "online") {
      this.el.badgeRds.className = "status-pill pill-online";
      this.el.badgeRds.textContent = "RDS: Disponible";
    } else if (status === "offline") {
      this.el.badgeRds.className = "status-pill pill-offline";
      this.el.badgeRds.textContent = "RDS: No disponible";
    } else {
      this.el.badgeRds.className = "status-pill pill-neutral";
      this.el.badgeRds.textContent = "RDS: Sin verificar";
    }
  }

  updateAuthUser(user) {
    if (!this.el.badgeUser) return;
    if (user) {
      const name = String(user.nombre_completo || user.email || "Autenticado");
      const role = String(user.rol || "USUARIO").toUpperCase();
      this.el.badgeUser.textContent = `${name} (${role})`;
      this.el.badgeUser.className = "status-pill pill-online";
      this.el.btnLogout?.classList.remove("d-none");
    } else {
      this.el.badgeUser.textContent = "Sin sesión (Local)";
      this.el.badgeUser.className = "status-pill pill-neutral";
      this.el.btnLogout?.classList.add("d-none");
    }
  }

  showLoginError(msg) {
    if (!this.el.alertLoginError) return;
    if (msg) {
      this.el.alertLoginError.textContent = String(msg);
      this.el.alertLoginError.classList.remove("d-none");
    } else {
      this.el.alertLoginError.textContent = "";
      this.el.alertLoginError.classList.add("d-none");
    }
  }

  setSensorUiState(active, text) {
    if (this.el.btnStartSensors) this.el.btnStartSensors.disabled = active;
    if (this.el.btnStopSensors) this.el.btnStopSensors.disabled = !active;
    if (this.el.lblSensorState) {
      this.el.lblSensorState.textContent = text || (active ? "Sensores activos" : "Sensores inactivos");
      this.el.lblSensorState.className = active
        ? "badge badge-pastel-mint rounded-pill"
        : "badge badge-pastel-lilac rounded-pill";
    }
  }

  updateCalibrationStatus(cal) {
    if (!this.el.lblCalStatus) return;
    if (cal?.calibrated) {
      this.el.lblCalStatus.textContent = `Neutral: α ${cal.alpha0.toFixed(0)}° · β ${cal.beta0.toFixed(0)}° · γ ${cal.gamma0.toFixed(0)}°`;
      this.el.lblCalStatus.className = "small fw-bold text-success";
    } else {
      this.el.lblCalStatus.textContent = "Sin calibrar (pulsa C en postura neutra)";
      this.el.lblCalStatus.className = "small text-muted";
    }
  }

  renderOrientation(oriEval) {
    if (!oriEval) return;
    const rel = oriEval.relative || { alpha: 0, beta: 0, gamma: 0 };
    const raw = oriEval.raw || { alpha: 0, beta: 0, gamma: 0 };

    if (this.el.valAlphaRel) this.el.valAlphaRel.textContent = `${rel.alpha >= 0 ? "+" : ""}${rel.alpha.toFixed(1)}°`;
    if (this.el.valBetaRel) this.el.valBetaRel.textContent = `${rel.beta >= 0 ? "+" : ""}${rel.beta.toFixed(1)}°`;
    if (this.el.valGammaRel) this.el.valGammaRel.textContent = `${rel.gamma >= 0 ? "+" : ""}${rel.gamma.toFixed(1)}°`;

    if (this.el.valAlphaRaw) this.el.valAlphaRaw.textContent = oriEval.raw ? `Abs: ${raw.alpha.toFixed(0)}°` : "Abs: --°";
    if (this.el.valBetaRaw) this.el.valBetaRaw.textContent = oriEval.raw ? `Abs: ${raw.beta.toFixed(0)}°` : "Abs: --°";
    if (this.el.valGammaRaw) this.el.valGammaRaw.textContent = oriEval.raw ? `Abs: ${raw.gamma.toFixed(0)}°` : "Abs: --°";

    // Transformación 3D del teléfono gráfico según ángulos relativos
    if (this.el.phone3d) {
      const rx = clamp(-rel.beta, -55, 55);
      const ry = clamp(rel.gamma, -55, 55);
      const rz = clamp(-rel.alpha * 0.65, -45, 45);
      this.el.phone3d.style.transform = `rotateX(${rx}deg) rotateY(${ry}deg) rotateZ(${rz}deg)`;
    }
    if (this.el.phoneDot) {
      const dx = clamp(rel.gamma * 0.7, -26, 26);
      const dy = clamp(rel.beta * 0.7, -36, 36);
      this.el.phoneDot.style.transform = `translate(${dx}px, ${dy}px)`;
    }
    if (this.el.phoneCmd) {
      this.el.phoneCmd.textContent = oriEval.command || oriEval.status || "NEUTRAL";
    }

    if (this.el.stageGesture) {
      this.el.stageGesture.textContent = oriEval.command ? `${oriEval.command} (${oriEval.status})` : oriEval.status;
    }
    if (this.el.stageGestureDetail) {
      this.el.stageGestureDetail.textContent = oriEval.gestureLabel;
    }
  }

  renderMotion(motion, shakeRes) {
    if (motion) {
      if (this.el.valAx) this.el.valAx.textContent = motion.ax.toFixed(2);
      if (this.el.valAy) this.el.valAy.textContent = motion.ay.toFixed(2);
      if (this.el.valAz) this.el.valAz.textContent = motion.az.toFixed(2);
      if (this.el.lblWorldZ) this.el.lblWorldZ.textContent = `${motion.worldZ >= 0 ? "+" : ""}${motion.worldZ.toFixed(2)} m/s²`;
      if (this.el.lblAccelSource) {
        this.el.lblAccelSource.textContent =
          motion.accelerationSource === "linear"
            ? "Acel.: Lineal directa"
            : motion.accelerationSource === "lpf-gravity-removed"
              ? "Acel.: Gravedad LPF"
              : "Acel.: Simulador local";
      }
      if (this.el.worldZNeedle) {
        // Rango visual [-10, +10] m/s² -> [0%, 100%] (umbrales ±5 m/s² en 25% y 75%)
        const pct = clamp(50 + (motion.worldZ / 10) * 50, 2, 98);
        this.el.worldZNeedle.style.left = `${pct}%`;
      }
    }

    if (shakeRes && this.el.badgeShakeState) {
      this.el.badgeShakeState.textContent = `Sacudida: ${shakeRes.state}`;
      this.el.badgeShakeState.className =
        shakeRes.state === "PULSE_ACTIVE"
          ? "badge badge-pastel-mint rounded-pill"
          : shakeRes.state === "IDLE"
            ? "badge badge-pastel-lilac rounded-pill"
            : "badge bg-warning text-dark rounded-pill";
    }
  }

  renderControllerSnapshot(snap) {
    if (!snap) return;
    const isRemote = snap.mode === "REMOTE";

    if (this.el.btnModeLocal) {
      this.el.btnModeLocal.classList.toggle("active", !isRemote);
      this.el.btnModeLocal.setAttribute("aria-pressed", String(!isRemote));
    }
    if (this.el.btnModeRemote) {
      this.el.btnModeRemote.classList.toggle("active", isRemote);
      this.el.btnModeRemote.setAttribute("aria-pressed", String(isRemote));
      this.el.btnModeRemote.disabled = !snap.canArmRemote;
    }

    // Bloquear simulador de escritorio cuando el modo es ENVÍO REAL (requisito estricto: simulador solo local)
    if (this.el.sectionSim) {
      const inputs = this.el.sectionSim.querySelectorAll("input, button");
      inputs.forEach((ctrl) => {
        ctrl.disabled = isRemote;
      });
      this.el.sectionSim.classList.toggle("sim-disabled-overlay", isRemote);
    }
    if (this.el.badgeSimLock) {
      this.el.badgeSimLock.textContent = isRemote ? "Bloqueado en Envío Real" : "Solo Local";
      this.el.badgeSimLock.className = isRemote
        ? "badge bg-danger rounded-pill"
        : "badge badge-pastel-mint rounded-pill";
    }

    if (this.el.btnHoldEnable) {
      this.el.btnHoldEnable.classList.toggle("is-holding", Boolean(snap.armed && snap.holdActive));
      this.el.btnHoldEnable.setAttribute("aria-pressed", String(Boolean(snap.armed && snap.holdActive)));
    }
    if (this.el.lblHoldBtn) {
      this.el.lblHoldBtn.textContent = snap.armed && snap.holdActive
        ? "ARMADO · SUELTA PARA DETENER INMEDIATAMENTE"
        : snap.armed && snap.continuousArm
          ? "ARMADO EN MANOS LIBRES (mantén aquí para modo táctil)"
          : "MANTÉN PRESIONADO PARA HABILITAR ENVÍO";
    }
    if (this.el.btnContinuousArm) {
      const hfArmed = Boolean(snap.armed && snap.continuousArm);
      this.el.btnContinuousArm.classList.toggle("is-armed", hfArmed);
      this.el.btnContinuousArm.setAttribute("aria-pressed", String(hfArmed));
      this.el.btnContinuousArm.disabled = isRemote && !snap.canArmRemote && !snap.armed;
    }
    if (this.el.lblContinuousArm) {
      this.el.lblContinuousArm.textContent = snap.armed && snap.continuousArm
        ? "MANOS LIBRES ACTIVO · TOCA PARA DESARMAR Y DETENER"
        : "ARMAR MANOS LIBRES (para rotar cabina α y sacudir pala ↑↓)";
    }

    if (this.el.badgeSystemState) {
      const st = snap.systemState || "DESARMADO";
      const cls = {
        DESARMADO: "badge badge-state-desarmado rounded-pill px-3 py-2",
        LOCAL: "badge badge-state-local rounded-pill px-3 py-2",
        ARMADO: "badge badge-state-armado rounded-pill px-3 py-2",
        ENVIANDO: "badge badge-state-enviando rounded-pill px-3 py-2",
        ERROR: "badge badge-state-error rounded-pill px-3 py-2",
      }[st] || "badge badge-state-desarmado rounded-pill px-3 py-2";
      this.el.badgeSystemState.textContent = `ESTADO: ${st}`;
      this.el.badgeSystemState.className = cls;
    }

    if (this.el.badgeModeState) {
      this.el.badgeModeState.textContent = isRemote ? "MODO: ENVÍO REAL (REST+WSS)" : "MODO: SIMULACIÓN LOCAL";
      this.el.badgeModeState.className = isRemote ? "badge bg-danger rounded-pill" : "badge bg-info text-dark rounded-pill";
    }

    if (this.el.lblArmHint) {
      if (snap.orientationSuspended) {
        this.el.lblArmHint.textContent = "Orientación suspendida durante reconocimiento/pulso de sacudida vertical";
      } else if (snap.armed && snap.requiresNeutralReset) {
        this.el.lblArmHint.textContent = "Vuelve a postura NEUTRAL para rearmar control de orientación";
      } else if (snap.armBlockReason && !snap.armed) {
        this.el.lblArmHint.textContent = snap.armBlockReason;
      } else {
        this.el.lblArmHint.textContent = "Exige postura neutral antes de armar · Soltar = DETENER";
      }
    }

    // Etapa 2: Comando solicitado
    if (snap.lastRequested) {
      if (this.el.stageRequested) {
        this.el.stageRequested.textContent = `#${snap.lastRequested.id_comando} · ${snap.lastRequested.nombre}`;
      }
      if (this.el.stageRequestedDetail) {
        this.el.stageRequestedDetail.textContent = `${snap.lastRequested.reason} · Modo: ${snap.lastRequested.mode} · Seq #${snap.lastRequested.seq}`;
      }
    }

    // Etapa 3: Aceptación HTTP
    if (snap.lastHttpResult) {
      if (this.el.stageHttp) {
        this.el.stageHttp.textContent = snap.lastHttpResult.status;
        this.el.stageHttp.className =
          snap.lastHttpResult.ok === true
            ? "stage-value text-success"
            : snap.lastHttpResult.ok === false
              ? "stage-value text-danger"
              : "stage-value text-warning";
      }
      if (this.el.stageHttpDetail) this.el.stageHttpDetail.textContent = snap.lastHttpResult.detail;
    }

    // Etapa 4: Último evento WSS
    if (snap.lastWsEvent) {
      if (this.el.stageWs) {
        const corr = snap.lastWsEvent.correlated ? "Correlacionado" : "Recibido";
        this.el.stageWs.textContent = `${snap.lastWsEvent.evento}: ${snap.lastWsEvent.comando} (${corr})`;
      }
      if (this.el.stageWsDetail) {
        const idTxt = snap.lastWsEvent.id_comando !== null ? `ID #${snap.lastWsEvent.id_comando}` : "ID --";
        const origTxt = snap.lastWsEvent.origen ? ` · origen: ${snap.lastWsEvent.origen}` : "";
        this.el.stageWsDetail.textContent = `${idTxt}${origTxt} · ${snap.lastWsEvent.physicalDisclaimer}`;
      }
    }

    this.renderConfirmAndGrid(snap);
  }

  /**
   * Construye la guía visual 3x3 de los 9 movimientos exactos de la imagen (DOM seguro).
   */
  initMovementGrid(cards) {
    if (!this.el.movementGrid || !Array.isArray(cards)) return;
    this.moveCardMap = new Map();
    while (this.el.movementGrid.firstChild) {
      this.el.movementGrid.removeChild(this.el.movementGrid.firstChild);
    }

    for (const item of cards) {
      const card = document.createElement("div");
      card.className = "move-card";
      card.setAttribute("data-move-cmd", item.command);

      const top = document.createElement("div");
      top.className = "move-card-top";

      const em = document.createElement("span");
      em.className = "move-card-emoji";
      em.textContent = item.emoji;

      const code = document.createElement("span");
      code.className = "move-card-code";
      code.textContent = item.id;

      top.appendChild(em);
      top.appendChild(code);

      const title = document.createElement("div");
      title.className = "move-card-title";
      title.textContent = item.title;

      const move = document.createElement("div");
      move.className = "move-card-move";
      move.textContent = item.move;

      const sensor = document.createElement("span");
      sensor.className = "move-card-sensor";
      sensor.textContent = item.sensor;

      card.appendChild(top);
      card.appendChild(title);
      card.appendChild(move);
      card.appendChild(sensor);

      this.el.movementGrid.appendChild(card);
      this.moveCardMap.set(item.command, card);
    }
  }

  /**
   * Actualiza la barra de progreso de estabilidad (450 ms) e ilumina en vivo la tarjeta correspondiente.
   */
  renderConfirmAndGrid(snap, detectedCmd = null) {
    if (!snap) return;
    const prog = snap.confirmProgress || { active: false, percent: 0, command: null };
    const activeCmd = snap.activeCommand;

    if (this.el.lblConfirmTitle) {
      if (prog.active && prog.command) {
        this.el.lblConfirmTitle.textContent = `Confirmando: ${prog.command}... (${prog.elapsedMs}/${prog.thresholdMs} ms)`;
      } else if (activeCmd && activeCmd !== "DETENER") {
        this.el.lblConfirmTitle.textContent = `ACTIVO: ${activeCmd}`;
      } else {
        this.el.lblConfirmTitle.textContent = snap.armed
          ? "Armado · En posición neutral (DETENER)"
          : "En espera · Posición neutral";
      }
    }

    const pct = prog.active ? prog.percent : activeCmd && activeCmd !== "DETENER" ? 100 : 0;
    if (this.el.lblConfirmPct) {
      this.el.lblConfirmPct.textContent = prog.active
        ? `${pct}%`
        : activeCmd && activeCmd !== "DETENER"
          ? "ACTIVO"
          : "0%";
    }
    if (this.el.barConfirmFill) {
      this.el.barConfirmFill.style.width = `${pct}%`;
      this.el.barConfirmFill.classList.toggle("is-active", !prog.active && Boolean(activeCmd && activeCmd !== "DETENER"));
    }

    if (this.moveCardMap) {
      for (const [cmd, el] of this.moveCardMap.entries()) {
        const isConfirm = Boolean(prog.active && prog.command === cmd) || (detectedCmd === cmd && activeCmd !== cmd);
        const isAct = activeCmd === cmd && cmd !== "DETENER";
        const isStop = cmd === "DETENER" && (!activeCmd || activeCmd === "DETENER");
        el.classList.toggle("is-confirming", isConfirm && !isAct);
        el.classList.toggle("is-active", isAct);
        el.classList.toggle("is-stop-active", isStop);
      }
    }
  }
}
