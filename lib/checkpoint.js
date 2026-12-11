// Ported from ldes-delta-pusher-service (writeInitialState.ts, writeCheckpoint), the LMB checkpoint, plus option B of
// LMB's "What to do in case inadvertently published data".
import fs from 'fs';
import { v4 as uuid } from 'uuid';
import { DataFactory, Parser, Writer } from 'n3';
import { sparqlEscapeUri, sparqlEscapeDateTime } from 'mu';
import { querySudo, updateSudo } from '@lblod/mu-auth-sudo';
import { LDES } from '@lblod/ldes-producer';
import { config, exclusively, streamIri } from './ldes';
import { toTerm } from './utils';
import { SOURCE_GRAPH, HIGH_LOAD_DATABASE_ENDPOINT } from '../constants';

const limit = parseInt(process.env.INITIAL_STATE_LIMIT || '10000');
const connectionOptions = {
  sparqlEndpoint: HIGH_LOAD_DATABASE_ENDPOINT,
  mayRetry: true,
};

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
  // the last page (e.g. 42) is closed: new data goes to a new page (43), to which the checkpoint points
  const { number: cutPage } = getCurrentFile(ldesStream);
  const { number: livePage } = await forceNewFile(ldesStream);
  await closeStream(currentStream);
  config.cache.updateLastPage(`${config.baseFolder}/${ldesStream}`, livePage);
  const checkpointName = ensureCheckpointDir(ldesStream);
  try {
    // no need to force the double new file here, we don't expect checkpoint to be fetched often
    await forceNewFile(ldesStream, checkpointName);
    await cleanupVersionedUris();
    for (const member of feed.members) {
      for (const path of member.paths) {
        await generateVersionedUris(member, path, unit, feed.prefixes);
      }
    }
    for (const member of feed.members) {
      await writeInitialStateForStreamAndType(
        ldesStream,
        member,
        feed.prefixes,
        checkpointName,
      );
    }
    await writeTombstones(ldesStream, cutPage, checkpointName);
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
  await purge(ldesStream, checkpointName, cutPage);
  return { checkpoint: checkpointName, cutPage, lastPage: livePage };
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
// pages 2 to 41 and the earlier checkpoints are removed; pages 1 and 42 have no members and point to the first page of
// the checkpoint
async function purge(ldesStream, checkpointName, cutPage) {
  const directory = `${config.baseFolder}/${ldesStream}`;
  fs.readdirSync(directory).forEach((file) => {
    if (file.startsWith('checkpoints')) {
      return;
    }
    const number = parseInt(file.split('.')[0]);
    if (number > 1 && number < cutPage) {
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

  for (const page of [1, cutPage]) {
    const stream = fs.createWriteStream(`${directory}/${page}.ttl`);
    await startFile(ldesStream, page, stream);
    const uuidForRelation = uuid();
    const uriForRelation = `<http://mu.semte.ch/services/ldes-time-fragmenter/relations/${uuidForRelation}>`;
    stream.write(`
  <./${page}> <https://w3id.org/tree#relation> ${uriForRelation} .
  ${uriForRelation} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://w3id.org/tree#GreaterThanOrEqualToRelation> .
  ${uriForRelation} <https://w3id.org/tree#value> "${new Date().toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
  ${uriForRelation} <https://w3id.org/tree#node> <./checkpoints/${checkpointName}/1> .
  ${uriForRelation} <https://w3id.org/tree#path> <http://www.w3.org/ns/prov#generatedAtTime> .\n`);
    await closeStream(stream);
  }
}

// A tombstone in the checkpoint for every instance on the pages that are purged (1 to 42 and the earlier checkpoints)
// that is not in the checkpoint: it is not in the triplestore anymore
async function writeTombstones(ldesStream, cutPage, checkpointName) {
  const directory = `${config.baseFolder}/${ldesStream}`;
  const files = [];
  fs.readdirSync(directory).forEach((file) => {
    const number = parseInt(file.split('.')[0]);
    if (!file.startsWith('checkpoints') && number <= cutPage) {
      files.push(`${directory}/${file}`);
    }
  });
  if (fs.existsSync(`${directory}/checkpoints`)) {
    fs.readdirSync(`${directory}/checkpoints`).forEach((checkpoint) => {
      if (checkpoint === checkpointName) return;
      fs.readdirSync(`${directory}/checkpoints/${checkpoint}`).forEach((file) =>
        files.push(`${directory}/checkpoints/${checkpoint}/${file}`),
      );
    });
  }

  // instance -> its types on the purged pages
  const published = new Map();
  for (const file of files) {
    const quads = new Parser({ baseIRI: `file://${file}` }).parse(
      fs.readFileSync(file, 'utf-8'),
    );
    const versionOf = new Map();
    const types = new Map();
    for (const q of quads) {
      if (q.predicate.value === 'http://purl.org/dc/terms/isVersionOf') {
        versionOf.set(q.subject.value, q.object.value);
      } else if (
        (q.predicate.value ===
          'http://www.w3.org/1999/02/22-rdf-syntax-ns#type' &&
          q.object.value !==
            'https://www.w3.org/ns/activitystreams#Tombstone') ||
        q.predicate.value === 'https://www.w3.org/ns/activitystreams#formerType'
      ) {
        if (!types.has(q.subject.value)) types.set(q.subject.value, new Set());
        types.get(q.subject.value).add(q.object.value);
      }
    }
    for (const [version, instance] of versionOf) {
      if (!published.has(instance)) published.set(instance, new Set());
      types.get(version)?.forEach((type) => published.get(instance).add(type));
    }
  }

  // the instances in the checkpoint: the ones that got a versioned uri
  const inCheckpoint = new Set();
  for (let offset = 0; ; offset += limit) {
    const res = await querySudo(
      `PREFIX ext: <http://mu.semte.ch/vocabularies/ext/>
      SELECT DISTINCT ?s WHERE {
        GRAPH <http://mu.semte.ch/graphs/ldes-initializer> { ?s ext:versionedUri ?versionedS . }
      } ORDER BY ?s OFFSET ${offset} LIMIT ${limit}`,
      {},
      connectionOptions,
    );
    res.results.bindings.forEach(({ s }) => inCheckpoint.add(s.value));
    if (res.results.bindings.length < limit) break;
  }

  const removed = [...published.keys()].filter((s) => !inCheckpoint.has(s));
  const now = `"${new Date().toISOString()}"^^<http://www.w3.org/2001/XMLSchema#dateTime>`;
  for (let i = 0; i < removed.length; i += 1000) {
    const lines = removed.slice(i, i + 1000).flatMap((instance) => {
      const versionedS = `<http://mu.semte.ch/services/ldes-time-fragmenter/versioned/${uuid()}>`;
      return [
        `<${streamIri(ldesStream).value}> <https://w3id.org/tree#member> ${versionedS} .`,
        `${versionedS} <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://www.w3.org/ns/activitystreams#Tombstone> .`,
        ...[...published.get(instance)].map(
          (type) =>
            `${versionedS} <https://www.w3.org/ns/activitystreams#formerType> <${type}> .`,
        ),
        `${versionedS} <http://purl.org/dc/terms/isVersionOf> <${instance}> .`,
        `${versionedS} <http://www.w3.org/ns/prov#generatedAtTime> ${now} .`,
      ];
    });
    await writeToCurrentFile(ldesStream, lines.join('\n'), checkpointName);
  }
  console.log(`[${ldesStream}]  wrote ${removed.length} tombstones`);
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

// generateVersionedUris, for the instances of a kind (its where) of which the path leads to the bestuurseenheid, instead
// of the instances of a type
async function generateVersionedUris(member, path, unit, prefixes) {
  const BATCH_SIZE = 1000;

  let itemsLeft = true;
  while (itemsLeft) {
    const query = `${prefixes}
        PREFIX ext: <http://mu.semte.ch/vocabularies/ext/>
        SELECT DISTINCT ?s WHERE {
          GRAPH ${sparqlEscapeUri(SOURCE_GRAPH)} {
            ${member.where}
          }
          ?s ${path} ${sparqlEscapeUri(unit)} .

          FILTER NOT EXISTS {
            GRAPH <http://mu.semte.ch/graphs/ldes-initializer> {
              ?s ext:versionedUri ?versionedUri .
            }
          }
        } LIMIT ${BATCH_SIZE}
    `;
    console.log(query);
    const results = await querySudo(query, {}, connectionOptions);
    const ids = [];
    for (const result of results.results.bindings) {
      ids.push({
        s: result.s.value,
        versionedUri: `http://mu.semte.ch/services/ldes-time-fragmenter/versioned/${uuid()}`,
      });
    }
    if (ids.length === 0) {
      itemsLeft = false;
    } else {
      await addVersionedUris(ids);
    }
  }
  console.log('generated versioned uris');
}

async function addVersionedUris(ids) {
  const triples = ids.map((id) => {
    return `${sparqlEscapeUri(id.s)} ext:versionedUri ${sparqlEscapeUri(id.versionedUri)} .`;
  });
  const query = `
    PREFIX ext: <http://mu.semte.ch/vocabularies/ext/>
    INSERT DATA {
      GRAPH <http://mu.semte.ch/graphs/ldes-initializer> {
        ${triples.join('\n')}
      }
    }
  `;
  console.log(`inserted ${ids.length} versioned uris`);
  await updateSudo(query, {}, connectionOptions);
}

async function cleanupVersionedUris() {
  await updateSudo(
    'DROP SILENT GRAPH <http://mu.semte.ch/graphs/ldes-initializer>',
    {},
    connectionOptions,
  );
  console.log('cleaned up versioned uris');
}

// countMatchesForType, for the instances of a kind that got a versioned uri
async function countMatchesForType(member, prefixes) {
  const res = await querySudo(
    `${prefixes}
    PREFIX ext: <http://mu.semte.ch/vocabularies/ext/>
    SELECT (COUNT(DISTINCT ?s) as ?count) WHERE {
      GRAPH ${sparqlEscapeUri(SOURCE_GRAPH)} {
        ${member.where}
      }
      GRAPH <http://mu.semte.ch/graphs/ldes-initializer> {
        ?s ext:versionedUri ?versionedS .
      }
    }`,
    {},
    connectionOptions,
  );
  return parseInt(res.results.bindings[0].count.value);
}

// writeInitialStateForStreamAndType, for the instances of a kind that got a versioned uri, with the properties of the
// kind (its shape) instead of all of them
async function writeInitialStateForStreamAndType(
  ldesStream,
  member,
  prefixes,
  checkpointName,
) {
  console.log(`[${ldesStream}]  writing initial state for ${member.where}`);

  let offset = 0;
  const count = await countMatchesForType(member, prefixes);

  const now = sparqlEscapeDateTime(new Date().toISOString());
  while (offset < count) {
    const query = `${prefixes}
      PREFIX ext: <http://mu.semte.ch/vocabularies/ext/>

      CONSTRUCT {
        <${streamIri(ldesStream).value}> <https://w3id.org/tree#member> ?versionedS .
        ?versionedS ?p ?o .
        ?versionedS <http://purl.org/dc/terms/isVersionOf> ?s .
        ?versionedS <http://www.w3.org/ns/prov#generatedAtTime> ${now} .
      } WHERE {
        { SELECT DISTINCT ?s ?versionedS WHERE {
          GRAPH ${sparqlEscapeUri(SOURCE_GRAPH)} {
            ${member.where}
          }
          GRAPH <http://mu.semte.ch/graphs/ldes-initializer> { ?s ext:versionedUri ?versionedS . }
        } ORDER BY ?s OFFSET ${offset} LIMIT ${limit}  }

        GRAPH ${sparqlEscapeUri(SOURCE_GRAPH)} {
          VALUES ?p { ${member.properties.join(' ')} }
          ?s ?p ?o .
          FILTER (!isBlank(?o))
        }
      }`;
    console.log(query);
    const res = await querySudo(query, {}, connectionOptions);
    const quads = res.results.bindings.map((binding) =>
      DataFactory.quad(
        DataFactory.namedNode(binding.s.value),
        DataFactory.namedNode(binding.p.value),
        toTerm(binding.o),
      ),
    );

    await writeToCurrentFile(
      ldesStream,
      (await toNTriples([], quads)).join('\n'),
      checkpointName,
    );

    const written = Math.min(count, offset + limit);
    console.log(
      `[${ldesStream}]  wrote ${written}/${count} instances for ${member.where} (${(
        (written / count) *
        100
      ).toFixed(2)}%)`,
    );
    offset += limit;
  }
  console.log(
    `[${ldesStream}]  done writing initial state for ${member.where}`,
  );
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
