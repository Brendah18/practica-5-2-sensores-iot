/**
 * @file ws-client.js
 * Cliente WebSocket Seguro (WSS) con reconexión exponencial acotada y filtrado por vehículo/evento
 * para la Práctica 5.2 — Electrónica Sensorial para IoT.
 *
 * GARANTÍAS:
 * - Solo WSS (o WS únicamente en localhost).
 * - Filtra estrictamente por `id_vehiculo === VEHICLE_ID` y eventos del contrato real.
 * - Maneja open/message/error/close y reconexión con espera creciente y límite.
 * - NUNCA reproduce comandos pendientes tras reconectar.
 */

import {
  ENDPOINTS,
  KNOWN_WS_EVENTS,
  SAFETY_DEFAULTS,
  isValidSecureWsUrl,
} from "./config.js";

export class WsClient {
  constructor({ runtimeConfig, getAuthToken, onStatusChange, onEvent, onError, onLog }) {
    this.getAuthToken = getAuthToken || (() => "");
    this.onStatusChange = onStatusChange || (() => {});
    this.onEvent = onEvent || (() => {});
    this.onError = onError || (() => {});
    this.onLog = onLog || (() => {});

    this.socket = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.manualClose = false;
    this.useFallbackPath = false;
    this.hasConnectedOnce = false;
    this.status = "disconnected";

    this.updateRuntimeConfig(runtimeConfig);
  }

  updateRuntimeConfig(runtimeConfig) {
    const wsBase = String(runtimeConfig?.WS_BASE_URL || "").trim().replace(/\/+$/, "");
    if (!isValidSecureWsUrl(wsBase)) {
      throw new Error("WS_BASE_URL inválida: se requiere WSS (o WS solo en localhost).");
    }
    this.wsBaseUrl = wsBase;
    this.vehicleId = Number(runtimeConfig?.VEHICLE_ID) || 1;
  }

  buildUrl() {
    const path = this.useFallbackPath ? ENDPOINTS.WS_FALLBACK : ENDPOINTS.WS_VEHICULO(this.vehicleId);
    const token = String(this.getAuthToken() || "").trim();
    return token ? `${this.wsBaseUrl}${path}?token=${encodeURIComponent(token)}` : `${this.wsBaseUrl}${path}`;
  }

  getDisplayUrl() {
    const path = this.useFallbackPath ? ENDPOINTS.WS_FALLBACK : ENDPOINTS.WS_VEHICULO(this.vehicleId);
    return `${this.wsBaseUrl}${path}`;
  }

  setStatus(nextStatus, detail = "") {
    this.status = nextStatus;
    this.onStatusChange({ status: nextStatus, detail, url: this.getDisplayUrl() });
  }

  connect() {
    this.manualClose = false;
    this.clearReconnectTimer();

    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.setStatus(this.hasConnectedOnce ? "reconnecting" : "connecting", this.getDisplayUrl());

    try {
      this.socket = new WebSocket(this.buildUrl());
    } catch (err) {
      this.setStatus("disconnected", err?.message || "No se pudo abrir WebSocket");
      this.onError("Error al inicializar WebSocket");
      this.scheduleReconnect();
      return;
    }

    this.socket.addEventListener("open", () => {
      this.hasConnectedOnce = true;
      this.reconnectAttempts = 0;
      this.setStatus("online", this.getDisplayUrl());
      this.onLog("success", `Sesión WSS abierta en ${this.getDisplayUrl()} (sin reproducción de comandos).`);
    });

    this.socket.addEventListener("message", (event) => {
      this.handleRawMessage(event.data);
    });

    this.socket.addEventListener("error", () => {
      this.onLog("error", `Error de transporte WSS (${this.getDisplayUrl()}).`);
      this.onError("Error de canal WSS");
    });

    this.socket.addEventListener("close", (closeEvent) => {
      this.socket = null;
      if (this.manualClose) {
        this.setStatus("disconnected", "Desconectado manualmente");
        return;
      }
      const codeInfo = closeEvent?.code ? `código ${closeEvent.code}` : "cierre inesperado";
      this.onLog("warn", `Canal WSS cerrado (${codeInfo}).`);
      this.onError(`Desconexión WSS (${codeInfo})`);

      if (!this.hasConnectedOnce && !this.useFallbackPath) {
        this.useFallbackPath = true;
        this.scheduleReconnect(800);
        return;
      }
      this.scheduleReconnect();
    });
  }

  handleRawMessage(rawData) {
    let payload;
    try {
      payload = JSON.parse(String(rawData));
    } catch {
      this.onLog("warn", "Mensaje WSS ignorado: JSON malformado.");
      return;
    }
    if (!payload || typeof payload !== "object") return;

    const receivedVeh = Number(payload.id_vehiculo ?? payload.estado?.id_vehiculo ?? NaN);
    if (Number.isFinite(receivedVeh) && receivedVeh !== this.vehicleId) {
      return;
    }

    const evento = String(payload.evento || "").trim().toUpperCase();
    if (!evento || !KNOWN_WS_EVENTS.includes(evento)) {
      return;
    }

    this.onEvent(payload);
  }

  scheduleReconnect(overrideDelayMs = null) {
    this.clearReconnectTimer();
    if (this.manualClose) return;

    if (this.reconnectAttempts >= SAFETY_DEFAULTS.WS_MAX_RECONNECT_ATTEMPTS) {
      this.setStatus("disconnected", `Límite alcanzado (${SAFETY_DEFAULTS.WS_MAX_RECONNECT_ATTEMPTS} intentos)`);
      this.onLog("error", "Reconexión WSS detenida por límite máximo; usa el botón WSS para reconectar.");
      return;
    }

    const expDelay = Math.min(
      SAFETY_DEFAULTS.WS_MAX_RECONNECT_MS,
      SAFETY_DEFAULTS.WS_INITIAL_RECONNECT_MS * Math.pow(2, this.reconnectAttempts)
    );
    const delayMs = overrideDelayMs ?? expDelay;
    this.reconnectAttempts += 1;

    this.setStatus(
      "reconnecting",
      `Reintento ${this.reconnectAttempts}/${SAFETY_DEFAULTS.WS_MAX_RECONNECT_ATTEMPTS} en ${(delayMs / 1000).toFixed(1)} s`
    );
    this.reconnectTimer = window.setTimeout(() => this.connect(), delayMs);
  }

  resetAndReconnect() {
    this.disconnect();
    this.reconnectAttempts = 0;
    this.useFallbackPath = false;
    this.hasConnectedOnce = false;
    this.connect();
  }

  clearReconnectTimer() {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  disconnect() {
    this.manualClose = true;
    this.clearReconnectTimer();
    if (this.socket) {
      try {
        this.socket.close(1000, "Cierre limpio cliente sensorial");
      } catch {
        // cerrado
      }
      this.socket = null;
    }
    this.setStatus("disconnected", "Desconectado");
  }
}
