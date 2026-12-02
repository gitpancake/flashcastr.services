export const MAX_EMBED_URL_BYTES = 256;

export function fitsAsEmbed(url: string): boolean {
  return Buffer.byteLength(url, "utf8") <= MAX_EMBED_URL_BYTES;
}
