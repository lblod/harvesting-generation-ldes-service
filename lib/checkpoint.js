// Ported from ldes-delta-pusher-service (writeInitialState.ts, writeCheckpoint), the LMB checkpoint, plus option B of
// LMB's "What to do in case inadvertently published data".
import fs from 'fs';
import { v4 as uuid } from 'uuid';
import { Parser, Writer } from 'n3';
import { sparqlEscapeUri } from 'mu';
import { LDES } from '@lblod/ldes-producer';
import { config, exclusively, streamIri } from './ldes';
import { chunk } from './utils';
import {
  BATCH_SIZE,
  RDF_TYPE,
  AS_TOMBSTONE,
  TREE_MEMBER,
  TREE_RELATION,
  TREE_NODE,
  DCT_IS_VERSION_OF,
} from '../constants';

const PROV_GENERATED_AT_TIME = 'http://www.w3.org/ns/prov#generatedAtTime';

const MAX_PAGE_SIZE_BYTES = parseInt(
  process.env.MAX_PAGE_SIZE_BYTES || '10000000',
);

let currentStream;
let currentStreamCharCount = 0;

const running = new Set();

export async function writeCheckpoint(ldesStream) {
  if (running.has(ldesStream)) {
    throw new Error(`A checkpoint of ${ldesStream} is already running`);
  }
  running.add(ldesStream);
  try {
    return await exclusively(() => purgeWithCheckpoint(ldesStream));
  } finally {
    running.delete(ldesStream);
  }
}

async function purgeWithCheckpoint(ldesStream) {
  await ensureLastPage(ldesStream);
  const checkpointName = ensureCheckpointDir(ldesStream);
  try {
    // no need to force the double new file here, we don't expect checkpoint to be fetched often
    await forceNewFile(ldesStream, checkpointName);
    await writeInitialStateFromStream(ldesStream, checkpointName);
    await connectCheckpointToLastLDESPage(ldesStream, checkpointName);
  } catch (e) {
    fs.rmSync(
      `${config.baseFolder}/${ldesStream}/checkpoints/${checkpointName}`,
      {
        recursive: true,
        force: true,
      },
    );
    throw e;
  }
  fs.rmSync(`${config.baseFolder}/${ldesStream}/checkpoints.ttl`, {
    force: true,
  });
  await writeCheckpointRef(ldesStream, checkpointName);
  const lastPage = await purge(ldesStream, checkpointName);
  return { checkpoint: checkpointName, lastPage };
}

// as writeInitialState: an empty first page, so it can point to the checkpoint
async function ensureLastPage(ldesStream) {
  const directory = `${config.baseFolder}/${ldesStream}`;
  if (!fs.existsSync(directory)) {
    fs.mkdirSync(directory, { recursive: true });
  }
  if (getCurrentFile(ldesStream).number > 1) return;
  if (!fs.existsSync(`${directory}/1.ttl`)) {
    await forceNewFile(ldesStream);
  }
  const { number } = await forceNewFile(ldesStream);
  await new Promise((resolve) => {
    currentStream.on('finish', () => resolve(true));
    currentStream.end();
  });
  config.cache.updateLastPage(directory, number);
}

// LMB option B: only the latest file stays (its members purged), page 1 points to the first page of the checkpoint,
// only the new checkpoint stays in the checkpoints folder
async function purge(ldesStream, checkpointName) {
  const { number: lastPage, directory } = getCurrentFile(ldesStream);
  fs.readdirSync(directory).forEach((file) => {
    if (file.startsWith('checkpoints')) {
      return;
    }
    const number = parseInt(file.split('.')[0]);
    if (number > 1 && number < lastPage) {
      fs.rmSync(`${directory}/${file}`, { force: true });
    }
  });
  fs.readdirSync(`${directory}/checkpoints`).forEach((checkpoint) => {
    if (checkpoint !== checkpointName) {
      fs.rmSync(`${directory}/checkpoints/${checkpoint}`, {
        recursive: true,
        force: true,
      });
    }
  });

  const last = fs.createWriteStream(`${directory}/${lastPage}.ttl`);
  await startFile(ldesStream, lastPage, last);
  await closeStream(last);

  const first = fs.createWriteStream(`${directory}/1.ttl`);
  await startFile(ldesStream, 1, first);
  const uuidForRelation = uuid();
  const uriForRelation = `<http://mu.semte.ch/services/ldes-time-fragmenter/relations/${uuidForRelation}>`;
  first.write(`
  <./1> <https://w3id.org/tree#relation> ${uriForRelation} .
  ${uriForRelation} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://w3id.org/tree#GreaterThanOrEqualToRelation> .
  ${uriForRelation} <https://w3id.org/tree#value> "${new Date().toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
  ${uriForRelation} <https://w3id.org/tree#node> <./checkpoints/${checkpointName}/1> .
  ${uriForRelation} <https://w3id.org/tree#path> <http://www.w3.org/ns/prov#generatedAtTime> .\n`);
  await closeStream(first);
  return lastPage;
}

