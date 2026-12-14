import { STORAGE } from '@pg-pilot/types';
import { storageApi } from '@/lib/api/endpoints';

export class UploadCancelled extends Error {
  constructor() {
    super('Upload cancelled');
    this.name = 'UploadCancelled';
  }
}

/** PUT one body to a presigned URL with progress. Resolves with the response ETag. */
export function putWithProgress(
  url: string,
  headers: Record<string, string>,
  body: Blob,
  onProgress: (loaded: number) => void,
  signal: AbortSignal,
): Promise<{ etag: string | null }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new UploadCancelled());
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    // The browser sets Content-Length itself; the signature covers the exact size.
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() !== 'content-length') request.setRequestHeader(name, value);
    }
    request.upload.onprogress = (event) => onProgress(event.loaded);
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        onProgress(body.size);
        resolve({ etag: request.getResponseHeader('ETag') });
      } else {
        reject(new Error(explainStatus(request.status, request.responseText)));
      }
    };
    request.onerror = () =>
      reject(new Error('The upload could not reach the storage service. Check your connection.'));
    request.onabort = () => reject(new UploadCancelled());
    signal.addEventListener('abort', () => request.abort(), { once: true });
    request.send(body);
  });
}

function explainStatus(status: number, text: string): string {
  if (status === 403) {
    return /quota/i.test(text)
      ? 'The bucket or project storage limit was reached.'
      : 'The storage service refused the upload (the link may have expired).';
  }
  return `The storage service answered ${status}.`;
}

export interface UploadContext {
  org: string;
  project: string;
  bucket: string;
}

/**
 * Uploads one file straight to storage: a single presigned PUT for small files, multipart for
 * large ones. The API validates size, type and quota before it signs anything.
 */
export async function uploadFile(
  context: UploadContext,
  file: File,
  key: string,
  onProgress: (loaded: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const { org, project, bucket } = context;
  const contentType = file.type || 'application/octet-stream';
  if (file.size <= STORAGE.multipartThresholdBytes) {
    const signed = await storageApi.uploadUrl(org, project, bucket, {
      path: key,
      size: file.size,
      contentType,
    });
    await putWithProgress(signed.url, signed.headers, file, onProgress, signal);
    return;
  }

  const started = await storageApi.multipartStart(org, project, bucket, {
    path: key,
    size: file.size,
    contentType,
  });
  const loaded = new Map<number, number>();
  const report = () => onProgress([...loaded.values()].reduce((sum, value) => sum + value, 0));
  const etags: { partNumber: number; etag: string }[] = [];
  const numbers = Array.from({ length: started.partCount }, (_, i) => i + 1);
  const concurrency = 3;
  const batch = 12;

  try {
    // URLs are signed per small batch so they never expire while a big file is still going.
    for (let from = 0; from < numbers.length; from += batch) {
      const group = numbers.slice(from, from + batch);
      const urls = await storageApi.multipartParts(org, project, bucket, {
        path: key,
        uploadId: started.uploadId,
        size: file.size,
        partNumbers: group,
      });
      const queue = [...urls.parts];
      const worker = async () => {
        for (let part = queue.shift(); part; part = queue.shift()) {
          const start = (part.partNumber - 1) * started.partSizeBytes;
          const slice = file.slice(start, start + part.contentLength);
          const result = await putWithProgress(
            part.url,
            {},
            slice,
            (bytes) => {
              loaded.set(part.partNumber, bytes);
              report();
            },
            signal,
          );
          if (!result.etag) throw new Error('The storage service did not return a part checksum.');
          etags.push({ partNumber: part.partNumber, etag: result.etag });
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
    }
    await storageApi.multipartComplete(org, project, bucket, {
      path: key,
      uploadId: started.uploadId,
      parts: etags,
    });
  } catch (error) {
    await storageApi
      .multipartAbort(org, project, bucket, { path: key, uploadId: started.uploadId })
      .catch(() => undefined);
    throw error;
  }
}
