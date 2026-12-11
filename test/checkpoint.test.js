import { existsSync } from 'fs';
import { readFile, readdir } from 'fs/promises';
import path from 'path';
import { Parser } from 'n3';
import { load, updateSudo } from './triplestore';
import { loadFeed } from '../lib/feed';
import { generateFeed, addTombstones } from '../lib/pipeline-generating-ldes';
import { writeCheckpoint } from '../lib/checkpoint';
import { config, feedFolder } from '../lib/ldes';
import { SOURCE_GRAPH } from '../constants';

const DATA = process.env.DATA_FOLDER;
const TREE = 'https://w3id.org/tree#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const TOMBSTONE = 'https://www.w3.org/ns/activitystreams#Tombstone';
const FORMER_TYPE = 'https://www.w3.org/ns/activitystreams#formerType';
const IS_VERSION_OF = 'http://purl.org/dc/terms/isVersionOf';
const TITLE = 'http://purl.org/dc/terms/title';
const AGENDAPUNT = 'http://data.vlaanderen.be/ns/besluit#Agendapunt';
const BEHANDELT = 'http://data.vlaanderen.be/ns/besluit#behandelt';

const PREFIXES = `
@prefix besluit: <http://data.vlaanderen.be/ns/besluit#> .
@prefix mandaat: <http://data.vlaanderen.be/ns/mandaat#> .
@prefix dct: <http://purl.org/dc/terms/> .
@prefix ex: <http://ex.org/> .
`;

// a zitting of the bestuurseenheid <name> with agendapunten 1 to n
function data(name, n) {
  const agendapunten = Array.from({ length: n }, (_, i) => i + 1);
  return `${PREFIXES}
  ex:orgaan-${name} besluit:bestuurt <http://ex.org/bestuurseenheid/${name}> .
  ex:orgaan-in-tijd-${name} mandaat:isTijdspecialisatieVan ex:orgaan-${name} .
  ex:zitting-${name} a besluit:Zitting ;
    besluit:isGehoudenDoor ex:orgaan-in-tijd-${name} ;
    besluit:behandelt ${agendapunten.map((i) => `ex:agendapunt-${name}-${i}`).join(', ')} .
  ${agendapunten
    .map(
      (i) =>
        `ex:agendapunt-${name}-${i} a besluit:Agendapunt ; dct:title "Punt ${i}" .`,
    )
    .join('\n  ')}
  `;
}

const ex = (local) => `http://ex.org/${local}`;

let feed;
beforeAll(async () => {
  feed = await loadFeed();
});

const pageSize = config.pageResourcesCount;
beforeEach(() => {
  config.pageResourcesCount = 2;
});
afterEach(() => {
  config.pageResourcesCount = pageSize;
});

async function publish(name, subjects) {
  await generateFeed(feed, ex(`bestuurseenheid/${name}`), new Set(subjects));
}

function checkpoint(name) {
  return writeCheckpoint(feed, ex(`bestuurseenheid/${name}`), name);
}

// the instance is removed from the triplestore and gets a tombstone on the feed, as a harvesting job does
async function remove(name, subject) {
  await updateSudo(
    `DELETE WHERE { GRAPH <${SOURCE_GRAPH}> { <${subject}> ?p ?o } }`,
  );
  await addTombstones(feed, ex(`bestuurseenheid/${name}`), [
    { subject, rdfType: AGENDAPUNT },
  ]);
}

async function retitle(name, subject, from, to) {
  await updateSudo(`
    DELETE DATA { GRAPH <${SOURCE_GRAPH}> { <${subject}> <${TITLE}> "${from}" } } ;
    INSERT DATA { GRAPH <${SOURCE_GRAPH}> { <${subject}> <${TITLE}> "${to}" } }`);
  await publish(name, [subject]);
}

const members = (quads) =>
  quads.filter((q) => q.predicate.value === `${TREE}member`);

// the pages in the folder, without the pages of its checkpoints
async function pages(folder) {
  if (!existsSync(folder)) return [];
  return (await readdir(folder, { recursive: true }))
    .filter((file) => !file.startsWith('checkpoints/'))
    .filter((file) => /^\d+\.ttl$/.test(path.basename(file)))
    .sort((a, b) => parseInt(a) - parseInt(b));
}

async function parsePage(file) {
  return new Parser({ baseIRI: `file://${file}` }).parse(
    await readFile(file, 'utf-8'),
  );
}

