import { describe, expect, it, vi } from "vitest";
import { actions, Figranium, FigraniumError, variable } from "../src";

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });

describe("Figranium client", () => {
  it("normalizes URLs and sends Bearer authentication by default", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ tasks: [] }));
    const client = new Figranium({ baseUrl: "https://figranium.example///", apiKey: "secret", fetch: fetcher });

    await client.tasks.listSummaries();

    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://figranium.example/api/tasks/list");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer secret");
  });

  it("uses the session-compatible Task list route for summaries", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) =>
      json(String(url).endsWith("/api/tasks")
        ? [
            { id: "task_1", name: "Session task", description: "Details", url: "https://example.com", mode: "agent" },
            { id: "task_2", name: "Another task", url: "https://example.org", mode: "agent" },
          ]
        : { tasks: [{ id: "task_3", name: "API-key task" }] }),
    );
    const session = new Figranium({ session: true, fetch: fetcher });
    const apiKey = new Figranium({ apiKey: "secret", fetch: fetcher });

    expect(await session.tasks.listSummaries()).toEqual({
      tasks: [
        { id: "task_1", name: "Session task", description: "Details" },
        { id: "task_2", name: "Another task" },
      ],
    });
    expect(await apiKey.tasks.listSummaries()).toEqual({
      tasks: [{ id: "task_3", name: "API-key task" }],
    });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "http://localhost:11345/api/tasks",
      "http://localhost:11345/api/tasks/list",
    ]);
  });

  it("selects the correct execution-list route for session and API-key clients", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json({ executions: [] }));
    const session = new Figranium({ session: true, fetch: fetcher });
    const apiKey = new Figranium({ apiKey: "secret", fetch: fetcher });

    await session.executions.list();
    await apiKey.executions.list();
    await session.executions.list({ apiKeyRoute: true });
    await apiKey.executions.list({ apiKeyRoute: false });

    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "http://localhost:11345/api/executions",
      "http://localhost:11345/api/executions/list",
      "http://localhost:11345/api/executions/list",
      "http://localhost:11345/api/executions",
    ]);
  });

  it("retrieves full execution results through the scoped results:read API", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json({ result: { rows: [{ id: 7 }] } }));
    const client = new Figranium({ apiKey: "secret", fetch: fetcher });

    const response = await client.executions.getFullResult<{ rows: { id: number }[] }>("run/a ?");

    expect(response.result.rows[0]?.id).toBe(7);
    expect(fetcher.mock.calls[0]![0]).toBe("http://localhost:11345/api/executions/run%2Fa%20%3F/result");
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get("authorization")).toBe("Bearer secret");
  });

  it("supports x-api-key authentication", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ status: "ok" }));
    const client = new Figranium({ apiKey: "secret", apiKeyHeader: "x-api-key", fetch: fetcher });

    await client.health.check();

    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get("x-api-key")).toBe("secret");
  });

  it("serializes execution inputs and safely encodes path parameters", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ success: true, outcome: "anti_bot", data: [1] }));
    const client = new Figranium({ apiKey: "secret", fetch: fetcher });

    const result = await client.runTask<number[]>("task/a", { variables: { query: "books" }, runId: "run-1" });

    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("http://localhost:11345/api/tasks/task%2Fa/api");
    expect(JSON.parse(String(init?.body))).toEqual({ variables: { query: "books" }, runId: "run-1" });
    expect(result.data).toEqual([1]);
    expect(result.outcome).toBe("anti_bot");
  });

  it("sends a CSRF hint for Node session mutations without Origin", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json({ success: true }));
    const client = new Figranium({ session: true, fetch: fetcher });

    await client.tasks.update("task-1", { name: "Updated" });

    const init = fetcher.mock.calls[0]![1];
    expect(init?.credentials).toBe("include");
    expect(new Headers(init?.headers).get("x-requested-with")).toBe("XMLHttpRequest");

    const originClient = new Figranium({ session: true, headers: { Origin: "https://figranium.example" }, fetch: fetcher });
    await originClient.tasks.update("task-2", { name: "Updated" });
    const originHeaders = new Headers(fetcher.mock.calls[1]![1]?.headers);
    expect(originHeaders.get("origin")).toBe("https://figranium.example");
    expect(originHeaders.has("x-requested-with")).toBe(false);
  });

  it("preserves server diagnostics in FigraniumError", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(
      { error: "TASK_NOT_FOUND", message: "No such task", details: { id: "x" } },
      { status: 404, headers: { "x-request-id": "req-1" } },
    ));
    const client = new Figranium({ apiKey: "secret", fetch: fetcher });

    const error = await client.runTask("x").catch((value: unknown) => value);

    expect(error).toBeInstanceOf(FigraniumError);
    expect(error).toMatchObject({ status: 404, code: "TASK_NOT_FOUND", requestId: "req-1", details: { id: "x" } });
  });

  it("aborts requests at the configured timeout", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    const client = new Figranium({ apiKey: "secret", timeoutMs: 5, fetch: fetcher });

    const error = await client.health.check().catch((value: unknown) => value);

    expect(error).toBeInstanceOf(FigraniumError);
    expect(error).toMatchObject({ code: "REQUEST_ABORTED" });
  });

  it("parses JSON SSE events, multiline text, and metadata", async () => {
    const body = [
      "id: one\nevent: execution\ndata: {\"status\":\"running\"}\n\n",
      "data: hello\ndata: world\nretry: 2500\n\n",
    ].join("");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, {
      headers: { "content-type": "text/event-stream" },
    }));
    const client = new Figranium({ session: true, fetch: fetcher });

    const events = [];
    for await (const event of client.executions.stream("run/123 ?")) events.push(event);

    expect(fetcher.mock.calls[0]![0]).toBe("http://localhost:11345/api/executions/stream?runId=run%2F123%20%3F");
    expect(fetcher.mock.calls[0]![1]?.credentials).toBe("include");
    expect(events).toEqual([
      { data: { status: "running" }, raw: "{\"status\":\"running\"}", event: "execution", id: "one" },
      { data: "hello\nworld", raw: "hello\nworld", retry: 2500 },
    ]);
  });

  it("cancels the response body when stream iteration stops early", async () => {
    const cancelled = vi.fn();
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("data: one\n\n"));
      },
      cancel: cancelled,
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, {
      headers: { "content-type": "text/event-stream" },
    }));
    const client = new Figranium({ session: true, fetch: fetcher });

    for await (const _event of client.executions.stream("run-123")) break;

    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("routes representative resource calls to the documented endpoints", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json({ success: true }));
    const client = new Figranium({ apiKey: "secret", fetch: fetcher });

    await client.tasks.update("task 1", { name: "Updated" });
    await client.executions.stop({ runId: "run-1" });
    await client.schedules.delete("task 1");
    await client.captures.delete("recording.webm");

    expect(fetcher.mock.calls.map(([url, init]) => [init?.method, url])).toEqual([
      ["PATCH", "http://localhost:11345/api/tasks/task%201"],
      ["POST", "http://localhost:11345/api/executions/stop"],
      ["DELETE", "http://localhost:11345/api/schedules/task%201"],
      ["DELETE", "http://localhost:11345/api/data/captures/recording.webm"],
    ]);
  });
});

