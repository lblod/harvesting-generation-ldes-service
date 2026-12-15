import fs from 'fs';
import path from 'path';
import { DataFactory, Writer } from 'n3';
import {
  getConfigFromEnv,
  addData,
  createFragmenter,
  Cache,
} from '@lblod/ldes-producer';
import { CHECKPOINTS_FOLDER } from '../constants';
const { namedNode } = DataFactory;

const STREAM_PREFIX = process.env.LDES_STREAM_PREFIX || process.env.BASE_URL;

class FeedCache extends Cache {
  *getFilesRecurs(folder) {
    for (const file of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!file.isDirectory()) {
        yield file.name;
      } else if (file.name !== CHECKPOINTS_FOLDER) {
        yield* this.getFilesRecurs(path.join(folder, file.name));
      }
    }
  }
}

export const config = getConfigFromEnv();
config.cache = new FeedCache(config.cacheSize);

export function streamIri(name) {
  return namedNode(`${STREAM_PREFIX}${name}`);
}

function feedConfig() {
  return { ...config, streamPrefix: (folder) => streamIri(folder) };
}

export async function addMembers(name, quads) {
  if (!quads.length) return;
  await addData(feedConfig(), {
    folder: name,
    contentType: 'application/n-triples',
    body: await toNTriples(quads),
  });
}

export function exclusively(fn) {
  return config.updateQueue.push(async () => {
    await config.cache.flush();
    return await fn();
  });
}

export function feedFolder(name) {
  return path.join(config.baseFolder, name);
}

export function fragmenter(name) {
  return createFragmenter('time-fragmenter', feedConfig(), {
    folder: feedFolder(name),
    maxResourcesPerPage: config.pageResourcesCount,
    maxNodeCountPerSubFolder: config.subFolderNodeCount,
    folderDepth: config.folderDepth,
  });
}

export function checkpointsFolder(name, checkpoint) {
  const folder = path.join(feedFolder(name), CHECKPOINTS_FOLDER);
  return checkpoint ? path.join(folder, checkpoint) : folder;
}

export function checkpointsFile(name) {
  return path.join(feedFolder(name), `${CHECKPOINTS_FOLDER}.ttl`);
}

export function reference(from, to) {
  const target = to.replace(/\.ttl$/, '');
  const relative = path.posix.relative(path.dirname(from), target);
  return namedNode(relative.startsWith('..') ? relative : `./${relative}`);
}

function toNTriples(quads) {
  return new Promise((resolve, reject) => {
    const writer = new Writer({ format: 'N-Triples' });
    writer.addQuads(quads);
    writer.end((error, result) => (error ? reject(error) : resolve(result)));
  });
}