function closeStream(stream) {
  return new Promise((resolve) => {
    stream.on('finish', () => resolve(true));
    stream.end();
  });
}

function getCurrentFile(ldesStream, checkpoint) {
  let highestNumber = 1;
  let directory = `${config.baseFolder}/${ldesStream}`;
  if (checkpoint) {
    directory = `${directory}/checkpoints/${checkpoint}`;
  }
  fs.readdirSync(directory).forEach((file) => {
    if (file.startsWith('checkpoints')) {
      return;
    }
    const number = parseInt(file.split('.')[0]);
    if (number > highestNumber) {
      highestNumber = number;
    }
  });
  return {
    file: `${directory}/${highestNumber}.ttl`,
    directory,
    number: highestNumber,
  };
}

async function endFile(fileCount, stream) {
  const uuidForRelation = uuid();
  const uriForRelation = `<http://mu.semte.ch/services/ldes-time-fragmenter/relations/${uuidForRelation}>`;
  const triplesToAdd = `
  <./${fileCount}> <https://w3id.org/tree#relation> ${uriForRelation} .
  ${uriForRelation} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://w3id.org/tree#GreaterThanOrEqualToRelation> .
  ${uriForRelation} <https://w3id.org/tree#value> "${new Date().toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
  ${uriForRelation} <https://w3id.org/tree#node> <./${fileCount + 1}> .
  ${uriForRelation} <https://w3id.org/tree#path> <http://www.w3.org/ns/prov#generatedAtTime> .\n`;

  return new Promise((resolve) => {
    stream.on('finish', () => {
      resolve(true);
    });
    stream.write(triplesToAdd);
    stream.end();
  });
}

async function connectCheckpointToLastLDESPage(ldesStream, checkpoint) {
  let { number: fileCount } = getCurrentFile(ldesStream, checkpoint);
  const { number: realStreamFileCount } = getCurrentFile(ldesStream);

  const uuidForRelation = uuid();
  const uriForRelation = `<http://mu.semte.ch/services/ldes-time-fragmenter/relations/${uuidForRelation}>`;
  // the greater than or equal here is a bit of a lie: the last page of the stream may actually
  // contain older entries but it doesn't matter because these entries will be replaced by the
  // newer ones later in the stream and we will still be up to date
  const triplesToAdd = `
  <./${fileCount}> <https://w3id.org/tree#relation> ${uriForRelation} .
  ${uriForRelation} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://w3id.org/tree#GreaterThanOrEqualToRelation> .
  ${uriForRelation} <https://w3id.org/tree#value> "${new Date().toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
  ${uriForRelation} <https://w3id.org/tree#node> <../../${realStreamFileCount}> .
  ${uriForRelation} <https://w3id.org/tree#path> <http://www.w3.org/ns/prov#generatedAtTime> .\n`;

  return new Promise((resolve) => {
    currentStream.on('finish', () => {
      resolve(true);
    });
    currentStream.write(triplesToAdd);
    currentStream.end();
  });
}

async function startFile(streamName, fileCount, stream, checkpoint) {
  console.log(`[${streamName}]  starting new file ${fileCount}`);
  const streamUri = `<${streamIri(streamName).value}>`;
  const base = checkpoint ? `./checkpoints/${checkpoint}` : '.';
  const triplesToAdd = `
  ${streamUri} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> ${sparqlEscapeUri(LDES('EventStream').value)} .

  ${streamUri} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://w3id.org/tree#Collection> .
  ${streamUri} <https://w3id.org/tree#view> <./1> .
  <${base}/${fileCount}> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://w3id.org/tree#Node> .\n`;

  stream.write(triplesToAdd);
}

async function writeToCurrentFile(ldesStream, contents, checkpointName) {
  currentStream.write(contents + '\n');
  currentStreamCharCount += contents.length;
  if (currentStreamCharCount > MAX_PAGE_SIZE_BYTES) {
    console.log(
      `[${ldesStream}]  reached max page size ${currentStreamCharCount} > ${MAX_PAGE_SIZE_BYTES}, starting new file`,
    );
    await forceNewFile(ldesStream, checkpointName);
  } else {
    console.log(
      `[${ldesStream}]  current page size ${currentStreamCharCount} < ${MAX_PAGE_SIZE_BYTES}`,
    );
  }
}

// writeInitialStateForStreamAndType, with the state read from the stream itself instead of the triplestore: the latest
// version of every instance that is on the stream, read from page 1 on as a client does (through an earlier
// checkpoint), without the instances of which the latest member is a tombstone
async function writeInitialStateFromStream(ldesStream, checkpointName) {
  console.log(`[${ldesStream}]  writing initial state from the stream`);

  const latest = readLatestVersions(ldesStream);
  const versions = [...latest.values()].filter((version) => !version.tombstone);
  const count = versions.length;
  let written = 0;
  for (const batch of chunk(versions, BATCH_SIZE)) {
    const body = (
      await toNTriples(
        [
          ...batch.map(
            ({ member }) =>
              `<${streamIri(ldesStream).value}> <${TREE_MEMBER}> <${member}> .`,
          ),
        ],
        batch.flatMap(({ quads }) => quads),
      )
    ).join('\n');

    await writeToCurrentFile(ldesStream, body, checkpointName);

    written += batch.length;
    console.log(
      `[${ldesStream}]  wrote ${written}/${count} instances (${(
        (written / count) *
        100
      ).toFixed(2)}%)`,
    );
  }
  console.log(`[${ldesStream}]  done writing initial state from the stream`);
  return count;
}

