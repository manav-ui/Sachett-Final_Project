import { api, showMessage } from './api.js';
import { dom } from './dom.js';
import { renderContacts } from './contacts.js';
import { state } from './state.js';

export async function loadAlerts() {
  const data = await api('/api/alerts');
  const alerts = data.alerts;
  dom.historyList.replaceChildren();

  if (alerts.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No alerts yet.';
    dom.historyList.append(empty);
    return;
  }

  for (const alert of alerts) {
    const item = document.createElement('article');
    item.className = 'history-item';
    const description = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = alert.status === 'active' ? 'SOS alert active' : 'SOS alert resolved';
    const time = document.createElement('span');
    time.textContent = new Date(alert.createdAt).toLocaleString();
    description.append(title, time);
    const status = document.createElement('span');
    status.className = `history-status ${alert.status}`;
    status.textContent = alert.status === 'active' ? 'ACTIVE' : 'SAFE';
    item.append(description, status);
    dom.historyList.append(item);

    if (alert.status === 'active' && !state.activeAlert) {
      state.activeAlert = { id: alert.id, trackingUrl: null };
      showActiveAlert(alert.createdAt);
    }
  }
  renderContacts();
}

export function showActiveAlert(createdAt) {
  dom.alertPanel.hidden = false;
  document.querySelector('#alert-since').textContent = `Started ${new Date(createdAt).toLocaleTimeString()}`;
  renderContacts();
  beginLocationUpdates();
}

export function stopLocationUpdates() {
  if (state.locationWatchId !== null) {
    navigator.geolocation.clearWatch(state.locationWatchId);
    state.locationWatchId = null;
  }
}

function beginLocationUpdates() {
  if (!state.activeAlert || state.locationWatchId !== null || !navigator.geolocation) {
    return;
  }
  state.locationWatchId = navigator.geolocation.watchPosition(async (position) => {
    const now = Date.now();
    if (now - state.lastLocationSentAt < 10000) {
      return;
    }
    state.lastLocationSentAt = now;
    try {
      await api(`/api/alerts/${state.activeAlert.id}/location`, {
        method: 'POST',
        body: JSON.stringify({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy
        })
      });
    } catch (error) {
      showMessage(dom.alertFeedback, `Live location update failed: ${error.message}`, true);
    }
  }, (error) => {
    showMessage(dom.alertFeedback, `Live location is unavailable: ${error.message}`, true);
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
}

//yaha se location capture hogi
function getCurrentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('This browser does not support location sharing.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, (error) => {
      reject(new Error(`Location permission or GPS failed: ${error.message}`));
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  });
}

export function setupAlertHandlers() {
  dom.sosButton.addEventListener('click', async () => {
    if (state.contacts.length === 0 || state.activeAlert) {
      return;
    }
    dom.sosButton.disabled = true;
    dom.sosButtonLabel.textContent = 'Getting your location…';
    try {
      const position = await getCurrentPosition();
      const result = await api('/api/alerts', {
        method: 'POST',
        body: JSON.stringify({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
          message: document.querySelector('#emergency-message').value
        })
      });
      state.activeAlert = {
        id: result.alert.id,
        trackingUrl: result.alert.trackingUrl
      };
      dom.trackingLink.href = result.alert.trackingUrl;
      dom.trackingLink.hidden = false;
      const sentCount = result.deliveries.filter((delivery) => delivery.status === 'sent').length;
      const failedCount = result.deliveries.filter((delivery) => delivery.status === 'failed').length;
      const unavailableCount = result.deliveries.filter((delivery) => delivery.status === 'not_configured').length;
      let statusMessage = `Alert recorded. SMS accepted for ${sentCount} of ${result.deliveries.length} contacts.`;
      if (unavailableCount > 0) {
        statusMessage += ' Fast2SMS is not configured; no text messages were sent.';
      } else if (failedCount > 0) {
        statusMessage += ` ${failedCount} Fast2SMS delivery attempt(s) failed.`;
      }
      showMessage(dom.alertFeedback, statusMessage, sentCount === 0);
      for (const delivery of result.deliveries.filter((item) => item.status !== 'sent')) {
        const detail = document.createElement('span');
        detail.className = 'delivery-detail';
        detail.textContent = `${delivery.name} (+91 ${delivery.phone}): ${delivery.details}`;
        dom.alertFeedback.append(document.createElement('br'), detail);
      }
      showActiveAlert(result.alert.createdAt);
      await loadAlerts();
    } catch (error) {
      showMessage(dom.alertFeedback, error.message, true);
      dom.alertPanel.hidden = false;
    } finally {
      if (!state.activeAlert) {
        dom.sosButton.disabled = state.contacts.length === 0;
        dom.sosButtonLabel.textContent = 'Send an emergency SOS';
      }
    }
  });

  document.querySelector('#safe-button').addEventListener('click', async () => {
    if (!state.activeAlert) {
      return;
    }
    const safeButton = document.querySelector('#safe-button');
    safeButton.disabled = true;
    try {
      await api(`/api/alerts/${state.activeAlert.id}/resolve`, { method: 'POST', body: '{}' });
      stopLocationUpdates();
      state.activeAlert = null;
      dom.alertPanel.hidden = true;
      renderContacts();
      showMessage(dom.alertFeedback, 'Location sharing has ended.');
      await loadAlerts();
    } catch (error) {
      showMessage(dom.alertFeedback, error.message, true);
    } finally {
      safeButton.disabled = false;
    }
  });
}
