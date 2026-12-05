const subject = 'Код подтверждения почты — Contra City';
const telegram = 'https://t.me/contracityrebuild';
const discord = 'https://discord.gg/JXumw2aEZD';

export function registrationEmail(code) {
  if (!/^\d{6}$/.test(code)) throw new TypeError('Expected a six-digit registration code');
  const textContent = 'Подтверждение почты Contra City\n\nКод: ' + code +
    '\nВведите его в окне регистрации. Код действует 10 минут. Если вы не запрашивали код, просто проигнорируйте это письмо.' +
    '\n\nTelegram: ' + telegram + '\nDiscord: ' + discord;
  const htmlContent = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#17110e;color:#fff6eb;font-family:Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#17110e" style="background:linear-gradient(160deg,#512a14 0%,#241711 34%,#130f0e 85%)">
<tr><td align="center" style="padding:36px 16px 48px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px">
<tr><td align="center" style="padding:0 0 25px">
<img src="https://contra-city.net/mail-logo.png" width="48" height="48" alt="" style="display:inline-block;vertical-align:middle">
<strong style="display:inline-block;vertical-align:middle;padding-left:10px;color:#ffb04a;font-size:23px;letter-spacing:1px">CONTRA CITY</strong>
</td></tr>
<tr><td bgcolor="#211813" style="padding:30px 24px;border:1px solid #684128;border-top:3px solid #f97316;border-radius:22px">
<h1 style="margin:0 0 16px;font-size:28px;line-height:1.18;color:#fff6eb">Подтверждение почты</h1>
<p style="margin:0 0 23px;line-height:1.6;color:#dfd0c3">Введите этот код в окне регистрации на сайте Contra City.</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
<td width="50%"><div style="height:1px;background:#774722"></div></td>
<td align="center" style="padding:0 12px"><strong style="display:inline-block;padding:12px 16px;border:1px solid #bf752f;border-radius:12px;background:#362316;color:#ffc24b;font:700 32px Consolas,monospace;letter-spacing:4px;white-space:nowrap">${code}</strong></td>
<td width="50%"><div style="height:1px;background:#774722"></div></td>
</tr></table>
<p style="margin:24px 0 0;line-height:1.55;color:#dfd0c3">Код действует 10 минут. Если вы не запрашивали код, просто проигнорируйте это письмо.</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:28px;border-top:1px solid #684128">
<tr><td style="padding-top:18px;font-size:0">
<table role="presentation" cellspacing="0" cellpadding="0" style="display:inline-table;vertical-align:top;max-width:100%;margin:0 24px 10px 0;font-size:13px">
<tr><td style="padding:0 7px 6px 0"><img src="https://contra-city.net/mail-logo.png" width="27" height="27" alt="" style="display:block"></td>
<td style="padding-bottom:6px;color:#fff6eb;font-size:13px;font-weight:bold">CONTRA CITY</td></tr>
<tr><td colspan="2" style="color:#c1a892;font-size:12px;line-height:1.5">© Contra City 2026.<br>Все права защищены.</td></tr>
</table>
<table role="presentation" cellspacing="0" cellpadding="0" style="display:inline-table;vertical-align:top;max-width:100%;margin:0 0 10px;font-size:13px">
<tr><td style="padding:0 0 8px;color:#dfd0c3;font-size:13px">Мы в социальных сетях</td></tr>
<tr><td>
<a href="${telegram}" style="display:inline-block;margin-right:8px;text-decoration:none"><img src="https://contra-city.net/mail-telegram.png" width="34" height="34" alt="Telegram" style="display:block;border:0;color:#ffc24b"></a>
<a href="${discord}" style="display:inline-block;margin-right:8px;text-decoration:none"><img src="https://contra-city.net/mail-discord.png" width="34" height="34" alt="Discord" style="display:block;border:0;color:#ffc24b"></a>
</td></tr>
</table>
</td></tr></table>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
  return { subject, htmlContent, textContent };
}

export async function sendRegistrationEmail(email, code) {
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...registrationEmail(code),
      sender: { email: process.env.BREVO_SENDER_EMAIL, name: 'Contra City' },
      to: [{ email }],
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error('Brevo send failed: ' + response.status + ' ' + String(error?.code ?? ''));
  }
}
