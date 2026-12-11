import { STATUS_BUSY, STATUS_SUCCESS, STATUS_FAILED } from '../constants';
import { updateTaskStatus, appendTaskError } from './task';
import { feedName } from './pipeline-generating-ldes';
import { writeCheckpoint } from './checkpoint';

// The ldes-checkpoint task: purges the history of the feed of the bestuurseenheid of the job (its dct:subject), as LMB
// does, see writeCheckpoint.
export async function run(task, feed) {
  try {
    await updateTaskStatus(task, STATUS_BUSY);
    if (!task.unit) {
      throw new Error(`Job <${task.job}> has no dct:subject (bestuurseenheid)`);
    }
    const name = await feedName(task.unit);
    const result = await writeCheckpoint(feed, task.unit, name);
    console.log(
      `Feed ${name} purged: checkpoint ${result.checkpoint}, page ${result.cutPage} points to it, it points to page ${result.lastPage}`,
    );
    await updateTaskStatus(task, STATUS_SUCCESS);
  } catch (e) {
    console.error(e);
    await appendTaskError(task, e.message);
    await updateTaskStatus(task, STATUS_FAILED);
  }
}
