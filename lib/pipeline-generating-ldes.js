import { DataFactory } from 'n3';
import {
  STATUS_BUSY,
  STATUS_SUCCESS,
  STATUS_FAILED,
  DIFF_FILE_NAMES,
  REMOVED_FILE_NAME,
  BATCH_SIZE,
  RDF_TYPE,
  AS_TOMBSTONE,
  AS_FORMER_TYPE,
} from '../constants';
import { loadTask, updateTaskStatus, appendTaskError, unitName } from './task';
import { getFilePaths, readDiffFile } from './graph';
import { addMembers, feedsWithVersionsOf } from './ldes';
import { buildMembers } from './feed';
import { chunk } from './utils';

const { namedNode, quad } = DataFactory;

export async function run(taskUri, feed) {
  const task = await loadTask(taskUri);
  if (!task) return;

  try {
    await updateTaskStatus(task, STATUS_BUSY);
    if (!task.unit) {
      throw new Error(`Job <${task.job}> has no dct:subject (bestuurseenheid)`);
    }

    const subjects = new Set();
    const removedTypes = [];
    for (const fileName of DIFF_FILE_NAMES) {
      for (const path of await getFilePaths(fileName, task)) {
        const diff = await readDiffFile(path);
        diff.subjects.forEach((subject) => subjects.add(subject));
        if (fileName === REMOVED_FILE_NAME) removedTypes.push(...diff.types);
      }
    }

    await generateFeed(feed, task.unit, subjects);
    await addTombstones(feed, removedTypes);

    await updateTaskStatus(task, STATUS_SUCCESS);
  } catch (e) {
    console.error(e);
    await appendTaskError(task, e.message);
    await updateTaskStatus(task, STATUS_FAILED);
  }
}

// Every changed subject that is an instance is published again, as a new version, on the feed of the bestuurseenheid
// of the job (unit).
export async function generateFeed(feed, unit, subjects) {
  const name = await feedName(unit);
  for (const batch of chunk([...subjects], BATCH_SIZE)) {
    await addMembers(name, await buildMembers(batch, feed, unit));
  }
}

// removedTypes: the { subject, rdfType } that were removed. A subject that loses one of the tombstoneTypes gets a
// tombstone on every feed a version of it was published on.
export async function addTombstones(feed, removedTypes) {
  const removed = removedTypes
    .filter(({ rdfType }) => feed.tombstoneTypes.includes(rdfType))
    .sort((a, b) => a.subject.localeCompare(b.subject));
  if (!removed.length) return;
  const published = await feedsWithVersionsOf(
    new Set(removed.map(({ subject }) => subject)),
  );
  const tombstones = new Map();
  for (const type of removed) {
    for (const name of published.get(type.subject) || []) {
      if (!tombstones.has(name)) tombstones.set(name, []);
      tombstones.get(name).push(...tombstone(type));
    }
  }
  for (const [name, quads] of tombstones) {
    for (const batch of chunk(quads, 2 * BATCH_SIZE)) {
      await addMembers(name, batch);
    }
  }
}

function tombstone({ subject, rdfType }) {
  const member = namedNode(subject);
  return [
    quad(member, namedNode(RDF_TYPE), namedNode(AS_TOMBSTONE)),
    quad(member, namedNode(AS_FORMER_TYPE), namedNode(rdfType)),
  ];
}

const feedNames = new Map();

async function feedName(eenheid) {
  if (!feedNames.has(eenheid)) {
    const name = await unitName(eenheid);
    if (!/^[\w-]+$/.test(name)) {
      throw new Error(`Cannot derive a feed name from <${eenheid}>`);
    }
    feedNames.set(eenheid, name);
  }
  return feedNames.get(eenheid);
}
