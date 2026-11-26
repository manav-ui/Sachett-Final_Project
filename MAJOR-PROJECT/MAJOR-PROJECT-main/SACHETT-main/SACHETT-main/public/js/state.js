export const state = {
  contacts: [],
  activeAlert: null,
  activeVoiceEmergency: null,
  pendingVoiceAlert: null,
  voiceMonitorStatus: 'stopped',
  voiceLocationWatchId: null,
  bufferedVoiceLocation: null,
  voiceEscalationInProgress: false,
  locationWatchId: null,
  lastLocationSentAt: 0,
  pendingPhotoData: undefined
};
