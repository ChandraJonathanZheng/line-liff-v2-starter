import crypto from "crypto";

// Menu images are private. The API hands out URLs signed with APP_SECRET; /api/menu-image checks the signature.
// Expiry is rounded to the hour so the URL stays the same between polls and the browser can cache the image.
const HOUR = 60 * 60;

const secret = () => {
  const value = process.env.APP_SECRET;
  if (!value || value.length < 32) throw new Error("APP_SECRET is missing or shorter than 32 characters.");
  return value;
};
const sign = (tenantId, version, expires) => crypto.createHmac("sha256", secret()).update(`${tenantId}.${version}.${expires}`).digest("base64url");

export function signedMenuImageUrl(tenantId, updatedAt) {
  const version = new Date(updatedAt).getTime();
  const expires = (Math.floor(Date.now() / 1000 / HOUR) + 2) * HOUR;
  return `/api/menu-image?tenant=${tenantId}&v=${version}&exp=${expires}&sig=${sign(tenantId, version, expires)}`;
}

export function verifyMenuImageUrl({ tenant, v, exp, sig }) {
  if (!tenant || !v || !exp || !sig || Number(exp) < Date.now() / 1000) return false;
  const expected = Buffer.from(sign(tenant, v, exp));
  const given = Buffer.from(String(sig));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
