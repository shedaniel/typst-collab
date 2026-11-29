import { S3Client } from "bun";
import { createHash, createHmac } from "node:crypto";
import type { AppConfig } from "../context";
import { log } from "./log";

export interface BlobInfo { key: string; size: number; lastModified: number }

/** Minimal object-store surface used by the core (S3 in production, in-memory in tests). */
export interface BlobStore {
  put(key: string, data: Uint8Array, mime?: string): Promise<void>;
  /** `range` is inclusive on both ends. null if the key does not exist. */
  get(key: string, range?: { start: number; end: number }): Promise<ReadableStream<Uint8Array> | null>;
  getBytes(key: string): Promise<Uint8Array | null>;
  delete(keys: string[]): Promise<void>;
  list(prefix: string): Promise<BlobInfo[]>;
  /** Verify connectivity / create the bucket. Resolves once the store is usable. */
  ready(): Promise<void>;
}

const sha256hex = (d: string | Uint8Array) => createHash("sha256").update(d).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();
const isNotFound = (e: unknown) => {
  const x = e as { code?: string; name?: string; message?: string };
  return x?.code === "NoSuchKey" || x?.code === "NotFound" || x?.name === "NoSuchKey" || /NoSuchKey|not found/i.test(x?.message ?? "");
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class S3BlobStore implements BlobStore {
  private client: S3Client;

  constructor(private cfg: AppConfig["s3"]) {
    this.client = new S3Client({
      endpoint: cfg.endpoint,
      region: cfg.region,
      bucket: cfg.bucket,
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      virtualHostedStyle: !cfg.forcePathStyle,
    });
  }

  async put(key: string, data: Uint8Array, mime?: string) {
    await this.client.write(key, data, { type: mime || "application/octet-stream" });
  }

  async get(key: string, range?: { start: number; end: number }) {
    let file = this.client.file(key);
    if (range) file = file.slice(range.start, range.end + 1);
    const reader = file.stream().getReader();
    let first: Awaited<ReturnType<typeof reader.read>>;
    try {
      first = await reader.read(); // prime so a missing key surfaces here rather than mid-response
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
    let primed = true;
    return new ReadableStream<Uint8Array>({
      async pull(c) {
        const r = primed ? ((primed = false), first) : await reader.read();
        if (r.done) c.close();
        else c.enqueue(r.value);
      },
      cancel: (reason) => reader.cancel(reason),
    });
  }

  async getBytes(key: string) {
    try {
      return new Uint8Array(await this.client.file(key).arrayBuffer());
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }

  async delete(keys: string[]) {
    for (let i = 0; i < keys.length; i += 16) {
      await Promise.all(keys.slice(i, i + 16).map((k) => this.client.delete(k).catch((e) => { if (!isNotFound(e)) throw e; })));
    }
  }

  async list(prefix: string) {
    const out: BlobInfo[] = [];
    let token: string | undefined;
    do {
      const res = await this.client.list({ prefix, maxKeys: 1000, continuationToken: token });
      for (const o of res.contents ?? []) out.push({ key: o.key, size: o.size ?? 0, lastModified: o.lastModified ? new Date(o.lastModified).getTime() : 0 });
      token = res.isTruncated ? res.nextContinuationToken : undefined;
    } while (token);
    return out;
  }

  /** Bucket-level request (Bun's client has no CreateBucket), SigV4-signed, path-style. */
  private async bucketRequest(method: "HEAD" | "PUT") {
    const { endpoint, region, bucket, accessKeyId, secretAccessKey } = this.cfg;
    const url = new URL(`${endpoint.replace(/\/+$/, "")}/${bucket}`);
    const body = method === "PUT" && region !== "us-east-1"
      ? `<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${region}</LocationConstraint></CreateBucketConfiguration>`
      : "";
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const day = amzDate.slice(0, 8);
    const payloadHash = sha256hex(body);
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
    const canonical = [method, url.pathname, "", `host:${url.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`, signedHeaders, payloadHash].join("\n");
    const scope = `${day}/${region}/s3/aws4_request`;
    const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonical)].join("\n");
    const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), "s3"), "aws4_request");
    const signature = createHmac("sha256", signingKey).update(toSign).digest("hex");
    return fetch(url, {
      method,
      body: body || undefined,
      signal: AbortSignal.timeout(10_000),
      headers: {
        "x-amz-date": amzDate,
        "x-amz-content-sha256": payloadHash,
        authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
    });
  }

  /** Waits for the endpoint (MinIO may still be starting) and creates the bucket if missing. */
  async ready(attempts = 60) {
    let lastErr: unknown;
    for (let i = 1; i <= attempts; i++) {
      try {
        let res = await this.bucketRequest("HEAD");
        if (res.status === 404 && this.cfg.forcePathStyle) {
          res = await this.bucketRequest("PUT");
          if (res.ok || res.status === 409) { log.info("s3 bucket created", { bucket: this.cfg.bucket }); return; }
        }
        if (res.ok) return;
        lastErr = new Error(`S3 bucket check failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      } catch (e) {
        lastErr = e;
      }
      if (i < attempts) {
        if (i === 1 || i % 10 === 0) log.warn("s3 not ready, retrying", { attempt: i, error: String((lastErr as Error)?.message ?? lastErr) });
        await sleep(1000);
      }
    }
    throw new Error(`S3 storage unavailable at ${this.cfg.endpoint}: ${(lastErr as Error)?.message ?? lastErr}`);
  }
}
