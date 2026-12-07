# Changelog

## Unreleased

### LDES feed per bestuurseenheid

One LDES feed per bestuurseenheid, `<BASE_URL><name>`, with its zittingen, agendapunten, behandelingen, stemmingen,
documents, besluiten and artikels.

- the feed is described in `config/feed.js` (can be mounted)
- the feed holds what is in the triplestore: no filtering on completeness or publicity, only the properties of the
  shapes are kept
- every instance is a member of its own, with a versioned IRI. A link points to the canonical IRI, never to a version
- a job publishes on the feed of its bestuurseenheid (`dct:subject`). An instance whose path leads to another
  `besluit:Bestuurseenheid` (the first of a list that can be followed) is not published
- an instance that loses its type gets a tombstone on the feeds it was published on
- blank nodes are never published
- the last page of every feed is kept in the triplestore; a feed whose pages are gone is not restarted at page 1
- uses the released `@lblod/ldes-producer` 0.9.0

#### What's left

- generate a feed again (checkpoint) from its recorded last page
- tombstones when a feed is generated again
