import { api, showMessage } from './api.js';
import { dom } from './dom.js';
import { loadContacts, renderContacts } from './contacts.js';
import { loadAlerts, stopLocationUpdates } from './alerts.js';
import { loadProfile, updateProfileGreeting } from './profile.js';
import { resetVoiceMonitorUi, stopVoiceLocationUpdates } from './voice-monitor.js';
import { state } from './state.js';

function showSignedIn(user) {
  dom.authScreen.hidden = true;
  dom.appContent.hidden = false;
  dom.accountControls.hidden = false;
  updateProfileGreeting(user.name || user.email.split('@')[0]);
}

function showSignedOut() {
  dom.authScreen.hidden = false;
  dom.appContent.hidden = true;
  dom.appContent.classList.remove('profile-open');
  dom.profileView.hidden = true;
  dom.accountControls.hidden = true;
  dom.alertPanel.hidden = true;
  dom.trackingLink.hidden = true;
  dom.alertFeedback.replaceChildren();
  resetVoiceMonitorUi();
  dom.historyList.replaceChildren();
  state.contacts = [];
  state.activeAlert = null;
  state.pendingPhotoData = undefined;
  dom.profileForm.reset();
  document.querySelector('#delete-account-form').reset();
  dom.profilePhotoPreview.hidden = true;
  dom.profilePhotoPreview.removeAttribute('src');
  dom.profileInitials.hidden = false;
  dom.accountPhoto.hidden = true;
  dom.accountPhoto.removeAttribute('src');
  dom.removeProfilePhotoButton.hidden = true;
  dom.accountName.textContent = '';
  dom.welcomeMessage.textContent = 'Hello';
  dom.emergencyMessageInput.value = '';
  renderContacts();
}

export function handleAccountDeleted() {
  stopLocationUpdates();
  stopVoiceLocationUpdates();
  state.activeAlert = null;
  showSignedOut();
  showMessage(dom.authFeedback, 'Your account and associated data have been deleted.');
}

async function loadAccountData() {
  await Promise.all([loadProfile(), loadContacts(), loadAlerts()]);
}

async function submitAuthentication(form, endpoint) {
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  showMessage(dom.authFeedback, '');
  try {
    const body = {
      email: form.elements.email.value,
      password: form.elements.password.value
    };
    if (endpoint === '/api/auth/register') {
      body.name = form.elements.name.value;
    }
    const data = await api(endpoint, {
      method: 'POST',
      body: JSON.stringify(body)
    });
    showSignedIn(data.user);
    form.reset();
    await loadAccountData();
  } catch (error) {
    showMessage(dom.authFeedback, error.message, true);
  } finally {
    submitButton.disabled = false;
  }
}

export function setupAuthenticationHandlers() {
  document.querySelector('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    await submitAuthentication(event.currentTarget, '/api/auth/login');
  });

  document.querySelector('#register-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    await submitAuthentication(event.currentTarget, '/api/auth/register');
  });

  document.querySelector('#logout-button').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api('/api/voice-monitor/stop', { method: 'POST', body: '{}' });
      await api('/api/auth/logout', { method: 'POST', body: '{}' });
      stopLocationUpdates();
      stopVoiceLocationUpdates();
      state.activeAlert = null;
      showSignedOut();
    } catch (error) {
      showMessage(dom.alertFeedback, error.message, true);
    } finally {
      button.disabled = false;
    }
  });
}

export async function initialize() {
  try {
    const data = await api('/api/auth/me');
    showSignedIn(data.user);
    await loadAccountData();
  } catch (error) {
    showSignedOut();
    if (error.message !== 'Please sign in to continue.') {
      showMessage(dom.authFeedback, `Could not connect to the safety service: ${error.message}`, true);
    }
  }
}
