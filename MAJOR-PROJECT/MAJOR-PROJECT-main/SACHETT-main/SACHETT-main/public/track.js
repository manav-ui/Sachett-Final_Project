const token = window.location.pathname.split('/').filter(Boolean).at(-1);
const title = document.querySelector('#tracking-title');
const message = document.querySelector('#tracking-message');
const mapLink = document.querySelector('#map-link');
const updatedLabel = document.querySelector('#updated-label');
let refreshTimer = null;

async function refreshLocation() {
  try {
    const response = await fetch(`/api/tracking/${encodeURIComponent(token)}`, {
      cache: 'no-store'
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || 'This tracking link is unavailable.');
    }

    const alert = data.alert;
    title.textContent = alert.status === 'active' ? 'Your person may need help' : 'This alert has ended';
    message.textContent = alert.message;
    const hasLocation = Number.isFinite(alert.latitude) && Number.isFinite(alert.longitude);
    mapLink.hidden = !hasLocation;
    if (hasLocation) {
      mapLink.href = `https://maps.google.com/?q=${alert.latitude},${alert.longitude}`;
    }
    updatedLabel.textContent = hasLocation
      ? `Location last updated ${new Date(alert.updatedAt).toLocaleTimeString()}. Accuracy ±${Math.round(alert.accuracy || 0)} m.`
      : 'Waiting for the first live location update…';
    clearTimeout(refreshTimer);
    if (alert.status === 'active') {
      refreshTimer = setTimeout(refreshLocation, 5000);
    }
  } catch (error) {
    title.textContent = 'Location link unavailable';
    message.textContent = error.message;
    updatedLabel.textContent = '';
  }
}

refreshLocation();
