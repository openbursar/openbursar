import { jsonError, ownerRoute } from "@/lib/http";
import { CsvError, MAX_BYTES } from "@/lib/csv/parse";
import { readUpload } from "@/lib/csv/file";
import { previewCsv } from "@/lib/csv/import";

export const maxDuration = 60;

/** multipart: file (the CSV, optionally gzipped), has_header ("1" | "0", optional override).
 *  Returns the parsed preview and auto-detected column mapping. Stateless: nothing is stored. */
export const POST = ownerRoute<object>(async (req) => {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES + 256 * 1024) return jsonError("That file is over the 5 MB limit.", 413);
  try {
    const form = await req.formData();
    const { text, name } = await readUpload(form.get("file"));
    const h = form.get("has_header");
    return Response.json({ fileName: name, ...previewCsv(text, h === "1" ? true : h === "0" ? false : undefined) });
  } catch (e) {
    if (e instanceof CsvError) return jsonError(e.message, 422);
    throw e;
  }
});
