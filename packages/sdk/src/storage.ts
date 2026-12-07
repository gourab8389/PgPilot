import { SpernixError, errorFromResponse } from './errors';
import { send, type HttpConfig } from './http';
import type { ClientOptions } from './result';
import { normalizeUrl, resolveFetch } from './url';
import { CLIENT_HEADER } from './version';

type Outcome<T> = { data: T; error: null } | { data: null; error: SpernixError };
export type StorageBody =
  Blob | ArrayBuffer | ArrayBufferView<ArrayBuffer> | ReadableStream<Uint8Array>;
export interface StorageResume {
  uploadId: string;
  path: string;
  size: number;
  partSize: number;
  parts: { partNumber: number; etag: string }[];
}
export interface UploadOptions {
  contentType?: string;
  upsert?: boolean;
  signal?: AbortSignal;
  /** Percent from 0 to 100. Browser Blob/ArrayBuffer uploads use native XHR progress. */
  onProgress?: (percent: number) => void;
  /** Required for a stream. Must match the number of emitted bytes exactly. */
  size?: number;
  multipartThreshold?: number;
  partSize?: number;
  concurrency?: number;
  resume?: StorageResume;
  onResume?: (state: StorageResume) => void;
}
export interface StoredObject {
  path: string;
  size: number;
  etag: string | null;
}
export interface StorageListing {
  objects: { key: string; size: number; etag?: string | null; lastModified?: string }[];
  prefixes: string[];
  nextCursor: string | null;
}
export interface BucketInfo {
  name: string;
  public: boolean;
  maxFileSizeBytes: number | null;
  allowedMimeTypes: string[];
}
export type StorageOptions = Pick<ClientOptions, 'fetch' | 'throwOnError' | 'retry'> & {
  apiKey?: string;
  getAccessToken?: () => string | null;
};
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');
const invalid = (message: string) => new SpernixError('invalid_argument', message);
const toBlob = (body: StorageBody): Blob | null =>
  body instanceof Blob
    ? body
    : body instanceof ArrayBuffer
      ? new Blob([body])
      : ArrayBuffer.isView(body)
        ? new Blob([body as ArrayBufferView<ArrayBuffer>])
        : null;

