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
2. Every subject in those files that is an instance (see the feed file) and has a path to the job's bestuurseenheid
   is published again on the feed of that bestuurseenheid. It is written with ldes-producer, which versions it.
3. A subject that loses one of the `tombstoneTypes` in `to-remove-triples.ttl` gets a tombstone on the feed of the
   job's bestuurseenheid, whether a version of it was published or not: clients ignore a tombstone of something they
   don't have.

Blank nodes are never published: they can't be linked to from another member, and LDES clients can't handle them.

## Purging the history of a feed (checkpoint)

When something was published that should have stayed private, an admin can purge the history of the feed of a
bestuurseenheid. It does what LMB does by hand (option B of "What to do in case inadvertently published data"), with
a checkpoint as [ldes-delta-pusher](https://github.com/redpencilio/ldes-delta-pusher-service) writes it: its
checkpoint functions are ported in `lib/checkpoint.js`. The checkpoint is the current state of the triplestore:

1. remove the leaked data from the triplestore, e.g. with the `cleanup-sensitive-data` job
2. run the `ldes-checkpoint` job for the bestuurseenheid

This doesn't undo anything that clients did with what they already read.

It is a task with operation `http://lblod.data.gift/id/jobs/concept/TaskOperation/ldes-checkpoint`, of a job with
the bestuurseenheid as its `dct:subject`, like a `gen-ldes` task. In the job-controller config of the app, e.g.:

```json
"http://lblod.data.gift/id/jobs/concept/JobOperation/ldes-checkpoint": {
  "tasksConfiguration": [
    {
      "currentOperation": null,
      "nextOperation": "http://lblod.data.gift/id/jobs/concept/TaskOperation/ldes-checkpoint",
      "nextIndex": "0"
    }
  ]
}
```

With page 42 the last page of the feed:

1. The feed is paused: nothing is written to any feed until the task is done. `gen-ldes` tasks wait.
2. Page 42 is closed with a link to a new, empty page 43. New data goes to 43.
3. The checkpoint is written to `<DATA_FOLDER>/<name>/checkpoints/<checkpoint>/1.ttl`, `2.ttl`, ..., with the time as
   its name (e.g. `2025-04-21T14-41-00`), as ldes-delta-pusher does: every instance of a kind in `config/feed.js` of
   which a path leads to the bestuurseenheid gets a versioned uri in the graph
   `http://mu.semte.ch/graphs/ldes-initializer` (`generateVersionedUris`), then the instances of each kind are written
   with the properties of the kind, `INITIAL_STATE_LIMIT` at a time (`writeInitialStateForStreamAndType`).
4. Every instance on the pages that are purged (1 to 42 and the earlier checkpoints) that is not in the checkpoint (not
   in the triplestore anymore) gets a tombstone in the checkpoint, with its types as `as:formerType`.
5. The last page of the checkpoint points to page 43. `<name>/checkpoints.ttl` lists only this checkpoint.
6. Pages 1 and 42 lose their members and only point to the first page of the checkpoint. Pages 2 to 41 and the earlier
   checkpoints of the feed are removed.

A feed with only a page 1, or none, gets an empty page 1 and a page 2 first, as ldes-delta-pusher starts a feed.

A client that reads the feed from page 1 reads the checkpoint and goes on with page 43. A client that was at page 42
reads it again, reads the checkpoint (the instances it has already, and the tombstones) and goes on with page 43. A
client that was further behind finds its page gone: it has to start again from page 1.

The pages of the checkpoints don't count when ldes-producer looks for the last page of the feed, as ldes-delta-pusher
skips `checkpoints/`.

When the task fails before step 6, the checkpoint is removed and the feed is valid: page 42 links to page 43. Only one
checkpoint of a feed is written at a time.

## Feed

The feed is described in `config/feed.js`. Mount your own file on `/config/feed.js` to change it. It exports:

- `prefixes` (optional): the prefixes of its queries
- `members`: the kinds of instances, each `{ where, paths, properties }`
  - `where`: what makes `?s` an instance, e.g. `?s a besluit:Zitting .`
  - `paths`: property paths from `?s` to its `besluit:Bestuurseenheid`. An instance is published when one of them
    leads to the job's bestuurseenheid. The instance must be in `SOURCE_GRAPH`, its path can run through any graph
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
- `MAX_PAGE_SIZE_BYTES` (`10000000`): the size of a page of a checkpoint, as in ldes-delta-pusher
- `INITIAL_STATE_LIMIT` (`10000`): the instances of a kind written to a checkpoint per query, as in ldes-delta-pusher

## Tests

`npm test`

A test is a file with the same name in `test/examples/new-insert` (the harvested data, loaded in an in-memory triplestore) and/or `test/examples/to-remove`, and the expected first page of the feeds of `bestuurseenheid/<case>` (and `<case>-*`) in `test/examples/output`. Add it to `CASES` in `test/feed.test.js`.

`test/checkpoint.test.js` follows a feed from page 1 (or from page C) the way a client does, after a checkpoint.
