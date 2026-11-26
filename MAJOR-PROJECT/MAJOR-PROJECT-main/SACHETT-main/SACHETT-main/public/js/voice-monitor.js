import { api, showMessage } from './api.js';
import { state } from './state.js';

const monitorButton = document.querySelector('#voice-monitor-toggle');
const monitorStatus = document.querySelector('#voice-monitor-status');
const monitorFeedback = document.querySelector('#voice-monitor-feedback');
const alertOverlay = document.querySelector('#voice-alert-overlay');
const alertKeyword = document.querySelector('#voice-alert-keyword');
const alertSentence = document.querySelector('#voice-alert-sentence');
const alertCountdown = document.querySelector('#voice-alert-countdown');
const alertFeedback = document.querySelector('#voice-alert-feedback');
const cancelAlertButton = document.querySelector('#cancel-voice-alert');
const emergencyPanel = document.querySelector('#voice-emergency-panel');
const emergencyFeedback = document.querySelector('#voice-emergency-feedback');
const emergencyTrackingLink = document.querySelector('#voice-tracking-link');
const endEmergencyButton = document.querySelector('#end-voice-emergency');
let countdownTimer = null;
let polling = false;
let monitorActionInProgress = false;
let nextEscalationAttemptAt = 0;
let voiceLocationError = null;

function renderMonitorStatus(status) {
  state.voiceMonitorStatus = status;
  monitorStatus.textContent = status === 'listening'
    ? 'Listening...'
    : status === 'stopping' ? 'Stopping...' : 'Stopped';
  monitorStatus.classList.toggle('is-listening', status === 'listening');
  monitorStatus.classList.toggle('is-stopping', status === 'stopping');
  monitorButton.disabled = monitorActionInProgress || status === 'stopping';
  monitorButton.textContent = status === 'listening'
    ? 'Stop Voice Recording'
    : status === 'stopping' ? 'Stopping voice recording…' : 'Start Voice Recording';
}

