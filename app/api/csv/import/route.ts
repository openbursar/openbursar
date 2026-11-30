import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { jsonError, ownerRoute } from "@/lib/http";
import { CsvError, MAX_BYTES } from "@/lib/csv/parse";
import { readUpload } from "@/lib/csv/file";
import { runImport } from "@/lib/csv/import";

export const maxDuration = 300;

/** multipart: file, options (JSON: { mapping, target: { kind: "new", account } | { kind: "existing", connectionId }, dryRun? }).
 *  The file is re-parsed and everything re-validated here; the browser's preview is never trusted. */
export const POST = ownerRoute<object>(async (req) => {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES + 256 * 1024) return jsonError("That file is over the 5 MB limit.", 413);
  try {
    const form = await req.formData();
    const { text, name } = await readUpload(form.get("file"));
    let options: { mapping?: unknown; target?: unknown; dryRun?: unknown };
    try { options = JSON.parse(String(form.get("options") ?? "{}")); } catch { return jsonError("Bad options."); }
    const summary = await runImport({ text, fileName: name, mapping: options.mapping, target: options.target, dryRun: options.dryRun === true });
    if (!summary.dryRun) revalidatePath("/", "layout");
    return Response.json({ ok: true, summary });
  } catch (e) {
    if (e instanceof CsvError) return jsonError(e.message, 422);
    if (e instanceof ZodError) return jsonError(e.issues[0]?.message ?? "Invalid request.", 400);
    throw e;
  }
});
