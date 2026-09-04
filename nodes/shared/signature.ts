import { createHmac, timingSafeEqual } from 'node:crypto';

/** A signature is a lower-case hex SHA-256 digest, so exactly 64 hex characters. */
const HEX_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

/**
 * How long a delivery stays acceptable, measured against the timestamp signed
 * into `X-EmpirioAi-Signature`. Generous enough to survive clock skew and a
 * queued retry, short enough that a captured request stops being useful.
 */
const MAX_SIGNATURE_AGE_SECONDS = 5 * 60;

/**
 * Verify the `X-EmpirioAi-Signature` header of an incoming webhook delivery.
 *
 * empirio.ai sends `t=<unix seconds>,v1=<hex>`, where the digest is
 * HMAC-SHA256 over `<t>.<raw body>` with the webhook's signing secret. The
 * timestamp is inside the signed material on purpose: a body-only digest would
 * make a captured delivery replayable forever, since nothing in it says when it
 * was sent.
 *
 * The **raw** bytes must be passed in unmodified — re-serialising the parsed
 * body changes the byte sequence (key order, whitespace, unicode escaping) and
 * produces a different digest.
 *
 * Returns `false` for anything that is not a well-formed, current, matching
 * signature: a missing header, a malformed digest, a timestamp outside the
 * tolerance, or a genuine mismatch. The comparison is constant-time.
 */
export function verifyWebhookSignature(
	rawBody: Buffer | string | undefined,
	signatureHeader: unknown,
	secret: string,
	options: { nowSeconds?: number } = {},
): boolean {
	if (typeof signatureHeader !== 'string' || typeof secret !== 'string' || secret.length === 0) {
		return false;
	}

	// `rawBody` is typed as always present but is not: n8n only fills it for the
	// content types its body parser handles, and never for multipart. Without
	// the raw bytes there is nothing to verify against, and letting `undefined`
	// reach `createHmac().update()` would raise a TypeError that surfaces as a
	// 500 instead of a rejected delivery.
	if (rawBody === undefined) {
		return false;
	}

	const payload = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;

	let timestamp: string | undefined;
	let provided: string | undefined;
	for (const part of signatureHeader.split(',')) {
		const separator = part.indexOf('=');
		if (separator === -1) continue;
		const key = part.slice(0, separator).trim();
		const value = part.slice(separator + 1).trim();
		// Unknown `vN=` schemes are skipped rather than rejected, so a future
		// scheme can ship alongside `v1` without breaking this receiver.
		if (key === 't') timestamp = value;
		else if (key === 'v1') provided = value.toLowerCase();
	}

	if (timestamp === undefined || provided === undefined) return false;
	if (!/^[0-9]+$/.test(timestamp)) return false;
	if (!HEX_DIGEST_PATTERN.test(provided)) return false;

	// Both directions: a timestamp from the future is as suspect as a stale one.
	const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
	const age = now - Number(timestamp);
	if (age > MAX_SIGNATURE_AGE_SECONDS || age < -MAX_SIGNATURE_AGE_SECONDS) return false;

	const expected = createHmac('sha256', secret)
		.update(`${timestamp}.`)
		.update(payload)
		.digest('hex');

	// Both buffers are 32 bytes because both sides passed HEX_DIGEST_PATTERN,
	// so timingSafeEqual can never throw on a length mismatch here.
	return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(provided, 'hex'));
}
