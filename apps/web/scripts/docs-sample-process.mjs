import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const runFile = promisify(execFile);

/** Keep fetch socket lifecycle callbacks running while external examples execute. */
export async function executeSampleProcess(command, args, env, cwd, options = {}) {
  try {
    await runFile(command, args, {
      cwd,
      env,
      encoding: 'utf8',
      windowsHide: true,
      shell: process.platform === 'win32' && command.endsWith('.cmd'),
      timeout: options.timeout ?? 90000,
      maxBuffer: options.maxBuffer ?? 4 * 1024 ** 2,
    });
  } catch (error) {
    let message = String(
      error.stderr ||
        error.stdout ||
        (error.killed ? 'Sample process timed out' : 'Sample process failed'),
    ).slice(-6000);
    for (const value of Object.values(env))
      if (value && value.length > 6) message = message.replaceAll(value, '[redacted]');
    message = message
      .replace(/postgres(?:ql)?:\/\/\S+/g, '[redacted database URL]')
      .replace(/jdbc:postgresql:\/\/\S+/g, '[redacted JDBC URL]');
    throw new Error(message);
  }
}

export function transportCode(error) {
  const code = error?.cause?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,60}$/.test(code) ? code : undefined;
}
