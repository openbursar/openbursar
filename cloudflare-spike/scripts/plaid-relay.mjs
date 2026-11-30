// Local relay for the Plaid sandbox test: workerd's own outbound fetch bypasses the container's HTTPS proxy (which injects
// the Plaid secret), so the worker talks to http://127.0.0.1:9911 and this relay forwards through `curl` (which uses the proxy).
// The SDK, axios and everything in the Worker are unchanged; only basePath differs. Never logs headers or secrets.
import http from "node:http";
import { spawn } from "node:child_process";

http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    const h = (n) => req.headers[n.toLowerCase()];
    const args = ["-s", "-m", "60", "-X", req.method, `https://sandbox.plaid.com${req.url}`, "-H", "content-type: application/json",
      "-H", `PLAID-CLIENT-ID: ${h("plaid-client-id") ?? ""}`, "-H", "PLAID-SECRET: proxy-injected", "-w", "\n%{http_code}", "--data-binary", "@-"];
    const p = spawn("curl", args);
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", () => {
      const i = out.lastIndexOf("\n");
      res.writeHead(Number(out.slice(i + 1)) || 502, { "content-type": "application/json" });
      res.end(out.slice(0, i));
    });
    p.stdin.end(body);
  });
}).listen(9911, "127.0.0.1", () => console.log("plaid relay on :9911"));