export class StorageBucket {
  private readonly config: HttpConfig;
  constructor(
    private readonly base: string,
    private readonly bucket: string,
    private readonly options: StorageOptions = {},
  ) {
    this.config = {
      url: base,
      apiKey: options.apiKey ?? '',
      fetch: resolveFetch(options.fetch),
      headers: {},
      retry: options.retry ?? {},
      getAccessToken: options.getAccessToken ?? (() => null),
    };
  }
  private path(kind: string, suffix = '') {
    return `/storage/v1/${kind}/${encodeURIComponent(this.bucket)}${suffix}`;
  }
  private async outcome<T>(work: () => Promise<T>): Promise<Outcome<T>> {
    try {
      return { data: await work(), error: null };
    } catch (error) {
      const failure =
        error instanceof SpernixError
          ? error
          : new SpernixError(
              'network_error',
              error instanceof Error ? error.message : 'Storage request failed',
            );
      if (this.options.throwOnError) throw failure;
      return { data: null, error: failure };
    }
  }
  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const result = await send(this.config, { method, path, body, signal });
    if (result.error) throw result.error;
    return result.data as T;
  }
  private async binary(
    path: string,
    method: 'POST' | 'PUT',
    body: BodyInit,
    size: number,
    mime: string,
    options: UploadOptions,
    extra: Record<string, string> = {},
    signed = false,
    idempotent = false,
  ): Promise<unknown> {
    if (options.signal?.aborted) throw new SpernixError('aborted', 'The upload was aborted');
    const headers = {
      ...(!signed
        ? {
            apikey: this.config.apiKey,
            authorization: `Bearer ${this.config.getAccessToken() ?? this.config.apiKey}`,
          }
        : {}),
      'x-spernix-client': CLIENT_HEADER,
      'content-type': mime,
      'x-upload-size': String(size),
      ...extra,
    };
    // XHR provides bytes sent by the browser, without buffering a second copy of a Blob.
    if (
      options.onProgress &&
      typeof XMLHttpRequest !== 'undefined' &&
      !this.options.fetch &&
      !(body instanceof ReadableStream)
    ) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const abort = () => xhr.abort();
        const clean = () => options.signal?.removeEventListener('abort', abort);
        xhr.open(method, `${this.base}${path}`);
        for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) options.onProgress?.(Math.min(99, (e.loaded / e.total) * 100));
        };
        xhr.onerror = () => {
          clean();
          reject(new SpernixError('network_error', 'Upload connection failed'));
        };
        xhr.onabort = () => {
          clean();
          reject(new SpernixError('aborted', 'The upload was aborted'));
        };
        xhr.onload = () => {
          clean();
          let result: unknown;
          try {
            result = JSON.parse(xhr.responseText);
          } catch {
            result = null;
          }
          if (xhr.status >= 200 && xhr.status < 300) resolve(result);
          else reject(errorFromResponse(xhr.status, result, xhr.getResponseHeader('x-request-id')));
        };
        options.signal?.addEventListener('abort', abort, { once: true });
        if (options.signal?.aborted) {
          clean();
          reject(new SpernixError('aborted', 'The upload was aborted'));
          return;
        }
        xhr.send(body as XMLHttpRequestBodyInit);
      });
    }
    const response = await send(this.config, {
      method,
      path,
      rawBody: body,
      headers,
      signal: options.signal,
      public: signed,
      idempotent,
    });
    if (response.error) throw response.error;
    return response.data;
  }
  getPublicUrl(path: string): { data: { publicUrl: string } } {
    return {
      data: { publicUrl: `${this.base}${this.path('object/public', `/${encodePath(path)}`)}` },
    };
  }
  download(
    path: string,
    options: { signal?: AbortSignal; range?: string } = {},
  ): Promise<Outcome<Blob>> {
    return this.outcome(async () => {
      const response = await send(this.config, {
        method: 'GET',
        path: this.path('object', `/${encodePath(path)}`),
        signal: options.signal,
        asBlob: true,
        headers: options.range ? { range: options.range } : undefined,
      });
      if (response.error) throw response.error;
      return response.data as Blob;
    });
  }
  list(
    prefix = '',
    options: { limit?: number; cursor?: string; search?: string; signal?: AbortSignal } = {},
  ): Promise<Outcome<StorageListing>> {
    const { signal, ...query } = options;
    return this.outcome(() =>
      this.request('POST', this.path('list'), { prefix, ...query }, signal),
    );
  }
  remove(
    paths: string[],
    options: { signal?: AbortSignal } = {},
  ): Promise<Outcome<{ deleted: number }>> {
    return this.outcome(() =>
      this.request('DELETE', this.path('object'), { paths }, options.signal),
    );
  }
  copy(
    from: string,
    to: string,
    options: { upsert?: boolean; signal?: AbortSignal } = {},
  ): Promise<Outcome<StoredObject>> {
    return this.outcome(() =>
      this.request(
        'POST',
        '/storage/v1/object/copy',
        { bucket: this.bucket, from, to, upsert: options.upsert ?? false },
        options.signal,
      ),
    );
  }
  move(
    from: string,
    to: string,
    options: { upsert?: boolean; signal?: AbortSignal } = {},
  ): Promise<Outcome<StoredObject>> {
    return this.outcome(() =>
      this.request(
        'POST',
        '/storage/v1/object/move',
        { bucket: this.bucket, from, to, upsert: options.upsert ?? false },
        options.signal,
      ),
    );
  }
  getBucket(): Promise<Outcome<BucketInfo>> {
    return this.outcome(() => this.request('GET', this.path('bucket')));
  }
  private async sign(path: string, input: object) {
    const result = await this.request<{ signedUrl: string; expiresIn: number }>(
      'POST',
      this.path('sign'),
      { path, ...input },
    );
    return { ...result, signedUrl: new URL(result.signedUrl, `${this.base}/`).href };
  }
  createSignedUrl(
    path: string,
    expiresIn = 60,
  ): Promise<Outcome<{ signedUrl: string; expiresIn: number }>> {
    return this.outcome(() => this.sign(path, { method: 'GET', expiresIn }));
  }
  createSignedUploadUrl(
    path: string,
    options: { size: number; contentType?: string; expiresIn?: number; upsert?: boolean },
  ): Promise<Outcome<{ signedUrl: string; expiresIn: number }>> {
    return this.outcome(() => this.sign(path, { method: 'PUT', ...options }));
  }
  uploadToSignedUrl(
    path: string,
    signedUrl: string,
    body: StorageBody,
    options: UploadOptions = {},
  ): Promise<Outcome<StoredObject>> {
    return this.outcome(async () => {
      const url = new URL(signedUrl, `${this.base}/`);
      const expected = new URL(this.base);
      if (
        url.origin !== expected.origin ||
        url.pathname !==
          `${expected.pathname.replace(/\/$/, '')}${this.path('signed', `/${encodePath(path)}`)}`
      )
        throw invalid('Signed URL must address this project, bucket and path');
      const blob = toBlob(body);
      const size = blob?.size ?? options.size;
      if (size === undefined) throw invalid('Stream size is required');
      const result = (await this.binary(
        `${url.pathname.slice(expected.pathname.replace(/\/$/, '').length)}${url.search}`,
        'PUT',
        blob ?? (body as ReadableStream<Uint8Array>),
        size,
        options.contentType || blob?.type || 'application/octet-stream',
        options,
        {},
        true,
      )) as StoredObject;
      options.onProgress?.(100);
      return result;
    });
  }
  upload(
    path: string,
    body: StorageBody,
    options: UploadOptions = {},
  ): Promise<Outcome<StoredObject>> {
    return this.outcome(async () => {
      const blob = toBlob(body);
      const size = blob?.size ?? options.size;
      if (size === undefined || !Number.isSafeInteger(size) || size < 0)
        throw invalid('Provide the exact stream size');
      if (!blob && (options.resume || options.partSize))
        throw invalid('Resumable multipart requires a Blob or ArrayBuffer');
      const mime = options.contentType || blob?.type || 'application/octet-stream';
      options.onProgress?.(0);
      if (blob && (options.resume || size >= (options.multipartThreshold ?? 64 * 1024 ** 2)))
        return this.multipart(path, blob, mime, options);
      const result = (await this.binary(
        this.path('object', `/${encodePath(path)}`),
        'POST',
        blob ?? (body as ReadableStream<Uint8Array>),
        size,
        mime,
        options,
        { 'x-upsert': String(options.upsert ?? false) },
      )) as StoredObject;
      options.onProgress?.(100);
      return result;
    });
  }
  private async multipart(
    path: string,
    blob: Blob,
    mime: string,
    options: UploadOptions,
  ): Promise<StoredObject> {
    const concurrency = options.concurrency ?? 3;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10)
      throw invalid('Concurrency must be between 1 and 10');
    if (options.resume && (options.resume.path !== path || options.resume.size !== blob.size))
      throw invalid('Resume state does not match the file');
    const begin = options.resume
      ? await this.request<StorageResume>(
          'GET',
          this.path('multipart', `/${options.resume.uploadId}`),
          undefined,
          options.signal,
        )
      : await this.request<StorageResume>(
          'POST',
          this.path('multipart', '/start'),
          {
            path,
            size: blob.size,
            contentType: mime,
            upsert: options.upsert ?? false,
            ...(options.partSize ? { partSize: options.partSize } : {}),
          },
          options.signal,
        );
    const state: StorageResume = { ...begin, path, size: blob.size, parts: begin.parts ?? [] };
    const snapshot = () => options.onResume?.({ ...state, parts: [...state.parts] });
    snapshot();
    const complete = new Map(state.parts.map((p) => [p.partNumber, p.etag]));
    const loaded = new Map<number, number>();
    const count = Math.ceil(blob.size / state.partSize);
    let next = 1;
    let stopped = false;
    let failure: unknown;
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    const progress = () => {
      let total = 0;
      for (let n = 1; n <= count; n++)
        total += complete.has(n)
          ? Math.min(state.partSize, blob.size - (n - 1) * state.partSize)
          : (loaded.get(n) ?? 0);
      options.onProgress?.(Math.min(99, (total / blob.size) * 100));
    };
    try {
      await Promise.all(
        Array.from({ length: Math.min(concurrency, count) }, async () => {
          while (!stopped) {
            const n = next++;
            if (n > count) return;
            if (complete.has(n)) continue;
            const chunk = blob.slice((n - 1) * state.partSize, n * state.partSize);
            try {
              const result = (await this.binary(
                this.path('multipart', `/${state.uploadId}/${n}`),
                'PUT',
                chunk,
                chunk.size,
                mime,
                {
                  ...options,
                  signal: controller.signal,
                  onProgress: options.onProgress
                    ? (p) => {
                        loaded.set(n, (p / 100) * chunk.size);
                        progress();
                      }
                    : undefined,
                },
                {},
                false,
                true,
              )) as { etag: string };
              complete.set(n, result.etag);
              state.parts = [...complete].map(([partNumber, etag]) => ({ partNumber, etag }));
              snapshot();
              progress();
            } catch (error) {
              if (!failure) failure = error;
              stopped = true;
              controller.abort();
            }
          }
        }),
      );
      if (failure) throw failure;
      const result = await this.request<StoredObject>(
        'POST',
        this.path('multipart', `/${state.uploadId}/complete`),
        {},
        options.signal,
      );
      options.onProgress?.(100);
      return result;
    } catch (error) {
      // Network failures retain completed parts for resume. Explicit caller abort cleans the engine.
      if (options.signal?.aborted)
        await this.request('DELETE', this.path('multipart', `/${state.uploadId}`)).catch(
          () => undefined,
        );
      throw error;
    } finally {
      options.signal?.removeEventListener('abort', abort);
    }
  }
}
export class StorageClient {
  private readonly base: string;
  constructor(
    url: string,
    private readonly options: StorageOptions = {},
  ) {
    this.base = normalizeUrl(url);
  }
  from(bucket: string): StorageBucket {
    return new StorageBucket(this.base, bucket, this.options);
  }
}
