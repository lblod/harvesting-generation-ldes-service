# Changelog

## Unreleased

### LDES feed of the harvested data

One LDES feed per bestuur, `<BASE_URL><unit>`, with its zittingen, agendapunten, behandelingen, stemmingen, documents,
besluiten and artikels.

#### How it works

- the feed is described in `config/feed.js` (can be mounted)
- only what hangs on a public agendapunt of a zitting with an orgaan is published
- every resource is a member of its own, versioned on its own (`dct:isVersionOf`). A link points to the original IRI
  of a resource, never to a version, so two versions never share a subject and every version is a `tree:member`
- a resource is published again when it changes, also when its parent didn't
- a resource that loses its type gets a tombstone, like the tombstone-service does
- blank nodes are never published
- uses the released `@lblod/ldes-producer` 0.9.0, no changes to the library are needed

#### What's left

- update the shacl profile for the filter step (just a config change in the harvester)
- add an enrichment step to fill in what publishers leave out (to run before the filter step)
- data cleanup
