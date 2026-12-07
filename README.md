# harvesting-generation-ldes-service

Publishes the harvested data as [LDES](https://semiceu.github.io/LinkedDataEventStreams/) feeds with
[ldes-producer](https://github.com/lblod/ldes-producer). Runs as the `gen-ldes` task of a harvesting job.

Each bestuurseenheid gets one feed, `<BASE_URL><name>`, where `<name>` is its `mu:uuid` (or the end of its IRI). A
harvesting job publishes on the feed of its bestuurseenheid (the `dct:subject` of the job). It holds its zittingen, agendapunten, behandelingen, stemmingen, documents, besluiten and artikels.

The feed holds what is in the triplestore (`SOURCE_GRAPH`) and nothing else: no filtering on completeness or
publicity, only the properties outside of the shape are left out. In the feed:

- every instance is a member of its own, whatever its type, with a versioned IRI:
  `<version> dct:isVersionOf <instance> ; prov:generatedAtTime ...`, and every version is a `tree:member`
- a link always points to the canonical IRI of an instance, never to a version. Join on `dct:isVersionOf` to follow it

A link can point to an instance that is not (yet) in the feed, e.g. a besluit published before its artikels.

## How it works

The service depends on the [harvesting-diff-service](https://github.com/lblod/harvesting-diff-service), which runs
earlier in the harvester pipeline. When a `gen-ldes` task is scheduled:

1. It takes the diff files of the job, written by the diff service: `new-insert-triples.ttl` and
   `to-remove-triples.ttl` (or their `.gz`).
2. Every subject in those files that is an instance (see the feed file) is published again on the feed of the job's
   bestuurseenheid, unless its path leads to another bestuurseenheid. It is written with ldes-producer, which versions
   it.
3. A subject that loses one of the `tombstoneTypes` in `to-remove-triples.ttl` gets a tombstone on every feed a
   version of it is on (found in the pages on disk).

Blank nodes are never published: they can't be linked to from another member.

### Last page

After every write, the last page of the feed is kept in the triplestore (`DEFAULT_GRAPH`):
`<stream> ext:ldesLastPage 42`. The feed itself can be generated again, but its clients are on that page, so it must
keep existing. When the pages of a feed are gone (or fewer than recorded), the task fails instead of starting the feed
again at page 1. Generating a feed again (a checkpoint) starts from the recorded page.

## Feed

The feed is described in `config/feed.js`. Mount your own file on `/config/feed.js` to change it. It exports:

- `prefixes` (optional): the prefixes of its queries
- `members`: the kinds of instances, each `{ where, paths, properties }`
  - `where`: what makes `?s` an instance, e.g. `?s a besluit:Zitting .`
  - `paths`: property paths from `?s` to its `besluit:Bestuurseenheid`, most reliable first. The first one that can be
    followed must lead to the job's bestuurseenheid, so an instance of another bestuurseenheid is never published on
    this feed. When no path can be followed (the data doesn't link to a bestuurseenheid), the instance is published
  - `properties`: the properties of `?s` that are published, the ones of its shape
- `tombstoneTypes` (optional): a subject that loses one of these types gets a tombstone

The service doesn't start when the feed file is not valid.

## Usage

```yml
harvest_gen_ldes:
  image: lblod/harvesting-generation-ldes-service
  environment:
    BASE_URL: 'http://localhost/ldes/'
  volumes:
    - ./data/files:/share
    - ./data/ldes:/data
    - ./config/ldes/feed.js:/config/feed.js # optional
```

Environment variables, besides the [ldes-producer ones](https://github.com/lblod/ldes-producer#configuration):

- `HIGH_LOAD_DATABASE_ENDPOINT` (`http://database:8890/sparql`)
- `DEFAULT_GRAPH` (`http://mu.semte.ch/graphs/harvesting`): the jobs and their files
- `SOURCE_GRAPH` (`http://mu.semte.ch/graphs/public`): the published data
- `BATCH_SIZE` (`10`)
- `FEED_CONFIG_FILE` (`/config/feed.js`): the feed file

## Tests

`npm test`

A test is a file with the same name in `test/examples/new-insert` (the harvested data, loaded in an in-memory triplestore) and/or `test/examples/to-remove`, and the expected first page of the feeds of `bestuurseenheid/<case>` (and `<case>-*`) in `test/examples/output`. Add it to `CASES` in `test/feed.test.js`.
