import { createReadStream } from 'fs';
import { readdir } from 'fs/promises';
import { join } from 'path';
import { pipeline } from 'stream/promises';
import { DataFactory, StreamParser, Writer } from 'n3';
import { getConfigFromEnv, addData } from '@lblod/ldes-producer';
const { namedNode } = DataFactory;

const STREAM_PREFIX = process.env.LDES_STREAM_PREFIX || process.env.BASE_URL;
const IS_VERSION_OF = 'http://purl.org/dc/terms/isVersionOf';

export const config = getConfigFromEnv();

// Every subject in the quads becomes a member of the feed <STREAM_PREFIX><name>, stored in <DATA_FOLDER>/<name>
export async function addMembers(name, quads) {
  if (!quads.length) return;
  await addData(
    {
      ...config,
      streamPrefix: (folder) => namedNode(`${STREAM_PREFIX}${folder}`),
    },
    {
      folder: name,
      contentType: 'application/n-triples',
      body: await toNTriples(quads),
    },
  );
}

// The feeds on which a version of the subjects was published: Map<subject, Set<name>>
export async function feedsWithVersionsOf(subjects) {
  const feeds = new Map();
  const folders = await readdir(config.baseFolder, {
    withFileTypes: true,
  }).catch((e) => (e.code === 'ENOENT' ? [] : Promise.reject(e)));
  for (const folder of folders.filter((entry) => entry.isDirectory())) {
    for (const page of await pages(join(config.baseFolder, folder.name))) {
      await pipeline(
        createReadStream(page),
        new StreamParser(),
        async function (quads) {
          for await (const quad of quads) {
            const subject = quad.object.value;
            if (quad.predicate.value !== IS_VERSION_OF) continue;
            if (!subjects.has(subject)) continue;
            if (!feeds.has(subject)) feeds.set(subject, new Set());
            feeds.get(subject).add(folder.name);
          }
        },
      );
    }
  }
  return feeds;
}

async function pages(folder) {
  const files = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) files.push(...(await pages(path)));
    else if (entry.name.endsWith('.ttl')) files.push(path);
  }
  return files;
}

function toNTriples(quads) {
  return new Promise((resolve, reject) => {
    const writer = new Writer({ format: 'N-Triples' });
    writer.addQuads(quads);
    writer.end((error, result) => (error ? reject(error) : resolve(result)));
  });
}
