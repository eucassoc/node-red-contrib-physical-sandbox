/**
 * The collision tools: when robots of the record overlap (`ps_collisions`), what to do on a hit
 * (`ps_scene_collision`) and going on after a stopAll pause (`ps_stream_resume`).
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Hub } from '../hub.js';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const failed = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

export function registerCollisionTools(server: McpServer, hub: Hub): void {
  server.registerTool('ps_collisions', {
    description: 'When robots of the record a save would write overlap, whatever the on-a-hit setting is: the record\'s own motion is checked every 0.1 s. '
      + 'A record longer than 20000 checks is checked at a wider step. Answers collisions (a and b are outside names with a < b, from and to the first and last checked time [s] they overlap; a pair that '
      + 'overlaps, parts and overlaps again gives two entries) duration [s] and stepS, the step used [s] (0.1 unless the record is long). Robots only: items, the parts of one robot and robots whose size is not read are not checked. Buildings and street furniture are not checked here (only an open pane showing the background has their shapes; its hits come as events with kind building or furniture, or object for a thing of a USD background; a 3DGS background is not checked). '
      + 'Nothing is changed or sent. It fails when there are no states.',
  }, async () => {
    const answer = hub.collisionsNow();
    return answer ? text(answer) : failed('There are no states to check: play or open a record first / チェックできる状態がありません');
  });

  server.registerTool('ps_scene_collision', {
    description: 'What to do on a hit: the pane\'s 「衝突時」, for the robots the agent plays, the pane plays, ps out brings in from MQTT, or no node moves; a ps play node has its own for the robots it plays, and two robots under two settings take the stronger: off checks nothing, notify only tells (a hit and a clear event '
      + 'ps/<site>/<name>/event for both robots; the default), stopRobot stops the robot that would hit (its state is not shown, though the record keeps it), '
      + 'stopAll pauses every play (ps_stream_resume goes on). Moves by hand never stop; states from MQTT stop only through ps out. The setting is kept on this machine, not in records; a ps play node from 0.5.2 (with no setting of its own) takes it too. '
      + 'Answers mode and the status.',
    inputSchema: z.object({ mode: z.enum(['off', 'notify', 'stopRobot', 'stopAll']).describe('What to do on a hit.') }),
  }, async ({ mode }) => {
    hub.setCollisionMode(mode);
    return text({ mode: hub.collisionMode(), status: hub.status() });
  });

  server.registerTool('ps_stream_resume', {
    description: 'Go on after a stopAll pause (robots that stopped stay stopped until the play ends, stops or starts again). Nothing happens when nothing is paused. Answers the status.',
  }, async () => {
    hub.resume();
    return text({ status: hub.status() });
  });
}