function hidePendingAlert() {
  alertOverlay.hidden = true;
  state.pendingVoiceAlert = null;
  if (countdownTimer !== null) {
    window.clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function renderPendingAlert(alert) {
  if (!state.pendingVoiceAlert || state.pendingVoiceAlert.id !== alert.id) {
    state.pendingVoiceAlert = alert;
    nextEscalationAttemptAt = 0;
    alertKeyword.textContent = `Matched keyword: ${alert.phrase}`;
    alertSentence.textContent = `Last heard: “${alert.lastSentence}”`;
    alertFeedback.textContent = '';
  } else {
    state.pendingVoiceAlert = alert;
  }
  alertOverlay.hidden = false;
  if (countdownTimer === null) {
    countdownTimer = window.setInterval(updateCountdown, 200);
  }
  updateCountdown();
}

function updateCountdown() {
  const alert = state.pendingVoiceAlert;
  if (!alert) {
    return;
  }
  const expiresAt = Date.parse(alert.createdAt) + 10_000;
  const remainingMs = Math.max(0, expiresAt - Date.now());
  const remainingSeconds = Math.ceil(remainingMs / 1000);
  alertCountdown.textContent = remainingMs > 0
    ? `Emergency escalation in ${remainingSeconds} second${remainingSeconds === 1 ? '' : 's'}`
    : 'Escalating emergency…';
  if (remainingMs === 0 && Date.now() >= nextEscalationAttemptAt) {
    void escalateAlert(alert.id);
  }
}

function clearVoiceLocationWatch() {
  if (state.voiceLocationWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(state.voiceLocationWatchId);
  }
  state.voiceLocationWatchId = null;
}

async function sendVoiceLocation(emergency, location) {
  try {
    await api('/api/sos/location', {
      method: 'POST',
      body: JSON.stringify({ emergencyId: emergency.id, ...location })
    });
    voiceLocationError = null;
    showMessage(emergencyFeedback, 'Emergency is active; live location is updating.');
  } catch (error) {
    voiceLocationError = error.message;
    showMessage(emergencyFeedback, `Live location update failed: ${error.message}`, true);
  }
}

function startVoiceLocationUpdates() {
  if (state.voiceLocationWatchId !== null) {
    return;
  }
  if (!navigator.geolocation) {
    voiceLocationError = 'This browser does not support live location sharing.';
    if (state.pendingVoiceAlert) {
      alertFeedback.textContent = voiceLocationError;
    } else {
      showMessage(emergencyFeedback, voiceLocationError, true);
    }
    return;
  }
  try {
    state.voiceLocationWatchId = navigator.geolocation.watchPosition(async (position) => {
      const location = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy,
        timestamp: new Date(position.timestamp).toISOString()
      };
      if (state.activeVoiceEmergency) {
        void sendVoiceLocation(state.activeVoiceEmergency, location);
      } else {
        state.bufferedVoiceLocation = location;
      }
    }, (error) => {
      voiceLocationError = `Live location is unavailable: ${error.message}`;
      if (state.pendingVoiceAlert) {
        alertFeedback.textContent = voiceLocationError;
      } else {
        showMessage(emergencyFeedback, voiceLocationError, true);
      }
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  } catch (error) {
    voiceLocationError = `Could not start live location sharing: ${error.message}`;
    showMessage(emergencyFeedback, voiceLocationError, true);
  }
}

function showEmergency(emergency, deliveries = null) {
  state.activeVoiceEmergency = emergency;
  emergencyPanel.hidden = false;
  emergencyTrackingLink.href = emergency.trackingUrl;
  if (state.bufferedVoiceLocation) {
    void sendVoiceLocation(emergency, state.bufferedVoiceLocation);
    state.bufferedVoiceLocation = null;
  }
  if (deliveries) {
    const sentCount = deliveries.filter((delivery) => delivery.status === 'sent').length;
    const unavailableCount = deliveries.filter((delivery) => delivery.status === 'not_configured').length;
    const failedCount = deliveries.filter((delivery) => delivery.status === 'failed').length;
    let message = `Emergency recorded. SMS accepted for ${sentCount} of ${deliveries.length} contacts.`;
    if (unavailableCount > 0) {
      message += ' Fast2SMS is not configured; no text messages were sent.';
    } else if (failedCount > 0) {
      message += ` ${failedCount} SMS delivery attempt(s) failed.`;
    }
    if (voiceLocationError) {
      message += ` Live location unavailable: ${voiceLocationError}`;
    }
    showMessage(emergencyFeedback, message, sentCount === 0 || Boolean(voiceLocationError));
  }
  startVoiceLocationUpdates();
}

async function escalateAlert(alertId) {
  if (state.voiceEscalationInProgress || state.pendingVoiceAlert?.id !== alertId) {
    return;
  }
  state.voiceEscalationInProgress = true;
  cancelAlertButton.disabled = true;
  voiceLocationError = null;
  alertFeedback.textContent = 'Sending emergency SMS and starting live location…';
  startVoiceLocationUpdates();
  try {
    const result = await api('/api/sos/escalate', {
      method: 'POST',
      body: JSON.stringify({ id: alertId })
    });
    hidePendingAlert();
    showEmergency(result.emergency, result.deliveries);
  } catch (error) {
    clearVoiceLocationWatch();
    state.bufferedVoiceLocation = null;
    voiceLocationError = null;
    alertFeedback.textContent = `Escalation is still pending: ${error.message}`;
    nextEscalationAttemptAt = Date.now() + 1500;
  } finally {
    state.voiceEscalationInProgress = false;
    cancelAlertButton.disabled = false;
  }
}

async function pollVoiceState() {
  if (polling) {
    return;
  }
  polling = true;
  try {
    const [monitor, pending, active] = await Promise.all([
      api('/api/voice-monitor/status'),
      api('/api/sos/pending-voice-alert'),
      api('/api/sos/voice-emergency')
    ]);
    renderMonitorStatus(monitor.status);
    if (pending.pendingAlert) {
      renderPendingAlert(pending.pendingAlert);
    } else if (!state.voiceEscalationInProgress) {
      hidePendingAlert();
    }
    if (active.emergency) {
      showEmergency(active.emergency);
    } else if (state.activeVoiceEmergency) {
      clearVoiceLocationWatch();
      state.bufferedVoiceLocation = null;
      state.activeVoiceEmergency = null;
      emergencyPanel.hidden = true;
    }
  } catch (error) {
    if (error.message !== 'Please sign in to continue.') {
      showMessage(monitorFeedback, `Voice monitoring status unavailable: ${error.message}`, true);
    }
  } finally {
    polling = false;
  }
}

export function stopVoiceLocationUpdates() {
  clearVoiceLocationWatch();
}

export function resetVoiceMonitorUi() {
  clearVoiceLocationWatch();
  state.bufferedVoiceLocation = null;
  monitorActionInProgress = false;
  voiceLocationError = null;
  hidePendingAlert();
  state.activeVoiceEmergency = null;
  state.voiceEscalationInProgress = false;
  emergencyPanel.hidden = true;
  renderMonitorStatus('stopped');
  showMessage(monitorFeedback, '');
}

export function setupVoiceMonitorHandlers() {
  monitorButton.addEventListener('click', async () => {
    const starting = state.voiceMonitorStatus === 'stopped';
    monitorActionInProgress = true;
    monitorButton.disabled = true;
    showMessage(monitorFeedback, '');
    try {
      const result = await api(
        starting ? '/api/voice-monitor/start' : '/api/voice-monitor/stop',
        { method: 'POST', body: '{}' }
      );
      renderMonitorStatus(result.status);
      if (starting) {
        showMessage(monitorFeedback, 'Voice recording started on this computer.');
      }
    } catch (error) {
      showMessage(monitorFeedback, error.message, true);
    } finally {
      monitorActionInProgress = false;
      monitorButton.disabled = state.voiceMonitorStatus === 'stopping';
    }
  });

  cancelAlertButton.addEventListener('click', async () => {
    const alert = state.pendingVoiceAlert;
    if (!alert) {
      return;
    }
    cancelAlertButton.disabled = true;
    alertFeedback.textContent = 'Canceling alert…';
    try {
      await api('/api/sos/cancel', {
        method: 'POST',
        body: JSON.stringify({ id: alert.id })
      });
      hidePendingAlert();
      showMessage(monitorFeedback, 'False alarm canceled. Voice recording remains on.');
    } catch (error) {
      alertFeedback.textContent = error.message;
    } finally {
      cancelAlertButton.disabled = false;
    }
  });

  endEmergencyButton.addEventListener('click', async () => {
    const emergency = state.activeVoiceEmergency;
    if (!emergency) {
      return;
    }
    endEmergencyButton.disabled = true;
    try {
      await api('/api/sos/end', {
        method: 'POST',
        body: JSON.stringify({ emergencyId: emergency.id })
      });
      clearVoiceLocationWatch();
      state.bufferedVoiceLocation = null;
      voiceLocationError = null;
      state.activeVoiceEmergency = null;
      emergencyPanel.hidden = true;
      showMessage(monitorFeedback, 'Emergency ended. Live location sharing has stopped.');
    } catch (error) {
      showMessage(emergencyFeedback, error.message, true);
    } finally {
      endEmergencyButton.disabled = false;
    }
  });

  window.setInterval(() => { void pollVoiceState(); }, 1500);
  void pollVoiceState();
}
