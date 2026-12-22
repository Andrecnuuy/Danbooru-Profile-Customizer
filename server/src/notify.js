// Optional phone notification (NOTIFY_URL): an ntfy.sh topic URL or a Discord webhook URL. Failures are ignored.

export async function notify(env, text) {
  const url = env.NOTIFY_URL;
  if (!url || !/^https:\/\//.test(url)) return;
  try {
    const isDiscord = /^https:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/webhooks\//.test(url);
    await fetch(url, isDiscord
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: String(text).slice(0, 1800) }) }
      : { method: 'POST', headers: { 'content-type': 'text/plain; charset=utf-8', title: 'Profile Customizer' }, body: String(text).slice(0, 1800) });
  } catch {
    /* a notification must never break a request */
  }
}
