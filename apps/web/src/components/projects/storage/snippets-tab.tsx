'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { env } from '@/env';
import { dataApiApi } from '@/lib/api/endpoints';
import { describeError } from '@/lib/api/describe-error';
import { toast } from 'sonner';
import { Check, Copy } from '@/components/icons';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { useBuckets, useStorageUsage } from '@/lib/storage/queries';

export type SnippetLanguage = 'js' | 'python' | 'curl' | 'sdk' | 'rest';

/** The three snippets, with the project's endpoint and a bucket name filled in. */
export function snippetsFor(
  endpoint: string,
  region: string,
  bucket: string,
  projectUrl = 'https://PROJECT_REF.pg-pilot.example.com',
  friendlyBucket = bucket,
): Record<SnippetLanguage, string> {
  return {
    sdk: `import { createClient } from '@pg-pilot/js';
const client = createClient('${projectUrl}', process.env.SPERNIX_ANON_KEY);
// Set an authenticated JWT for OWNER_ONLY policies.
client.auth.setSession(process.env.SPERNIX_USER_JWT);
const files = client.storage.from('${friendlyBucket}');
const { data, error } = await files.upload('hello.txt', new Blob(['Hello, storage!'], {type:'text/plain'}));
if (error) throw error;
console.log(await files.list());
console.log(await files.createSignedUrl('hello.txt', 60));`,
    rest: `# Configure policies before using a private bucket.
export SPERNIX_PROJECT_KEY="..."
export SPERNIX_USER_JWT="..."
curl -X POST '${projectUrl}/storage/v1/object/${friendlyBucket}/hello.txt' \\
  -H "apikey: $SPERNIX_PROJECT_KEY" -H "Authorization: Bearer $SPERNIX_USER_JWT" \\
  -H 'Content-Type: text/plain' --data-binary @hello.txt
curl -X POST '${projectUrl}/storage/v1/list/${friendlyBucket}' \\
  -H "apikey: $SPERNIX_PROJECT_KEY" -H "Authorization: Bearer $SPERNIX_USER_JWT" \\
  -H 'Content-Type: application/json' -d '{"prefix":"","limit":100}'`,
    js: `import { S3Client, PutObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';

const s3 = new S3Client({
  endpoint: '${endpoint}',
  region: '${region}',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.STORAGE_ACCESS_KEY_ID,
    secretAccessKey: process.env.STORAGE_SECRET_ACCESS_KEY,
  },
});

await s3.send(
  new PutObjectCommand({ Bucket: '${bucket}', Key: 'hello.txt', Body: 'Hello, storage!' }),
);
const { Contents } = await s3.send(new ListObjectsV2Command({ Bucket: '${bucket}' }));
console.log(Contents?.map((object) => object.Key));`,
    python: `import os
import boto3
from botocore.config import Config

s3 = boto3.client(
    "s3",
    endpoint_url="${endpoint}",
    region_name="${region}",
    aws_access_key_id=os.environ["STORAGE_ACCESS_KEY_ID"],
    aws_secret_access_key=os.environ["STORAGE_SECRET_ACCESS_KEY"],
    config=Config(s3={"addressing_style": "path"}),
)

s3.put_object(Bucket="${bucket}", Key="hello.txt", Body=b"Hello, storage!")
for item in s3.list_objects_v2(Bucket="${bucket}").get("Contents", []):
    print(item["Key"])`,
    curl: `# Needs curl 7.75 or newer
export STORAGE_ACCESS_KEY_ID="..."
export STORAGE_SECRET_ACCESS_KEY="..."

# List files
curl --aws-sigv4 "aws:amz:${region}:s3" \\
  --user "$STORAGE_ACCESS_KEY_ID:$STORAGE_SECRET_ACCESS_KEY" \\
  "${endpoint}/${bucket}?list-type=2"

# Upload a file
curl --aws-sigv4 "aws:amz:${region}:s3" \\
  --user "$STORAGE_ACCESS_KEY_ID:$STORAGE_SECRET_ACCESS_KEY" \\
  -T ./hello.txt "${endpoint}/${bucket}/hello.txt"`,
  };
}

