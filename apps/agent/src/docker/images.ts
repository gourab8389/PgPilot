import type { PostgresVersion } from '@pg-pilot/types';

/**
 * The only Postgres images the agent runs. Pinned to a minor release on Debian bookworm,
 * never :latest. Chosen 2026-10-28 (current minor of each major on Docker Hub, tags checked
 * with `docker manifest inspect`). Upgrade by changing a tag here deliberately; existing
 * containers keep the image they were created with.
 */
export const POSTGRES_IMAGES: Readonly<Record<PostgresVersion, string>> = {
  '16': 'postgres:16.15-bookworm',
  '17': 'postgres:17.11-bookworm',
};

export const SUPPORTED_POSTGRES_VERSIONS = Object.keys(POSTGRES_IMAGES) as PostgresVersion[];

/** Data directory of the official image for the majors above (it moves in Postgres 18). */
export const POSTGRES_DATA_DIR = '/var/lib/postgresql/data';

/**
 * The object storage engine (Garage). Pinned, never :latest. Chosen 2026-11-05, see
 * docs/decisions/storage-engine.md.
 */
export const STORAGE_ENGINE_IMAGE = 'dxflrs/garage:v2.1.0';

/** PostgREST for the Data API. Pinned, never :latest. Chosen 2026-11-05 (tag checked on Docker Hub). */
export const POSTGREST_IMAGE = 'postgrest/postgrest:v14.1';
