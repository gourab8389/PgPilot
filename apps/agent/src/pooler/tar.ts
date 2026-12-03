/**
 * Minimal ustar reader/writer for the Docker archive API, used to place files into a
 * container (and read them back) without exec or bind mounts.
 */

export interface TarFile {
  name: string;
  content: Buffer;
  mode: number;
  uid: number;
  gid: number;
}

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, '0') + '\0';
}

function header(file: TarFile): Buffer {
  const block = Buffer.alloc(512, 0);
  block.write(file.name, 0, 100, 'utf8');
  block.write(octal(file.mode, 8), 100, 8, 'ascii');
  block.write(octal(file.uid, 8), 108, 8, 'ascii');
  block.write(octal(file.gid, 8), 116, 8, 'ascii');
  block.write(octal(file.content.length, 12), 124, 12, 'ascii');
  block.write(octal(Math.floor(Date.now() / 1000), 12), 136, 12, 'ascii');
  block.write('        ', 148, 8, 'ascii'); // checksum placeholder
  block.write('0', 156, 1, 'ascii'); // regular file
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(octal(sum, 7) + ' ', 148, 8, 'ascii');
  return block;
}

export function createTar(files: TarFile[]): Buffer {
  const parts: Buffer[] = [];
  for (const file of files) {
    parts.push(header(file), file.content);
    const padding = (512 - (file.content.length % 512)) % 512;
    parts.push(Buffer.alloc(padding, 0));
  }
  parts.push(Buffer.alloc(1024, 0));
  return Buffer.concat(parts);
}

/** Reads the first regular file from a tar archive. */
export function readFirstTarFile(archive: Buffer): Buffer | undefined {
  if (archive.length < 512) return undefined;
  const size = parseInt(
    archive.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim(),
    8,
  );
  if (!Number.isFinite(size)) return undefined;
  return archive.subarray(512, 512 + size);
}