function CodeBlock({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Could not copy. Select the code and copy it by hand.');
    }
  };
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border">
      <div className="bg-muted flex min-h-12 items-center justify-between gap-3 border-b px-3 py-2">
        <span className="text-muted-foreground text-xs">{label}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"

          onClick={() => void copy()}
          aria-label={`Copy ${label} snippet`}
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <pre
        className="bg-muted overflow-x-auto p-4 text-xs leading-relaxed"
        tabIndex={0}
        aria-label={`${label} example`}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Ready to paste examples for the AWS SDK for JavaScript, boto3 and curl. */
export function SnippetsTab({ orgSlug, projectRef }: { orgSlug: string; projectRef: string }) {
  const usage = useStorageUsage(orgSlug, projectRef);
  const gateway = useQuery({
    queryKey: ['storage-project-url', orgSlug, projectRef],
    queryFn: () => dataApiApi.get(orgSlug, projectRef),
  });
  const buckets = useBuckets(orgSlug, projectRef);
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = buckets.data?.find((item) => item.name === picked) ?? buckets.data?.[0];
  // S3 clients address the bucket by its engine name.
  const bucket = chosen?.s3Name ?? 'my-bucket';

  if (usage.isPending || gateway.isPending) return <Skeleton className="h-64 w-full" />;
  if (gateway.error) return <p role="alert">{describeError(gateway.error)}</p>;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(env.appUrl).hostname);
  const projectUrl = local ? gateway.data.devUrl : gateway.data.url;
  const endpoint = usage.data?.endpoint ?? 'http://127.0.0.1:3900';
  const region = usage.data?.region ?? 'garage';
  const code = snippetsFor(endpoint, region, bucket, projectUrl, chosen?.name ?? 'my-bucket');

  return (
    <Card className="shadow-card">
      <CardHeader>
        <CardTitle>Use storage from your code</CardTitle>
        <CardDescription>
          Use a project key and explicit bucket policies with the SDK or REST API. S3 examples use
          separate storage credentials. Keep service role and S3 secrets on your server.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="sm:col-span-2">
            <dt className="text-muted-foreground">Project gateway</dt>
            <dd className="font-mono break-all">{projectUrl}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">S3 endpoint</dt>
            <dd className="font-mono break-all">{endpoint}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Region</dt>
            <dd className="font-mono">{region}</dd>
          </div>
        </dl>
        {buckets.data && buckets.data.length > 0 && (
          <div className="flex max-w-xs flex-col gap-2">
            <Label htmlFor="snippet-bucket">Bucket in the examples</Label>
            <Select value={chosen?.name} onValueChange={setPicked}>
              <SelectTrigger id="snippet-bucket">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {buckets.data.map((item) => (
                  <SelectItem key={item.id} value={item.name}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-muted-foreground text-xs">
              S3 name: <span className="font-mono">{bucket}</span>
            </p>
          </div>
        )}
        <Tabs defaultValue="sdk">
          <div className="min-w-0 max-w-full overflow-x-auto pb-1">
            <TabsList aria-label="Language" className="w-max flex-nowrap justify-start">
              <TabsTrigger value="sdk">PG Pilot SDK</TabsTrigger>
              <TabsTrigger value="rest">REST</TabsTrigger>
              <TabsTrigger value="js">AWS SDK for JS</TabsTrigger>
              <TabsTrigger value="python">boto3 (Python)</TabsTrigger>
              <TabsTrigger value="curl">curl</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="sdk">
            <CodeBlock code={code.sdk} label="PG Pilot SDK" />
          </TabsContent>
          <TabsContent value="rest">
            <CodeBlock code={code.rest} label="REST" />
          </TabsContent>
          <TabsContent value="js">
            <CodeBlock code={code.js} label="JavaScript" />
          </TabsContent>
          <TabsContent value="python">
            <CodeBlock code={code.python} label="Python" />
          </TabsContent>
          <TabsContent value="curl">
            <CodeBlock code={code.curl} label="curl" />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
