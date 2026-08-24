import { createHmac, timingSafeEqual } from 'node:crypto';

/** Prefix empirio.ai uses in the `X-Empirio-Signature` header. */
const SIGNATURE_PREFIX = 'sha256=';

/** A signature is a lower-case hex SHA-256 digest, so exactly 64 hex characters. */
const HEX_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Verify the `X-Empirio-Signature` header of an incoming webhook delivery.
 *
 * empirio.ai signs the **raw** request body with the webhook's signing secret:
 * `sha256=<hex HMAC-SHA256(rawBody, secret)>`. Re-serialising the parsed body
 * would change the byte sequence (key order, whitespace, unicode escaping) and
 * produce a different digest, so the raw bytes must be passed in unmodified.
 *
 * Returns `false` for anything that is not a well-formed, matching signature —
 * a missing header, a wrong prefix, a malformed digest or a genuine mismatch.
 * The comparison itself is constant-time.
 */
export function verifyWebhookSignature(
	rawBody: Buffer | string | undefined,
	signatureHeader: unknown,
	secret: string,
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

	if (!signatureHeader.startsWith(SIGNATURE_PREFIX)) {
		return false;
	}

	const provided = signatureHeader.slice(SIGNATURE_PREFIX.length).trim().toLowerCase();
	if (!HEX_DIGEST_PATTERN.test(provided)) {
		return false;
	}

	const payload = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
	const expected = createHmac('sha256', secret).update(payload).digest('hex');

	// Both buffers are 32 bytes because both sides passed HEX_DIGEST_PATTERN,
	// so timingSafeEqual can never throw on a length mismatch here.
	return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(provided, 'hex'));
}
