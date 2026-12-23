// Stand-in for a model service: answers the requests of a real pi with prepared answers, so that no model is called.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** A call of a tool that an answer asks for. */
type Call = { tool: string; args: object };

/** One prepared answer: a text, one call of a tool or several at once, an error status, or silence until the request is given up. */
export type Answer = { text: string; after?: number } | Call | { calls: Call[] } | { status: number } | "hang";

/** A running service. */
export interface FakeModel {
  /** Its address, for `baseUrl` in models.json. */
  url: string;
  /** The text of every request so far. */
  requests: string[];
  /** Stops it. */
  close(): void;
}

/**
 * Starts the service on this computer only.
 *
 * @param answers - the answers in their order; after the last one the text "nothing more" follows
 * @returns the service
 */
export async function fakeModel(answers: Answer[]): Promise<FakeModel> {
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    requests.push(body);
    const answer = answers[requests.length - 1] ?? { text: "nothing more" };
    if (answer === "hang") return;
    if ("text" in answer && answer.after) await new Promise((done) => setTimeout(done, answer.after));
    if ("status" in answer) {
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "made-up refusal" } }));
      return;
    }
    const calls = "calls" in answer ? answer.calls : "tool" in answer ? [answer] : [];
    const call = calls.length > 0;
    const delta = call
      ? {
          tool_calls: calls.map(({ tool, args }, index) => ({
            ...{ index, id: `call_${requests.length}_${index}`, type: "function" },
            function: { name: tool, arguments: JSON.stringify(args) },
          })),
        }
      : { content: (answer as { text: string }).text };
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (choice: object) =>
      response.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, ...choice }] })}\n\n`);
    send({ delta: { role: "assistant", ...delta }, finish_reason: null });
    send({ delta: {}, finish_reason: call ? "tool_calls" : "stop" });
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
