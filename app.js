import { app, errorHandler } from 'mu';

import bodyParser from 'body-parser';
import { run as generate } from './lib/pipeline-generating-ldes';
import { run as checkpoint } from './lib/pipeline-checkpoint-ldes';
import { Delta } from './lib/delta';
import { failBusyTasks, loadTask } from './lib/task';
import { loadFeed } from './lib/feed';
import { STATUS_SCHEDULED, TASK_CHECKPOINT_LDES } from './constants';

const feed = await loadFeed();

async function runTask(taskUri) {
  const task = await loadTask(taskUri);
  if (!task) return;
  const pipeline =
    task.operation === TASK_CHECKPOINT_LDES ? checkpoint : generate;
  await pipeline(task, feed);
}

await failBusyTasks();

app.use(
  bodyParser.json({
    type: function (req) {
      return /^application\/json/.test(req.get('content-type'));
    },
  }),
);

app.get('/', function (_, res) {
  res.send('Hello harvesting-gen-ldes-service');
});

app.post('/delta', async function (req, res, next) {
  try {
    const entries = new Delta(req.body).getInsertsFor(
      'http://www.w3.org/ns/adms#status',
      STATUS_SCHEDULED,
    );
    if (!entries.length) {
      console.log(
        'Delta did not contain potential tasks that are ready for generating ldes, awaiting the next batch!',
      );
      return res.status(204).send();
    }
    for (let entry of entries) {
      // NOTE: we don't wait as we do not want to keep hold off the connection.
      runTask(entry).catch((e) => console.error(e));
    }
    return res.status(200).send().end();
  } catch (e) {
    console.log(
      `Something unexpected went wrong while handling delta harvesting-tasks!`,
    );
    console.error(e);
    return next(e);
  }
});

app.use(errorHandler);
