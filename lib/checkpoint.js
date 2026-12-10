// Ported from ldes-delta-pusher-service (writeInitialState.ts, writeCheckpoint), the LMB checkpoint, plus option B of
// LMB's "What to do in case inadvertently published data".
import fs from 'fs';
import { v4 as uuid } from 'uuid';
import { DataFactory, Writer } from 'n3';
import { sparqlEscapeUri } from 'mu';
import { LDES, generateVersion } from '@lblod/ldes-producer';
import { config, exclusively, streamIri } from './ldes';
import { findUnitInstances, buildInstanceMembers } from './feed';
import { chunk } from './utils';
import { BATCH_SIZE, CHECKPOINT_QUERY_LIMIT } from '../constants';

const MAX_PAGE_SIZE_BYTES = parseInt(
  process.env.MAX_PAGE_SIZE_BYTES || '10000000',
);

let currentStream;
let currentStreamCharCount = 0;

const running = new Set();

export async function writeCheckpoint(feed, unit, ldesStream) {
  if (running.has(ldesStream)) {
    throw new Error(`A checkpoint of ${ldesStream} is already running`);
  }
  running.add(ldesStream);
  try {
    return await exclusively(() => purgeWithCheckpoint(feed, unit, ldesStream));
  } finally {
    running.delete(ldesStream);
  }
}

async function purgeWithCheckpoint(feed, unit, ldesStream) {
  await ensureLastPage(ldesStream);
  const checkpointName = ensureCheckpointDir(ldesStream);
  try {
    // no need to force the double new file here, we don't expect checkpoint to be fetched often
    await forceNewFile(ldesStream, checkpointName);
    await writeInitialStateForUnit(ldesStream, feed, unit, checkpointName);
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

// writeInitialStateForStreamAndType, with the instances of the unit in the feed config instead of a type, and their
// versioned uris generated here instead of in the ldes-initializer graph
async function writeInitialStateForUnit(
  ldesStream,
  feed,
  unit,
  checkpointName,
) {
  console.log(`[${ldesStream}]  writing initial state for ${unit}`);

  const kinds = await findUnitInstances(feed, unit, CHECKPOINT_QUERY_LIMIT);
  const count = kinds.size;
  let written = 0;
  const now = `"${new Date().toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime>`;
  for (const batch of chunk([...kinds.keys()], BATCH_SIZE)) {
    const quads = await buildInstanceMembers(batch, kinds, feed);
    const versioned = new Map(batch.map((s) => [s, generateVersion().value]));
    const body = [
      ...batch.flatMap((s) => [
        `<${streamIri(ldesStream).value}> <https://w3id.org/tree#member> <${versioned.get(s)}> .`,
        `<${versioned.get(s)}> <http://purl.org/dc/terms/isVersionOf> <${s}> .`,
        `<${versioned.get(s)}> <http://www.w3.org/ns/prov#generatedAtTime> ${now} .`,
      ]),
      ...(await toNTriples(quads, versioned)),
    ].join('\n');

    await writeToCurrentFile(ldesStream, body, checkpointName);

    written += batch.length;
    console.log(
      `[${ldesStream}]  wrote ${written}/${count} instances (${(
        (written / count) *
        100
      ).toFixed(2)}%)`,
    );
  }
  console.log(`[${ldesStream}]  done writing initial state for ${unit}`);
}

function toNTriples(quads, versioned) {
  return new Promise((resolve, reject) => {
    const writer = new Writer({ format: 'N-Triples' });
    writer.addQuads(
      quads.map((q) =>
        DataFactory.quad(
          DataFactory.namedNode(versioned.get(q.subject.value)),
          q.predicate,
          q.object,
        ),
      ),
    );
    writer.end((error, result) =>
      error ? reject(error) : resolve(result.split('\n').filter((l) => l)),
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
