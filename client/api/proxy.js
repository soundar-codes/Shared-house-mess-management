// Same-origin server-side API proxy for Vercel (client project).
// Keeps all browser API requests same-origin (/api/v1/...) so Preview URLs
// never hit cross-origin CORS/cookie/SSO redirect failures.
// Never exposes API_PROXY_TARGET or VERCEL_PROTECTION_BYPASS to the browser.

export default async function handler(req, res) {
  const targetBase = (process.env.API_PROXY_TARGET || 'https://shared-house-mess-management-f5qs.vercel.app').replace(/\/+$/, '');
  const bypassSecret = (process.env.VERCEL_PROTECTION_BYPASS || '').trim();

  const rawUrl = req.url || '/';
  const targetUrl = `${targetBase}${rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`}`;

  const headers = {};
  for (const [key, value] of Object.entries(req.headers || {})) {
    const lower = key.toLowerCase();
    if (['host', 'origin', 'referer', 'connection', 'content-length', 'x-forwarded-host', 'x-forwarded-proto', 'x-vercel-id'].includes(lower)) {
      continue;
    }
    if (value !== undefined) {
      headers[key] = Array.isArray(value) ? value.join(', ') : value;
    }
  }

  if (bypassSecret) {
    headers['x-vercel-protection-bypass'] = bypassSecret;
  }

  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.body !== undefined && req.body !== null) {
      body = typeof req.body === 'string' || Buffer.isBuffer(req.body)
        ? req.body
        : JSON.stringify(req.body);
    } else {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }
      if (chunks.length > 0) {
        body = Buffer.concat(chunks);
      }
    }
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers,
      body,
      redirect: 'manual'
    });

    const contentType = upstream.headers.get('content-type') || '';
    if (contentType) {
      res.setHeader('Content-Type', contentType);
    }

    const disposition = upstream.headers.get('content-disposition');
    if (disposition) {
      res.setHeader('Content-Disposition', disposition);
    }

    const setCookies = typeof upstream.headers.getSetCookie === 'function'
      ? upstream.headers.getSetCookie()
      : (upstream.headers.get('set-cookie') ? [upstream.headers.get('set-cookie')] : []);

    if (setCookies.length > 0) {
      const rewrittenCookies = setCookies.map(c =>
        c
          .replace(/;\s*Domain=[^;]+/gi, '')
          .replace(/;\s*SameSite=None/gi, '; SameSite=Lax')
          .replace(/;\s*Partitioned/gi, '')
      );
      res.setHeader('Set-Cookie', rewrittenCookies);
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.status(upstream.status).send(buffer);
  } catch (err) {
    res.status(502).json({
      error: {
        message: 'Upstream API proxy error',
        status: 502
      }
    });
  }
}
