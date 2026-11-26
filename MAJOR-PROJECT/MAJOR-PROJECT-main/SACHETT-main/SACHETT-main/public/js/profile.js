import { api, showMessage } from './api.js';
import { dom } from './dom.js';
import { state } from './state.js';

function setProfilePhotoPreview(source, hasPhoto) {
  dom.profilePhotoPreview.hidden = !hasPhoto;
  dom.profileInitials.hidden = hasPhoto;
  dom.accountPhoto.hidden = !hasPhoto;
  dom.accountInitials.hidden = hasPhoto;
  if (hasPhoto) {
    dom.profilePhotoPreview.src = source;
    dom.accountPhoto.src = source;
  } else {
    dom.profilePhotoPreview.removeAttribute('src');
    dom.accountPhoto.removeAttribute('src');
  }
}

export function updateProfileGreeting(name) {
  dom.welcomeMessage.textContent = `Hello ${name}`;
  dom.profileInitials.textContent = name.trim().charAt(0).toUpperCase() || '?';
  dom.accountInitials.textContent = name.trim().charAt(0).toUpperCase() || '?';
  dom.accountName.textContent = name;
  dom.profileTrigger.setAttribute('aria-label', `Open ${name}'s profile`);
  dom.emergencyMessageInput.placeholder = `Hello ${name} this side, I need help.`;
}

export async function loadProfile() {
  const data = await api('/api/profile');
  dom.profileName.value = data.profile.name;
  updateProfileGreeting(data.profile.name);
  setProfilePhotoPreview(
    `/api/profile/photo?updated=${Date.now()}`,
    data.profile.hasPhoto
  );
  dom.removeProfilePhotoButton.hidden = !data.profile.hasPhoto;
}

export function setupProfileHandlers(onAccountDeleted) {
  dom.profileTrigger.addEventListener('click', () => {
    dom.profileView.hidden = false;
    dom.appContent.classList.add('profile-open');
    dom.profileName.focus();
  });

  document.querySelector('#profile-back').addEventListener('click', () => {
    dom.profileView.hidden = true;
    dom.appContent.classList.remove('profile-open');
    dom.profileTrigger.focus();
  });

  dom.profilePhotoInput.addEventListener('change', () => {
    showMessage(dom.profileFeedback, '');
    const file = dom.profilePhotoInput.files[0];
    if (!file) {
      return;
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
      dom.profilePhotoInput.value = '';
      showMessage(dom.profileFeedback, 'Choose a PNG, JPEG, or WebP photo no larger than 2 MB.', true);
      return;
    }

    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (typeof reader.result !== 'string') {
        showMessage(dom.profileFeedback, 'Could not read the selected photo.', true);
        return;
      }
      state.pendingPhotoData = reader.result;
      setProfilePhotoPreview(reader.result, true);
      dom.removeProfilePhotoButton.hidden = false;
    });
    reader.addEventListener('error', () => {
      showMessage(dom.profileFeedback, 'Could not read the selected photo.', true);
    });
    reader.readAsDataURL(file);
  });

  dom.profileForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitButton = dom.profileForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    showMessage(dom.profileFeedback, '');
    try {
      const body = { name: dom.profileName.value };
      if (state.pendingPhotoData !== undefined) {
        body.photo = state.pendingPhotoData;
      }
      const data = await api('/api/profile', {
        method: 'PUT',
        body: JSON.stringify(body)
      });
      state.pendingPhotoData = undefined;
      dom.profilePhotoInput.value = '';
      dom.profileName.value = data.profile.name;
      updateProfileGreeting(data.profile.name);
      if (data.profile.hasPhoto) {
        setProfilePhotoPreview(`/api/profile/photo?updated=${Date.now()}`, true);
      } else {
        setProfilePhotoPreview('', false);
      }
      dom.removeProfilePhotoButton.hidden = !data.profile.hasPhoto;
      showMessage(dom.profileFeedback, 'Profile saved.');
    } catch (error) {
      showMessage(dom.profileFeedback, error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });

  dom.removeProfilePhotoButton.addEventListener('click', () => {
    state.pendingPhotoData = null;
    dom.profilePhotoInput.value = '';
    setProfilePhotoPreview('', false);
    dom.removeProfilePhotoButton.hidden = true;
    showMessage(dom.profileFeedback, 'Save your profile to remove the current photo.');
  });

  const deleteAccountForm = document.querySelector('#delete-account-form');
  deleteAccountForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!window.confirm('Delete your account and all associated data? This cannot be undone.')) {
      return;
    }

    const submitButton = deleteAccountForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    showMessage(document.querySelector('#delete-account-feedback'), '');
    try {
      await api('/api/auth/delete-account', {
        method: 'POST',
        body: JSON.stringify({ password: deleteAccountForm.elements.password.value })
      });
      deleteAccountForm.reset();
      onAccountDeleted();
    } catch (error) {
      showMessage(document.querySelector('#delete-account-feedback'), error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });
}