// Reads the feed as a client does, from the page in file: every version replaces its instance, a tombstone removes it.
// Returns the state (instance -> predicate -> values), the pages read and the tombstones read.
async function follow(file) {
  const state = new Map();
  const read = [];
  const tombstones = new Map();
  while (file) {
    read.push(path.relative(DATA, file));
    const quads = await parsePage(file);
    const members = quads
      .filter((q) => q.predicate.value === `${TREE}member`)
      .map((q) => q.object.value);
    for (const member of members) {
      const own = quads.filter((q) => q.subject.value === member);
      const instance = own.find((q) => q.predicate.value === IS_VERSION_OF)
        .object.value;
      if (
        own.some(
          (q) => q.predicate.value === RDF_TYPE && q.object.value === TOMBSTONE,
        )
      ) {
        state.delete(instance);
        tombstones.set(
          instance,
          own
            .filter((q) => q.predicate.value === FORMER_TYPE)
            .map((q) => q.object.value),
        );
        continue;
      }
      const properties = new Map();
      for (const q of own) {
        if (!properties.has(q.predicate.value))
          properties.set(q.predicate.value, []);
        properties.get(q.predicate.value).push(q.object.value);
      }
      state.set(instance, properties);
    }
    // the relation of this page itself, as a client follows it
    const self = `file://${file.replace(/\.ttl$/, '')}`;
    const own = quads.find(
      (q) =>
        q.subject.value === self && q.predicate.value === `${TREE}relation`,
    );
    const next =
      own &&
      quads.find(
        (q) =>
          q.subject.value === own.object.value &&
          q.predicate.value === `${TREE}node`,
      );
    file = next ? `${new URL(next.object.value).pathname}.ttl` : null;
    if (file && read.includes(path.relative(DATA, file)))
      throw new Error('loop');
  }
  return { state, read, tombstones };
}

function titles(state) {
  return Object.fromEntries(
    [...state]
      .filter(([, p]) => p.has(TITLE))
      .map(([s, p]) => [s, p.get(TITLE)[0]]),
  );
}

