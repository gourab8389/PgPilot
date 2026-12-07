import { createClient } from '@pg-pilot/js';
import { provision } from './provision';
const { state, cleanup } = await provision();
try {
  const client = createClient(state.gatewayUrl, state.anonKey);
  client.auth.setSession(state.aliceToken);
  const files = client.storage.from(state.privateBucket);
  const uploaded = await files.upload(
    'hello.txt',
    new Blob(['Hello, storage!'], { type: 'text/plain' }),
  );
  if (uploaded.error) throw uploaded.error;
  const downloaded = await files.download('hello.txt');
  if (downloaded.error) throw downloaded.error;
  if ((await downloaded.data.text()) !== 'Hello, storage!') throw new Error('Content mismatch');
  const listed = await files.list();
  if (listed.error || !listed.data.objects.some((o) => o.key === 'hello.txt'))
    throw new Error('Listing mismatch');
  const signed = await files.createSignedUrl('hello.txt', 60);
  if (signed.error) throw signed.error;
  if ((await (await fetch(signed.data.signedUrl)).text()) !== 'Hello, storage!')
    throw new Error('Signed content mismatch');
  const removed = await files.remove(['hello.txt']);
  if (removed.error) throw removed.error;
  console.log('Storage README quickstart: upload, download, list, sign, consume and remove passed');
} finally {
  await cleanup();
}
