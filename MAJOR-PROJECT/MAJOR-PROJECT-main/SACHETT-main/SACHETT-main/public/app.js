import { handleAccountDeleted, initialize, setupAuthenticationHandlers } from './js/auth.js';
import { setupContactHandlers } from './js/contacts.js';
import { setupAlertHandlers } from './js/alerts.js';
import { setupProfileHandlers } from './js/profile.js';
import { setupVoiceMonitorHandlers } from './js/voice-monitor.js';

setupAuthenticationHandlers();
setupContactHandlers();
setupAlertHandlers();
setupProfileHandlers(handleAccountDeleted);
setupVoiceMonitorHandlers();
initialize();
