import { validMailbox } from '../smtp.mjs';
import { createRemoteJWKSet, jwtVerify } from 'jose';

let certs, domain;
export async function authorized(req, env) {
  const { ACCESS_ISSUER: issuer, ACCESS_AUD: audience, ADMIN_EMAIL: owner, ADMIN_ORIGIN: origin } = env;
  const token = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!token || !validMailbox(owner) || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)
    || !/^[a-f0-9]{64}$/.test(audience) || !origin?.startsWith('https://') || new URL(req.url).origin !== origin) return false;
  try {
    if (domain !== issuer) {
      certs = createRemoteJWKSet(new URL(issuer + '/cdn-cgi/access/certs'), {timeoutDuration: 4000});
      domain = issuer;
    }
    const {payload} = await jwtVerify(token, certs, {
      algorithms: ['RS256'], issuer, audience, requiredClaims: ['exp','iat','sub','email','type']
    });
    return payload.type === 'app' && typeof payload.sub === 'string' && !!payload.sub
      && typeof payload.email === 'string' && payload.email.toLowerCase() === owner.toLowerCase()
      && payload.iat <= Date.now()/1000 + 30;
  } catch { return false; }
}
