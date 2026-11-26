function getFast2SmsConfiguration() {
  const apiKey = process.env.FAST2SMS_API_KEY;
  return apiKey ? { apiKey } : null;
}

function getProviderMessage(result, apiKey) {
  const rawMessage = result?.message ?? result?.error;
  const message = Array.isArray(rawMessage)
    ? rawMessage.filter((item) => typeof item === 'string').join('; ')
    : typeof rawMessage === 'string' ? rawMessage : '';
  if (!message) {
    return '';
  }
  return message
    .replaceAll(apiKey, '[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 240);
}

async function sendSms(configuration, to, body) {
  const query = new URLSearchParams({
    route: 'q',
    numbers: to,
    message: body
  });
  const response = await fetch(
    `https://www.fast2sms.com/dev/bulkV2?${query}`,
    {
      method: 'GET',
      headers: {
        Authorization: configuration.apiKey,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(10000)
    }
  );

  const responseBody = await response.text();
  let result;
  try {
    result = JSON.parse(responseBody);
  } catch {
    result = null;
  }

  if (!response.ok) {
    const providerMessage = getProviderMessage(result, configuration.apiKey);
    return {
      status: 'failed',
      details: providerMessage
        ? `Fast2SMS returned HTTP ${response.status}: ${providerMessage}`
        : `Fast2SMS returned HTTP ${response.status} with an unreadable response.`
    };
  }

  if (!result || result.return !== true) {
    const providerMessage = getProviderMessage(result, configuration.apiKey);
    return {
      status: 'failed',
      details: providerMessage
        ? `Fast2SMS rejected the message: ${providerMessage}`
        : 'Fast2SMS rejected the message without a reason. Check your API key, account balance, and Quick SMS route.'
    };
  }

  return {
    status: 'sent',
    details: result.request_id
      ? `SMS accepted by Fast2SMS (request ${result.request_id}).`
      : 'SMS accepted by Fast2SMS.'
  };
}

module.exports = { getFast2SmsConfiguration, sendSms };
