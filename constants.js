export const TASK_GENERATING_LDES =
  'http://lblod.data.gift/id/jobs/concept/TaskOperation/gen-ldes';
// clears the history of the feed of the job's bestuurseenheid and restarts it from a checkpoint
export const TASK_CHECKPOINT_LDES =
  'http://lblod.data.gift/id/jobs/concept/TaskOperation/ldes-checkpoint';
export const TASK_OPERATIONS = [TASK_GENERATING_LDES, TASK_CHECKPOINT_LDES];

export const STATUS_BUSY =
  'http://redpencil.data.gift/id/concept/JobStatus/busy';
export const STATUS_SCHEDULED =
  'http://redpencil.data.gift/id/concept/JobStatus/scheduled';
export const STATUS_SUCCESS =
  'http://redpencil.data.gift/id/concept/JobStatus/success';
export const STATUS_FAILED =
  'http://redpencil.data.gift/id/concept/JobStatus/failed';

export const TASK_TYPE = 'http://redpencil.data.gift/vocabularies/tasks/Task';
export const ERROR_TYPE = 'http://open-services.net/ns/core#Error';
export const ERROR_URI_PREFIX = 'http://redpencil.data.gift/id/jobs/error/';

export const PREFIXES = `
  PREFIX terms: <http://purl.org/dc/terms/>
  PREFIX prov: <http://www.w3.org/ns/prov#>
  PREFIX nie: <http://www.semanticdesktop.org/ontologies/2007/01/19/nie#>
  PREFIX nfo: <http://www.semanticdesktop.org/ontologies/2007/03/22/nfo#>
  PREFIX mu: <http://mu.semte.ch/vocabularies/core/>
  PREFIX task: <http://redpencil.data.gift/vocabularies/tasks/>
  PREFIX dct: <http://purl.org/dc/terms/>
  PREFIX oslc: <http://open-services.net/ns/core#>
  PREFIX adms: <http://www.w3.org/ns/adms#>
  PREFIX besluit: <http://data.vlaanderen.be/ns/besluit#>
  PREFIX mandaat: <http://data.vlaanderen.be/ns/mandaat#>
`;

// files produced by the diff step, used to find out what changed in this job
export const INSERTED_FILE_NAME = 'new-insert-triples.ttl';
export const REMOVED_FILE_NAME = 'to-remove-triples.ttl';

// https://github.com/lblod/harvesting-diff-service
export const DIFF_FILE_NAMES = [INSERTED_FILE_NAME, REMOVED_FILE_NAME];

export const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
export const AS_TOMBSTONE = 'https://www.w3.org/ns/activitystreams#Tombstone';
export const AS_FORMER_TYPE =
  'https://www.w3.org/ns/activitystreams#formerType';
export const TREE_MEMBER = 'https://w3id.org/tree#member';
export const TREE_RELATION = 'https://w3id.org/tree#relation';
export const TREE_NODE = 'https://w3id.org/tree#node';
export const DCT_IS_VERSION_OF = 'http://purl.org/dc/terms/isVersionOf';

export const HIGH_LOAD_DATABASE_ENDPOINT =
  process.env.HIGH_LOAD_DATABASE_ENDPOINT || 'http://database:8890/sparql';
export const DEFAULT_GRAPH =
  process.env.DEFAULT_GRAPH || 'http://mu.semte.ch/graphs/harvesting';
export const SOURCE_GRAPH =
  process.env.SOURCE_GRAPH || 'http://mu.semte.ch/graphs/public';
export const FEED_CONFIG_FILE =
  process.env.FEED_CONFIG_FILE || '/config/feed.js';

export const BATCH_SIZE = parseInt(process.env.BATCH_SIZE || '10');

// as in ldes-delta-pusher: the checkpoints of a feed are in <DATA_FOLDER>/<name>/checkpoints/<checkpoint>/, and listed
// in <DATA_FOLDER>/<name>/checkpoints.ttl
export const CHECKPOINTS_FOLDER = 'checkpoints';
export const EXT_LDES_CHECKPOINT =
  'http://mu.semte.ch/vocabularies/ext/ldesCheckpoint';
// the instances of a bestuurseenheid are looked up this many at a time when a checkpoint is written
export const CHECKPOINT_QUERY_LIMIT = parseInt(
  process.env.CHECKPOINT_QUERY_LIMIT || '1000',
);