test('the history of the feed is purged as LMB does, from the triplestore', async () => {
  load(
    data('cp1', 5) +
      `ex:zitting-cp1 besluit:behandelt ex:geheim .
    ex:geheim a besluit:Agendapunt ; dct:title "GEHEIM" .`,
  );
  await publish('cp1', [
    ex('zitting-cp1'),
    ex('geheim'),
    ...[1, 2, 3, 4, 5].map((i) => ex(`agendapunt-cp1-${i}`)),
  ]);
  // the leak is removed from the triplestore only, as the cleanup-sensitive-data job does: nothing on the feed
  await updateSudo(
    `DELETE WHERE { GRAPH <${SOURCE_GRAPH}> { <${ex('geheim')}> ?p ?o } }`,
  );
  await updateSudo(
    `DELETE WHERE { GRAPH <${SOURCE_GRAPH}> { ?s <${BEHANDELT}> <${ex('geheim')}> } }`,
  );
  // a title changed in the triplestore, without a new version on the feed; an agendapunt was removed with a tombstone
  await updateSudo(`
    DELETE DATA { GRAPH <${SOURCE_GRAPH}> { <${ex('agendapunt-cp1-1')}> <${TITLE}> "Punt 1" } } ;
    INSERT DATA { GRAPH <${SOURCE_GRAPH}> { <${ex('agendapunt-cp1-1')}> <${TITLE}> "Punt 1 (nieuw)" } }`);
  await remove('cp1', ex('agendapunt-cp1-5'));
  const feedDir = path.join(DATA, 'cp1');
  const before = await pages(feedDir);
  const cutPage = parseInt(before.at(-1));
  expect(cutPage).toBeGreaterThan(3);
  const lastPage = cutPage + 1;

  const result = await checkpoint('cp1');
  expect(result).toEqual({
    checkpoint: '2026-01-01T00-00-00',
    cutPage,
    lastPage,
  });

  // pages 2 to 41 are gone, 42 is kept, 43 is the new last page
  expect(await pages(feedDir)).toEqual([
    '1.ttl',
    `${cutPage}.ttl`,
    `${lastPage}.ttl`,
  ]);
  const checkpointDir = path.join(feedDir, 'checkpoints', result.checkpoint);
  expect(await readdir(path.join(feedDir, 'checkpoints'))).toEqual([
    result.checkpoint,
  ]);
  const checkpointPages = await pages(checkpointDir);
  expect(checkpointPages.length).toBeGreaterThan(1);

  // listed as ldes-delta-pusher does
  const list = await parsePage(path.join(feedDir, 'checkpoints.ttl'));
  expect(
    list.map((q) => [q.subject.value, q.predicate.value, q.object.value]),
  ).toEqual([
    [
      'http://example.org/ldes/cp1',
      'http://mu.semte.ch/vocabularies/ext/ldesCheckpoint',
      `file://${checkpointDir}/1`,
    ],
    [
      `file://${checkpointDir}/1`,
      'http://purl.org/dc/terms/modified',
      '2026-01-01T00:00:00.000Z',
    ],
  ]);

  // pages 1 and 42 have no members and only point to the first page of the checkpoint, 43 is empty
  for (const page of ['1.ttl', `${cutPage}.ttl`]) {
    const quads = await parsePage(path.join(feedDir, page));
    expect(members(quads)).toEqual([]);
    expect(
      quads
        .filter((q) => q.predicate.value === `${TREE}node`)
        .map((q) => new URL(q.object.value).pathname),
    ).toEqual([path.join(checkpointDir, '1')]);
  }
  expect(
    members(await parsePage(path.join(feedDir, `${lastPage}.ttl`))),
  ).toEqual([]);

  // the leaked title is nowhere in the feed anymore
  for (const page of await readdir(feedDir, { recursive: true })) {
    if (!page.endsWith('.ttl')) continue;
    expect(await readFile(path.join(feedDir, page), 'utf-8')).not.toContain(
      'GEHEIM',
    );
  }

  // a client that starts at page 1 reads the checkpoint, then page L: the state of the triplestore
  const fromStart = await follow(path.join(feedDir, '1.ttl'));
  expect(fromStart.read).toEqual([
    'cp1/1.ttl',
    ...checkpointPages.map((p) => `cp1/checkpoints/${result.checkpoint}/${p}`),
    `cp1/${lastPage}.ttl`,
  ]);
  expect(titles(fromStart.state)).toEqual({
    [ex('agendapunt-cp1-1')]: 'Punt 1 (nieuw)',
    ...Object.fromEntries(
      [2, 3, 4].map((i) => [ex(`agendapunt-cp1-${i}`), `Punt ${i}`]),
    ),
  });
  expect(fromStart.state.size).toBe(5);
  expect(fromStart.state.get(ex('zitting-cp1')).get(BEHANDELT)).not.toContain(
    ex('geheim'),
  );
  // the instances that were on the feed but are not in the triplestore anymore get a tombstone in the checkpoint
  expect(fromStart.tombstones).toEqual(
    new Map([
      [ex('agendapunt-cp1-5'), [AGENDAPUNT]],
      [ex('geheim'), [AGENDAPUNT]],
    ]),
  );

  // a client that was at page 42 reads it again, then the checkpoint with the tombstones, then 43
  const fromCut = await follow(path.join(feedDir, `${cutPage}.ttl`));
  expect(fromCut.read.at(-1)).toBe(`cp1/${lastPage}.ttl`);
  expect([...fromCut.tombstones.keys()].sort()).toEqual(
    [ex('agendapunt-cp1-5'), ex('geheim')].sort(),
  );

  // the pages of the checkpoint don't count as pages of the feed: new members go to page 43
  expect(config.cache.getLastPage(feedFolder('cp1'), true)).toBe(lastPage);
  await publish('cp1', [ex('agendapunt-cp1-2')]);
  expect(
    members(await parsePage(path.join(feedDir, `${lastPage}.ttl`))),
  ).toHaveLength(1);
  expect(await pages(feedDir)).toEqual([
    '1.ttl',
    `${cutPage}.ttl`,
    `${lastPage}.ttl`,
  ]);
});

