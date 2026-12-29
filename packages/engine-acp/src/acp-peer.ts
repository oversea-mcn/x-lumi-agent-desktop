import type { Readable, Writable } from "node:stream";

export interface AcpPeerHandlers {
  onNotification?: (method: string, params: unknown) => void;
  onRequest?: (method: string, params: unknown) => Promise<unknown> | unknown;
  onClose?: (error: Error) => void;
}

interface PendingCall {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * 标准 ACP JSON-RPC 2.0 over stdio 双向通信端（参考 Orca `AcpJsonRpcPeer`）。
 * 支持长驻子进程多轮复用、请求超时控制、服务端反向请求（如 `session/request_permission`）与流式通知分发。
 */
export class AcpJsonRpcPeer {
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private lineBuf = "";
  private closedError: Error | null = null;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly handlers: AcpPeerHandlers = {},
  ) {
    input.setEncoding("utf8");
    input.on("data", this.onData);
    input.on("end", this.onEnd);
    input.on("close", this.onEnd);
    input.on("error", this.onError);
    output.on("error", this.onError);
  }

  get closed(): boolean {
    return this.closedError !== null;
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs = 120_000): Promise<T> {
    if (this.closedError) {
      return Promise.reject(this.closedError);
    }
    const id = this.nextId++;
    const payload = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;

    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              void this.notify("$/cancel_request", { requestId: id }).catch(() => undefined);
              reject(new Error(`ACP 请求超时 (${method}, ${timeoutMs}ms)`));
            }, timeoutMs)
          : undefined;

      this.pending.set(id, {
        method,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      try {
        this.output.write(payload, "utf8", (err) => {
          if (err) {
            const call = this.pending.get(id);
            if (call) {
              this.pending.delete(id);
              if (call.timer) clearTimeout(call.timer);
              call.reject(err);
            }
          }
        });
      } catch (err) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async notify(method: string, params: unknown): Promise<void> {
    if (this.closedError) return;
    const payload = `${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`;
    await new Promise<void>((resolve, reject) => {
      try {
        this.output.write(payload, "utf8", (err) => {
          if (err) reject(err);
          else resolve();
        });
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  close(error: Error = new Error("ACP 连接已关闭")): void {
    if (this.closedError) return;
    this.closedError = error;
    this.input.removeListener("data", this.onData);
    this.input.removeListener("end", this.onEnd);
    this.input.removeListener("close", this.onEnd);
    this.input.removeListener("error", this.onError);
    this.output.removeListener("error", this.onError);

    for (const [id, call] of this.pending) {
      this.pending.delete(id);
      if (call.timer) clearTimeout(call.timer);
      call.reject(error);
    }
    this.handlers.onClose?.(error);
  }

  private readonly onData = (chunk: string): void => {
    this.lineBuf += chunk;
    const lines = this.lineBuf.split(/\r?\n/);
    this.lineBuf = lines.pop() ?? "";
    for (const line of lines) {
      this.handleLine(line);
    }
  };

  private readonly onEnd = (): void => {
    if (this.lineBuf.trim()) {
      this.handleLine(this.lineBuf);
      this.lineBuf = "";
    }
    this.close(new Error("ACP 子进程连接已断开"));
  };

  private readonly onError = (err: Error): void => {
    this.close(err);
  };

  private handleLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      // 忽略 CLI 启动时的非 JSON 提示行
      return;
    }

    const hasId = msg.id !== undefined && msg.id !== null;
    const method = typeof msg.method === "string" ? msg.method : undefined;

    // 1. 服务端发来的反向请求（需要回包，例如 session/request_permission）
    if (method && hasId) {
      const reqId = msg.id as string | number;
      void Promise.resolve()
        .then(() => {
          if (!this.handlers.onRequest) {
            throw Object.assign(new Error(`Method not supported: ${method}`), { code: -32601 });
          }
          return this.handlers.onRequest(method, msg.params);
        })
        .then((result) => {
          if (this.closedError) return;
          this.output.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: reqId, result: result ?? {} })}\n`,
          );
        })
        .catch((err) => {
          if (this.closedError) return;
          const code =
            typeof (err as { code?: unknown })?.code === "number"
              ? (err as { code: number }).code
              : -32603;
          const message = err instanceof Error ? err.message : String(err);
          this.output.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: reqId, error: { code, message } })}\n`,
          );
        });
      return;
    }

    // 2. 服务端推送通知（例如 session/update）
    if (method && !hasId) {
      try {
        this.handlers.onNotification?.(method, msg.params);
      } catch {
        // 通知处理异常不破坏传输层
      }
      return;
    }

    // 3. 对我们之前 request() 的响应
    if (hasId && typeof msg.id === "number") {
      const call = this.pending.get(msg.id);
      if (!call) return;
      this.pending.delete(msg.id);
      if (call.timer) clearTimeout(call.timer);

      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { code?: number; message?: string };
        call.reject(new Error(errObj.message ?? `ACP RPC 错误 (${errObj.code ?? -1})`));
      } else {
        call.resolve(msg.result);
      }
    }
  }
}
