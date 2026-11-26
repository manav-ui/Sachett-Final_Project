const indianMobilePattern = /^[6-9]\d{9}$/;
const maxProfilePhotoBytes = 2 * 1024 * 1024;

function isValidCoordinates(latitude, longitude) {
  return Number.isFinite(latitude)
    && Number.isFinite(longitude)
    && latitude >= -90
    && latitude <= 90
    && longitude >= -180
    && longitude <= 180;
}

function parseCoordinates(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }

  const hasLatitude = Object.prototype.hasOwnProperty.call(body, 'latitude');
  const hasLongitude = Object.prototype.hasOwnProperty.call(body, 'longitude');
  const hasAccuracy = Object.prototype.hasOwnProperty.call(body, 'accuracy');

  if (!hasLatitude || !hasLongitude) {
    return null;
  }

  const latitude = typeof body.latitude === 'number'
    ? body.latitude
    : typeof body.latitude === 'string' && body.latitude.trim() !== ''
      ? Number(body.latitude)
      : null;
  const longitude = typeof body.longitude === 'number'
    ? body.longitude
    : typeof body.longitude === 'string' && body.longitude.trim() !== ''
      ? Number(body.longitude)
      : null;

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !isValidCoordinates(latitude, longitude)) {
    return null;
  }

  const accuracy = hasAccuracy
    ? (typeof body.accuracy === 'number'
        ? body.accuracy
        : typeof body.accuracy === 'string' && body.accuracy.trim() !== ''
          ? Number(body.accuracy)
          : null)
    : null;

  if (hasAccuracy && (accuracy === null || !Number.isFinite(accuracy) || accuracy < 0)) {
    return null;
  }

  return { latitude, longitude, accuracy };
}

function parseProfilePhoto(dataUrl) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) {
    return null;
  }

  const [, mimeType, encoded] = match;
  const data = Buffer.from(encoded, 'base64');
  if (
    data.length === 0
    || data.length > maxProfilePhotoBytes
    || data.toString('base64') !== encoded
  ) {
    return null;
  }

  const isPng = mimeType === 'image/png'
    && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const isJpeg = mimeType === 'image/jpeg'
    && data.length >= 3
    && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const isWebp = mimeType === 'image/webp'
    && data.length >= 12
    && data.toString('ascii', 0, 4) === 'RIFF'
    && data.toString('ascii', 8, 12) === 'WEBP';

  return isPng || isJpeg || isWebp ? { data, mimeType } : null;
}

module.exports = {
  indianMobilePattern,
  parseCoordinates,
  parseProfilePhoto
};