test('the feed is paused while the checkpoint is written', async () => {
  load(data('cp2', 3));
  await publish('cp2', [
    ex('zitting-cp2'),
    ...[1, 2, 3].map((i) => ex(`agendapunt-cp2-${i}`)),
  ]);
  const feedDir = path.join(DATA, 'cp2');
  expect(await pages(feedDir)).toEqual(['1.ttl', '2.ttl']);

  await updateSudo(`INSERT DATA { GRAPH <${SOURCE_GRAPH}> {
    <${ex('zitting-cp2')}> <${BEHANDELT}> <${ex('agendapunt-cp2-4')}> .
    <${ex('agendapunt-cp2-4')}> a <${AGENDAPUNT}> ; <${TITLE}> "Punt 4" .
  } }`);
  const [result] = await Promise.all([
    checkpoint('cp2'),
    publish('cp2', [ex('agendapunt-cp2-4')]),
    publish('cp2', [ex('agendapunt-cp2-1')]),
  ]);
  expect(result).toMatchObject({ cutPage: 2, lastPage: 3 });

  // the members written meanwhile come after the purge, on the new last page
  expect(members(await parsePage(path.join(feedDir, '3.ttl')))).toHaveLength(2);
  const fromStart = await follow(path.join(feedDir, '1.ttl'));
  expect(Object.keys(titles(fromStart.state)).sort()).toEqual(
    [1, 2, 3, 4].map((i) => ex(`agendapunt-cp2-${i}`)),
  );
});

test('a second checkpoint removes the first one', async () => {
  load(data('cp3', 3));
  await publish('cp3', [
    ex('zitting-cp3'),
    ...[1, 2, 3].map((i) => ex(`agendapunt-cp3-${i}`)),
  ]);
  const first = await checkpoint('cp3');
  await retitle('cp3', ex('agendapunt-cp3-1'), 'Punt 1', 'Punt 1 (nieuw)');
  await remove('cp3', ex('agendapunt-cp3-3'));
  jest.setSystemTime(new Date('2026-01-01T00:00:01.000Z'));
  const second = await checkpoint('cp3');

  expect(second.checkpoint).not.toBe(first.checkpoint);
  expect(second.cutPage).toBe(first.lastPage);
  expect(second.lastPage).toBe(first.lastPage + 1);
  expect(await readdir(path.join(DATA, 'cp3', 'checkpoints'))).toEqual([
    second.checkpoint,
  ]);
  expect(await pages(path.join(DATA, 'cp3'))).toEqual([
    '1.ttl',
    `${second.cutPage}.ttl`,
    `${second.lastPage}.ttl`,
  ]);

  const { state, read } = await follow(path.join(DATA, 'cp3', '1.ttl'));
  expect(read[1]).toBe(`cp3/checkpoints/${second.checkpoint}/1.ttl`);
  expect(titles(state)).toEqual({
    [ex('agendapunt-cp3-1')]: 'Punt 1 (nieuw)',
    [ex('agendapunt-cp3-2')]: 'Punt 2',
  });
});

test('a feed without pages gets an empty page 1 and a last page, as ldes-delta-pusher starts a feed', async () => {
  load(data('cp4', 5));
  const result = await checkpoint('cp4');
  expect(result).toMatchObject({ cutPage: 2, lastPage: 3 });
  expect(await pages(path.join(DATA, 'cp4'))).toEqual([
    '1.ttl',
    '2.ttl',
    '3.ttl',
  ]);
  const { state, read } = await follow(path.join(DATA, 'cp4', '1.ttl'));
  const checkpointPages = await pages(
    path.join(DATA, 'cp4', 'checkpoints', result.checkpoint),
  );
  expect(checkpointPages.length).toBeGreaterThan(1);
  expect(read).toEqual([
    'cp4/1.ttl',
    ...checkpointPages.map((p) => `cp4/checkpoints/${result.checkpoint}/${p}`),
    'cp4/3.ttl',
  ]);
  expect(state.size).toBe(6);

  // the checkpoint has more pages than the feed: they don't count as pages of the feed
  expect(config.cache.getLastPage(feedFolder('cp4'), true)).toBe(3);
});

test('only one checkpoint of a feed at a time', async () => {
  load(data('cp5', 1));
  await publish('cp5', [ex('zitting-cp5'), ex('agendapunt-cp5-1')]);
  const results = await Promise.allSettled([
    checkpoint('cp5'),
    checkpoint('cp5'),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([
    'fulfilled',
    'rejected',
  ]);
});

test('a checkpoint only has the instances of its bestuurseenheid', async () => {
  load(data('cp6', 2) + data('cp7', 3));
  await checkpoint('cp7');
  jest.setSystemTime(new Date('2026-01-01T00:00:02.000Z'));
  const result = await checkpoint('cp6');
  const { state } = await follow(path.join(DATA, 'cp6', '1.ttl'));
  expect(result).toMatchObject({ cutPage: 2, lastPage: 3 });
  expect([...state.keys()].sort()).toEqual(
    [ex('agendapunt-cp6-1'), ex('agendapunt-cp6-2'), ex('zitting-cp6')].sort(),
  );
});
