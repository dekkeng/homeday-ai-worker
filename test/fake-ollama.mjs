// Stands in for the Ollama app's local server in tests (its own process: status() asks it synchronously).
// Prints its port, then answers /api/version, /api/tags and a streamed /api/chat; /last returns the last chat request.
import { createServer } from "node:http";
let asked = null;
const server = createServer((req, res) => {
  if (req.url === "/api/version") return res.end(JSON.stringify({ version: "0.33.2" }));
  if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "gemma3:latest" }, { name: "qwen2.5:3b" }] }));
  if (req.url === "/last") return res.end(JSON.stringify(asked));
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    asked = JSON.parse(body);
    res.write(`${JSON.stringify({ message: { content: "สวัส" }, done: false })}\n`);
    res.end(`${JSON.stringify({ message: { content: "ดี" }, done: true, prompt_eval_count: 5, eval_count: 2 })}\n`);
  });
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
