# Changelog

## Unreleased

### Purge the history of a feed

A task `ldes-checkpoint` purges the history of the feed of the job's bestuurseenheid and restarts it from a checkpoint,
based on the checkpoint of ldes-delta-pusher.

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
