import { existsSync } from 'fs';
import { readFile, readdir } from 'fs/promises';
import { TurtleDoc } from '@nbittich/tortank-wasm';
import { load } from './triplestore';
import { readDiffFile } from '../lib/graph';
import { loadFeed } from '../lib/feed';
import { generateFeed, addTombstones } from '../lib/pipeline-generating-ldes';

// test/examples/new-insert/<case>.ttl  the harvested data, also in the triplestore
// test/examples/to-remove/<case>.ttl   the removed triples
// test/examples/output/<case>.ttl      the expected first page of the feed of the job's bestuurseenheid/<case>
const EXAMPLES = 'test/examples';
const WELL_KNOWN_PREFIX = 'http://data.lblod.info/.well-known/genid#';

const CASES = [
  ['0001', 'every instance is a member of its own'],
  ['0002', 'nothing is left out but the properties not in the shape'],
  ['0003', 'an instance of another bestuurseenheid is not published'],
  ['0004', 'a besluit without behandeling is found through its orgaan'],
  ['0005', 'a published instance that loses its type gets a tombstone'],
  ['0006', 'the first path that can be followed decides'],
  ['0007', 'an instance without a path is published on the feed of the job'],
];

test.each(CASES)('%s: %s', async (name) => {
  const inserted = `${EXAMPLES}/new-insert/${name}.ttl`;
  const removed = `${EXAMPLES}/to-remove/${name}.ttl`;
  const subjects = existsSync(inserted)
    ? (await readDiffFile(inserted)).subjects
    : new Set();
  const removedTypes = existsSync(removed)
    ? (await readDiffFile(removed)).types
    : [];
  load(existsSync(inserted) ? await readFile(inserted, 'utf-8') : '');

  const feed = await loadFeed();
  const unit = `http://ex.org/bestuurseenheid/${name}`;
  await generateFeed(feed, unit, subjects);
  await addTombstones(feed, removedTypes);

  const actual = parse(await readPages(name));
  const expected = parse(
    await readFile(`${EXAMPLES}/output/${name}.ttl`, 'utf-8'),
  );
  expect(difference(actual, expected)).toBe('');
  expect(difference(expected, actual)).toBe('');
});

// the first page of the feed <name>, and of the feeds <name>-*
async function readPages(name) {
  let pages = '';
  for (const feed of await readdir(process.env.DATA_FOLDER)) {
    if (feed !== name && !feed.startsWith(`${name}-`)) continue;
    const stream = `${process.env.BASE_URL}${feed}`;
    const page = `${process.env.DATA_FOLDER}/${feed}/1.ttl`;
    pages += (await readFile(page, 'utf-8')).replaceAll('<./', `<${stream}/`);
  }
  return pages;
}

function parse(ttl) {
  let n = 1;
  return TurtleDoc.parse(ttl, WELL_KNOWN_PREFIX, () => `${n++}`);
}

function difference(a, b) {
  const triples = a.difference(b);
  return triples.isEmpty() ? '' : triples.toString();
}
