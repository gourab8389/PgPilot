// Dev-only example; package.json's files allowlist excludes examples.
import { createClient } from '@pg-pilot/js';

export async function runBasic(url, anonKey) {
  const client = createClient(url, anonKey);
  const { data, error, count } = await client
    .from('posts')
    .select('id, title', { count: 'exact' })
    .order('id')
    .range(0, 9);
  if (error) throw error;
  console.log(`Read ${data.length} posts (total ${count})`);
  const { data: inserted, error: writeError } = await client
    .from('posts')
    .insert({ title: `SDK quickstart ${Date.now()}` })
    .select('id, title')
    .single();
  if (writeError) throw writeError;
  console.log(`Inserted: ${inserted.title}`);
  const deleted = await client.from('posts').delete().eq('id', inserted.id);
  if (deleted.error) throw deleted.error;
  console.log('Deleted the example post');
  console.log(
    client.storage.from('public-assets').getPublicUrl('docs/hello world.txt').data.publicUrl,
  );
}

if (process.env.SPERNIX_URL && process.env.SPERNIX_ANON_KEY) {
  await runBasic(process.env.SPERNIX_URL, process.env.SPERNIX_ANON_KEY);
}
