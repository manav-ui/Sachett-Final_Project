import { api, showMessage } from './api.js';
import { dom } from './dom.js';
import { state } from './state.js';

export function renderContacts() {
  dom.contactList.replaceChildren();
  dom.contactCount.textContent = `${state.contacts.length} ${state.contacts.length === 1 ? 'added' : 'added'}`;
  dom.sosButton.disabled = state.contacts.length === 0 || Boolean(state.activeAlert);
  dom.sosButtonLabel.textContent = state.contacts.length === 0
    ? 'Add a contact to enable SOS'
    : state.activeAlert ? 'An alert is already active' : 'Send an emergency SOS';

  for (const contact of state.contacts) {
    const item = document.createElement('li');
    item.className = 'contact-item';
    const details = document.createElement('div');
    details.className = 'contact-details';
    const name = document.createElement('strong');
    name.textContent = contact.name;
    const phone = document.createElement('span');
    phone.textContent = `+91 ${contact.phone}`;
    details.append(name, phone);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove-contact';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${contact.name}`);
    remove.addEventListener('click', () => removeContact(contact));
    item.append(details, remove);
    dom.contactList.append(item);
  }
}

export async function loadContacts() {
  const data = await api('/api/contacts');
  state.contacts = data.contacts;
  renderContacts();
}

async function removeContact(contact) {
  try {
    await api(`/api/contacts/${contact.id}`, { method: 'DELETE' });
    state.contacts = state.contacts.filter((item) => item.id !== contact.id);
    renderContacts();
    showMessage(dom.contactFeedback, `${contact.name} removed.`);
  } catch (error) {
    showMessage(dom.contactFeedback, error.message, true);
  }
}

export function setupContactHandlers() {
  dom.contactForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitButton = dom.contactForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      const data = await api('/api/contacts', {
        method: 'POST',
        body: JSON.stringify({
          name: document.querySelector('#contact-name').value,
          phone: document.querySelector('#contact-phone').value
        })
      });
      state.contacts.unshift(data.contact);
      renderContacts();
      dom.contactForm.reset();
      showMessage(dom.contactFeedback, `${data.contact.name} added to your emergency contacts.`);
    } catch (error) {
      showMessage(dom.contactFeedback, error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });
}
