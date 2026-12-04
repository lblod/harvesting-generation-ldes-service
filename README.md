# harvesting-generation-ldes-service

Publishes the harvested data as [LDES](https://semiceu.github.io/LinkedDataEventStreams/) feeds with
[ldes-producer](https://github.com/lblod/ldes-producer). Runs as the `gen-ldes` task of a harvesting job.

Each administrative unit gets one feed, `<BASE_URL><unit>`, with its zittingen, agendapunten, behandelingen,
stemmingen, documents, besluiten and artikels. Only what hangs on a public agendapunt of a zitting with an orgaan is
published.

Every resource is a member of its own. In the feed:

- a resource is only ever described by its version: `<version> dct:isVersionOf <resource> ; prov:generatedAtTime ...`,
  and every version is a `tree:member` of the stream
- a link always points to the original IRI of a resource, never to a version. Join on `dct:isVersionOf` to follow it

A link can point to a resource that is not (yet) in the feed, e.g. a besluit published before its artikels, or a
stemming that is not complete enough to be published.

## How it works

The service depends on the [harvesting-diff-service](https://github.com/lblod/harvesting-diff-service), which runs
earlier in the harvester pipeline. When a `gen-ldes` task is scheduled:

1. It takes the diff files of the job, written by the diff service: `new-insert-triples.ttl` and
   `to-remove-triples.ttl` (or their `.gz`).
2. Every subject in those files that is a member (see the feed file) is published again: its properties are read from
   the triplestore (`SOURCE_GRAPH`) and written to the feed with ldes-producer, which versions it.
3. A subject that loses one of the `tombstoneTypes` in `to-remove-triples.ttl` gets a tombstone.

Blank nodes are never published.

## Feed

The feed is described in `config/feed.js`. Mount your own file on `/config/feed.js` to change it. It exports:

- `prefixes` (optional): the prefixes of its queries
- `members`: the kinds of members, each `{ where, properties, objectFilters }`
  - `where`: the SPARQL patterns a member `?s` matches, e.g. `?s a besluit:Zitting ; besluit:isGehoudenDoor [] .`
  - `properties`: the properties of `?s` that are published
  - `objectFilters` (optional): `{ property: pattern }`, the property is only published for the objects `?o` that
    match the pattern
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

A test is a file with the same name in `test/examples/new-insert` (the harvested data, loaded in an in-memory triplestore) and/or `test/examples/to-remove`, and the expected first page of the feed in `test/examples/output`. Add it to `CASES` in `test/feed.test.js`.
