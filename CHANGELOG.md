# Changelog

## Unreleased

### Purge the history of a feed

A task `ldes-checkpoint` purges the history of the feed of the job's bestuurseenheid as LMB does (option B), with a
checkpoint as ldes-delta-pusher writes it.

- the feed is paused while the task runs
- the checkpoint (the state of the triplestore) is written to `<DATA_FOLDER>/<name>/checkpoints/<checkpoint>/` and
  listed in `<name>/checkpoints.ttl`; its last page points to the last page L of the feed
- page L loses its members, page 1 points to the checkpoint, pages 2 to L-1 and earlier checkpoints are removed
- the pages of the checkpoints don't count as pages of the feed

### LDES feed per bestuurseenheid

One LDES feed per bestuurseenheid, `<BASE_URL><name>`, with its zittingen, agendapunten, behandelingen, stemmingen,
documents, besluiten and artikels.

- the feed is described in `config/feed.js` (can be mounted)
- the feed holds what is in the triplestore: no filtering on completeness or publicity, only the properties of the
  shapes are kept
- every instance is a member of its own, with a versioned IRI. A link points to the canonical IRI, never to a version
- a job publishes on the feed of its bestuurseenheid (`dct:subject`) the instances with a path to it
- an instance that loses its type gets a tombstone on the feed of the job, published before or not
- blank nodes are never published
- uses the released `@lblod/ldes-producer` 0.9.0
