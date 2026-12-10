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

// ldes-producer takes the highest page number in the folder of a feed, subfolders included, as its last page. The
// pages of the checkpoints of the feed, in its folder checkpoints/, aren't pages of the feed: a checkpoint can have more
// pages than the feed. (ldes-delta-pusher skips the folder in the same way.)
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

// The IRI of the feed <name>
export function streamIri(name) {
  return namedNode(`${STREAM_PREFIX}${name}`);
}

function feedConfig() {
  return { ...config, streamPrefix: (folder) => streamIri(folder) };
}

// Every subject in the quads becomes a member of the feed <STREAM_PREFIX><name>, stored in <DATA_FOLDER>/<name>.
export async function addMembers(name, quads) {
  if (!quads.length) return;
  await addData(feedConfig(), {
    folder: name,
    contentType: 'application/n-triples',
    body: await toNTriples(quads),
  });
}

// Runs fn when no member is being written to any feed, and keeps the feeds from being written to until it is done.
// The pages that ldes-producer keeps in memory are written to disk first.
export function exclusively(fn) {
  return config.updateQueue.push(async () => {
    await config.cache.flush();
    return await fn();
  });
}

// The folder of the feed <name> and the time fragmenter that writes it, as addMembers does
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

// The folder with the checkpoints of the feed <name>, and the one of its checkpoint <checkpoint>
export function checkpointsFolder(name, checkpoint) {
  const folder = path.join(feedFolder(name), CHECKPOINTS_FOLDER);
  return checkpoint ? path.join(folder, checkpoint) : folder;
}

// The list of the checkpoints of the feed <name>, as ldes-delta-pusher writes it
export function checkpointsFile(name) {
  return path.join(feedFolder(name), `${CHECKPOINTS_FOLDER}.ttl`);
}

// The relative IRI of the page in file `to`, as written in the page in file `from` (e.g. ./2, ./checkpoints/x/1, ../../3)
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
