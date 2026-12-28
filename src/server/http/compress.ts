import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

export type Encoding = 'br' | 'gzip';

const br = promisify(brotliCompress);
const gz = promisify(gzip);
const offered = (header: string, name: Encoding) => new RegExp(`\\b${name}\\b(?!\\s*;\\s*q=0(?:\\.0*)?\\s*(?:,|$))`).test(header);

/** The best encoding the browser takes, null for none. */
export const encodingFor = (header = ''): Encoding | null => (offered(header, 'br') ? 'br' : offered(header, 'gzip') ? 'gzip' : null);

/**
 * Off the main thread. `small` is for files that are compressed once and kept; answers that are
 * made for one request use a level that costs little time.
 */
export const compress = (data: Buffer | ArrayBuffer, encoding: Encoding, small = false): Promise<Buffer<ArrayBuffer>> =>
	(encoding === 'br'
		? br(data, { params: { [constants.BROTLI_PARAM_QUALITY]: small ? 9 : 4, [constants.BROTLI_PARAM_SIZE_HINT]: data.byteLength } })
		: gz(data, { level: small ? 9 : 5 })) as Promise<Buffer<ArrayBuffer>>;
