// Read an uploaded CSV safely: enforce the size limit on the bytes actually received (never the client's
// claim), transparently gunzip (the mapping UI gzips big files to stay under host body limits such as
// Vercel's 4.5 MB), and enforce the limit again on the decompressed size.
import { gunzipSync } from "node:zlib";
import { CsvError, MAX_BYTES, decodeBytes } from "./parse";

export async function readUpload(file: unknown): Promise<{ text: string; name: string }> {
  if (!(file instanceof Blob)) throw new CsvError("No file was uploaded.");
  if (file.size === 0) throw new CsvError("The file is empty.");
  if (file.size > MAX_BYTES) throw new CsvError(`That file is ${(file.size / 1048576).toFixed(1)} MB. The limit is 5 MB; split it by year and import the pieces.`);
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      bytes = new Uint8Array(gunzipSync(bytes, { maxOutputLength: MAX_BYTES }));
    } catch (e) {
      const tooBig = /larger than|maxOutputLength|ERR_BUFFER_TOO_LARGE/i.test(String((e as Error).message) + String((e as { code?: string }).code));
      throw new CsvError(tooBig ? "That file is larger than 5 MB once unpacked. Split it by year and import the pieces." : "The upload was corrupted. Try again.");
    }
  }
  if (bytes.length === 0) throw new CsvError("The file is empty.");
  return { text: decodeBytes(bytes), name: (file as File).name ?? "import.csv" };
}
