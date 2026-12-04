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
import { addMembers } from './ldes';
import { buildMembers } from './feed';
import { chunk } from './utils';

const { namedNode, quad } = DataFactory;

export async function run(taskUri, feed) {
  const task = await loadTask(taskUri);
  if (!task) return;

  try {
    await updateTaskStatus(task, STATUS_BUSY);
    const unit = await unitName(task.unit);
    if (!/^[\w-]+$/.test(unit)) {
      throw new Error(`Cannot derive a stream name from unit <${task.unit}>`);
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

    await generateFeed(unit, feed, subjects);
    await addTombstones(unit, feed, removedTypes);

    await updateTaskStatus(task, STATUS_SUCCESS);
  } catch (e) {
    console.error(e);
    await appendTaskError(task, e.message);
    await updateTaskStatus(task, STATUS_FAILED);
  }
}

// Every changed subject that is a member is published again, as a new version.
export async function generateFeed(unit, feed, subjects) {
  for (const batch of chunk([...subjects], BATCH_SIZE)) {
    await addMembers(unit, await buildMembers(batch, feed));
  }
}

// removedTypes: the { subject, rdfType } that were removed. A subject that loses one of the tombstoneTypes of the
// feed gets a tombstone, like the tombstone-service does.
export async function addTombstones(unit, feed, removedTypes) {
  const removed = removedTypes
    .filter(({ rdfType }) => feed.tombstoneTypes.includes(rdfType))
    .sort((a, b) => a.subject.localeCompare(b.subject));
  for (const batch of chunk(removed, BATCH_SIZE)) {
    await addMembers(unit, batch.flatMap(tombstone));
  }
}

function tombstone({ subject, rdfType }) {
  const member = namedNode(subject);
  return [
    quad(member, namedNode(RDF_TYPE), namedNode(AS_TOMBSTONE)),
    quad(member, namedNode(AS_FORMER_TYPE), namedNode(rdfType)),
  ];
}