// instance -> its latest member on the stream: { member, quads, tombstone, page, time }
function readLatestVersions(ldesStream) {
  const latest = new Map();
  let file = `${config.baseFolder}/${ldesStream}/1.ttl`;
  const read = new Set();
  for (let page = 0; file && fs.existsSync(file) && !read.has(file); page++) {
    read.add(file);
    const quads = new Parser({ baseIRI: `file://${file}` }).parse(
      fs.readFileSync(file, 'utf-8'),
    );
    const bySubject = new Map();
    for (const q of quads) {
      if (!bySubject.has(q.subject.value)) bySubject.set(q.subject.value, []);
      bySubject.get(q.subject.value).push(q);
    }
    for (const q of quads) {
      if (q.predicate.value !== TREE_MEMBER) continue;
      const member = q.object.value;
      const own = bySubject.get(member) || [];
      const instance = own.find((o) => o.predicate.value === DCT_IS_VERSION_OF)
        ?.object.value;
      if (!instance) continue;
      const time =
        own.find((o) => o.predicate.value === PROV_GENERATED_AT_TIME)?.object
          .value || '';
      const previous = latest.get(instance);
      if (previous && previous.page === page && previous.time > time) continue;
      latest.set(instance, {
        member,
        quads: own,
        page,
        time,
        tombstone: own.some(
          (o) =>
            o.predicate.value === RDF_TYPE && o.object.value === AS_TOMBSTONE,
        ),
      });
    }
    // the next page, from the relation of this page
    const self = `file://${file.replace(/\.ttl$/, '')}`;
    const relation = (bySubject.get(self) || []).find(
      (o) => o.predicate.value === TREE_RELATION,
    );
    const next = relation
      ? (bySubject.get(relation.object.value) || []).find(
          (o) => o.predicate.value === TREE_NODE,
        )
      : null;
    file = next ? `${new URL(next.object.value).pathname}.ttl` : null;
  }
  return latest;
}

function toNTriples(lines, quads) {
  return new Promise((resolve, reject) => {
    const writer = new Writer({ format: 'N-Triples' });
    writer.addQuads(quads);
    writer.end((error, result) =>
      error
        ? reject(error)
        : resolve([...lines, ...result.split('\n').filter((l) => l)]),
    );
  });
}

async function forceNewFile(ldesStream, checkpoint) {
  if (currentStream && !currentStream.writableEnded) {
    await new Promise((resolve) => {
      currentStream.on('finish', () => {
        resolve(true);
      });
      currentStream.end();
    });
  }

  let {
    file: currentFile,
    directory,
    number,
  } = getCurrentFile(ldesStream, checkpoint);
  if (fs.existsSync(currentFile)) {
    const endStream = fs.createWriteStream(currentFile, {
      flags: 'a',
    });

    await endFile(number, endStream);
    number = number + 1;
    currentFile = `${directory}/${number}.ttl`;
  }

  const stream = fs.createWriteStream(currentFile, {
    flags: 'a',
  });
  // not in ldes-delta-pusher: getCurrentFile only sees the new file once it is open
  await new Promise((resolve) => stream.once('open', resolve));
  await startFile(ldesStream, number, stream, checkpoint);
  currentStream = stream;
  currentStreamCharCount = 0;
  return { number, directory, currentFile };
}

function ensureCheckpointDir(ldesStream) {
  const checkpointName = new Date()
    .toISOString()
    .split(':')
    .join('-')
    .split('.')[0];
  const checkpointDir = `${config.baseFolder}/${ldesStream}/checkpoints/${checkpointName}`;
  if (!fs.existsSync(checkpointDir)) {
    fs.mkdirSync(checkpointDir, { recursive: true });
  }
  return checkpointName;
}

async function writeCheckpointRef(ldesStream, checkpointName) {
  let directory = `${config.baseFolder}/${ldesStream}`;
  const stream = fs.createWriteStream(`${directory}/checkpoints.ttl`, {
    flags: 'a',
  });
  console.log(
    `[${ldesStream}]  writing checkpoint reference ${checkpointName}`,
  );
  const streamUri = `<${streamIri(ldesStream).value}>`;
  const triplesToAdd = `
    ${streamUri} <http://mu.semte.ch/vocabularies/ext/ldesCheckpoint> <./checkpoints/${checkpointName}/1> .
    <./checkpoints/${checkpointName}/1> <http://purl.org/dc/terms/modified> "${new Date().toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime> .\n`;

  stream.write(triplesToAdd);
  await new Promise((resolve) => {
    stream.on('finish', () => {
      resolve(true);
    });
    stream.end();
  });
}