describe("action helpers", () => {
  it("creates spec-compliant action IDs and variable templates", () => {
    const step = actions.type("#query", variable("search.query"));
    expect(step).toMatchObject({ type: "type", selector: "#query", value: "{$search.query}", typeMode: "replace" });
    expect(step.id).toMatch(/^act_type_/);
  });

  it("keeps caller-supplied IDs", () => {
    expect(actions.click("#submit", { id: "submit" }).id).toBe("submit");
  });

  it("creates a typed wait_captcha readiness action", () => {
    expect(actions.waitForCaptcha({
      captchaType: "turnstile",
      selector: "#challenge",
      timeout: 120_000,
      varName: "captchaReady",
    }, { id: "wait-captcha" })).toEqual({
      id: "wait-captcha",
      type: "wait_captcha",
      captchaType: "turnstile",
      selector: "#challenge",
      timeout: 120_000,
      varName: "captchaReady",
    });
    expect(actions.waitForCaptcha().type).toBe("wait_captcha");
  });

  it("creates the v0.18 browser interaction actions", () => {
    expect(actions.click(".file", "double", { id: "open" })).toEqual({ id: "open", type: "click", selector: ".file", clickType: "double" });
    expect(actions.check("#terms")).toMatchObject({ type: "check", selector: "#terms" });
    expect(actions.uncheck("#terms")).toMatchObject({ type: "uncheck", selector: "#terms" });
    expect(actions.dragAndDrop(".card", ".done")).toMatchObject({ type: "drag_and_drop", selector: ".card", targetSelector: ".done" });
    expect(actions.reload()).toMatchObject({ type: "reload" });
    expect(actions.select("#language", "en")).toMatchObject({ type: "select", selector: "#language", value: "en" });
  });
});
